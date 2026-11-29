import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { evaluateBudgets, summarizePersistentCalls } from './operations.mjs';
import { DEFAULT_BOT_CONFIG, validateBotConfig } from './admin-config.mjs';
import { requiredRole } from './http/router.mjs';
import { handleDashboardRuntimeRoutes } from './http/dashboard.mjs';
import { createNotificationHub } from './notifications.mjs';

function makeReq(method, pathname, body = null, auth = { userId: 'u-admin', email: 'admin@test.local', role: 'admin' }) {
  const payload = body === null ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))];
  const req = Readable.from(payload);
  req.method = method;
  req.url = pathname;
  req.headers = { 'content-type': 'application/json' };
  req.dashboardAuth = auth;
  return req;
}

function makeRes() {
  const state = { status: 200, headers: {}, body: '' };
  return {
    writeHead(status, headers = {}) { state.status = status; Object.assign(state.headers, headers); },
    setHeader(k, v) { state.headers[k.toLowerCase()] = v; },
    end(chunk = '') { state.body += String(chunk || ''); },
    get status() { return state.status; },
    json() { return JSON.parse(state.body || '{}'); }
  };
}

test('summarizePersistentCalls and evaluateBudgets classify ok, warning, critical, exceeded, unpriced, and zero-call budgets', () => {
  const now = new Date('2026-11-15T12:00:00.000Z'); // dia 15 de 30 (projeção = 2x)
  const rows = [
    // gemini-2.5-flash: 1M prompt ($1) + 1M comp ($1) = $2.00 vs budget $2.50 -> 80% (warning >=75)
    { provider: 'gemini', model: 'gemini-2.5-flash', prompt_tokens: 1_000_000, completion_tokens: 1_000_000, total_tokens: 2_000_000, latency_ms: 420, success: true, created_at: '2026-11-10T10:00:00.000Z' },
    // openai gpt-4.1-mini: $4.80 vs budget $5.00 -> 96% (critical >=95)
    { provider: 'openai', model: 'gpt-4.1-mini', prompt_tokens: 2_400_000, completion_tokens: 2_400_000, total_tokens: 4_800_000, latency_ms: 610, success: true, created_at: '2026-11-12T10:00:00.000Z' },
    // groq llama: $1.20 vs budget $1.00 -> 120% (exceeded >=100)
    { provider: 'groq', model: 'llama-3.3-70b', prompt_tokens: 600_000, completion_tokens: 600_000, total_tokens: 1_200_000, latency_ms: 210, success: true, created_at: '2026-11-14T10:00:00.000Z' },
    // nvidia unpriced model with budget -> unpriced
    { provider: 'nvidia', model: 'nemotron-unpriced', prompt_tokens: 100_000, completion_tokens: 50_000, total_tokens: 150_000, latency_ms: 350, success: true, created_at: '2026-11-14T11:00:00.000Z' }
  ];

  const aiConfig = {
    pricingRates: [
      { provider: 'gemini', model: 'gemini-2.5-flash', inputUsdPerMillion: 1, outputUsdPerMillion: 1 },
      { provider: 'openai', model: 'gpt-4.1-mini', inputUsdPerMillion: 1, outputUsdPerMillion: 1 },
      { provider: 'groq', model: 'llama-3.3-70b', inputUsdPerMillion: 1, outputUsdPerMillion: 1 }
    ],
    monthlyBudgets: [
      { provider: 'gemini', model: 'gemini-2.5-flash', amountUsd: 2.5, warnPercent: 75, criticalPercent: 95, notifyEnabled: true },
      { provider: 'openai', model: 'gpt-4.1-mini', amountUsd: 5, warnPercent: 70, criticalPercent: 95, notifyEnabled: true },
      { provider: 'groq', model: 'llama-3.3-70b', amountUsd: 1, warnPercent: 75, criticalPercent: 90, notifyEnabled: true },
      { provider: 'nvidia', model: 'nemotron-unpriced', amountUsd: 10, warnPercent: 75, criticalPercent: 95, notifyEnabled: true },
      // Zero calls this month -> must still appear in budgetSummary as ok
      { provider: 'qwen', model: 'qwen-plus', amountUsd: 15, warnPercent: 80, criticalPercent: 95, notifyEnabled: false }
    ]
  };

  const summary = summarizePersistentCalls(rows, aiConfig, now);
  assert.ok(summary.budgetSummary);
  assert.equal(summary.budgetSummary.ruleCount, 5);
  assert.equal(summary.budgetSummary.exceededCount, 1);
  assert.equal(summary.budgetSummary.criticalCount, 1);
  assert.equal(summary.budgetSummary.warningCount, 1);
  assert.equal(summary.budgetSummary.alertCount, 3);
  assert.equal(summary.budgetSummary.totalBudgetUsd, 33.5);
  assert.equal(summary.budgetSummary.totalSpentUsd, 8);

  // Ordered by severity: exceeded -> critical -> warning -> unpriced -> ok
  assert.deepEqual(
    summary.budgetSummary.budgets.map(b => `${b.provider}:${b.status}`),
    ['groq:exceeded', 'openai:critical', 'gemini:warning', 'nvidia:unpriced', 'qwen:ok']
  );

  // Projections on day 15 of 30 (2x)
  const geminiRule = summary.budgetSummary.budgets.find(b => b.provider === 'gemini');
  assert.equal(geminiRule.usagePercent, 80);
  assert.equal(geminiRule.projectedMonthlyUsd, 4);
  assert.equal(geminiRule.projectedUsagePercent, 160);

  // Row-level enrichment matches table integration
  const geminiRow = summary.byProviderModel.find(r => r.provider === 'gemini');
  assert.equal(geminiRow.budgetStatus, 'warning');
  assert.equal(geminiRow.budgetScope, 'model');
  assert.equal(geminiRow.budgetWarnPercent, 75);
  assert.equal(geminiRow.budgetCriticalPercent, 95);

  const qwenRule = summary.budgetSummary.budgets.find(b => b.provider === 'qwen');
  assert.equal(qwenRule.spentUsd, 0);
  assert.equal(qwenRule.requests, 0);
  assert.equal(qwenRule.notifyEnabled, false);
});

