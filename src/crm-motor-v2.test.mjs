import test from 'node:test';
import assert from 'node:assert/strict';

import {
  STAGE_PROBABILITIES,
  LOSS_REASONS,
  normalizeLossReason,
  formatLossReasonLabel,
  recordStageTransition,
  computeLeadScore,
  buildDailyActionQueue,
  computePipelineAnalytics
} from './crm/crm-engine.mjs';
import { applyStageAutomations } from './crm/stage-automations.mjs';
import { runFollowUpCadence } from './flow/followup-cadence.mjs';
import {
  extractClientMemoryFacts,
  formatClientMemoryForPrompt,
  detectEscalationSignal,
  buildHandoffBrief
} from './flow/client-intelligence.mjs';
import { decidirModeloPorContexto } from './model-router.mjs';

test('CRM Engine: computeLeadScore classifies hot, warm, cold, won and lost leads deterministically', () => {
  const nowMs = Date.parse('2026-11-29T15:00:00Z');

  const hotLead = computeLeadScore({
    funnelStage: 'negociacao',
    dealValue: 2500,
    lastUserAt: '2026-11-29T14:30:00Z',
    tags: ['vip'],
    history: [
      { role: 'user', content: 'Quero saber o preço e o link Pix para fechar hoje' },
      { role: 'assistant', content: 'Claro!' }
    ]
  }, { nowMs });
  assert.equal(hotLead.temperature, 'quente');
  assert.ok(hotLead.score >= 65, `expected score >= 65, got ${hotLead.score}`);
  assert.ok(hotLead.signals.includes('Em negociação'));
  assert.ok(hotLead.signals.includes('Pediu preço/Pix'));

  const coldLead = computeLeadScore({
    funnelStage: 'novo',
    dealValue: 0,
    lastUserAt: '2026-11-20T10:00:00Z',
    history: [{ role: 'user', content: 'oi' }]
  }, { nowMs });
  assert.equal(coldLead.temperature, 'frio');
  assert.ok(coldLead.score < 35);

  const wonLead = computeLeadScore({ funnelStage: 'fechado', dealValue: 1200 }, { nowMs });
  assert.equal(wonLead.score, 100);
  assert.equal(wonLead.label, 'Ganho');

  const lostLead = computeLeadScore({ funnelStage: 'perdido', lossReason: 'preco' }, { nowMs });
  assert.equal(lostLead.score, 0);
  assert.equal(lostLead.label, 'Perdido');
  assert.ok(lostLead.signals[0].includes('Preço / Orçamento'));
});

test('CRM Engine: computePipelineAnalytics & buildDailyActionQueue compute weighted forecast, win rate and exclude sim sessions', () => {
  const nowMs = Date.parse('2026-11-29T15:00:00Z');
  const sessions = [
    {
      phone: '5511999990001',
      displayName: 'Ana',
      funnelStage: 'negociacao',
      dealValue: 1000,
      lastUserAt: '2026-11-27T10:00:00Z', // SLA overdue (>24h)
      nextFollowUpAt: '2026-11-29T12:00:00Z' // overdue follow-up
    },
    {
      phone: '5511999990002',
      displayName: 'Bruno',
      funnelStage: 'agendado',
      dealValue: 2000,
      lastUserAt: '2026-11-29T14:00:00Z',
      human: true,
      handoffReason: 'Solicitou proposta customizada'
    },
    {
      phone: '5511999990003',
      displayName: 'Carla',
      funnelStage: 'fechado',
      dealValue: 3000
    },
    {
      phone: '5511999990004',
      displayName: 'Diego',
      funnelStage: 'perdido',
      dealValue: 1500,
      lossReason: 'preco'
    },
    {
      phone: 'sim:5511999999999',
      origin: 'simulation',
      funnelStage: 'negociacao',
      dealValue: 99999
    },
    {
      phone: '5511999990005',
      notALead: true,
      funnelStage: 'negociacao',
      dealValue: 88888
    }
  ];

  const analytics = computePipelineAnalytics(sessions, { slaHours: 24, nowMs });
  assert.equal(analytics.totalLeads, 4);
  assert.equal(analytics.openLeads, 2);
  assert.equal(analytics.wonCount, 1);
  assert.equal(analytics.lostCount, 1);
  assert.equal(analytics.winRatePercent, 50);
  assert.equal(analytics.activePipelineValue, 3000);
  // Weighted: 1000 * 0.7 (negociacao) + 2000 * 0.5 (agendado) = 1700
  assert.equal(analytics.weightedForecastValue, 1000 * STAGE_PROBABILITIES.negociacao + 2000 * STAGE_PROBABILITIES.agendado);
  assert.equal(analytics.wonValue, 3000);
  assert.equal(analytics.lostValue, 1500);
  assert.equal(analytics.slaOverdueCount, 1);
  assert.equal(analytics.topLossReasons[0].id, 'preco');
  assert.equal(analytics.topLossReasons[0].count, 1);

  const queue = buildDailyActionQueue(sessions, { slaHours: 24, nowMs });
  assert.equal(queue.length, 2);
  assert.equal(queue[0].actionType, 'handoff');
  assert.equal(queue[0].phone, '5511999990002');
  assert.equal(queue[1].actionType, 'followup_overdue');
  assert.equal(queue[1].phone, '5511999990001');
});

