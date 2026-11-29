import crypto from 'node:crypto';

const ACTIVE_SLA_STAGES = new Set(['novo', 'em_atendimento', 'agendado', 'negociacao']);
const MAX_ACTIVITIES = 80;
const MAX_INTERNAL_NOTES = 50;
const MAX_STAGE_HISTORY = 30;

export const STAGE_PROBABILITIES = Object.freeze({
  novo: 0.1,
  em_atendimento: 0.25,
  agendado: 0.5,
  negociacao: 0.7,
  transferido: 0.4,
  fechado: 1,
  perdido: 0
});

export const LOSS_REASONS = Object.freeze([
  { id: 'preco', label: 'Preço / Orçamento' },
  { id: 'concorrente', label: 'Fechou com concorrente' },
  { id: 'sem_retorno', label: 'Parou de responder' },
  { id: 'timing', label: 'Sem urgência / Adiou decisão' },
  { id: 'escopo', label: 'Fora do escopo atendido' },
  { id: 'outro', label: 'Outro motivo' }
]);

const LOSS_REASON_MAP = new Map(LOSS_REASONS.map(item => [item.id, item.label]));

const BUYING_INTENT_RX = /\b(?:pre[cç]o|valor|valores|quanto\s+custa|plano|planos|mensalidade|or[cç]amento|proposta|pix|pagar|pagamento|checkout|fechar|contratar|assinar|comprar|parcel|desconto|link\s+de\s+pagamento)\b/i;
const SCHEDULE_INTENT_RX = /\b(?:agend\w*|marcar|reuni[aã]o|hor[aá]rio|visita|call|demonstra[cç][aã]o|apresenta[cç][aã]o)\b/i;
const URGENCY_BUY_RX = /\b(?:hoje|agora|urgente|essa\s+semana|amanh[aã]|pronto\s+para\s+fechar|quero\s+come[cç]ar|vamos\s+fechar)\b/i;

/**
 * Normaliza motivo de perda de negócio (ID canônico ou texto curto sanitizado).
 */
export function normalizeLossReason(raw = '') {
  const clean = String(raw || '').trim().slice(0, 160);
  if (!clean) return '';
  const lower = clean.toLowerCase();
  if (LOSS_REASON_MAP.has(lower)) return lower;
  return clean;
}

export function formatLossReasonLabel(reason = '') {
  const clean = String(reason || '').trim();
  if (!clean) return '';
  return LOSS_REASON_MAP.get(clean.toLowerCase()) || clean;
}

/**
 * Registra um evento na timeline unificada do lead (session.activities).
 */
export function appendActivity(session, { type = 'crm_update', title = '', detail = '', actor = 'system', at = new Date().toISOString() } = {}) {
  if (!session || typeof session !== 'object') return null;
  if (!Array.isArray(session.activities)) session.activities = [];
  const entry = {
    id: crypto.randomUUID(),
    type: String(type || 'crm_update').trim().slice(0, 40),
    title: String(title || '').trim().slice(0, 120),
    detail: String(detail || '').trim().slice(0, 400),
    actor: String(actor || 'system').trim().slice(0, 60),
    at: String(at || new Date().toISOString())
  };
  if (!entry.title) return null;
  session.activities.unshift(entry);
  if (session.activities.length > MAX_ACTIVITIES) {
    session.activities = session.activities.slice(0, MAX_ACTIVITIES);
  }
  return entry;
}

/**
 * Registra transição de etapa no histórico do funil para métricas de tempo por estágio e conversão.
 */
export function recordStageTransition(session, { fromStage = '', toStage = '', actor = 'Painel', lossReason = '', at = new Date().toISOString() } = {}) {
  if (!session || typeof session !== 'object' || !toStage) return null;
  if (!Array.isArray(session.stageHistory)) session.stageHistory = [];
  const enteredAt = String(at || new Date().toISOString());
  const prevEnteredMs = Date.parse(session.stageEnteredAt || session.createdAt || '');
  const nowMs = Date.parse(enteredAt);
  const durationMinutes = Number.isFinite(prevEnteredMs) && Number.isFinite(nowMs) && nowMs >= prevEnteredMs
    ? Math.round((nowMs - prevEnteredMs) / 60000)
    : null;
  const entry = {
    from: String(fromStage || 'novo').trim(),
    to: String(toStage).trim(),
    actor: String(actor || 'Painel').trim().slice(0, 60),
    at: enteredAt,
    ...(durationMinutes !== null ? { durationMinutes } : {}),
    ...(lossReason ? { lossReason: normalizeLossReason(lossReason) } : {})
  };
  session.stageHistory.unshift(entry);
  if (session.stageHistory.length > MAX_STAGE_HISTORY) {
    session.stageHistory = session.stageHistory.slice(0, MAX_STAGE_HISTORY);
  }
  session.stageEnteredAt = enteredAt;
  return entry;
}