test('evaluateBudgets avoids double-counting model budgets nested under provider budget', () => {
  const byProviderModel = [
    { provider: 'gemini', model: 'gemini-2.5-flash', monthlyRequests: 10, monthlyEstimatedUsd: 3 }
  ];
  const result = evaluateBudgets(byProviderModel, {
    monthlyBudgets: [
      { provider: 'gemini', model: '', amountUsd: 20 },
      { provider: 'gemini', model: 'gemini-2.5-flash', amountUsd: 5 }
    ]
  }, new Date('2026-11-10T00:00:00.000Z'));

  assert.equal(result.totalBudgetUsd, 20);
  assert.equal(result.totalSpentUsd, 3);
});

test('validateBotConfig preserves legacy monthlyBudgets and validates new alert threshold bounds', () => {
  const legacyCfg = structuredClone(DEFAULT_BOT_CONFIG);
  legacyCfg.ai.monthlyBudgets = [{ provider: 'gemini', model: '', amountUsd: 25 }];
  assert.deepEqual(validateBotConfig(legacyCfg), []);

  const validExtended = structuredClone(DEFAULT_BOT_CONFIG);
  validExtended.ai.monthlyBudgets = [
    { provider: 'gemini', model: 'gemini-2.5-flash', amountUsd: 12.5, warnPercent: 70, criticalPercent: 90, notifyEnabled: true }
  ];
  assert.deepEqual(validateBotConfig(validExtended), []);

  const badWarn = structuredClone(DEFAULT_BOT_CONFIG);
  badWarn.ai.monthlyBudgets = [
    { provider: 'gemini', model: 'gemini-2.5-flash', amountUsd: 10, warnPercent: 95, criticalPercent: 80 }
  ];
  assert.ok(validateBotConfig(badWarn).length > 0);

  const badNotify = structuredClone(DEFAULT_BOT_CONFIG);
  badNotify.ai.monthlyBudgets = [
    { provider: 'gemini', model: 'gemini-2.5-flash', amountUsd: 10, notifyEnabled: 'yes' }
  ];
  assert.ok(validateBotConfig(badNotify).length > 0);
});