test('CRM Engine: recordStageTransition and loss reason normalization work cleanly', () => {
  const session = {
    funnelStage: 'em_atendimento',
    stageEnteredAt: '2026-11-29T10:00:00Z'
  };
  const entry = recordStageTransition(session, {
    fromStage: 'em_atendimento',
    toStage: 'perdido',
    actor: 'Operador',
    lossReason: 'CONCORRENTE',
    at: '2026-11-29T12:30:00Z'
  });

  assert.equal(entry.from, 'em_atendimento');
  assert.equal(entry.to, 'perdido');
  assert.equal(entry.durationMinutes, 150);
  assert.equal(entry.lossReason, 'concorrente');
  assert.equal(session.stageEnteredAt, '2026-11-29T12:30:00Z');
  assert.equal(normalizeLossReason('preco'), 'preco');
  assert.equal(formatLossReasonLabel('concorrente'), 'Fechou com concorrente');
  assert.ok(LOSS_REASONS.length >= 6);
});

test('CRM Stage Automations: emits native desktop notifications for milestones and configured rules', () => {
  const emitted = [];
  const fakeHub = { emit: (evt) => emitted.push(evt) };
  const session = {
    phone: '5511999991111',
    clientName: 'Marcos',
    dealValue: 4200,
    tags: []
  };

  const res = applyStageAutomations({
    session,
    newStage: 'fechado',
    botConfig: { crm: { stageAutomations: [] } },
    notificationHub: fakeHub
  });

  assert.equal(res.desktopNotified, true);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].severity, 'success');
  assert.equal(emitted[0].view, 'funnel');
  assert.ok(emitted[0].title.includes('Negócio fechado'));
});

