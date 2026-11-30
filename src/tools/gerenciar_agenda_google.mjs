import crypto from 'node:crypto';
import path from 'node:path';
import { config } from '../config.mjs';
import { AgendaStore } from '../agenda.mjs';
import { createSupabaseRuntime } from '../supabase-runtime.mjs';
import { normalizarJanelaDeAtendimento, diasSemanaTexto } from '../business-hours.mjs';
import { readGoogleCredentials } from './google_auth.mjs';

let sharedAgendaStore = null;
async function getNativeAgendaStore(context = {}) {
  if (context?.agendaStore) {
    if (!context.agendaStore.loaded) await context.agendaStore.load();
    return context.agendaStore;
  }
  if (!sharedAgendaStore) {
    const sb = config.supabaseRuntimeEnabled
      ? createSupabaseRuntime({ url: config.supabaseUrl, serviceRoleKey: config.supabaseServiceRoleKey }).client
      : null;
    sharedAgendaStore = new AgendaStore(path.join(path.dirname(config.dataFile || './data/sessions.json'), 'agenda.json'), { client: sb });
  }
  if (!sharedAgendaStore.loaded) await sharedAgendaStore.load();
  return sharedAgendaStore;
}

const WEEKDAY_NAMES_PT = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
const WEEKDAY_MAP_EN = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function getWeekdayInZone(dateObj, timezone = 'America/Sao_Paulo') {
  const short = new Intl.DateTimeFormat('en-US', { timeZone: timezone, weekday: 'short' }).format(dateObj);
  const index = WEEKDAY_MAP_EN[short] ?? dateObj.getUTCDay();
  return { index, name: WEEKDAY_NAMES_PT[index] || 'dia' };
}

const MOCK_SLOTS = ['09:00', '10:30', '14:00', '15:30', '17:00'];
const GOOGLE_CALENDAR_BASE = 'https://www.googleapis.com/calendar/v3';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';

let cachedOAuthToken = { token: '', expiresAt: 0 };

const integration = (botConfig = {}) => {
  const configured = botConfig?.integrations?.googleCalendar || {};
  const toolSettings = botConfig?.tools?.settings?.gerenciar_agenda_google || {};
  const credentials = readGoogleCredentials('GOOGLE_CALENDAR');
  const rawBh = botConfig?.business?.hoursConfig || botConfig?.behavior?.businessHours || botConfig?.businessHours || null;
  const shouldRestrictSchedule = Boolean(
    rawBh && (rawBh.enabled === true || rawBh.restrictScheduling === true)
  );
  const bh = shouldRestrictSchedule ? normalizarJanelaDeAtendimento({ ...rawBh, enabled: true }) : null;
  return {
    enabled: configured.enabled !== false,
    timezone: bh?.timezone || configured.timezone || 'America/Sao_Paulo',
    workdayStart: bh?.start || configured.workdayStart || '09:00',
    workdayEnd: bh?.end || configured.workdayEnd || '18:00',
    allowedWeekdays: bh ? bh.weekdays : null,
    businessHoursEnforced: Boolean(bh),
    businessHoursSummary: bh ? `${diasSemanaTexto(bh.weekdays)}, das ${bh.start} às ${bh.end}` : '',
    slotDurationMinutes: Number(configured.slotDurationMinutes) || 60,
    defaultEventDurationMinutes: Number(configured.defaultEventDurationMinutes) || 30,
    ...credentials,
    calendarId: String(toolSettings.calendarId || configured.calendarId || '').trim(),
    showMockSlotsWhenUnavailable: configured.showMockSlotsWhenUnavailable === true
  };
};

async function resolveAccessToken(settings) {
  if (settings.accessToken) return settings.accessToken;
  if (cachedOAuthToken.token && cachedOAuthToken.expiresAt > Date.now() + 60000) {
    return cachedOAuthToken.token;
  }
  if (settings.clientId && settings.clientSecret && settings.refreshToken) {
    const res = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: settings.clientId,
        client_secret: settings.clientSecret,
        refresh_token: settings.refreshToken,
        grant_type: 'refresh_token'
      }).toString()
    });
    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      if (data.access_token) {
        cachedOAuthToken = {
          token: data.access_token,
          expiresAt: Date.now() + (Number(data.expires_in) || 3500) * 1000
        };
        return data.access_token;
      }
    }
  }
  if (settings.serviceAccountEmail && settings.serviceAccountPrivateKey) {
    const nowSec = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
    const claim = Buffer.from(JSON.stringify({
      iss: settings.serviceAccountEmail,
      scope: 'https://www.googleapis.com/auth/calendar',
      aud: GOOGLE_TOKEN_URL,
      exp: nowSec + 3600,
      iat: nowSec
    })).toString('base64url');
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(`${header}.${claim}`);
    const signature = signer.sign(settings.serviceAccountPrivateKey, 'base64url');
    const assertion = `${header}.${claim}.${signature}`;
    const res = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion
      }).toString()
    });
    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      if (data.access_token) {
        cachedOAuthToken = {
          token: data.access_token,
          expiresAt: Date.now() + (Number(data.expires_in) || 3500) * 1000
        };
        return data.access_token;
      }
    }
  }
  return '';
}

