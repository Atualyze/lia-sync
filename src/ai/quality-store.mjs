import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getCustomProviderPricingRates } from './custom-providers.mjs';

const PROJECTION_KEY = 'ai_quality_events_v1';
const MAX_LOCAL_EVENTS = 4000;
const ALLOWED_TIERS = new Set(['lite', 'flash', 'pro', 'eco', 'custom']);
const ALLOWED_ORIGINS = new Set(['real', 'sim', 'owner', 'system']);

function isMissingTableError(error) {
  const msg = String(error?.message || error || '').toLowerCase();
  return msg.includes('42p01') || msg.includes('does not exist') || msg.includes('could not find the table') || msg.includes('pgrst205');
}

function safeInt(value) {
  const n = Math.round(Number(value));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function roundUsd(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n * 1_000_000) / 1_000_000;
}

function buildRateMap(pricingRates = []) {
  const map = new Map();
  for (const rate of getCustomProviderPricingRates()) {
    const p = String(rate?.provider || '').trim().toLowerCase();
    const m = String(rate?.model || '').trim();
    if (p && m && Number.isFinite(Number(rate?.inputUsdPerMillion)) && Number.isFinite(Number(rate?.outputUsdPerMillion))) {
      map.set(`${p}:${m}`, { input: Number(rate.inputUsdPerMillion), output: Number(rate.outputUsdPerMillion) });
    }
  }
  for (const rate of Array.isArray(pricingRates) ? pricingRates : []) {
    const p = String(rate?.provider || '').trim().toLowerCase();
    const m = String(rate?.model || '').trim();
    if (p && m && Number.isFinite(Number(rate?.inputUsdPerMillion)) && Number.isFinite(Number(rate?.outputUsdPerMillion))) {
      map.set(`${p}:${m}`, { input: Number(rate.inputUsdPerMillion), output: Number(rate.outputUsdPerMillion) });
    }
  }
  return map;
}

export function estimateEventCostUsd({ provider = '', model = '', promptTokens = 0, cachedPromptTokens = 0, completionTokens = 0, pricingRates = [] } = {}) {
  const p = String(provider || '').trim().toLowerCase();
  const m = String(model || '').trim();
  if (p === 'openrouter' && (m === 'openrouter/free' || m.endsWith(':free'))) return 0;
  const rates = buildRateMap(pricingRates);
  const rate = rates.get(`${p}:${m}`) || rates.get(`${p}:*`) || null;
  if (!rate) return 0;
  const cached = Math.min(safeInt(promptTokens), safeInt(cachedPromptTokens));
  const uncached = Math.max(0, safeInt(promptTokens) - cached);
  // Tokens em Prompt Cache custam ~25% da tarifa padrão de entrada (desconto típico de 75%).
  const inputUsd = ((uncached + cached * 0.25) / 1_000_000) * rate.input;
  const outputUsd = (safeInt(completionTokens) / 1_000_000) * rate.output;
  return roundUsd(inputUsd + outputUsd);
}

