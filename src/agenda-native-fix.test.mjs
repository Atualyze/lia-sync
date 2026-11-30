import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { rm } from 'node:fs/promises';

import { AgendaStore } from './agenda.mjs';
import {
  toolGerenciarAgendaGoogle,
  normalizeAgendaAction,
  normalizeAgendaToolArgs
} from './tools/gerenciar_agenda_google.mjs';
import {
  getEnabledTools,
  validateToolCallArguments,
  executeToolCall
} from './tools/index.mjs';
import { buildCopilotToolPlan } from './flow/copilot-tool-plan.mjs';
import {
  prepareOwnerReminderCalendarCall,
  syncLeadFollowUpFromAgendaEvent
} from './flow/owner-reminder-calendar.mjs';
import { hasExplicitToolIntent } from './flow/copilot-continuity.mjs';
import { OWNER_SELF_KEY } from './core/identity.mjs';

test('Agenda Fix: action synonyms and ISO start/end normalize cleanly while unknown actions still fail closed', () => {
  assert.equal(normalizeAgendaAction('criar'), 'criar_evento');
  assert.equal(normalizeAgendaAction('agendar_followup'), 'criar_evento');
  assert.equal(normalizeAgendaAction('agendar'), 'criar_evento');
  assert.equal(normalizeAgendaAction('listar'), 'listar_eventos');
  assert.equal(normalizeAgendaAction('consultar'), 'consultar_livres');
  assert.equal(normalizeAgendaAction('sugerir'), 'sugerir_horarios');
  assert.equal(normalizeAgendaAction('cancelar'), 'cancelar_evento');
  assert.equal(normalizeAgendaAction('acao_inventada'), 'acao_inventada');

  const normalized = normalizeAgendaToolArgs({
    acao: 'agendar_followup',
    title: 'Follow-up com Ana',
    start: '2026-12-10T14:30:00-03:00',
    end: '2026-12-10T15:15:00-03:00',
    phone: '5511999990001'
  });
  assert.equal(normalized.action, 'criar_evento');
  assert.equal(normalized.summary, 'Follow-up com Ana');
  assert.equal(normalized.date, '2026-12-10');
  assert.equal(normalized.startTime, '14:30');
  assert.equal(normalized.durationMinutes, 45);
  assert.equal(normalized.attendeePhone, '5511999990001');

  assert.equal(validateToolCallArguments('gerenciar_agenda_google', {
    action: 'agendar_followup',
    date: '2026-12-10',
    startTime: '14:30',
    summary: 'Follow-up proposta'
  }), null);

  const plan = buildCopilotToolPlan([
    { name: 'gerenciar_agenda_google', args: { action: 'criar', start: '2026-12-10T10:00:00-03:00', summary: 'Follow-up Ana' } }
  ], { botConfig: {}, actor: 'owner' });
  assert.equal(plan.canExecute, true);
  assert.equal(plan.steps[0].args.action, 'criar_evento');
  assert.equal(plan.steps[0].args.date, '2026-12-10');
  assert.equal(plan.steps[0].args.startTime, '10:00');

  const invalidPlan = buildCopilotToolPlan([
    { name: 'gerenciar_agenda_google', args: { action: 'acao_invalida_xyz' } }
  ], { botConfig: {}, actor: 'owner' });
  assert.equal(invalidPlan.canExecute, false);
  assert.equal(invalidPlan.rejected[0].reason, 'invalid_arguments');
});

test('Agenda Fix: prepareOwnerReminderCalendarCall captures action aliases and preserves attendeePhone', () => {
  const now = Date.parse('2026-11-30T12:00:00-03:00');
  const prepared = prepareOwnerReminderCalendarCall({
    message: 'Agende um follow-up com a Ana amanhã às 10:00 sobre a proposta comercial',
    toolCalls: [
      {
        name: 'gerenciar_agenda_google',
        args: {
          action: 'agendar_followup',
          date: '2026-12-01',
          startTime: '10:00',
          summary: 'Follow-up com a Ana sobre a proposta comercial',
          attendeePhone: '5511999990001'
        }
      }
    ],
    now,
    timezone: 'America/Sao_Paulo'
  });

  assert.equal(prepared.state, 'ready');
  assert.equal(prepared.toolCalls[0].name, 'gerenciar_agenda_google');
  assert.equal(prepared.toolCalls[0].args.action, 'criar_evento');
  assert.equal(prepared.toolCalls[0].args.date, '2026-12-01');
  assert.equal(prepared.toolCalls[0].args.startTime, '10:00');
  assert.equal(prepared.toolCalls[0].args.attendeePhone, '5511999990001');
  assert.equal(hasExplicitToolIntent('Agende um follow-up com a Ana amanhã às 10h', 'gerenciar_agenda_google'), true);
});