const unavailable = () => ({ success: false, error: 'google_calendar_unavailable', message: 'Integração real com Google Calendar não está configurada.' });

export function parseCalendarDate(rawDate, timezone = 'America/Sao_Paulo') {
  const s = String(rawDate || '').trim().toLowerCase();
  const now = new Date();
  if (!s || /^(?:hoje|today|agora|atual)$/i.test(s)) return now;
  if (/^(?:amanh[aã]|tomorrow)$/i.test(s)) return new Date(now.getTime() + 86400000);
  if (/^depois\s+de\s+amanh[aã]$/i.test(s)) return new Date(now.getTime() + 2 * 86400000);

  const isoDateOnly = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoDateOnly) {
    const d = new Date(`${isoDateOnly[1]}-${isoDateOnly[2]}-${isoDateOnly[3]}T12:00:00.000Z`);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  const brDate = s.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
  if (brDate) {
    const day = brDate[1].padStart(2, '0');
    const month = brDate[2].padStart(2, '0');
    const rawYear = brDate[3] ? (brDate[3].length === 2 ? `20${brDate[3]}` : brDate[3]) : String(now.getFullYear());
    const d = new Date(`${rawYear}-${month}-${day}T12:00:00.000Z`);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  const parsed = new Date(rawDate);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function getIsoDateInZone(dateObj, timezone = 'America/Sao_Paulo') {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(dateObj);
  const y = parts.find(p => p.type === 'year')?.value || '2026';
  const m = parts.find(p => p.type === 'month')?.value || '01';
  const d = parts.find(p => p.type === 'day')?.value || '01';
  return `${y}-${m}-${d}`;
}

function normalizeTimeStr(rawTime) {
  const s = String(rawTime || '').trim();
  const m = s.match(/(\d{1,2})(?::(\d{2})|h(\d{2})?)?/i);
  if (!m) return '';
  const hh = String(Math.min(23, Math.max(0, Number(m[1])))).padStart(2, '0');
  const mm = String(Math.min(59, Math.max(0, Number(m[2] || m[3] || 0)))).padStart(2, '0');
  return `${hh}:${mm}`;
}

function toZonedIsoTimestamp(isoDate, timeHHMM, timezone = 'America/Sao_Paulo') {
  const probe = new Date(`${isoDate}T${timeHHMM}:00Z`);
  try {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      timeZoneName: 'longOffset'
    });
    const tzPart = fmt.formatToParts(probe).find(p => p.type === 'timeZoneName')?.value || '';
    const offsetMatch = tzPart.match(/GMT([+-]\d{2}:\d{2})/);
    const offset = offsetMatch ? offsetMatch[1] : '-03:00';
    return new Date(`${isoDate}T${timeHHMM}:00${offset}`).toISOString();
  } catch {
    return new Date(`${isoDate}T${timeHHMM}:00-03:00`).toISOString();
  }
}

async function googleRequest(endpointPath, options = {}, settings = {}) {
  const token = await resolveAccessToken(settings);
  const { apiKey, calendarId } = settings;
  const isTopLevelFreeBusy = endpointPath === '/freeBusy';
  const basePath = isTopLevelFreeBusy
    ? `${GOOGLE_CALENDAR_BASE}/freeBusy`
    : `${GOOGLE_CALENDAR_BASE}/calendars/${encodeURIComponent(calendarId)}${endpointPath}`;
  const sep = basePath.includes('?') ? '&' : '?';
  const query = apiKey && !token ? `${sep}key=${encodeURIComponent(apiKey)}` : '';
  const response = await fetch(`${basePath}${query}`, {
    ...options,
    headers: {
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {})
    }
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(body?.error?.message || 'google_calendar_request_failed');
    error.status = response.status;
    throw error;
  }
  return body;
}

function parseHHMMToMinutes(hhmm = '09:00', fallback = 540) {
  const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return fallback;
  return Math.min(23, Number(m[1])) * 60 + Math.min(59, Number(m[2]));
}