test('Follow-up Cadence: enforces business hours, fail-closed suppression, lost-stage skip and variable interpolation', async () => {
  const sentMessages = [];
  const now = Date.parse('2026-11-29T23:30:00-03:00'); // Sunday night — outside typical M-F 08:00-18:00
  const baseSession = {
    phone: '5511988881111',
    clientName: 'Fernanda',
    funnelStage: 'negociacao',
    clientMemory: { company: 'Atualyze', lastNeed: 'plano anual' },
    updatedAt: new Date(now - 120 * 60_000).toISOString(),
    history: [
      { role: 'user', content: 'Vou avaliar o plano anual' },
      { role: 'assistant', content: 'Fico à disposição!' }
    ]
  };

  // 1. Blocked outside business hours
  const blockedRes = await runFollowUpCadence({
    sessions: { '5511988881111': structuredClone(baseSession) },
    cadence: [{ delayMinutes: 60, message: 'Oi {{nome}}, sobre {{assunto}}!' }],
    now,
    hoursConfig: {
      enabled: true,
      timezone: 'America/Sao_Paulo',
      start: '08:00',
      end: '18:00',
      weekdays: [1, 2, 3, 4, 5]
    },
    sendText: async (target, text) => sentMessages.push({ target, text })
  });
  assert.equal(blockedRes.blockedByHours, true);
  assert.equal(blockedRes.sent, 0);
  assert.equal(sentMessages.length, 0);

  // 2. Fail-closed suppression when isSuppressed returns true or throws
  const suppRes = await runFollowUpCadence({
    sessions: {
      '5511988881111': structuredClone(baseSession),
      '5511988882222': { ...structuredClone(baseSession), phone: '5511988882222' },
      '5511988883333': { ...structuredClone(baseSession), phone: '5511988883333', funnelStage: 'perdido' }
    },
    cadence: [{ delayMinutes: 60, message: 'Oi {{nome}}, retomando sobre {{assunto}} na {{empresa}}.' }],
    now,
    isSuppressed: async (phone) => {
      if (phone === '5511988881111') return true;
      if (phone === '5511988882222') throw new Error('storage error');
      return false;
    },
    sendText: async (target, text) => sentMessages.push({ target, text })
  });
  assert.equal(suppRes.sent, 0);
  assert.equal(suppRes.skipped, 3);

  // 3. Normal delivery with template interpolation & contextual generator
  const okSession = structuredClone(baseSession);
  const okRes = await runFollowUpCadence({
    sessions: { '5511988881111': okSession },
    cadence: [{ delayMinutes: 60, message: 'Oi {{nome}}, retomando sobre {{assunto}} ({{empresa}}).' }],
    now,
    isSuppressed: async () => false,
    generateContextualMessage: async (_session, _step, fallback) => `${fallback} Posso ajudar em algo?`,
    sendText: async (target, text) => sentMessages.push({ target, text })
  });
  assert.equal(okRes.sent, 1);
  assert.equal(sentMessages.length, 1);
  assert.ok(sentMessages[0].text.includes('Fernanda'));
  assert.ok(sentMessages[0].text.includes('plano anual'));
  assert.ok(sentMessages[0].text.includes('Atualyze'));
});

test('Motor Inteligente v2: Eco Mode downgrades lightweight turns under budget pressure without degrading tools or owner turns', () => {
  // Lightweight greeting under warning budget pressure -> Eco Mode downgrade
  const ecoTurn = decidirModeloPorContexto({
    userText: 'Oi, tudo bem?',
    configuredModel: 'gemini-2.5-flash',
    autoRoutingEnabled: true,
    budgetPressure: { status: 'warning', usagePercent: 85, ecoModel: 'gemini-2.5-flash-lite' }
  });
  assert.equal(ecoTurn.tier, 'eco');
  assert.equal(ecoTurn.ecoDowngraded, true);
  assert.equal(ecoTurn.model, 'gemini-2.5-flash-lite');
  assert.equal(ecoTurn.thinkingBudget, 0);

  // Tool/Pix turn under critical budget pressure -> keeps full Flash model, trims thinking budget
  const toolTurn = decidirModeloPorContexto({
    userText: 'Quero agendar uma reunião e gerar o pagamento via Pix',
    configuredModel: 'gemini-2.5-flash',
    autoRoutingEnabled: true,
    isSuperAgent: true,
    budgetPressure: { status: 'critical', usagePercent: 97, ecoModel: 'gemini-2.5-flash-lite' }
  });
  assert.equal(toolTurn.ecoDowngraded, false);
  assert.equal(toolTurn.model, 'gemini-2.5-flash');
  assert.equal(toolTurn.thinkingBudget, 0);

  // Owner Copilot turn under critical pressure -> never downgraded to eco
  const ownerTurn = decidirModeloPorContexto({
    userText: 'Oi, me dá um resumo rápido',
    configuredModel: 'gemini-2.5-flash',
    autoRoutingEnabled: true,
    isOwner: true,
    budgetPressure: { status: 'critical', usagePercent: 98, ecoModel: 'gemini-2.5-flash-lite' }
  });
  assert.equal(ownerTurn.ecoDowngraded, false);
  assert.equal(ownerTurn.model, 'gemini-2.5-flash');
});