/**
 * Adiciona uma nota interna privada (nunca enviada ao WhatsApp) e registra na timeline.
 */
export function addInternalNote(session, { text = '', author = 'Equipe', at = new Date().toISOString() } = {}) {
  const cleanText = String(text || '').trim().slice(0, 1500);
  if (!session || !cleanText) return null;
  if (!Array.isArray(session.internalNotes)) session.internalNotes = [];
  const note = {
    id: crypto.randomUUID(),
    text: cleanText,
    author: String(author || 'Equipe').trim().slice(0, 60),
    at: String(at || new Date().toISOString())
  };
  session.internalNotes.unshift(note);
  if (session.internalNotes.length > MAX_INTERNAL_NOTES) {
    session.internalNotes = session.internalNotes.slice(0, MAX_INTERNAL_NOTES);
  }
  appendActivity(session, {
    type: 'internal_note',
    title: author === 'Lia Motor v2' ? 'Resumo estruturado da Lia' : 'Nota interna adicionada',
    detail: cleanText.slice(0, 400),
    actor: note.author,
    at: note.at
  });
  return note;
}

/**
 * Calcula o status de SLA do lead com base no estágio atual e último contato.
 */
export function computeLeadSlaStatus(session, { slaHours = 24, nowMs = Date.now() } = {}) {
  const limitHours = Math.max(1, Math.min(720, Number(slaHours) || 24));
  const stage = String(session?.funnelStage || 'novo').trim().toLowerCase();
  if (!ACTIVE_SLA_STAGES.has(stage)) {
    return { active: false, overdue: false, idleHours: 0, slaHours: limitHours };
  }
  const refMs = Date.parse(session?.lastUserAt || session?.updatedAt || session?.lastUserMessageAt || session?.createdAt || '');
  if (!Number.isFinite(refMs)) {
    return { active: true, overdue: false, idleHours: 0, slaHours: limitHours };
  }
  const idleHours = Math.max(0, Math.floor(((nowMs - refMs) / 3_600_000) * 10) / 10);
  return {
    active: true,
    overdue: idleHours >= limitHours,
    idleHours,
    slaHours: limitHours
  };
}

/**
 * Calcula Lead Score determinístico (0-100) e temperatura comercial (frio / morno / quente).
 */
export function computeLeadScore(session = {}, { nowMs = Date.now() } = {}) {
  const stage = String(session?.funnelStage || 'novo').trim().toLowerCase();
  if (stage === 'fechado') {
    return { score: 100, temperature: 'quente', label: 'Ganho', signals: ['Negócio fechado'] };
  }
  if (stage === 'perdido') {
    return {
      score: 0,
      temperature: 'frio',
      label: 'Perdido',
      signals: session?.lossReason ? [`Perdido: ${formatLossReasonLabel(session.lossReason)}`] : ['Negócio perdido']
    };
  }

  let score = 15;
  const signals = [];

  // 1. Progressão de etapa
  if (stage === 'negociacao') { score += 30; signals.push('Em negociação'); }
  else if (stage === 'agendado') { score += 25; signals.push('Reunião agendada'); }
  else if (stage === 'transferido') { score += 18; signals.push('Em transbordo'); }
  else if (stage === 'em_atendimento') { score += 10; }

  // 2. Valor estimado do negócio
  const dealValue = Number(session?.dealValue || 0);
  if (dealValue >= 1000) { score += 20; signals.push('Alto valor'); }
  else if (dealValue > 0) { score += 12; signals.push('Oportunidade valorada'); }

  // 3. Sinais reais de intenção comercial nas mensagens do cliente
  const history = Array.isArray(session?.history) ? session.history : [];
  const userMsgs = history.filter(m => m && (m.role === 'user' || m.fromMe === false));
  const recentUserText = userMsgs.slice(-6).map(m => String(m.content || '')).join(' ');

  if (BUYING_INTENT_RX.test(recentUserText) || session?.pendingCheckout || session?.pendingClientPayment || session?.pendingPixRequest) {
    score += 22;
    signals.push('Pediu preço/Pix');
  }
  if (SCHEDULE_INTENT_RX.test(recentUserText) || session?.pendingClientAgenda) {
    score += 12;
    if (!signals.includes('Reunião agendada')) signals.push('Interesse em agendar');
  }
  if (URGENCY_BUY_RX.test(recentUserText)) {
    score += 10;
    signals.push('Sinal de urgência');
  }
  if (userMsgs.length >= 4) {
    score += 8;
  }

  // 4. Recência da interação
  const refMs = Date.parse(session?.lastUserAt || session?.updatedAt || session?.createdAt || '');
  if (Number.isFinite(refMs)) {
    const idleHours = Math.max(0, (nowMs - refMs) / 3_600_000);
    if (idleHours <= 2) { score += 12; signals.push('Ativo agora'); }
    else if (idleHours <= 24) { score += 6; }
    else if (idleHours > 72) { score -= 15; signals.push('Sem resposta >72h'); }
    else if (idleHours > 48) { score -= 8; }
  }

  // 5. Sentimento e tags
  const sentiment = String(session?.sentiment || '').toLowerCase();
  if (sentiment === 'positivo') score += 6;
  else if (sentiment === 'frustrado') { score -= 8; signals.push('Risco: frustrado'); }

  const tags = Array.isArray(session?.tags) ? session.tags.map(t => String(t).toLowerCase()) : [];
  if (tags.some(t => t === 'vip' || t === 'proposta' || t === 'quente')) {
    score += 10;
    if (!signals.includes('Alto valor')) signals.push('Tag prioritária');
  }

  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const temperature = clamped >= 65 ? 'quente' : (clamped >= 35 ? 'morno' : 'frio');
  const label = temperature === 'quente' ? 'Quente' : (temperature === 'morno' ? 'Morno' : 'Frio');

  return {
    score: clamped,
    temperature,
    label,
    signals: signals.slice(0, 4)
  };
}