function formatMinutesToHHMM(totalMinutes) {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.floor(totalMinutes)));
  const hh = String(Math.floor(clamped / 60)).padStart(2, '0');
  const mm = String(clamped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function computeSuggestedSlots({
  startDate,
  days = 3,
  durationMinutes = 30,
  stepMinutes = 30,
  workdayStart = '09:00',
  workdayEnd = '18:00',
  allowedWeekdays = null,
  timezone = 'America/Sao_Paulo',
  busyIntervals = [],
  maxSuggestions = 8,
  nowMs = Date.now()
}) {
  const startMin = parseHHMMToMinutes(workdayStart, 9 * 60);
  const endMin = parseHHMMToMinutes(workdayEnd, 18 * 60);
  const dur = Math.max(15, Math.min(240, Number(durationMinutes) || 30));
  const step = Math.max(15, Math.min(120, Number(stepMinutes) || 30));
  const busyRanges = (Array.isArray(busyIntervals) ? busyIntervals : [])
    .map(b => ({ start: Date.parse(b.start), end: Date.parse(b.end) }))
    .filter(b => Number.isFinite(b.start) && Number.isFinite(b.end) && b.end > b.start);

  const suggestions = [];
  const totalDays = Math.max(1, Math.min(14, Number(days) || 3));
  for (let offset = 0; offset < totalDays && suggestions.length < maxSuggestions; offset += 1) {
    const dayObj = new Date(startDate.getTime() + offset * 86400000);
    const weekday = getWeekdayInZone(dayObj, timezone);
    if (Array.isArray(allowedWeekdays) && allowedWeekdays.length > 0 && !allowedWeekdays.includes(weekday.index)) {
      continue;
    }
    const isoDate = getIsoDateInZone(dayObj, timezone);
    const dateLabel = dayObj.toLocaleDateString('pt-BR', { timeZone: timezone });
    for (let cursor = startMin; cursor + dur <= endMin && suggestions.length < maxSuggestions; cursor += step) {
      const timeStr = formatMinutesToHHMM(cursor);
      const slotStartMs = Date.parse(toZonedIsoTimestamp(isoDate, timeStr, timezone));
      const slotEndMs = slotStartMs + dur * 60000;
      if (slotStartMs < nowMs + 10 * 60000) continue;
      const overlaps = busyRanges.some(b => slotStartMs < b.end && slotEndMs > b.start);
      if (!overlaps) {
        suggestions.push({
          date: dateLabel,
          weekdayName: weekday.name,
          isoDate,
          startTime: timeStr,
          endTime: formatMinutesToHHMM(cursor + dur),
          durationMinutes: dur
        });
      }
    }
  }
  return suggestions;
}

const AGENDA_ACTION_ALIASES = Object.freeze({
  consultar_livres: 'consultar_livres',
  consultar: 'consultar_livres',
  livres: 'consultar_livres',
  horarios_livres: 'consultar_livres',
  disponibilidade: 'consultar_livres',
  disponiveis: 'consultar_livres',
  ver_horarios: 'consultar_livres',
  free: 'consultar_livres',
  free_slots: 'consultar_livres',
  check: 'consultar_livres',
  check_availability: 'consultar_livres',
  sugerir_horarios: 'sugerir_horarios',
  sugerir: 'sugerir_horarios',
  sugestoes: 'sugerir_horarios',
  proximos_horarios: 'sugerir_horarios',
  suggest: 'sugerir_horarios',
  suggest_slots: 'sugerir_horarios',
  criar_evento: 'criar_evento',
  criar: 'criar_evento',
  agendar: 'criar_evento',
  agendar_evento: 'criar_evento',
  agendar_reuniao: 'criar_evento',
  agendar_followup: 'criar_evento',
  agendar_follow_up: 'criar_evento',
  agendar_retorno: 'criar_evento',
  marcar: 'criar_evento',
  marcar_evento: 'criar_evento',
  marcar_reuniao: 'criar_evento',
  novo_evento: 'criar_evento',
  create: 'criar_evento',
  create_event: 'criar_evento',
  schedule: 'criar_evento',
  book: 'criar_evento',
  add: 'criar_evento',
  add_event: 'criar_evento',
  listar_eventos: 'listar_eventos',
  listar: 'listar_eventos',
  list: 'listar_eventos',
  list_events: 'listar_eventos',
  ver_agenda: 'listar_eventos',
  agenda: 'listar_eventos',
  compromissos: 'listar_eventos',
  eventos: 'listar_eventos',
  buscar_eventos: 'listar_eventos',
  consultar_eventos: 'listar_eventos',
  cancelar_evento: 'cancelar_evento',
  cancelar: 'cancelar_evento',
  cancel: 'cancelar_evento',
  cancel_event: 'cancelar_evento',
  remover: 'cancelar_evento',
  remover_evento: 'cancelar_evento',
  excluir: 'cancelar_evento',
  excluir_evento: 'cancelar_evento',
  deletar: 'cancelar_evento',
  delete: 'cancelar_evento',
  delete_event: 'cancelar_evento'
});

/**
 * Normaliza sinônimos naturais de `action` (ex.: "criar", "agendar_followup", "listar")
 * para os valores canônicos do schema da agenda. Valores desconhecidos permanecem inalterados
 * para que a validação continue falhando fechado.
 */
export function normalizeAgendaAction(rawAction = '') {
  const clean = String(rawAction || '').trim();
  if (!clean) return '';
  const key = clean
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  return AGENDA_ACTION_ALIASES[key] || clean;
}

/**
 * Normaliza argumentos da ferramenta de agenda antes da validação do plano e da execução:
 * - converte sinônimos de `action` (ou `acao` -> `action`);
 * - extrai `date`, `startTime` e `durationMinutes` quando o modelo envia `start`/`end`/`when` em ISO;
 * - mapeia `title` -> `summary`, `id` -> `eventId` e `phone` -> `attendeePhone`.
 */
export function normalizeAgendaToolArgs(rawArgs = {}) {
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) return rawArgs;
  const out = { ...rawArgs };

  if (out.action === undefined && typeof out.acao === 'string') {
    out.action = out.acao;
  }
  delete out.acao;
  if (typeof out.action === 'string') {
    out.action = normalizeAgendaAction(out.action);
  }

  if (!out.summary && typeof out.title === 'string' && out.title.trim()) {
    out.summary = out.title.trim();
  }
  delete out.title;

  if (!out.eventId && typeof out.id === 'string' && out.id.trim()) {
    out.eventId = out.id.trim();
  }
  delete out.id;

  if (!out.attendeePhone && typeof out.phone === 'string' && out.phone.trim()) {
    out.attendeePhone = out.phone.trim();
  }
  delete out.phone;

  const isoStartCandidate = String(out.start || out.startDateTime || out.when || '').trim();
  if (isoStartCandidate) {
    const isoParts = isoStartCandidate.match(/^(\d{4}-\d{2}-\d{2})(?:[T\s](\d{2}:\d{2}))?/);
    if (isoParts) {
      if (!out.date) out.date = isoParts[1];
      if (!out.startTime && !out.time && isoParts[2]) out.startTime = isoParts[2];
    } else if (!out.date) {
      out.date = isoStartCandidate;
    }
  }
  const isoEndCandidate = String(out.end || out.endDateTime || '').trim();
  if (isoStartCandidate && isoEndCandidate && out.durationMinutes === undefined) {
    const sMs = Date.parse(isoStartCandidate);
    const eMs = Date.parse(isoEndCandidate);
    if (Number.isFinite(sMs) && Number.isFinite(eMs) && eMs > sMs) {
      out.durationMinutes = Math.max(15, Math.min(240, Math.round((eMs - sMs) / 60000)));
    }
  }
  delete out.start;
  delete out.startDateTime;
  delete out.end;
  delete out.endDateTime;
  delete out.when;

  if (typeof out.days === 'string' && /^\d+$/.test(out.days.trim())) {
    out.days = Number(out.days.trim());
  }
  if (typeof out.durationMinutes === 'string' && /^\d+$/.test(out.durationMinutes.trim())) {
    out.durationMinutes = Number(out.durationMinutes.trim());
  }
  return out;
}