test('Motor Inteligente v2: structured client memory extracts, deduplicates and formats prompt block', () => {
  const first = extractClientMemoryFacts({
    text: 'Oi, sou da Clinica Vida e tenho interesse em automação de atendimento. Prefiro por texto pela manhã, mas achei muito caro.',
    result: { conversation_state: { need: 'Automação WhatsApp para agendamentos' } }
  });
  assert.equal(first.changed, true);
  assert.equal(first.memory.company, 'Clinica Vida');
  assert.ok(first.memory.interests.some(i => i.toLowerCase().includes('automação')));
  assert.ok(first.memory.preferences.some(p => p.includes('Prefere texto')));
  assert.ok(first.memory.preferences.some(p => p.includes('manhã')));
  assert.ok(first.memory.objections.some(o => o.includes('preço')));
  assert.equal(first.memory.lastNeed, 'Automação WhatsApp para agendamentos');

  const promptBlock = formatClientMemoryForPrompt(first.memory);
  assert.ok(promptBlock.includes('[MEMORIA_ESTRUTURADA_DO_CLIENTE]'));
  assert.ok(promptBlock.includes('Clinica Vida'));
  assert.ok(promptBlock.includes('Automação WhatsApp para agendamentos'));
});

test('Motor Inteligente v2: convergent escalation never fires on isolated frustration or isolated repetition', () => {
  // Single frustration alone -> MUST NOT escalate
  const singleFrustration = detectEscalationSignal({
    clean: 'Que absurdo isso, estou irritado',
    history: [{ role: 'user', content: 'Que absurdo isso, estou irritado' }],
    sentiment: 'frustrado',
    existingFrustrationStreak: 0
  });
  assert.equal(singleFrustration.shouldEscalate, false);
  assert.equal(singleFrustration.nextFrustrationStreak, 1);

  // Single repetition without frustration -> MUST NOT escalate
  const singleRepetition = detectEscalationSignal({
    clean: 'Qual é o horário de funcionamento aos sábados?',
    history: [
      { role: 'user', content: 'Qual é o horário de funcionamento aos sábados?' },
      { role: 'assistant', content: 'Atendemos até 12h.' },
      { role: 'user', content: 'Qual é o horário de funcionamento aos sábados?' }
    ],
    sentiment: 'neutro',
    existingFrustrationStreak: 0
  });
  assert.equal(singleRepetition.shouldEscalate, false);
  assert.equal(singleRepetition.repeatedQuestion, true);

  // Convergence: frustration + repeated question -> MUST escalate
  const convergentRepeat = detectEscalationSignal({
    clean: 'Qual é o horário de funcionamento aos sábados? Ninguém resolve!',
    history: [
      { role: 'user', content: 'Qual é o horário de funcionamento aos sábados?' },
      { role: 'assistant', content: 'Pode confirmar?' },
      { role: 'user', content: 'Qual é o horário de funcionamento aos sábados? Ninguém resolve!' }
    ],
    sentiment: 'frustrado',
    existingFrustrationStreak: 0
  });
  assert.equal(convergentRepeat.shouldEscalate, true);

  // Convergence: 2 consecutive frustrated turns -> MUST escalate
  const sustainedFrustration = detectEscalationSignal({
    clean: 'Isso está péssimo, sem paciência',
    history: [{ role: 'user', content: 'Isso está péssimo, sem paciência' }],
    sentiment: 'frustrado',
    existingFrustrationStreak: 1
  });
  assert.equal(sustainedFrustration.shouldEscalate, true);
  assert.equal(sustainedFrustration.nextFrustrationStreak, 2);
});

test('Motor Inteligente v2: buildHandoffBrief creates structured executive summary without leaking raw phone numbers', () => {
  const brief = buildHandoffBrief({
    phone: '5511999998888',
    funnelStage: 'negociacao',
    dealValue: 1850,
    contextSummary: 'Lead comparando planos anuais',
    clientMemory: {
      company: 'Studio Alfa',
      lastNeed: 'Implantação CRM + WhatsApp',
      objections: ['Objeção de preço/orçamento']
    },
    conversationState: { next_step: 'Enviar proposta formal com condição anual' },
    history: [
      { role: 'user', content: 'Preciso falar com o comercial para fechar hoje' }
    ]
  }, { reason: 'Solicitou condição comercial especial' });

  assert.ok(brief.includes('Resumo de Transbordo'));
  assert.ok(brief.includes('Solicitou condição comercial especial'));
  assert.ok(brief.includes('R$ 1850.00'));
  assert.ok(brief.includes('Studio Alfa'));
  assert.ok(brief.includes('Objeção de preço/orçamento'));
  assert.ok(brief.includes('Enviar proposta formal'));
  assert.ok(!brief.includes('5511999998888'), 'Brief must never leak raw phone number');
});