/**
 * Gera a fila priorizada de "Ações de Hoje" (SLA estourado, follow-ups vencidos, leads quentes e handoffs).
 */
export function buildDailyActionQueue(sessions = [], { slaHours = 24, nowMs = Date.now(), limit = 15 } = {}) {
  const items = [];
  const endOfTodayMs = nowMs + 12 * 3_600_000;

  for (const s of Array.isArray(sessions) ? sessions : []) {
    if (!s || s.archived || s.notALead || s.isInternal || s.origin === 'simulation') continue;
    const stage = String(s.funnelStage || 'novo').toLowerCase();
    if (stage === 'fechado' || stage === 'perdido') continue;

    const sla = s.sla || computeLeadSlaStatus(s, { slaHours, nowMs });
    const score = s.leadScore || computeLeadScore(s, { nowMs });
    const followUpMs = s.nextFollowUpAt ? Date.parse(s.nextFollowUpAt) : NaN;
    const followUpOverdue = Number.isFinite(followUpMs) && followUpMs <= nowMs;
    const followUpDueToday = Number.isFinite(followUpMs) && followUpMs > nowMs && followUpMs <= endOfTodayMs;

    let priority = 0;
    let actionType = '';
    let reason = '';

    if (s.human) {
      priority = 100;
      actionType = 'handoff';
      reason = s.handoffReason ? `Transbordo: ${String(s.handoffReason).slice(0, 80)}` : 'Aguardando atendimento humano';
    } else if (followUpOverdue) {
      priority = 90;
      actionType = 'followup_overdue';
      reason = 'Follow-up programado vencido';
    } else if (sla.overdue) {
      priority = 80;
      actionType = 'sla_overdue';
      reason = `SLA estourado (${sla.idleHours}h sem avanço)`;
    } else if (followUpDueToday) {
      priority = 70;
      actionType = 'followup_today';
      reason = 'Follow-up agendado para hoje';
    } else if (score.temperature === 'quente' && Number(sla.idleHours || 0) >= 2) {
      priority = 65;
      actionType = 'hot_lead';
      reason = `Lead quente (score ${score.score}) aguardando avanço`;
    }

    if (!priority) continue;

    items.push({
      phone: s.phone,
      displayName: s.displayName || s.clientName || s.name || s.phoneFormatted || s.phone,
      stage,
      dealValue: Number(s.dealValue || 0),
      assignee: String(s.assignee || '').trim(),
      score: score.score,
      temperature: score.temperature,
      priority,
      actionType,
      reason,
      nextFollowUpAt: s.nextFollowUpAt || null,
      slaIdleHours: sla.idleHours || 0
    });
  }

  return items
    .sort((a, b) => (b.priority - a.priority) || (b.dealValue - a.dealValue) || (b.score - a.score))
    .slice(0, limit);
}

/**
 * Calcula analytics comerciais completos do funil (previsão ponderada, conversão, perdas, SLA e ações).
 */
