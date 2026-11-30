import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { AgendaStore } from './agenda.mjs';
import { handleAgendaRoutes } from './http/agenda-routes.mjs';
import { requiredRole } from './http/router.mjs';
import { toolGerenciarAgendaGoogle } from './tools/gerenciar_agenda_google.mjs';

function makeTempAgenda(nowFn = () => Date.now()) {
  const dir = path.join(os.tmpdir(), `lia-agenda-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  return {
    dir,
    store: new AgendaStore(path.join(dir, 'agenda.json'), { now: nowFn })
  };
}

function makeMockReq(method, url, bodyObj = null) {
  const raw = bodyObj === null ? '' : JSON.stringify(bodyObj);
  const stream = Readable.from(raw ? [Buffer.from(raw, 'utf8')] : []);
  stream.method = method;
  stream.url = url;
  stream.headers = { 'content-type': 'application/json' };
  return stream;
}

function makeMockRes() {
  let statusCode = 200;
  let headers = {};
  let rawBody = '';
  return {
    writeHead(code, hdrs = {}) {
      statusCode = code;
      headers = { ...headers, ...hdrs };
    },
    setHeader(k, v) {
      headers[k.toLowerCase()] = v;
    },
    end(chunk = '') {
      rawBody += String(chunk || '');
    },
    get statusCode() { return statusCode; },
    get headers() { return headers; },
    get body() { return rawBody; },
    json() { return JSON.parse(rawBody || '{}'); }
  };
}

test('AgendaStore: conflitos, recorrência, sugestões de slots, summary, .ics e alertas pré-reunião', async () => {
  // Segunda-feira 2027-05-10 08:50 BRT (11:50Z)
  const baseNow = Date.parse('2027-05-10T11:50:00.000Z');
  const { dir, store } = makeTempAgenda(() => baseNow);
  try {
    // 1. Criar evento às 09:00 BRT (12:00Z), duração 60 min, lembrete 15 min
    const ev1 = await store.add({
      title: 'Demo Plataforma',
      startAt: '2027-05-10T12:00:00.000Z',
      durationMinutes: 60,
      category: 'demonstracao',
      location: 'https://meet.google.com/abc-defg-hij',
      assignee: 'Gabriel',
      clientName: 'Ana Souza',
      phone: '5585999991111',
      reminderMinutes: 15
    });
    assert.equal(ev1.category, 'demonstracao');
    assert.equal(ev1.location, 'https://meet.google.com/abc-defg-hij');
    assert.equal(ev1.reminderMinutes, 15);

    // 2. Detecção de conflito: 09:30 BRT (12:30Z) sobrepõe 09:00-10:00 BRT
    const conflicts = store.findConflicts({ startAt: '2027-05-10T12:30:00.000Z', durationMinutes: 30 });
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].id, ev1.id);

    // Sem conflito se excluir o próprio ID (remarcação do mesmo evento)
    const selfConflicts = store.findConflicts({ startAt: '2027-05-10T12:30:00.000Z', durationMinutes: 30, excludeId: ev1.id });
    assert.equal(selfConflicts.length, 0);

    // 3. Sugestão de horários livres respeita expediente e pula o intervalo 09:00-10:00 ocupado
    const slots = store.suggestFreeSlots({
      fromDate: '2027-05-10',
      days: 2,
      durationMinutes: 30,
      hoursConfig: { enabled: true, start: '09:00', end: '18:00', weekdays: [1, 2, 3, 4, 5], timezone: 'America/Sao_Paulo' },
      timezone: 'America/Sao_Paulo',
      maxSuggestions: 4,
      nowMs: baseNow
    });
    assert.equal(slots.length, 4);
    assert.equal(slots[0].isoDate, '2027-05-10');
    assert.equal(slots[0].startTime, '10:00');
    assert.equal(slots[1].startTime, '10:30');

    // 4. Série recorrente semanal (3 ocorrências)
    const series = await store.addSeries({
      title: 'Follow-up Semanal',
      startAt: '2027-05-11T17:00:00.000Z',
      durationMinutes: 30,
      category: 'followup',
      recurrence: 'weekly',
      recurrenceCount: 3
    });
    assert.equal(series.length, 3);
    assert.ok(series[0].seriesId);
    assert.equal(series[0].seriesId, series[2].seriesId);
    assert.equal(Date.parse(series[1].startAt) - Date.parse(series[0].startAt), 7 * 86400000);

    // 5. Summary calcula hoje, semana, próximo evento com countdown
    const summary = store.computeSummary({ nowMs: baseNow, timezone: 'America/Sao_Paulo' });
    assert.equal(summary.today, 1);
    assert.ok(summary.week >= 2);
    assert.equal(summary.conflicts, 0);
    assert.equal(summary.nextEvent?.id, ev1.id);
    assert.equal(summary.nextEvent?.minutesUntil, 10);

    // 6. Exportação .ics padrão RFC 5545
    const ics = store.toIcs();
    assert.ok(ics.includes('BEGIN:VCALENDAR'));
    assert.ok(ics.includes('SUMMARY:Demo Plataforma'));
    assert.ok(ics.includes('BEGIN:VALARM'));
    assert.ok(ics.includes('TRIGGER:-PT15M'));
    assert.ok(ics.includes('END:VCALENDAR'));

    // 7. Varredura de alertas pré-reunião dispara uma única vez (deduplicado)
    const emitted = [];
    const fakeHub = { emit(payload) { emitted.push(payload); } };
    const fired1 = await store.checkUpcomingAlerts({ notificationHub: fakeHub, nowMs: baseNow, timezone: 'America/Sao_Paulo' });
    assert.equal(fired1.length, 1);
    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].view, 'agenda');
    assert.match(emitted[0].title, /Demo Plataforma/);

    const fired2 = await store.checkUpcomingAlerts({ notificationHub: fakeHub, nowMs: baseNow + 60000, timezone: 'America/Sao_Paulo' });
    assert.equal(fired2.length, 0);
    assert.equal(emitted.length, 1);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('Agenda HTTP API: googleConnected correto, conflito 409 + override, CRM sync, ICS export e lembrete WhatsApp fail-closed', async () => {
  const baseNow = Date.parse('2027-06-15T12:00:00.000Z'); // Terça 09:00 BRT
  const { dir, store: agendaStore } = makeTempAgenda(() => baseNow);
  const realLead = { phone: '5585999992222', clientName: 'Carlos Lima', funnelStage: 'novo', origin: 'real', activities: [] };
  const simLead = { phone: 'sim:5585999993333', clientName: 'Sim Teste', funnelStage: 'novo', origin: 'simulation', activities: [] };
  let dirtyCount = 0;
  const sessionStore = {
    get(p) {
      if (p === '5585999992222') return realLead;
      if (p === 'sim:5585999993333') return simLead;
      return null;
    },
    markDirty() { dirtyCount += 1; }
  };
  const adminConfig = {
    getActiveConfig() {
      return {
        identity: { businessName: 'Atualyze' },
        integrations: { googleCalendar: { enabled: false, timezone: 'America/Sao_Paulo' } },
        business: { hoursConfig: { enabled: true, start: '09:00', end: '18:00', weekdays: [1, 2, 3, 4, 5], timezone: 'America/Sao_Paulo' } }
      };
    }
  };
  const notifications = [];
  const fakeHub = { emit(p) { notifications.push(p); } };
  const sentMessages = [];
  let suppressedPhones = new Set();
  let throwSuppression = false;
  const operationsStore = {
    async isSuppressed(phone) {
      if (throwSuppression) throw new Error('db_down');
      return suppressedPhones.has(phone);
    }
  };
  const deliverReactivationReply = async (target, text) => {
    sentMessages.push({ target, text });
  };

  const callRoute = async (method, rawUrl, body = null) => {
    const req = makeMockReq(method, rawUrl, body);
    const res = makeMockRes();
    const u = new URL(rawUrl, 'http://localhost');
    await handleAgendaRoutes({
      req, res, u,
      store: sessionStore,
      adminConfig,
      agendaStore,
      notificationHub: fakeHub,
      operationsStore,
      deliverReactivationReply
    });
    return res;
  };

  try {
    // RBAC confirma operator para /api/dashboard/agenda/*
    assert.equal(requiredRole('/api/dashboard/agenda', 'GET'), 'operator');
    assert.equal(requiredRole('/api/dashboard/agenda/export.ics', 'GET'), 'operator');
    assert.equal(requiredRole('/api/dashboard/agenda/ag_1/remind', 'POST'), 'operator');

    // 1. POST cria reunião e sincroniza lead real no CRM
    const createRes = await callRoute('POST', '/api/dashboard/agenda', {
      title: 'Reunião Comercial',
      startAt: '2027-06-15T14:00:00.000Z',
      durationMinutes: 45,
      category: 'reuniao',
      location: 'Google Meet',
      phone: '5585999992222'
    });
    assert.equal(createRes.statusCode, 201);
    const created = createRes.json().item;
    assert.equal(realLead.nextFollowUpAt, '2027-06-15T14:00:00.000Z');
    assert.equal(realLead.funnelStage, 'agendado');
    assert.ok(dirtyCount >= 1);
    assert.equal(notifications.length, 1);

    // 2. POST em horário sobreposto retorna 409 com sugestões de slots livres
    const conflictRes = await callRoute('POST', '/api/dashboard/agenda', {
      title: 'Outro Compromisso',
      startAt: '2027-06-15T14:15:00.000Z',
      durationMinutes: 30
    });
    assert.equal(conflictRes.statusCode, 409);
    const conflictPayload = conflictRes.json();
    assert.equal(conflictPayload.error, 'schedule_conflict');
    assert.equal(conflictPayload.conflicts.length, 1);
    assert.ok(Array.isArray(conflictPayload.suggestedSlots));

    // 3. POST com allowConflict: true permite salvar sobreposição conscientemente
    const overrideRes = await callRoute('POST', '/api/dashboard/agenda', {
      title: 'Compromisso Encaixado',
      startAt: '2027-06-15T14:15:00.000Z',
      durationMinutes: 30,
      allowConflict: true
    });
    assert.equal(overrideRes.statusCode, 201);

    // 4. GET /api/dashboard/agenda retorna googleConnected=false quando só Agenda Nativa e marca conflitos
    const listRes = await callRoute('GET', '/api/dashboard/agenda');
    assert.equal(listRes.statusCode, 200);
    const listData = listRes.json();
    assert.equal(listData.googleConnected, false);
    assert.equal(listData.provider, 'agenda_nativa');
    assert.equal(listData.items.length, 2);
    assert.equal(listData.items[0].hasConflict, true);
    assert.equal(listData.summary.conflicts, 2);

    // 5. GET /export.ics retorna calendário RFC 5545
    const icsRes = await callRoute('GET', '/api/dashboard/agenda/export.ics');
    assert.equal(icsRes.statusCode, 200);
    assert.match(icsRes.headers['content-type'], /text\/calendar/);
    assert.ok(icsRes.body.includes('SUMMARY:Reunião Comercial'));

    // 6. GET /slots retorna horários livres
    const slotsRes = await callRoute('GET', '/api/dashboard/agenda/slots?date=2027-06-15&duration=30');
    assert.equal(slotsRes.statusCode, 200);
    assert.ok(slotsRes.json().slots.length > 0);

    // 7. POST /:id/remind envia lembrete sanitizado por filterReply
    const remindOk = await callRoute('POST', `/api/dashboard/agenda/${created.id}/remind`, {});
    assert.equal(remindOk.statusCode, 200);
    assert.equal(sentMessages.length, 1);
    assert.equal(sentMessages[0].target, '5585999992222');
    assert.match(sentMessages[0].text, /Carlos/);
    assert.match(sentMessages[0].text, /Reunião Comercial/);

    // 8. POST /:id/remind bloqueia contato suprimido (403)
    suppressedPhones.add('5585999992222');
    const remindSuppressed = await callRoute('POST', `/api/dashboard/agenda/${created.id}/remind`, {});
    assert.equal(remindSuppressed.statusCode, 403);
    suppressedPhones.clear();

    // 9. POST /:id/remind falha fechado se checagem de supressão cair (503)
    throwSuppression = true;
    const remindFailClosed = await callRoute('POST', `/api/dashboard/agenda/${created.id}/remind`, {});
    assert.equal(remindFailClosed.statusCode, 503);
    throwSuppression = false;

    // 10. POST /:id/remind rejeita sessões sim: e mensagens com preço inventado
    const remindPriceBlocked = await callRoute('POST', `/api/dashboard/agenda/${created.id}/remind`, {
      message: 'Confirmando nossa reunião com taxa de R$ 250,00.'
    });
    assert.equal(remindPriceBlocked.statusCode, 422);
    assert.equal(remindPriceBlocked.json().error, 'message_blocked_by_safety');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('Tool gerenciar_agenda_google: bloqueia conflito na Agenda Nativa e sugere horários livres', async () => {
  const { dir, store } = makeTempAgenda();
  const botConfig = {
    integrations: { googleCalendar: { enabled: false, timezone: 'America/Sao_Paulo' } },
    business: { hoursConfig: { enabled: true, start: '09:00', end: '18:00', weekdays: [1, 2, 3, 4, 5], timezone: 'America/Sao_Paulo' } }
  };
  try {
    const first = await toolGerenciarAgendaGoogle.execute(
      { action: 'criar_evento', date: '2027-07-12', startTime: '14:00', durationMinutes: 60, summary: 'Reunião A' },
      { actor: 'owner', botConfig, agendaStore: store }
    );
    assert.equal(first.success, true);
    assert.equal(first.provider, 'agenda_nativa');

    const conflict = await toolGerenciarAgendaGoogle.execute(
      { action: 'criar_evento', date: '2027-07-12', startTime: '14:30', durationMinutes: 30, summary: 'Reunião B' },
      { actor: 'owner', botConfig, agendaStore: store }
    );
    assert.equal(conflict.success, false);
    assert.equal(conflict.error, 'schedule_conflict');
    assert.equal(conflict.conflicts.length, 1);
    assert.ok(Array.isArray(conflict.suggestedSlots) && conflict.suggestedSlots.length > 0);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