function normalizeEvent(input = {}) {
  const provider = String(input.provider || 'desconhecido').trim().toLowerCase().slice(0, 40) || 'desconhecido';
  const model = String(input.model || 'nao_informado').replace(/[<>"']/g, '').trim().slice(0, 160) || 'nao_informado';
  const rawTier = String(input.tier || 'flash').trim().toLowerCase();
  const tier = ALLOWED_TIERS.has(rawTier) ? rawTier : 'flash';
  const rawOrigin = String(input.origin || 'real').trim().toLowerCase();
  const origin = ALLOWED_ORIGINS.has(rawOrigin) ? rawOrigin : 'real';
  const promptTokens = safeInt(input.promptTokens ?? input.prompt_tokens);
  const cachedPromptTokens = Math.min(promptTokens, safeInt(input.cachedPromptTokens ?? input.cached_prompt_tokens));
  const completionTokens = safeInt(input.completionTokens ?? input.completion_tokens);
  const totalTokens = safeInt(input.totalTokens ?? input.total_tokens) || (promptTokens + completionTokens);
  const latencyMs = safeInt(input.latencyMs ?? input.latency_ms);
  const createdAt = input.createdAt || input.created_at || new Date().toISOString();
  return {
    id: String(input.id || crypto.randomUUID()),
    provider,
    model,
    tier,
    origin,
    promptTokens,
    cachedPromptTokens,
    completionTokens,
    totalTokens,
    latencyMs,
    success: input.success !== false,
    fallbackUsed: Boolean(input.fallbackUsed ?? input.fallback_used),
    emptyReply: Boolean(input.emptyReply ?? input.empty_reply),
    jsonRecovered: Boolean(input.jsonRecovered ?? input.json_recovered),
    safetyModified: Boolean(input.safetyModified ?? input.safety_modified),
    safetyBlocked: Boolean(input.safetyBlocked ?? input.safety_blocked),
    handoffTriggered: Boolean(input.handoffTriggered ?? input.handoff_triggered),
    intent: String(input.intent || 'outro').replace(/[^a-z0-9_-]/gi, '').slice(0, 32) || 'outro',
    estimatedUsd: roundUsd(input.estimatedUsd ?? input.estimated_usd ?? 0),
    createdAt: typeof createdAt === 'string' ? createdAt : new Date(createdAt).toISOString()
  };
}

function percentile(sorted = [], p = 0.5) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[idx];
}

function pct(part, total) {
  if (!total) return 0;
  return Number(((part / total) * 100).toFixed(1));
}

function classifyModelHealth({ successRate, fallbackRate, emptyReplyRate, safetyBlockedRate }) {
  if (successRate < 85 || emptyReplyRate >= 15 || safetyBlockedRate >= 15) {
    return { status: 'alerta', label: 'Atenção crítica' };
  }
  if (successRate < 95 || fallbackRate >= 20 || emptyReplyRate >= 5 || safetyBlockedRate >= 5) {
    return { status: 'atencao', label: 'Monitorar' };
  }
  return { status: 'nominal', label: 'Nominal' };
}

async function atomicWriteJson(filePath, payload) {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(payload), 'utf8');
  await fs.rename(tmpPath, filePath);
}

/**
 * Armazena e agrega eventos anônimos de qualidade de IA (cache hits, fallback,
 * empty_reply, JSON recuperado, intervenções de segurança, handoffs e ROI por modelo).
 * Nunca grava conteúdo de mensagens nem números de telefone.
 */
export class AIQualityStore {
  constructor({ client = null, filePath = path.resolve(process.cwd(), 'data', 'ai-quality-events.json'), logger = console } = {}) {
    this.client = client;
    this.filePath = filePath;
    this.logger = logger;
    this.events = [];
    this.storageMode = 'local';
    this.tableAvailable = true;
    this.loaded = false;
    this._saveTimer = null;
  }

  configure({ client = this.client, filePath = this.filePath, logger = this.logger } = {}) {
    this.client = client;
    this.filePath = filePath;
    this.logger = logger;
    return this;
  }