export function computePipelineAnalytics(sessions = [], { slaHours = 24, nowMs = Date.now() } = {}) {
  const realLeads = (Array.isArray(sessions) ? sessions : []).filter(
    s => s && !s.archived && !s.notALead && !s.isInternal && s.origin !== 'simulation'
  );

  let activePipelineValue = 0;
  let weightedForecastValue = 0;
  let wonValue = 0;
  let lostValue = 0;
  let wonCount = 0;
  let lostCount = 0;
  let hotCount = 0;
  let warmCount = 0;
  let coldCount = 0;
  let slaOverdueCount = 0;
  let dueFollowUpCount = 0;
  const stageBreakdown = {};
  const lossReasonCounts = {};

  for (const s of realLeads) {
    const stage = String(s.funnelStage || 'novo').toLowerCase();
    const val = Math.max(0, Number(s.dealValue || 0));
    const prob = STAGE_PROBABILITIES[stage] ?? 0.2;
    const score = s.leadScore || computeLeadScore(s, { nowMs });
    const sla = s.sla || computeLeadSlaStatus(s, { slaHours, nowMs });

    stageBreakdown[stage] ||= { count: 0, value: 0 };
    stageBreakdown[stage].count += 1;
    stageBreakdown[stage].value = Math.round((stageBreakdown[stage].value + val) * 100) / 100;

    if (stage === 'fechado') {
      wonCount += 1;
      wonValue += val;
    } else if (stage === 'perdido') {
      lostCount += 1;
      lostValue += val;
      const reasonKey = normalizeLossReason(s.lossReason) || 'outro';
      lossReasonCounts[reasonKey] = (lossReasonCounts[reasonKey] || 0) + 1;
    } else {
      activePipelineValue += val;
      weightedForecastValue += val * prob;
      if (score.temperature === 'quente') hotCount += 1;
      else if (score.temperature === 'morno') warmCount += 1;
      else coldCount += 1;
      if (sla.overdue) slaOverdueCount += 1;
      const fuMs = s.nextFollowUpAt ? Date.parse(s.nextFollowUpAt) : NaN;
      if (Number.isFinite(fuMs) && fuMs <= nowMs + 12 * 3_600_000) dueFollowUpCount += 1;
    }
  }

  const decidedCount = wonCount + lostCount;
  const winRatePercent = decidedCount > 0 ? Math.round((wonCount / decidedCount) * 100) : (realLeads.length > 0 ? Math.round((wonCount / realLeads.length) * 100) : 0);
  const topLossReasons = Object.entries(lossReasonCounts)
    .map(([id, count]) => ({ id, label: formatLossReasonLabel(id), count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 5);

  const dailyActions = buildDailyActionQueue(realLeads, { slaHours, nowMs });

  return {
    totalLeads: realLeads.length,
    openLeads: realLeads.length - wonCount - lostCount,
    wonCount,
    lostCount,
    activePipelineValue: Math.round(activePipelineValue * 100) / 100,
    weightedForecastValue: Math.round(weightedForecastValue * 100) / 100,
    wonValue: Math.round(wonValue * 100) / 100,
    lostValue: Math.round(lostValue * 100) / 100,
    winRatePercent,
    hotCount,
    warmCount,
    coldCount,
    slaOverdueCount,
    dueFollowUpCount,
    stageBreakdown,
    topLossReasons,
    dailyActions
  };
}

/**
 * Sanitiza campos customizáveis do perfil do lead.
 */
export function normalizeCustomFields(rawFields = {}) {
  if (!rawFields || typeof rawFields !== 'object' || Array.isArray(rawFields)) return {};
  const clean = {};
  for (const [rawKey, rawVal] of Object.entries(rawFields).slice(0, 30)) {
    const key = String(rawKey || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_').slice(0, 40);
    if (!key) continue;
    if (rawVal === null || rawVal === undefined || rawVal === '') continue;
    clean[key] = String(rawVal).trim().slice(0, 240);
  }
  return clean;
}

/**
 * Renderiza variáveis de respostas rápidas / macros.
 */
export function renderQuickReplyTemplate(template = '', { name = '', company = '', topic = '', stage = '' } = {}) {
  return String(template || '')
    .replace(/\{\{\s*(?:nome|name)\s*\}\}/gi, String(name || 'cliente').trim() || 'cliente')
    .replace(/\{\{\s*(?:empresa|company)\s*\}\}/gi, String(company || '').trim())
    .replace(/\{\{\s*(?:assunto|topic)\s*\}\}/gi, String(topic || 'nosso atendimento').trim())
    .replace(/\{\{\s*(?:etapa|stage)\s*\}\}/gi, String(stage || '').trim());
}