test('Agenda Fix: Agenda Nativa supports criar_evento, listar_eventos and cancelar_evento even when Google Calendar is disabled or unconfigured', async () => {
  const tmpFile = path.join(os.tmpdir(), `agenda-native-fix-${Date.now()}.json`);
  const agendaStore = new AgendaStore(tmpFile);
  await agendaStore.load();

  const botConfig = { integrations: { googleCalendar: { enabled: false } } };
  const ownerTools = getEnabledTools(botConfig, { actor: 'owner' }).map(t => t.name);
  assert.equal(ownerTools.includes('gerenciar_agenda_google'), true);

  try {
    // 1. Create using synonym action via executeToolCall
    const created = await executeToolCall('gerenciar_agenda_google', {
      action: 'agendar_followup',
      date: '2027-06-15',
      startTime: '10:30',
      summary: 'Follow-up Ana Silva',
      attendeePhone: '5511988887777'
    }, { actor: 'owner', botConfig, agendaStore });

    assert.equal(created.success, true);
    assert.equal(created.provider, 'agenda_nativa');
    assert.ok(created.event.id);
    assert.ok(created.event.startAt);

    // 2. List upcoming events without passing a date
    const listed = await toolGerenciarAgendaGoogle.execute({ action: 'listar' }, { actor: 'owner', botConfig, agendaStore });
    assert.equal(listed.success, true);
    assert.equal(listed.provider, 'agenda_nativa');
    assert.equal(listed.events.length, 1);
    assert.equal(listed.events[0].id, created.event.id);

    // 3. Cancel event on Agenda Nativa by query
    const cancelled = await toolGerenciarAgendaGoogle.execute({ action: 'cancelar', query: 'Ana Silva' }, { actor: 'owner', botConfig, agendaStore });
    assert.equal(cancelled.success, true);
    assert.equal(cancelled.provider, 'agenda_nativa');
    assert.equal(cancelled.event.status, 'cancelled');

    const afterCancel = await toolGerenciarAgendaGoogle.execute({ action: 'listar' }, { actor: 'owner', botConfig, agendaStore });
    assert.equal(afterCancel.events.length, 0);

    // 4. Client actor still forbidden from listar_eventos / cancelar_evento
    const clientForbidden = await executeToolCall('gerenciar_agenda_google', { action: 'cancelar', eventId: created.event.id }, { actor: 'client', botConfig, agendaStore });
    assert.equal(clientForbidden.success, false);
    assert.equal(clientForbidden.error, 'forbidden_for_client');
  } finally {
    await rm(tmpFile, { force: true }).catch(() => {});
  }
});

test('Agenda Fix: syncLeadFollowUpFromAgendaEvent updates real lead nextFollowUpAt & timeline and never mutates sim: sessions', () => {
  let dirtyCount = 0;
  const realLead = { phone: '5511999990001', clientName: 'Ana Clara', activities: [], nextFollowUpAt: null };
  const simLead = { phone: 'sim:5511999990001', clientName: 'Ana Clara', origin: 'simulation', activities: [], nextFollowUpAt: null };
  const ownerSession = { phone: OWNER_SELF_KEY, isInternal: true, activities: [], nextFollowUpAt: null };

  const fakeStore = {
    sessions: {
      '5511999990001': realLead,
      'sim:5511999990001': simLead,
      [OWNER_SELF_KEY]: ownerSession
    },
    markDirty: () => { dirtyCount += 1; }
  };

  const syncRes = syncLeadFollowUpFromAgendaEvent({
    store: fakeStore,
    args: { action: 'criar_evento', summary: 'Follow-up Ana Clara', date: '2027-06-15', startTime: '10:30' },
    result: {
      success: true,
      provider: 'agenda_nativa',
      event: { id: 'ag_1', title: 'Follow-up Ana Clara', date: '15/06/2027', time: '10:30', startAt: '2027-06-15T13:30:00.000Z' }
    },
    cleanCommand: 'Agende um follow-up com a Ana Clara dia 15/06/2027 às 10:30'
  });

  assert.equal(syncRes.synced, true);
  assert.equal(syncRes.displayName, 'Ana Clara');
  assert.equal(realLead.nextFollowUpAt, '2027-06-15T13:30:00.000Z');
  assert.equal(realLead.activities.length, 1);
  assert.equal(dirtyCount, 1);
  assert.equal(simLead.nextFollowUpAt, null, 'sim: session must never be mutated');
  assert.equal(ownerSession.nextFollowUpAt, null, 'owner session must never be mutated');
});