export const toolGerenciarAgendaGoogle = {
  name: 'gerenciar_agenda_google',
  description: 'Gerencia compromissos e follow-ups na agenda (usa Google Calendar quando conectado e habilitado, ou Agenda Nativa da Lia automaticamente nos demais casos): consulta horários livres, sugere janelas livres, cria eventos, lista compromissos ou cancela eventos.',
  parameters: {
    type: 'OBJECT',
    properties: {
      action: { type: 'STRING', enum: ['consultar_livres', 'sugerir_horarios', 'criar_evento', 'listar_eventos', 'cancelar_evento'] },
      date: { type: 'STRING', description: 'Data do compromisso (YYYY-MM-DD, DD/MM/YYYY, hoje, amanhã).' },
      startTime: { type: 'STRING', description: 'Horário de início em HH:MM (ex.: 14:30).' },
      time: { type: 'STRING', description: 'Alias opcional para startTime em HH:MM.' },
      eventId: { type: 'STRING', description: 'Identificador do evento para cancelamento.' },
      query: { type: 'STRING', description: 'Texto para localizar eventos por nome, assunto ou descrição em listar_eventos ou cancelar_evento.' },
      days: { type: 'INTEGER', description: 'Quantos dias pesquisar em sugerir_horarios (padrão 3, máximo 14).' },
      durationMinutes: { type: 'INTEGER', description: 'Duração desejada em minutos para sugerir_horarios ou criar_evento (padrão 30).' },
      summary: { type: 'STRING', description: 'Título ou assunto do compromisso/follow-up.' },
      attendeeEmail: { type: 'STRING' },
      attendeePhone: { type: 'STRING', description: 'Telefone do lead/cliente para vincular ao compromisso e ao follow-up no CRM.' }
    },
    required: ['action']
  },
  async execute(rawInput = {}, context = {}) {
    const normalizedInput = normalizeAgendaToolArgs(rawInput);
    const {
      action,
      date,
      startTime,
      time: altTime,
      eventId,
      query,
      days,
      durationMinutes,
      summary,
      attendeeEmail,
      attendeePhone
    } = normalizedInput;
    const altStart = rawInput?.start;
    if (context.actor === 'client' && !['consultar_livres', 'sugerir_horarios', 'criar_evento'].includes(action)) {
      return { success: false, error: 'forbidden_for_client', message: 'A consulta de eventos internos e o cancelamento da agenda são operações restritas ao responsável.' };
    }
    if (!['consultar_livres', 'sugerir_horarios', 'criar_evento', 'listar_eventos', 'cancelar_evento'].includes(action)) {
      return { success: false, error: 'invalid_action', message: 'Ação de agenda inválida.' };
    }
    const settings = integration(context.botConfig);
    const startDateTimePart = String(altStart || '').match(/T(\d{2}:\d{2})/)?.[1] || '';
    const rawTime = String(startTime || altTime || startDateTimePart || '').trim();
    const hasExplicitDate = Boolean(String(date || altStart || '').trim());
    const hasExplicitTime = /^(?:[01]?\d|2[0-3])(?:(?::[0-5]\d)|(?:h[0-5]?\d?))?$/i.test(rawTime);
    if (action === 'criar_evento') {
      if (!hasExplicitDate) return { success: false, error: 'event_date_required', message: 'Para criar o evento, preciso da data informada explicitamente.' };
      if (!hasExplicitTime) return { success: false, error: 'event_time_required', message: 'Para criar o evento, preciso do horário informado explicitamente.' };
      if (!String(summary || '').trim()) return { success: false, error: 'event_summary_required', message: 'Para criar o evento, preciso do assunto ou título informado.' };
    }
    const targetDate = parseCalendarDate(date || altStart, settings.timezone);
    if (!targetDate) return { success: false, error: 'invalid_date', message: 'Data inválida para a agenda.' };
    const dateFormatted = targetDate.toLocaleDateString('pt-BR', { timeZone: settings.timezone });
    const weekday = getWeekdayInZone(targetDate, settings.timezone);
    const isoDate = getIsoDateInZone(targetDate, settings.timezone);
    const chosenTime = normalizeTimeStr(rawTime) || '14:00';
    const eventDuration = Math.max(15, Math.min(240, Number(durationMinutes) || settings.defaultEventDurationMinutes));
    const isClosedDay = Boolean(
      settings.businessHoursEnforced
      && Array.isArray(settings.allowedWeekdays)
      && !settings.allowedWeekdays.includes(weekday.index)
    );
    const chosenMinutes = parseHHMMToMinutes(chosenTime, 14 * 60);
    const workStartMinutes = parseHHMMToMinutes(settings.workdayStart, 9 * 60);
    const workEndMinutes = parseHHMMToMinutes(settings.workdayEnd, 18 * 60);
    const isOutsideWorkHours = Boolean(
      settings.businessHoursEnforced
      && (chosenMinutes < workStartMinutes || chosenMinutes + eventDuration > workEndMinutes)
    );

    if (action === 'consultar_livres' && isClosedDay) {
      return {
        success: true,
        closedDay: true,
        date: dateFormatted,
        weekdayName: weekday.name,
        availableSlots: [],
        message: `Não há atendimento em ${weekday.name} (${dateFormatted}). Nosso expediente é de ${settings.businessHoursSummary}.`
      };
    }
    if (action === 'criar_evento' && (isClosedDay || isOutsideWorkHours)) {
      return {
        success: false,
        error: 'outside_business_hours',
        closedDay: isClosedDay,
        date: dateFormatted,
        weekdayName: weekday.name,
        time: chosenTime,
        message: isClosedDay
          ? `Não é possível agendar em ${weekday.name} (${dateFormatted}) porque estamos fora do expediente (${settings.businessHoursSummary}).`
          : `Não é possível agendar em ${weekday.name} (${dateFormatted}) às ${chosenTime} — nosso expediente é de ${settings.businessHoursSummary}.`
      };
    }

    if (settings.enabled && settings.showMockSlotsWhenUnavailable) {
      if (action === 'consultar_livres') return { success: true, mocked: true, date: dateFormatted, availableSlots: MOCK_SLOTS, message: `SIMULAÇÃO DE TESTE — estes horários não foram consultados no Google Agenda: ${MOCK_SLOTS.join(', ')}.` };
      if (action === 'sugerir_horarios') {
        const dur = Number(durationMinutes) || settings.defaultEventDurationMinutes;
        const suggested = MOCK_SLOTS.slice(0, 4).map(slot => ({ date: dateFormatted, isoDate, startTime: slot, endTime: formatMinutesToHHMM(parseHHMMToMinutes(slot) + dur), durationMinutes: dur }));
        return { success: true, mocked: true, date: dateFormatted, suggestions: suggested, availableSlots: MOCK_SLOTS.slice(0, 4), message: `SIMULAÇÃO DE TESTE — sugestões não verificadas no Google Agenda a partir de ${dateFormatted}: ${suggested.map(s => `${s.date} às ${s.startTime}`).join(', ')}.` };
      }
      if (action === 'criar_evento') return { success: false, mocked: true, error: 'mock_calendar_write_disabled', message: 'Este ambiente está usando horários simulados. Nenhum evento foi criado no Google Agenda.' };
    }

    const nativeFallback = async () => {
      const store = await getNativeAgendaStore(context);
      const activeEvents = store.list().filter(ev => ev.status !== 'cancelled');
      if (action === 'criar_evento') {
        const start = toZonedIsoTimestamp(isoDate, chosenTime, settings.timezone);
        if (!Number.isFinite(Date.parse(start)) || Date.parse(start) <= Date.now()) {
          return { success: false, error: 'event_datetime_not_future', message: 'A data e o horário do evento precisam estar no futuro. Nenhum evento foi criado.' };
        }
        const conflicts = typeof store.findConflicts === 'function'
          ? store.findConflicts({ startAt: start, durationMinutes: eventDuration })
          : [];
        if (conflicts.length > 0 && normalizedInput.allowConflict !== true) {
          const busy = activeEvents.map(ev => ({ start: ev.startAt, end: ev.endAt }));
          const suggestedSlots = computeSuggestedSlots({
            startDate: targetDate,
            days: 3,
            durationMinutes: eventDuration,
            stepMinutes: settings.slotDurationMinutes || 30,
            workdayStart: settings.workdayStart,
            workdayEnd: settings.workdayEnd,
            allowedWeekdays: settings.allowedWeekdays,
            timezone: settings.timezone,
            busyIntervals: busy,
            maxSuggestions: 4
          });
          const conflictSummary = conflicts.slice(0, 2).map(c => `"${c.title}"`).join(', ');
          const slotText = suggestedSlots.length
            ? ` Horários livres próximos: ${suggestedSlots.map(s => `${s.date} às ${s.startTime}`).join(', ')}.`
            : '';
          return {
            success: false,
            provider: 'agenda_nativa',
            error: 'schedule_conflict',
            conflicts: conflicts.map(c => ({ id: c.id, title: c.title, startAt: c.startAt, endAt: c.endAt })),
            suggestedSlots,
            message: `Conflito de horário detectado em ${dateFormatted} às ${chosenTime} com ${conflictSummary}.${slotText}`
          };
        }
        const inferredCategory = normalizedInput.category
          || (/follow[\s-]?up|retorno/i.test(String(summary || '')) ? 'followup'
            : (/demo|demonstra/i.test(String(summary || '')) ? 'demonstracao'
              : (/suporte|ajuda/i.test(String(summary || '')) ? 'suporte' : 'reuniao')));
        const saved = await store.add({
          title: String(summary).trim(),
          startAt: start,
          durationMinutes: eventDuration,
          phone: attendeePhone || (context?.actor === 'client' ? context?.phone : '') || '',
          clientName: context?.actor === 'client' ? (context?.clientName || '') : '',
          category: inferredCategory,
          location: normalizedInput.location || '',
          notes: attendeeEmail ? `E-mail: ${attendeeEmail}` : '',
          source: context?.actor === 'owner' ? 'copilot' : 'whatsapp'
        });
        return {
          success: true,
          provider: 'agenda_nativa',
          event: { id: saved.id, title: saved.title, date: dateFormatted, time: chosenTime, startAt: saved.startAt, status: saved.status, category: saved.category },
          message: `Compromisso "${saved.title}" criado na Agenda Nativa da Lia para ${dateFormatted} às ${chosenTime}.`
        };
      }
      if (action === 'listar_eventos') {
        const qNorm = String(query || '').trim().toLowerCase();
        const startOfTodayMs = Date.parse(toZonedIsoTimestamp(getIsoDateInZone(new Date(), settings.timezone), '00:00', settings.timezone));
        const items = activeEvents.filter(ev => {
          if (hasExplicitDate) {
            const evDate = getIsoDateInZone(new Date(ev.startAt), settings.timezone);
            if (evDate !== isoDate) return false;
          } else if (Number.isFinite(startOfTodayMs) && Date.parse(ev.startAt || '') < startOfTodayMs) {
            return false;
          }
          if (!qNorm) return true;
          return String(ev.title || '').toLowerCase().includes(qNorm)
            || String(ev.clientName || '').toLowerCase().includes(qNorm)
            || String(ev.notes || '').toLowerCase().includes(qNorm);
        });
        return {
          success: true,
          provider: 'agenda_nativa',
          date: hasExplicitDate ? dateFormatted : 'próximos',
          query: String(query || '').trim(),
          events: items,
          message: items.length
            ? `Encontrei ${items.length} compromisso(s) na Agenda Nativa da Lia.`
            : `Não há compromissos agendados na Agenda Nativa da Lia${hasExplicitDate ? ` para ${dateFormatted}` : ''}.`
        };
      }
      if (action === 'cancelar_evento') {
        const cleanId = String(eventId || '').trim();
        const searchHint = String(query || summary || '').trim().toLowerCase();
        let target = null;
        if (cleanId) {
          target = activeEvents.find(ev => ev.id === cleanId) || null;
        } else if (searchHint || hasExplicitDate) {
          const matches = activeEvents.filter(ev => {
            if (hasExplicitDate && getIsoDateInZone(new Date(ev.startAt), settings.timezone) !== isoDate) return false;
            if (!searchHint) return true;
            return String(ev.title || '').toLowerCase().includes(searchHint)
              || String(ev.clientName || '').toLowerCase().includes(searchHint);
          });
          if (matches.length === 1) target = matches[0];
          else if (matches.length > 1) {
            return {
              success: false,
              provider: 'agenda_nativa',
              error: 'ambiguous_cancel_target',
              matches: matches.slice(0, 5).map(ev => ({ id: ev.id, title: ev.title, startAt: ev.startAt })),
              message: `Encontrei ${matches.length} compromissos correspondentes na Agenda Nativa. Informe o título exato ou ID do compromisso que deseja cancelar.`
            };
          }
        }
        if (!target) {
          return {
            success: false,
            provider: 'agenda_nativa',
            error: 'event_not_found',
            message: 'Não encontrei um compromisso ativo na Agenda Nativa com esses dados para cancelar.'
          };
        }
        const updated = await store.update(target.id, { status: 'cancelled' });
        return {
          success: true,
          provider: 'agenda_nativa',
          event: { id: updated.id, title: updated.title, startAt: updated.startAt, status: updated.status },
          message: `Compromisso "${updated.title}" cancelado na Agenda Nativa da Lia.`
        };
      }
      if (action === 'sugerir_horarios') {
        const totalDays = Math.max(1, Math.min(14, Number(days) || 3));
        const dur = Math.max(15, Math.min(240, Number(durationMinutes) || settings.defaultEventDurationMinutes));
        const busy = activeEvents.map(ev => ({ start: ev.startAt, end: ev.endAt }));
        const suggestions = computeSuggestedSlots({
          startDate: targetDate,
          days: totalDays,
          durationMinutes: dur,
          stepMinutes: settings.slotDurationMinutes || 30,
          workdayStart: settings.workdayStart,
          workdayEnd: settings.workdayEnd,
          allowedWeekdays: settings.allowedWeekdays,
          timezone: settings.timezone,
          busyIntervals: busy,
          maxSuggestions: 8
        });
        return {
          success: true,
          provider: 'agenda_nativa',
          date: dateFormatted,
          weekdayName: weekday.name,
          daysChecked: totalDays,
          durationMinutes: dur,
          suggestions,
          availableSlots: suggestions.map(s => `${s.weekdayName} (${s.date}) às ${s.startTime}`),
          message: suggestions.length
            ? `Sugestões de horários livres (${dur} min): ${suggestions.map(s => `${s.weekdayName}, ${s.date} às ${s.startTime}`).join(', ')}.`
            : `Não encontrei janelas livres de ${dur} min nos próximos ${totalDays} dia(s) a partir de ${weekday.name} (${dateFormatted}).`
        };
      }
      if (action === 'consultar_livres') {
        const busy = activeEvents.map(ev => ({ start: ev.startAt, end: ev.endAt }));
        const availableSlots = MOCK_SLOTS.filter(slot => {
          const slotStartMs = new Date(toZonedIsoTimestamp(isoDate, slot, settings.timezone)).getTime();
          const slotEndMs = slotStartMs + settings.defaultEventDurationMinutes * 60000;
          return !busy.some(item => {
            const bStart = new Date(item.start).getTime();
            const bEnd = new Date(item.end).getTime();
            return Number.isFinite(bStart) && Number.isFinite(bEnd) && slotStartMs < bEnd && slotEndMs > bStart;
          });
        });
        return {
          success: true,
          provider: 'agenda_nativa',
          date: dateFormatted,
          availableSlots,
          message: availableSlots.length
            ? `Para ${dateFormatted}, os horários livres são: ${availableSlots.join(', ')}.`
            : `Não há horários livres disponíveis em ${dateFormatted}.`
        };
      }
      return unavailable();
    };

    const hasCredentials = Boolean(
      settings.accessToken ||
      settings.apiKey ||
      (settings.clientId && settings.clientSecret && settings.refreshToken) ||
      (settings.serviceAccountEmail && settings.serviceAccountPrivateKey)
    );
    // Se Google Calendar estiver desativado no painel ou sem credenciais/ID,
    // opera automaticamente com a Agenda Nativa da Lia.
    if (!settings.enabled || !hasCredentials || !settings.calendarId) return nativeFallback();

    try {
      if (action === 'sugerir_horarios') {
        const totalDays = Math.max(1, Math.min(14, Number(days) || 3));
        const dur = Math.max(15, Math.min(240, Number(durationMinutes) || settings.defaultEventDurationMinutes));
        const endDateObj = new Date(targetDate.getTime() + (totalDays - 1) * 86400000);
        const endIsoDate = getIsoDateInZone(endDateObj, settings.timezone);
        const rangeStartIso = toZonedIsoTimestamp(isoDate, '00:00', settings.timezone);
        const rangeEndIso = toZonedIsoTimestamp(endIsoDate, '23:59', settings.timezone);
        const body = await googleRequest('/freeBusy', {
          method: 'POST',
          body: JSON.stringify({
            timeMin: rangeStartIso,
            timeMax: rangeEndIso,
            timeZone: settings.timezone,
            items: [{ id: settings.calendarId }]
          })
        }, settings);
        const busy = body.calendars?.[settings.calendarId]?.busy || [];
        const suggestions = computeSuggestedSlots({
          startDate: targetDate,
          days: totalDays,
          durationMinutes: dur,
          stepMinutes: settings.slotDurationMinutes || 30,
          workdayStart: settings.workdayStart,
          workdayEnd: settings.workdayEnd,
          allowedWeekdays: settings.allowedWeekdays,
          timezone: settings.timezone,
          busyIntervals: busy,
          maxSuggestions: 8
        });
        return {
          success: true,
          date: dateFormatted,
          weekdayName: weekday.name,
          daysChecked: totalDays,
          durationMinutes: dur,
          suggestions,
          availableSlots: suggestions.map(s => `${s.weekdayName} (${s.date}) às ${s.startTime}`),
          message: suggestions.length
            ? `Sugestões de horários livres (${dur} min): ${suggestions.map(s => `${s.weekdayName}, ${s.date} às ${s.startTime}`).join(', ')}.`
            : `Não encontrei janelas livres de ${dur} min nos próximos ${totalDays} dia(s) a partir de ${weekday.name} (${dateFormatted}).`
        };
      }
      if (action === 'consultar_livres') {
        const dayStartIso = toZonedIsoTimestamp(isoDate, '00:00', settings.timezone);
        const dayEndIso = toZonedIsoTimestamp(isoDate, '23:59', settings.timezone);
        const body = await googleRequest('/freeBusy', {
          method: 'POST',
          body: JSON.stringify({
            timeMin: dayStartIso,
            timeMax: dayEndIso,
            timeZone: settings.timezone,
            items: [{ id: settings.calendarId }]
          })
        }, settings);
        const busy = body.calendars?.[settings.calendarId]?.busy || [];
        const availableSlots = MOCK_SLOTS.filter(slot => {
          const slotStartMs = new Date(toZonedIsoTimestamp(isoDate, slot, settings.timezone)).getTime();
          const slotEndMs = slotStartMs + settings.defaultEventDurationMinutes * 60000;
          return !busy.some(item => {
            const bStart = new Date(item.start).getTime();
            const bEnd = new Date(item.end).getTime();
            if (Number.isNaN(bStart) || Number.isNaN(bEnd)) {
              return String(item.start).includes(`T${slot}:`);
            }
            return slotStartMs < bEnd && slotEndMs > bStart;
          });
        });
        return {
          success: true,
          date: dateFormatted,
          availableSlots,
          message: availableSlots.length
            ? `Para ${dateFormatted}, os horários livres são: ${availableSlots.join(', ')}.`
            : `Não há horários livres disponíveis em ${dateFormatted}.`
        };
      }
      if (action === 'criar_evento') {
        const token = await resolveAccessToken(settings);
        if (!token) return nativeFallback();
        const start = toZonedIsoTimestamp(isoDate, chosenTime, settings.timezone);
        if (!Number.isFinite(Date.parse(start)) || Date.parse(start) <= Date.now()) {
          return { success: false, error: 'event_datetime_not_future', message: 'A data e o horário do evento precisam estar no futuro. Nenhum evento foi criado.' };
        }
        const end = new Date(new Date(start).getTime() + eventDuration * 60000).toISOString();
        const event = await googleRequest('/events', {
          method: 'POST',
          body: JSON.stringify({
            summary: String(summary).trim(),
            start: { dateTime: start, timeZone: settings.timezone },
            end: { dateTime: end, timeZone: settings.timezone },
            attendees: attendeeEmail ? [{ email: attendeeEmail }] : undefined,
            description: attendeePhone ? `Telefone: ${attendeePhone}` : undefined
          })
        }, settings);
        if (!event?.id) {
          return { success: false, error: 'google_calendar_event_unverified', message: 'O Google Calendar não confirmou a criação com um identificador de evento. Não posso informar que foi agendado.' };
        }
        return {
          success: true,
          provider: 'google_calendar',
          event: { id: event.id, htmlLink: event.htmlLink || '', title: event.summary || String(summary).trim(), date: dateFormatted, time: chosenTime, startAt: start, status: event.status || 'confirmed' },
          message: `Compromisso criado no Google Agenda para ${dateFormatted} às ${chosenTime}.`
        };
      }
      if (action === 'listar_eventos') {
        const dayStartIso = toZonedIsoTimestamp(isoDate, '00:00', settings.timezone);
        const params = new URLSearchParams({
          timeMin: dayStartIso,
          singleEvents: 'true',
          orderBy: 'startTime',
          maxResults: '100'
        });
        if (String(query || '').trim()) params.set('q', String(query).trim());
        const body = await googleRequest(`/events?${params.toString()}`, {}, settings);
        return { success: true, provider: 'google_calendar', date: dateFormatted, query: String(query || '').trim(), events: body.items || [] };
      }
      return { success: false, error: 'unsupported_action', message: 'Cancelamento requer o identificador do evento.' };
    } catch {
      return nativeFallback();
    }
  }
};