  async load() {
    this.events = [];
    if (this.client?.enabled) {
      try {
        const rows = await this.client.select('ai_quality_events', {
          select: 'id,provider,model,tier,origin,prompt_tokens,cached_prompt_tokens,completion_tokens,total_tokens,latency_ms,success,fallback_used,empty_reply,json_recovered,safety_modified,safety_blocked,handoff_triggered,intent,estimated_usd,created_at',
          order: 'created_at.desc',
          limit: MAX_LOCAL_EVENTS
        });
        this.events = (Array.isArray(rows) ? rows : []).map(normalizeEvent);
        this.tableAvailable = true;
        this.storageMode = 'supabase';
        this.loaded = true;
        return this.events.length;
      } catch (err) {
        if (isMissingTableError(err)) this.tableAvailable = false;
        try {
          const rows = await this.client.select('runtime_projections', {
            select: 'payload',
            eq: { projection_key: PROJECTION_KEY },
            limit: 1
          });
          if (Array.isArray(rows?.[0]?.payload?.events)) {
            this.events = rows[0].payload.events.map(normalizeEvent).slice(0, MAX_LOCAL_EVENTS);
            this.storageMode = 'projection';
            this.loaded = true;
            return this.events.length;
          }
        } catch {
          // Segue para fallback local
        }
      }
    }

    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.events)) {
        this.events = parsed.events.map(normalizeEvent).slice(0, MAX_LOCAL_EVENTS);
      }
    } catch {
      // Primeira execução
    }
    this.storageMode = 'local';
    this.loaded = true;
    return this.events.length;
  }

  async recordEvent(input = {}, { pricingRates = [] } = {}) {
    const estimatedUsd = input.estimatedUsd ?? input.estimated_usd ?? estimateEventCostUsd({
      provider: input.provider,
      model: input.model,
      promptTokens: input.promptTokens ?? input.prompt_tokens,
      cachedPromptTokens: input.cachedPromptTokens ?? input.cached_prompt_tokens,
      completionTokens: input.completionTokens ?? input.completion_tokens,
      pricingRates
    });
    const event = normalizeEvent({ ...input, estimatedUsd });
    this.events.unshift(event);
    if (this.events.length > MAX_LOCAL_EVENTS) {
      this.events.length = MAX_LOCAL_EVENTS;
    }

    if (this.client?.enabled && this.tableAvailable) {
      try {
        await this.client.insert('ai_quality_events', [{
          id: event.id,
          provider: event.provider,
          model: event.model,
          tier: event.tier,
          origin: event.origin,
          prompt_tokens: event.promptTokens,
          cached_prompt_tokens: event.cachedPromptTokens,
          completion_tokens: event.completionTokens,
          total_tokens: event.totalTokens,
          latency_ms: event.latencyMs,
          success: event.success,
          fallback_used: event.fallbackUsed,
          empty_reply: event.emptyReply,
          json_recovered: event.jsonRecovered,
          safety_modified: event.safetyModified,
          safety_blocked: event.safetyBlocked,
          handoff_triggered: event.handoffTriggered,
          intent: event.intent,
          estimated_usd: event.estimatedUsd,
          created_at: event.createdAt
        }]);
        this.storageMode = 'supabase';
      } catch (err) {
        if (isMissingTableError(err)) this.tableAvailable = false;
      }
    }

    this._scheduleFlush();
    return event;
  }

  /**
   * Atualiza o último evento de uma chamada com sinais pós-processamento
   * (intervenção do filterReply ou acionamento de handoff humano).
   */
  async annotateEvent(eventId, patch = {}) {
    if (!eventId) return null;
    const target = this.events.find(ev => ev.id === eventId);
    if (!target) return null;
    if (patch.safetyModified !== undefined) target.safetyModified = Boolean(patch.safetyModified);
    if (patch.safetyBlocked !== undefined) target.safetyBlocked = Boolean(patch.safetyBlocked);
    if (patch.handoffTriggered !== undefined) target.handoffTriggered = Boolean(patch.handoffTriggered);
    if (patch.origin && ALLOWED_ORIGINS.has(String(patch.origin).toLowerCase())) {
      target.origin = String(patch.origin).toLowerCase();
    }

    if (this.client?.enabled && this.tableAvailable) {
      try {
        await this.client.update('ai_quality_events', {
          safety_modified: target.safetyModified,
          safety_blocked: target.safetyBlocked,
          handoff_triggered: target.handoffTriggered,
          origin: target.origin
        }, { eq: { id: eventId } });
      } catch (err) {
        if (isMissingTableError(err)) this.tableAvailable = false;
      }
    }
    this._scheduleFlush();
    return target;
  }

  _scheduleFlush() {
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      void this.flush();
    }, 800);
    this._saveTimer.unref?.();
  }

  async flush() {
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    const snapshot = this.events.slice(0, MAX_LOCAL_EVENTS);
    if (this.client?.enabled && !this.tableAvailable) {
      try {
        await this.client.upsert('runtime_projections', [{
          projection_key: PROJECTION_KEY,
          payload: { events: snapshot.slice(0, 1200) },
          updated_at: new Date().toISOString()
        }], { onConflict: 'projection_key' });
        this.storageMode = 'projection';
      } catch {
        this.storageMode = 'local';
      }
    }
    try {
      await atomicWriteJson(this.filePath, { events: snapshot });
    } catch (err) {
      this.logger?.warn?.('[ai-quality] Falha ao persistir telemetria local:', err?.message || err);
    }
  }

  reset() {
    this.events = [];
    this._scheduleFlush();
  }

  getSummary({ period = '7d', pricingRates = [], includeSim = false, nowMs = Date.now() } = {}) {
    const windowDays = period === '24h' ? 1 : (period === '30d' ? 30 : 7);
    const cutoffMs = nowMs - windowDays * 24 * 60 * 60 * 1000;
    const filtered = this.events.filter(ev => {
      if (!includeSim && ev.origin === 'sim') return false;
      const ts = Date.parse(ev.createdAt || '');
      return Number.isFinite(ts) && ts >= cutoffMs && ts <= nowMs + 60_000;
    });

    const latencies = [];
    let successCount = 0;
    let fallbackCount = 0;
    let emptyReplyCount = 0;
    let jsonRecoveredCount = 0;
    let safetyModifiedCount = 0;
    let safetyBlockedCount = 0;
    let handoffCount = 0;
    let totalPromptTokens = 0;
    let totalCachedTokens = 0;
    let totalCompletionTokens = 0;
    let totalTokens = 0;
    let estimatedCostUsd = 0;
    let cacheHitCalls = 0;

    const modelGroups = new Map();
    const tierGroups = new Map();

    for (const ev of filtered) {
      const cost = ev.estimatedUsd > 0 ? ev.estimatedUsd : estimateEventCostUsd({ ...ev, pricingRates });
      if (ev.latencyMs > 0) latencies.push(ev.latencyMs);
      if (ev.success) successCount += 1;
      if (ev.fallbackUsed) fallbackCount += 1;
      if (ev.emptyReply) emptyReplyCount += 1;
      if (ev.jsonRecovered) jsonRecoveredCount += 1;
      if (ev.safetyModified) safetyModifiedCount += 1;
      if (ev.safetyBlocked) safetyBlockedCount += 1;
      if (ev.handoffTriggered) handoffCount += 1;
      if (ev.cachedPromptTokens > 0) cacheHitCalls += 1;
      totalPromptTokens += ev.promptTokens;
      totalCachedTokens += ev.cachedPromptTokens;
      totalCompletionTokens += ev.completionTokens;
      totalTokens += ev.totalTokens;
      estimatedCostUsd += cost;

      const mKey = `${ev.provider}:${ev.model}`;
      let mg = modelGroups.get(mKey);
      if (!mg) {
        mg = {
          provider: ev.provider,
          model: ev.model,
          calls: 0,
          successes: 0,
          fallbacks: 0,
          emptyReplies: 0,
          jsonRecovered: 0,
          safetyModified: 0,
          safetyBlocked: 0,
          handoffs: 0,
          cacheHitCalls: 0,
          promptTokens: 0,
          cachedPromptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
          latencies: [],
          tiers: {}
        };
        modelGroups.set(mKey, mg);
      }
      mg.calls += 1;
      if (ev.success) mg.successes += 1;
      if (ev.fallbackUsed) mg.fallbacks += 1;
      if (ev.emptyReply) mg.emptyReplies += 1;
      if (ev.jsonRecovered) mg.jsonRecovered += 1;
      if (ev.safetyModified) mg.safetyModified += 1;
      if (ev.safetyBlocked) mg.safetyBlocked += 1;
      if (ev.handoffTriggered) mg.handoffs += 1;
      if (ev.cachedPromptTokens > 0) mg.cacheHitCalls += 1;
      mg.promptTokens += ev.promptTokens;
      mg.cachedPromptTokens += ev.cachedPromptTokens;
      mg.completionTokens += ev.completionTokens;
      mg.totalTokens += ev.totalTokens;
      mg.estimatedCostUsd += cost;
      if (ev.latencyMs > 0) mg.latencies.push(ev.latencyMs);
      mg.tiers[ev.tier] = (mg.tiers[ev.tier] || 0) + 1;

      let tg = tierGroups.get(ev.tier);
      if (!tg) {
        tg = { tier: ev.tier, calls: 0, latencies: [], totalTokens: 0, estimatedCostUsd: 0 };
        tierGroups.set(ev.tier, tg);
      }
      tg.calls += 1;
      if (ev.latencyMs > 0) tg.latencies.push(ev.latencyMs);
      tg.totalTokens += ev.totalTokens;
      tg.estimatedCostUsd += cost;
    }

    latencies.sort((a, b) => a - b);
    const totalCalls = filtered.length;

    const byModel = [...modelGroups.values()]
      .map(mg => {
        const sortedLat = [...mg.latencies].sort((a, b) => a - b);
        const successRate = pct(mg.successes, mg.calls);
        const fallbackRate = pct(mg.fallbacks, mg.calls);
        const emptyReplyRate = pct(mg.emptyReplies, mg.calls);
        const safetyBlockedRate = pct(mg.safetyBlocked, mg.calls);
        const cacheHitRate = pct(mg.cacheHitCalls, mg.calls);
        const cachedTokenShare = pct(mg.cachedPromptTokens, mg.promptTokens);
        const dominantTier = Object.entries(mg.tiers).sort((a, b) => b[1] - a[1])[0]?.[0] || 'flash';
        const health = classifyModelHealth({ successRate, fallbackRate, emptyReplyRate, safetyBlockedRate });
        return {
          provider: mg.provider,
          model: mg.model,
          dominantTier,
          calls: mg.calls,
          successRate,
          p50LatencyMs: percentile(sortedLat, 0.5),
          p95LatencyMs: percentile(sortedLat, 0.95),
          cacheHitRate,
          cachedTokenShare,
          cachedPromptTokens: mg.cachedPromptTokens,
          fallbackRate,
          emptyReplies: mg.emptyReplies,
          emptyReplyRate,
          jsonRecovered: mg.jsonRecovered,
          safetyModified: mg.safetyModified,
          safetyBlocked: mg.safetyBlocked,
          safetyInterventionRate: pct(mg.safetyModified + mg.safetyBlocked, mg.calls),
          handoffs: mg.handoffs,
          handoffRate: pct(mg.handoffs, mg.calls),
          totalTokens: mg.totalTokens,
          estimatedCostUsd: roundUsd(mg.estimatedCostUsd),
          healthStatus: health.status,
          healthLabel: health.label
        };
      })
      .sort((a, b) => b.calls - a.calls);

    const byTier = ['lite', 'flash', 'pro', 'eco', 'custom']
      .map(tierName => {
        const tg = tierGroups.get(tierName);
        if (!tg) return { tier: tierName, calls: 0, sharePct: 0, avgLatencyMs: 0, totalTokens: 0, estimatedCostUsd: 0 };
        const avgLatencyMs = tg.latencies.length
          ? Math.round(tg.latencies.reduce((a, b) => a + b, 0) / tg.latencies.length)
          : 0;
        return {
          tier: tierName,
          calls: tg.calls,
          sharePct: pct(tg.calls, totalCalls),
          avgLatencyMs,
          totalTokens: tg.totalTokens,
          estimatedCostUsd: roundUsd(tg.estimatedCostUsd)
        };
      })
      .filter(row => row.calls > 0 || ['lite', 'flash', 'pro'].includes(row.tier));

    return {
      period,
      storageMode: this.storageMode,
      overview: {
        totalCalls,
        successRate: totalCalls ? pct(successCount, totalCalls) : 100,
        cacheHitRate: pct(cacheHitCalls, totalCalls),
        cachedTokenShare: pct(totalCachedTokens, totalPromptTokens),
        cachedPromptTokens: totalCachedTokens,
        fallbackRate: pct(fallbackCount, totalCalls),
        emptyReplyRate: pct(emptyReplyCount, totalCalls),
        jsonRecoveredCount,
        safetyModifiedCount,
        safetyBlockedCount,
        safetyInterventionRate: pct(safetyModifiedCount + safetyBlockedCount, totalCalls),
        handoffCount,
        handoffRate: pct(handoffCount, totalCalls),
        p50LatencyMs: percentile(latencies, 0.5),
        p95LatencyMs: percentile(latencies, 0.95),
        totalPromptTokens,
        totalCompletionTokens,
        totalTokens,
        estimatedCostUsd: roundUsd(estimatedCostUsd)
      },
      byModel,
      byTier
    };
  }

  /**
   * Cruza receitas reais pagas (nunca `sim:`) com o modelo de IA que assistiu cada lead
   * e o custo real acumulado por `(provider, model)` no período.
   */
  computeModelRoi({
    financeEntries = [],
    sessions = [],
    aiByProviderModel = [],
    usdToBrl = 5.8,
    pricingRates = []
  } = {}) {
    const fx = Number(usdToBrl) > 0 ? Number(usdToBrl) : 5.8;
    const phoneToModel = new Map();

    for (const s of Array.isArray(sessions) ? sessions : []) {
      const rawPhone = String(s?.phone || '').trim().toLowerCase();
      if (!rawPhone || rawPhone.startsWith('sim:') || s?.origin === 'simulation' || s?.isInternal) continue;
      const digits = rawPhone.replace(/\D/g, '');
      const provider = String(s?.lastAiProvider || s?.metadata?.lastLiaTrace?.provider || '').trim().toLowerCase();
      const model = String(s?.lastAiModel || s?.metadata?.lastLiaTrace?.model || '').trim();
      if (digits && provider && model) {
        phoneToModel.set(digits, { provider, model });
      }
    }

    const rowsMap = new Map();
    const ensureRow = (provider, model) => {
      const p = String(provider || 'desconhecido').trim().toLowerCase();
      const m = String(model || 'nao_informado').trim();
      const key = `${p}:${m}`;
      let row = rowsMap.get(key);
      if (!row) {
        row = {
          provider: p,
          model: m,
          calls: 0,
          aiCostUsd: 0,
          aiCostBrlCents: 0,
          paidDealsCount: 0,
          revenueCents: 0,
          netProfitCents: 0,
          roiPercent: null,
          costPerDealCents: null
        };
        rowsMap.set(key, row);
      }
      return row;
    };

    // Base de custos por modelo (prioriza persistent calls / aiByProviderModel; complementa com quality events)
    for (const item of Array.isArray(aiByProviderModel) ? aiByProviderModel : []) {
      const p = String(item?.provider || '').trim().toLowerCase();
      const m = String(item?.model || '').trim();
      if (!p || !m) continue;
      const row = ensureRow(p, m);
      row.calls += Math.max(0, Number(item?.requests || item?.monthlyRequests || 0) || 0);
      const usd = Number(item?.estimatedCostUsd ?? item?.estimatedUsd ?? item?.monthlyEstimatedUsd ?? 0) || 0;
      row.aiCostUsd = roundUsd(row.aiCostUsd + usd);
    }

    const qualitySummary = this.getSummary({ period: '30d', pricingRates, includeSim: false });
    for (const qModel of qualitySummary.byModel) {
      const row = ensureRow(qModel.provider, qModel.model);
      if (row.calls === 0) row.calls = qModel.calls;
      if (row.aiCostUsd === 0 && qModel.estimatedCostUsd > 0) row.aiCostUsd = qModel.estimatedCostUsd;
    }

    // Receitas pagas reais atribuídas ao modelo que atendeu o lead
    for (const entry of Array.isArray(financeEntries) ? financeEntries : []) {
      if (entry?.entryType !== 'receivable' || entry?.status !== 'paid') continue;
      const rawContact = String(entry?.phone || entry?.contactPhone || '').trim().toLowerCase();
      if (!rawContact || rawContact.startsWith('sim:')) continue;
      const digits = rawContact.replace(/\D/g, '');
      const attributed = phoneToModel.get(digits);
      if (!attributed) continue;
      const row = ensureRow(attributed.provider, attributed.model);
      row.paidDealsCount += 1;
      row.revenueCents += Math.max(0, Math.round(Number(entry?.paidAmountCents ?? entry?.amountCents ?? 0)));
    }

    return [...rowsMap.values()]
      .map(row => {
        const aiCostBrlCents = Math.round(row.aiCostUsd * fx * 100);
        const netProfitCents = row.revenueCents - aiCostBrlCents;
        const roiPercent = aiCostBrlCents > 0
          ? Number((((row.revenueCents - aiCostBrlCents) / aiCostBrlCents) * 100).toFixed(1))
          : (row.revenueCents > 0 ? 100 : null);
        const costPerDealCents = row.paidDealsCount > 0
          ? Math.round(aiCostBrlCents / row.paidDealsCount)
          : null;
        return {
          ...row,
          aiCostBrlCents,
          netProfitCents,
          roiPercent,
          costPerDealCents
        };
      })
      .filter(row => row.calls > 0 || row.paidDealsCount > 0)
      .sort((a, b) => (b.revenueCents - a.revenueCents) || (b.calls - a.calls));
  }
}

export const aiQualityStore = new AIQualityStore();
