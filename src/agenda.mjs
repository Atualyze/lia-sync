import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { normalizarJanelaDeAtendimento } from './business-hours.mjs';

const VALID_STATUSES = new Set(['scheduled', 'confirmed', 'completed', 'cancelled', 'no_show']);
const VALID_CATEGORIES = new Set(['reuniao', 'followup', 'demonstracao', 'suporte', 'pessoal', 'bloqueio']);
const VALID_RECURRENCES = new Set(['none', 'daily', 'weekly', 'biweekly', 'monthly']);

export const AGENDA_CATEGORIES = Object.freeze([
  { id: 'reuniao', label: 'Reunião' },
  { id: 'followup', label: 'Follow-up' },
  { id: 'demonstracao', label: 'Demonstração' },
  { id: 'suporte', label: 'Suporte' },
  { id: 'pessoal', label: 'Pessoal' },
  { id: 'bloqueio', label: 'Bloqueio' }
]);

const WEEKDAY_NAMES_PT = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
const WEEKDAY_MAP_EN = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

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

function getWeekdayInZone(dateObj, timezone = 'America/Sao_Paulo') {
  const short = new Intl.DateTimeFormat('en-US', { timeZone: timezone, weekday: 'short' }).format(dateObj);
  const index = WEEKDAY_MAP_EN[short] ?? dateObj.getUTCDay();
  return { index, name: WEEKDAY_NAMES_PT[index] || 'dia' };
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

function escapeIcsText(value = '') {
  return String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function formatIcsUtc(isoOrMs) {
  const d = new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return '';
  const pad = n => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

function sanitizeReminderMinutes(raw) {
  if (raw === null || raw === undefined || raw === '') return 15;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(10080, Math.round(n));
}

function advanceRecurrenceDate(baseDate, recurrence, stepIndex) {
  const d = new Date(baseDate.getTime());
  if (stepIndex <= 0) return d;
  if (recurrence === 'daily') {
    d.setTime(d.getTime() + stepIndex * 86400000);
    return d;
  }
  if (recurrence === 'weekly') {
    d.setTime(d.getTime() + stepIndex * 7 * 86400000);
    return d;
  }
  if (recurrence === 'biweekly') {
    d.setTime(d.getTime() + stepIndex * 14 * 86400000);
    return d;
  }
  if (recurrence === 'monthly') {
    const targetMonth = d.getUTCMonth() + stepIndex;
    const origDay = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(targetMonth);
    const maxDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(origDay, maxDay));
    return d;
  }
  return d;
}

function normalizeEventRecord(ev) {
  if (!ev || typeof ev !== 'object') return ev;
  const cat = String(ev.category || 'reuniao').trim().toLowerCase();
  const rec = String(ev.recurrence || 'none').trim().toLowerCase();
  return {
    ...ev,
    category: VALID_CATEGORIES.has(cat) ? cat : 'reuniao',
    location: String(ev.location || '').trim(),
    assignee: String(ev.assignee || '').trim(),
    reminderMinutes: ev.reminderMinutes === undefined ? 15 : sanitizeReminderMinutes(ev.reminderMinutes),
    recurrence: VALID_RECURRENCES.has(rec) ? rec : 'none',
    seriesId: ev.seriesId || null,
    notifiedAt: ev.notifiedAt || null,
    remindedViaWhatsAppAt: ev.remindedViaWhatsAppAt || null
  };
}

export class AgendaStore {
  constructor(filePath = './data/agenda.json', { client = null, logger = console, now = () => Date.now() } = {}) {
    this.filePath = filePath;
    this.client = client;
    this.logger = logger;
    this.now = now;
    this.events = [];
    this.loaded = false;
    this.writing = null;
  }

  async load() {
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        this.events = parsed.map(normalizeEventRecord);
      }
    } catch (error) {
      if (error?.code === 'ENOENT') {
        this.events = [];
      } else {
        this.logger.warn?.(`[agenda] falha ao ler ${path.basename(this.filePath)}: ${error?.message || error}`);
      }
    }

    if (this.client?.enabled) {
      try {
        const rows = await this.client.select(
          'runtime_projections',
          'select=payload,updated_at&key=eq.agenda_events&limit=1'
        );
        const remoteEvents = rows?.[0]?.payload?.events;
        if (Array.isArray(remoteEvents) && remoteEvents.length) {
          const map = new Map();
          for (const ev of this.events) if (ev?.id) map.set(ev.id, ev);
          for (const ev of remoteEvents) {
            if (!ev?.id) continue;
            const local = map.get(ev.id);
            const localTs = Date.parse(local?.updatedAt || local?.createdAt || 0) || 0;
            const remoteTs = Date.parse(ev.updatedAt || ev.createdAt || 0) || 0;
            if (!local || remoteTs >= localTs) map.set(ev.id, normalizeEventRecord(ev));
          }
          this.events = Array.from(map.values());
        }
      } catch (err) {
        this.logger.warn?.(`[agenda] Supabase indisponível no load: ${err?.message || err}`);
      }
    }

    this.loaded = true;
    return this.events;
  }

  async save() {
    const writeLocal = async () => {
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
      try {
        await fs.writeFile(tmp, JSON.stringify(this.events, null, 2), 'utf8');
        await fs.rename(tmp, this.filePath);
      } catch (err) {
        await fs.rm(tmp, { force: true }).catch(() => {});
        throw err;
      }
    };
    this.writing = (this.writing || Promise.resolve()).catch(() => {}).then(writeLocal);
    await this.writing;

    if (this.client?.enabled) {
      try {
        await this.client.upsert(
          'runtime_projections',
          [{
            key: 'agenda_events',
            payload: { events: this.events.slice(-1000) },
            updated_at: new Date(this.now()).toISOString()
          }],
          'key',
          { returnRepresentation: false }
        );
      } catch (err) {
        this.logger.warn?.(`[agenda] falha ao espelhar no Supabase: ${err?.message || err}`);
      }
    }
  }

  list() {
    return [...this.events].sort((a, b) => Date.parse(a.startAt || 0) - Date.parse(b.startAt || 0));
  }

  getById(id) {
    return this.events.find(ev => ev.id === id) || null;
  }

  _buildRecord({
    title,
    startAt,
    endAt = null,
    durationMinutes = 30,
    phone = '',
    clientName = '',
    notes = '',
    status = 'scheduled',
    source = 'dashboard',
    category = 'reuniao',
    location = '',
    assignee = '',
    reminderMinutes = 15,
    recurrence = 'none',
    seriesId = null,
    googleEventId = null,
    googleHtmlLink = null
  }) {
    const startDate = new Date(startAt);
    if (Number.isNaN(startDate.getTime())) {
      throw new Error('Data/hora de início inválida.');
    }
    const dur = Math.max(5, Math.min(480, Number(durationMinutes) || 30));
    const endDate = endAt && !Number.isNaN(new Date(endAt).getTime())
      ? new Date(endAt)
      : new Date(startDate.getTime() + dur * 60000);
    const nowIso = new Date(this.now()).toISOString();
    const cleanPhone = String(phone || '').replace(/@.*$/, '').replace(/\D/g, '');
    const cat = String(category || 'reuniao').trim().toLowerCase();
    const rec = String(recurrence || 'none').trim().toLowerCase();
    return {
      id: `ag_${crypto.randomUUID()}`,
      type: 'meeting',
      title: String(title || '').trim() || (clientName ? `Atendimento · ${clientName}` : 'Agendamento'),
      startAt: startDate.toISOString(),
      endAt: endDate.toISOString(),
      durationMinutes: Math.max(5, Math.round((endDate.getTime() - startDate.getTime()) / 60000)),
      phone: cleanPhone,
      clientName: String(clientName || '').trim(),
      notes: String(notes || '').trim(),
      status: VALID_STATUSES.has(status) ? status : 'scheduled',
      source: String(source || 'dashboard'),
      category: VALID_CATEGORIES.has(cat) ? cat : 'reuniao',
      location: String(location || '').trim(),
      assignee: String(assignee || '').trim(),
      reminderMinutes: sanitizeReminderMinutes(reminderMinutes),
      recurrence: VALID_RECURRENCES.has(rec) ? rec : 'none',
      seriesId: seriesId || null,
      notifiedAt: null,
      remindedViaWhatsAppAt: null,
      googleEventId: googleEventId || null,
      googleHtmlLink: googleHtmlLink || null,
      createdAt: nowIso,
      updatedAt: nowIso
    };
  }

  async add(input = {}) {
    const item = this._buildRecord(input);
    this.events.push(item);
    await this.save();
    return item;
  }

  async addSeries(input = {}) {
    const rec = String(input.recurrence || 'none').trim().toLowerCase();
    const validRec = VALID_RECURRENCES.has(rec) ? rec : 'none';
    const rawCount = Number(input.recurrenceCount) || 1;
    const count = validRec === 'none' ? 1 : Math.max(2, Math.min(12, rawCount));
    if (count <= 1) {
      const single = await this.add({ ...input, recurrence: 'none', seriesId: null });
      return [single];
    }
    const baseStart = new Date(input.startAt);
    if (Number.isNaN(baseStart.getTime())) {
      throw new Error('Data/hora de início inválida.');
    }
    const seriesId = `ser_${crypto.randomUUID()}`;
    const created = [];
    for (let i = 0; i < count; i += 1) {
      const occStart = advanceRecurrenceDate(baseStart, validRec, i);
      const item = this._buildRecord({
        ...input,
        startAt: occStart.toISOString(),
        endAt: null,
        recurrence: validRec,
        seriesId,
        googleEventId: i === 0 ? (input.googleEventId || null) : null,
        googleHtmlLink: i === 0 ? (input.googleHtmlLink || null) : null
      });
      this.events.push(item);
      created.push(item);
    }
    await this.save();
    return created;
  }

  async update(id, patch = {}) {
    const item = this.getById(id);
    if (!item) return null;
    if (patch.title !== undefined) item.title = String(patch.title || '').trim() || item.title;
    if (patch.notes !== undefined) item.notes = String(patch.notes || '').trim();
    if (patch.phone !== undefined) item.phone = String(patch.phone || '').replace(/@.*$/, '').replace(/\D/g, '');
    if (patch.clientName !== undefined) item.clientName = String(patch.clientName || '').trim();
    if (patch.status !== undefined && VALID_STATUSES.has(patch.status)) item.status = patch.status;
    if (patch.category !== undefined) {
      const cat = String(patch.category || '').trim().toLowerCase();
      if (VALID_CATEGORIES.has(cat)) item.category = cat;
    }
    if (patch.location !== undefined) item.location = String(patch.location || '').trim();
    if (patch.assignee !== undefined) item.assignee = String(patch.assignee || '').trim();
    if (patch.reminderMinutes !== undefined) item.reminderMinutes = sanitizeReminderMinutes(patch.reminderMinutes);
    if (patch.notifiedAt !== undefined) item.notifiedAt = patch.notifiedAt || null;
    if (patch.remindedViaWhatsAppAt !== undefined) item.remindedViaWhatsAppAt = patch.remindedViaWhatsAppAt || null;
    if (patch.googleEventId !== undefined) item.googleEventId = patch.googleEventId || null;
    if (patch.googleHtmlLink !== undefined) item.googleHtmlLink = patch.googleHtmlLink || null;
    if (patch.startAt !== undefined) {
      const startDate = new Date(patch.startAt);
      if (Number.isNaN(startDate.getTime())) throw new Error('Data/hora inválida.');
      const dur = Math.max(5, Math.min(480, Number(patch.durationMinutes ?? item.durationMinutes) || 30));
      const changedTime = item.startAt !== startDate.toISOString();
      item.startAt = startDate.toISOString();
      item.durationMinutes = dur;
      item.endAt = new Date(startDate.getTime() + dur * 60000).toISOString();
      if (changedTime && patch.notifiedAt === undefined) item.notifiedAt = null;
    } else if (patch.durationMinutes !== undefined) {
      const dur = Math.max(5, Math.min(480, Number(patch.durationMinutes) || 30));
      const startMs = Date.parse(item.startAt);
      if (Number.isFinite(startMs)) {
        item.durationMinutes = dur;
        item.endAt = new Date(startMs + dur * 60000).toISOString();
      }
    }
    item.updatedAt = new Date(this.now()).toISOString();
    await this.save();
    return item;
  }

  async remove(id) {
    const idx = this.events.findIndex(ev => ev.id === id);
    if (idx === -1) return false;
    this.events.splice(idx, 1);
    await this.save();
    return true;
  }

  findConflicts({ startAt, endAt = null, durationMinutes = 30, excludeId = null } = {}) {
    const startMs = Date.parse(startAt || '');
    if (!Number.isFinite(startMs)) return [];
    const dur = Math.max(5, Math.min(480, Number(durationMinutes) || 30));
    const parsedEnd = endAt ? Date.parse(endAt) : NaN;
    const endMs = Number.isFinite(parsedEnd) && parsedEnd > startMs ? parsedEnd : startMs + dur * 60000;
    return this.events
      .filter(ev => {
        if (!ev || ev.id === excludeId) return false;
        if (['cancelled', 'no_show'].includes(String(ev.status || '').toLowerCase())) return false;
        const evStart = Date.parse(ev.startAt || '');
        const evEnd = Date.parse(ev.endAt || '') || (evStart + (Number(ev.durationMinutes) || 30) * 60000);
        if (!Number.isFinite(evStart) || !Number.isFinite(evEnd)) return false;
        return startMs < evEnd && endMs > evStart;
      })
      .sort((a, b) => Date.parse(a.startAt || 0) - Date.parse(b.startAt || 0));
  }

  annotateConflicts(list = null) {
    const source = Array.isArray(list) ? list : this.list();
    const active = source
      .map(ev => {
        const startMs = Date.parse(ev.startAt || '');
        const dur = Number(ev.durationMinutes) || 30;
        const rawEnd = Date.parse(ev.endAt || '');
        const endMs = Number.isFinite(rawEnd) && rawEnd > startMs ? rawEnd : startMs + dur * 60000;
        const st = String(ev.status || 'scheduled').toLowerCase();
        const isBlocking = ev.type !== 'reminder' && !['cancelled', 'no_show'].includes(st);
        return { id: ev.id, startMs, endMs, isBlocking };
      })
      .filter(x => x.isBlocking && Number.isFinite(x.startMs) && Number.isFinite(x.endMs));

    const conflictMap = new Map();
    for (let i = 0; i < active.length; i += 1) {
      for (let j = i + 1; j < active.length; j += 1) {
        if (active[i].startMs < active[j].endMs && active[i].endMs > active[j].startMs) {
          if (!conflictMap.has(active[i].id)) conflictMap.set(active[i].id, []);
          if (!conflictMap.has(active[j].id)) conflictMap.set(active[j].id, []);
          conflictMap.get(active[i].id).push(active[j].id);
          conflictMap.get(active[j].id).push(active[i].id);
        }
      }
    }
    return source.map(ev => {
      const conflictIds = conflictMap.get(ev.id) || [];
      return {
        ...ev,
        hasConflict: conflictIds.length > 0,
        conflictIds
      };
    });
  }

  suggestFreeSlots({
    fromDate = null,
    days = 5,
    durationMinutes = 30,
    stepMinutes = 30,
    hoursConfig = null,
    timezone = 'America/Sao_Paulo',
    extraBusy = [],
    maxSuggestions = 6,
    nowMs = null
  } = {}) {
    const currentMs = Number.isFinite(Number(nowMs)) ? Number(nowMs) : this.now();
    const bh = hoursConfig ? normalizarJanelaDeAtendimento({ ...hoursConfig, enabled: true }) : null;
    const tz = bh?.timezone || timezone || 'America/Sao_Paulo';
    const workdayStart = bh?.start || hoursConfig?.start || '09:00';
    const workdayEnd = bh?.end || hoursConfig?.end || '18:00';
    const allowedWeekdays = Array.isArray(bh?.weekdays) && bh.weekdays.length
      ? bh.weekdays
      : [1, 2, 3, 4, 5];

    const startMin = parseHHMMToMinutes(workdayStart, 9 * 60);
    const endMin = parseHHMMToMinutes(workdayEnd, 18 * 60);
    const dur = Math.max(15, Math.min(240, Number(durationMinutes) || 30));
    const step = Math.max(15, Math.min(120, Number(stepMinutes) || 30));

    const busyRanges = [];
    for (const ev of this.events) {
      if (!ev || ['cancelled', 'no_show'].includes(String(ev.status || '').toLowerCase())) continue;
      const s = Date.parse(ev.startAt || '');
      const e = Date.parse(ev.endAt || '') || (s + (Number(ev.durationMinutes) || 30) * 60000);
      if (Number.isFinite(s) && Number.isFinite(e) && e > s) busyRanges.push({ start: s, end: e });
    }
    for (const b of Array.isArray(extraBusy) ? extraBusy : []) {
      const s = Date.parse(b.start || b.startAt || '');
      const e = Date.parse(b.end || b.endAt || '');
      if (Number.isFinite(s) && Number.isFinite(e) && e > s) busyRanges.push({ start: s, end: e });
    }

    let baseDate = new Date(currentMs);
    if (fromDate) {
      const raw = String(fromDate).trim();
      const parsed = /^\d{4}-\d{2}-\d{2}$/.test(raw)
        ? new Date(`${raw}T12:00:00.000Z`)
        : new Date(raw);
      if (!Number.isNaN(parsed.getTime())) baseDate = parsed;
    }

    const totalDays = Math.max(1, Math.min(14, Number(days) || 5));
    const suggestions = [];
    for (let offset = 0; offset < totalDays && suggestions.length < maxSuggestions; offset += 1) {
      const dayObj = new Date(baseDate.getTime() + offset * 86400000);
      const weekday = getWeekdayInZone(dayObj, tz);
      if (!allowedWeekdays.includes(weekday.index)) continue;
      const isoDate = getIsoDateInZone(dayObj, tz);
      const dateLabel = dayObj.toLocaleDateString('pt-BR', { timeZone: tz });
      for (let cursor = startMin; cursor + dur <= endMin && suggestions.length < maxSuggestions; cursor += step) {
        const timeStr = formatMinutesToHHMM(cursor);
        const startIso = toZonedIsoTimestamp(isoDate, timeStr, tz);
        const slotStartMs = Date.parse(startIso);
        const slotEndMs = slotStartMs + dur * 60000;
        if (slotStartMs < currentMs + 10 * 60000) continue;
        const overlaps = busyRanges.some(b => slotStartMs < b.end && slotEndMs > b.start);
        if (!overlaps) {
          suggestions.push({
            isoDate,
            date: dateLabel,
            weekdayName: weekday.name,
            startTime: timeStr,
            endTime: formatMinutesToHHMM(cursor + dur),
            startAt: startIso,
            endAt: new Date(slotEndMs).toISOString(),
            durationMinutes: dur
          });
        }
      }
    }
    return suggestions;
  }

  computeSummary({ nowMs = null, timezone = 'America/Sao_Paulo', items = null } = {}) {
    const currentMs = Number.isFinite(Number(nowMs)) ? Number(nowMs) : this.now();
    const list = this.annotateConflicts(Array.isArray(items) ? items : this.list());
    const todayIso = getIsoDateInZone(new Date(currentMs), timezone);
    const weekEndMs = currentMs + 7 * 86400000;

    let today = 0;
    let week = 0;
    let confirmed = 0;
    let completed = 0;
    let cancelled = 0;
    let conflicts = 0;
    let meetings = 0;
    let reminders = 0;
    let commitments = 0;
    let google = 0;
    let nextEvent = null;
    let nextEventMs = Infinity;

    for (const ev of list) {
      const st = String(ev.status || 'scheduled').toLowerCase();
      const isCancelled = ['cancelled', 'no_show', 'missed'].includes(st);
      const isDone = ['completed', 'sent', 'fulfilled'].includes(st);
      if (isCancelled) cancelled += 1;
      if (isDone) completed += 1;
      if (st === 'confirmed') confirmed += 1;
      if (ev.hasConflict && !isCancelled) conflicts += 1;

      if (ev.type === 'meeting' && !isCancelled && !isDone) meetings += 1;
      else if (ev.type === 'reminder' && st === 'pending') reminders += 1;
      else if (ev.type === 'commitment' && ['pending', 'in_progress', 'overdue'].includes(st)) commitments += 1;
      else if (ev.type === 'google') google += 1;

      const startMs = Date.parse(ev.startAt || '');
      if (!Number.isFinite(startMs) || isCancelled) continue;
      const evDayIso = getIsoDateInZone(new Date(startMs), timezone);
      if (evDayIso === todayIso) today += 1;
      if (startMs >= currentMs - 3600000 && startMs <= weekEndMs && !isDone) week += 1;
      if (!isDone && startMs >= currentMs - 5 * 60000 && startMs < nextEventMs) {
        nextEventMs = startMs;
        nextEvent = {
          id: ev.id,
          type: ev.type || 'meeting',
          title: ev.title,
          startAt: ev.startAt,
          clientName: ev.clientName || '',
          category: ev.category || 'reuniao',
          minutesUntil: Math.max(0, Math.round((startMs - currentMs) / 60000))
        };
      }
    }

    const activeMeetings = list.filter(ev => !['cancelled', 'no_show'].includes(String(ev.status || '').toLowerCase())).length;
    const completionRate = activeMeetings > 0 ? Math.round((completed / activeMeetings) * 100) : 0;

    return {
      total: list.length,
      today,
      week,
      meetings,
      reminders,
      commitments,
      google,
      confirmed,
      completed,
      cancelled,
      conflicts,
      completionRate,
      nextEvent
    };
  }

  toIcs(events = null, { calendarName = 'Lia Sync Agenda', productId = '-//Lia Sync//Agenda Inteligente//PT' } = {}) {
    const list = (Array.isArray(events) ? events : this.list())
      .filter(ev => ev && !['cancelled'].includes(String(ev.status || '').toLowerCase()));
    const dtStamp = formatIcsUtc(this.now());
    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      `PRODID:${productId}`,
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      `X-WR-CALNAME:${escapeIcsText(calendarName)}`
    ];
    for (const ev of list) {
      const startUtc = formatIcsUtc(ev.startAt);
      if (!startUtc) continue;
      const startMs = Date.parse(ev.startAt);
      const endMs = Date.parse(ev.endAt || '') || (startMs + (Number(ev.durationMinutes) || 30) * 60000);
      const endUtc = formatIcsUtc(endMs);
      const descParts = [];
      if (ev.clientName) descParts.push(`Contato: ${ev.clientName}`);
      if (ev.phone) descParts.push(`Telefone: ${ev.phone}`);
      if (ev.assignee) descParts.push(`Responsável: ${ev.assignee}`);
      if (ev.notes) descParts.push(ev.notes);
      lines.push('BEGIN:VEVENT');
      lines.push(`UID:${escapeIcsText(ev.id || crypto.randomUUID())}@liasync.local`);
      lines.push(`DTSTAMP:${dtStamp}`);
      lines.push(`DTSTART:${startUtc}`);
      lines.push(`DTEND:${endUtc}`);
      lines.push(`SUMMARY:${escapeIcsText(ev.title || 'Compromisso')}`);
      if (descParts.length) lines.push(`DESCRIPTION:${escapeIcsText(descParts.join('\n'))}`);
      if (ev.location) lines.push(`LOCATION:${escapeIcsText(ev.location)}`);
      lines.push(`STATUS:${ev.status === 'confirmed' ? 'CONFIRMED' : 'TENTATIVE'}`);
      const rem = sanitizeReminderMinutes(ev.reminderMinutes);
      if (rem > 0) {
        lines.push('BEGIN:VALARM');
        lines.push('ACTION:DISPLAY');
        lines.push(`DESCRIPTION:${escapeIcsText(`Lembrete: ${ev.title || 'Compromisso'}`)}`);
        lines.push(`TRIGGER:-PT${rem}M`);
        lines.push('END:VALARM');
      }
      lines.push('END:VEVENT');
    }
    lines.push('END:VCALENDAR');
    return `${lines.join('\r\n')}\r\n`;
  }

  async checkUpcomingAlerts({ notificationHub = null, nowMs = null, timezone = 'America/Sao_Paulo' } = {}) {
    const currentMs = Number.isFinite(Number(nowMs)) ? Number(nowMs) : this.now();
    const fired = [];
    let mutated = false;

    for (const ev of this.events) {
      if (!ev || ev.notifiedAt) continue;
      const st = String(ev.status || 'scheduled').toLowerCase();
      if (!['scheduled', 'confirmed'].includes(st)) continue;
      const rem = sanitizeReminderMinutes(ev.reminderMinutes);
      if (rem <= 0) continue;
      const startMs = Date.parse(ev.startAt || '');
      if (!Number.isFinite(startMs)) continue;
      const diffMs = startMs - currentMs;
      if (diffMs > 0 && diffMs <= rem * 60000) {
        const minsLeft = Math.max(1, Math.ceil(diffMs / 60000));
        const timeStr = new Intl.DateTimeFormat('pt-BR', {
          timeZone: timezone,
          hour: '2-digit',
          minute: '2-digit'
        }).format(new Date(startMs));
        const bodyParts = [`Às ${timeStr} (em ${minsLeft} min)`];
        if (ev.clientName) bodyParts.push(ev.clientName);
        if (ev.location) bodyParts.push(ev.location);
        notificationHub?.emit?.({
          type: 'system_alert',
          severity: minsLeft <= 5 ? 'urgent' : 'warning',
          title: `Compromisso próximo: ${ev.title}`,
          body: bodyParts.join(' · '),
          view: 'agenda',
          dedupeKey: `agenda-upcoming:${ev.id}`,
          dedupeWindowMs: 3600000,
          requireInteraction: minsLeft <= 10
        });
        ev.notifiedAt = new Date(currentMs).toISOString();
        ev.updatedAt = ev.notifiedAt;
        mutated = true;
        fired.push({ id: ev.id, title: ev.title, minutesLeft: minsLeft });
      }
    }

    if (mutated) {
      await this.save();
    }
    return fired;
  }
}