test('PUT /api/dashboard/metrics/budgets enforces admin RBAC, publishes budgets, rejects duplicates, and GET emits deduplicated alerts', async () => {
  assert.equal(requiredRole('/api/dashboard/metrics/budgets', 'PUT'), 'admin');
  assert.equal(requiredRole('/api/dashboard/metrics', 'GET'), 'operator');

  const activeConfig = structuredClone(DEFAULT_BOT_CONFIG);
  activeConfig.ai.pricingRates = [
    { provider: 'gemini', model: 'gemini-2.5-flash', inputUsdPerMillion: 1, outputUsdPerMillion: 1 }
  ];
  const draftConfig = structuredClone(activeConfig);
  const audits = [];
  const adminConfig = {
    get draft() { return draftConfig; },
    get active() { return activeConfig; },
    async updateDraft(next) {
      const errors = validateBotConfig(next);
      if (errors.length) return { ok: false, errors };
      Object.assign(draftConfig, next);
      return { ok: true };
    },
    async publish() {
      Object.assign(activeConfig, structuredClone(draftConfig));
      return { ok: true };
    },
    snapshot() { return { active: activeConfig, draft: draftConfig, revision: 2 }; }
  };

  const operationsStore = {
    async listPersistentCalls(aiCfg) {
      return summarizePersistentCalls([
        {
          provider: 'gemini',
          model: 'gemini-2.5-flash',
          prompt_tokens: 4_500_000,
          completion_tokens: 4_500_000,
          total_tokens: 9_000_000,
          latency_ms: 300,
          success: true,
          created_at: new Date().toISOString()
        }
      ], aiCfg);
    },
    async audit(entry) { audits.push(entry); }
  };

  const hub = createNotificationHub();
  const baseDeps = {
    store: { sessions: {} },
    runtimeAI: () => ({ provider: 'gemini', model: 'gemini-2.5-flash', fallbackModels: [] }),
    readinessCheck: async () => ({ ok: true, status: 'ready', checks: [] }),
    adminConfig,
    operationsStore,
    aiBudgetGate: null,
    notificationHub: hub
  };

  // 1. Reject duplicate provider/model rules
  {
    const req = makeReq('PUT', '/api/dashboard/metrics/budgets', {
      monthlyBudgets: [
        { provider: 'gemini', model: 'gemini-2.5-flash', amountUsd: 10 },
        { provider: 'gemini', model: 'gemini-2.5-flash', amountUsd: 20 }
      ]
    });
    const res = makeRes();
    await handleDashboardRuntimeRoutes({ ...baseDeps, req, res, u: new URL('http://localhost/api/dashboard/metrics/budgets') });
    assert.equal(res.status, 400);
    assert.equal(res.json().error, 'duplicate_budget_rule');
  }

  // 2. Save & publish valid budget rules (one triggering 90% warning, one muted)
  {
    const req = makeReq('PUT', '/api/dashboard/metrics/budgets', {
      monthlyBudgets: [
        { provider: 'gemini', model: 'gemini-2.5-flash', amountUsd: 10, warnPercent: 80, criticalPercent: 95, notifyEnabled: true },
        { provider: 'openai', model: 'gpt-4.1', amountUsd: 50, warnPercent: 75, criticalPercent: 95, notifyEnabled: false }
      ],
      publishNow: true
    });
    const res = makeRes();
    await handleDashboardRuntimeRoutes({ ...baseDeps, req, res, u: new URL('http://localhost/api/dashboard/metrics/budgets') });
    assert.equal(res.status, 200);
    const body = res.json();
    assert.equal(body.ok, true);
    assert.equal(body.published, true);
    assert.equal(body.monthlyBudgets.length, 2);
    assert.equal(activeConfig.ai.monthlyBudgets.length, 2);
    assert.equal(audits.length, 1);
    assert.equal(audits[0].action, 'ai_budgets_updated');
  }

  // 3. GET /api/dashboard/metrics returns budgetSummary and emits deduplicated alert
  {
    const req1 = makeReq('GET', '/api/dashboard/metrics');
    const res1 = makeRes();
    await handleDashboardRuntimeRoutes({ ...baseDeps, req: req1, res: res1, u: new URL('http://localhost/api/dashboard/metrics') });
    assert.equal(res1.status, 200);
    const data = res1.json();
    assert.equal(data.budgetSummary.alertCount, 1);
    assert.equal(data.budgetSummary.budgets[0].status, 'warning');
    assert.equal(hub.getRecent({ role: 'admin' }).length, 1);
    assert.equal(hub.getRecent({ role: 'admin' })[0].view, 'metrics');

    // Second fetch within dedupe window must NOT duplicate alert
    const req2 = makeReq('GET', '/api/dashboard/metrics');
    const res2 = makeRes();
    await handleDashboardRuntimeRoutes({ ...baseDeps, req: req2, res: res2, u: new URL('http://localhost/api/dashboard/metrics') });
    assert.equal(hub.getRecent({ role: 'admin' }).length, 1);
  }
});
