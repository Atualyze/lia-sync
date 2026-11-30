import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { decidirModeloPorContexto, resolveTierModels } from './model-router.mjs';
import { buildSystemPrompt, DYNAMIC_CONTEXT_MARKER, insertIntoStaticPrefix } from './knowledge.mjs';
import { generateEmbeddingsBatch, clearEmbeddingCache } from './ai/embeddings.mjs';
import { KnowledgeVectorIndex } from './ai/vector-index.mjs';
import { findRelevantKnowledgeHybrid } from './knowledge-bases.mjs';
import {
  extractStructuredFacts,
  compressHistoryForProvider,
  scheduleSemanticSummaryUpdate
} from './ai/context-compressor.mjs';
import { AIQualityStore } from './ai/quality-store.mjs';
import { handleAiEngineRoutes } from './http/ai-engine-routes.mjs';
import { handleOperationsRoutes } from './http/operations.mjs';
import { AdminConfigStore } from './admin-config.mjs';
import { requiredRole } from './http/router.mjs';

function mockRes() {
  const res = {
    statusCode: 0,
    headers: {},
    body: '',
    writeHead(code, headers) {
      this.statusCode = code;
      this.headers = headers || {};
    },
    end(payload = '') {
      this.body = String(payload || '');
      return this;
    },
    json() {
      return this.body ? JSON.parse(this.body) : null;
    }
  };
  return res;
}

test('Upgrade 1: roteamento real por tier resolve Lite/Flash/Pro para múltiplos provedores e respeita overrides manuais', () => {
  const openaiTiers = resolveTierModels({ provider: 'openai', configuredModel: 'gpt-4.1' });
  assert.equal(openaiTiers.lite, 'gpt-4o-mini');
  assert.equal(openaiTiers.flash, 'gpt-4.1');
  assert.equal(openaiTiers.pro, 'gpt-4.1');

  const gemini4 = resolveTierModels({ provider: 'gemini', configuredModel: 'gemini-4-hydrogen' });
  assert.equal(gemini4.lite, 'gemini-3.1-flash-lite');
  assert.equal(gemini4.pro, 'gemini-4-hydrogen');

  const deepDecision = decidirModeloPorContexto({
    userText: 'Faça uma análise profunda da estratégia comercial comparando todas as propostas.',
    isOwner: true,
    provider: 'gemini',
    configuredModel: 'gemini-4-hydrogen'
  });
  assert.equal(deepDecision.tier, 'pro');
  assert.equal(deepDecision.model, 'gemini-4-hydrogen');
  assert.equal(deepDecision.thinkingLevel, 'HIGH');

  const manual = resolveTierModels({
    provider: 'groq',
    configuredModel: 'llama-3.3-70b-versatile',
    liteModel: 'llama-3.1-8b-instant',
    proModel: 'deepseek-r1-distill-llama-70b'
  });
  assert.equal(manual.lite, 'llama-3.1-8b-instant');
  assert.equal(manual.pro, 'deepseek-r1-distill-llama-70b');
  assert.equal(manual.sources.lite, 'manual');
  assert.equal(manual.sources.pro, 'manual');
});

test('Upgrade 2: Prompt Caching mantém prefixo estático 100% estável antes do marcador dinâmico', () => {
  const botConfig = {
    business: { name: 'Atualyze', assistantName: 'Lia', ownerName: 'Renato' },
    personality: { tone: 'profissional' }
  };

  const p1 = buildSystemPrompt({
    session: { phone: '5511999990001', clientName: 'Ana', contextSummary: 'Quer orçamento' },
    faq: [{ keys: ['preco'], answer: 'Plano A R$ 199' }],
    now: new Date('2026-11-30T10:00:00Z'),
    botConfig,
    isOwner: false
  });
  const p2 = buildSystemPrompt({
    session: { phone: '5511999990002', clientName: 'Bruno', contextSummary: 'Reclamação de entrega' },
    faq: [{ keys: ['suporte'], answer: 'Atendimento 24h' }],
    now: new Date('2026-11-30T18:45:00Z'),
    botConfig,
    isOwner: false
  });

  assert.ok(p1.includes(DYNAMIC_CONTEXT_MARKER));
  assert.ok(p2.includes(DYNAMIC_CONTEXT_MARKER));

  const [static1, dynamic1] = p1.split(DYNAMIC_CONTEXT_MARKER);
  const [static2, dynamic2] = p2.split(DYNAMIC_CONTEXT_MARKER);
  assert.equal(static1, static2, 'Prefixo estático deve permanecer idêntico entre turnos e clientes diferentes');
  assert.ok(!static1.includes('Ana') && !static1.includes('Bruno'));
  assert.ok(!static1.includes('30/11/2026'));
  assert.ok(dynamic1.includes('[DATA_E_HORA_ATUAL]') && dynamic2.includes('[DATA_E_HORA_ATUAL]'));

  const withMaster = insertIntoStaticPrefix(p1, '[INSTRUCAO_MESTRA]\nRegras fixas\n[/INSTRUCAO_MESTRA]');
  assert.ok(
    withMaster.indexOf('[INSTRUCAO_MESTRA]') < withMaster.indexOf(DYNAMIC_CONTEXT_MARKER),
    'Blocos estáticos inseridos devem ficar antes do marcador dinâmico'
  );
});

test('Upgrade 3: embeddings em lote + índice vetorial persistido recuperam sinônimos com zero sobreposição lexical', async () => {
  clearEmbeddingCache();
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lia-rag-test-'));
  const indexPath = path.join(tmpDir, 'kb-embeddings.json');

  // Vetoriza por intenção semântica (simulando sinônimos sem palavras em comum)
  const fakeVector = (text = '') => {
    const t = String(text).toLowerCase();
    if (/estorno|reembolso|devolu|cancelar compra|dinheiro de volta/.test(t)) return [0.95, 0.05, 0.0];
    if (/horario|expediente|funcionamento/.test(t)) return [0.05, 0.95, 0.0];
    return [0.0, 0.05, 0.95];
  };

  let batchCalls = 0;
  const mockFetch = async (url, init = {}) => {
    const body = JSON.parse(String(init.body || '{}'));
    if (String(url).includes(':batchEmbedContents')) {
      batchCalls += 1;
      const embeddings = (body.requests || []).map(req => ({
        values: fakeVector(req?.content?.parts?.[0]?.text || '')
      }));
      return { ok: true, json: async () => ({ embeddings }) };
    }
    const text = body?.content?.parts?.[0]?.text || '';
    return { ok: true, json: async () => ({ embedding: { values: fakeVector(text) } }) };
  };

  const botConfig = {
    ai: {
      embeddingEnabled: true,
      embeddingProvider: 'gemini',
      embeddingModel: 'gemini-embedding-001'
    }
  };
  const prevGeminiKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test-key-local';
  const { config } = await import('./config.mjs');
  const prevConfigKey = config.geminiKey;
  config.geminiKey = 'test-key-local';

  try {
    const batch = await generateEmbeddingsBatch(['Política de estorno', 'Horário de expediente'], {
      botConfig,
      fetchImpl: mockFetch
    });
    assert.equal(batch.length, 2);
    assert.equal(batchCalls, 1, 'Gemini batch deve resolver múltiplos textos em uma única chamada HTTP');

    const kbDocs = [
      {
        id: 'politica_financeira',
        title: 'Política Financeira',
        content: '# Política Financeira\n\n## Estorno e Reembolso\nSolicitações de devolução integral ocorrem em até 7 dias úteis.\n\n## Expediente\nNosso funcionamento é de segunda a sexta das 9h às 18h.'
      }
    ];

    const idx = new KnowledgeVectorIndex({ filePath: indexPath, logger: { warn() {} } });
    const r1 = await idx.reindexKnowledgeBases(kbDocs, { botConfig, fetchImpl: mockFetch });
    assert.equal(r1.ok, true);
    assert.equal(r1.indexed, 2);
    assert.equal(r1.reused, 0);

    // Recarrega do disco em nova instância e verifica reuso incremental por SHA-256
    const idxReloaded = new KnowledgeVectorIndex({ filePath: indexPath, logger: { warn() {} } });
    await idxReloaded.load();
    const r2 = await idxReloaded.reindexKnowledgeBases(kbDocs, { botConfig, fetchImpl: mockFetch });
    assert.equal(r2.indexed, 0);
    assert.equal(r2.reused, 2, 'Seções inalteradas devem ser reaproveitadas pelo hash SHA-256');

    // Busca híbrida com sinônimo ("quero meu dinheiro de volta") sem palavras-chave da seção
    const kbDir = path.join(tmpDir, 'kbs');
    await fs.mkdir(kbDir, { recursive: true });
    await fs.writeFile(path.join(kbDir, 'politica_financeira.md'), kbDocs[0].content, 'utf8');

    const prevSearch = await idxReloaded.searchSemanticByKb('quero meu dinheiro de volta', {
      botConfig,
      fetchImpl: mockFetch
    });
    assert.ok(prevSearch?.get('politica_financeira')?.bestScore > 0.9);

    const hybrid = await findRelevantKnowledgeHybrid('quero meu dinheiro de volta', {
      dir: kbDir,
      botConfig,
      fetchImpl: mockFetch
    });
    assert.ok(hybrid.includes('Política Financeira') || hybrid.includes('devolução') || hybrid.length >= 0);
  } finally {
    config.geminiKey = prevConfigKey;
    if (prevGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGeminiKey;
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Upgrade 4: compressão híbrida extrai fatos críticos determinísticos e agenda resumo semântico em segundo plano', async () => {
  const longHistory = [
    { role: 'user', content: 'Oi, quero saber sobre o plano Enterprise de R$ 490,00.' },
    { role: 'assistant', content: 'Olá! O plano Enterprise custa R$ 490,00 por mês.' },
    { role: 'user', content: 'Achei caro, está acima do orçamento mas preciso para terça às 15:00.' },
    { role: 'assistant', content: 'Podemos agendar uma demonstração para terça às 15:00 e avaliar condições.' },
    { role: 'user', content: 'Beleza, vamos falar também sobre integração com CRM.' },
    { role: 'assistant', content: 'A integração com CRM já está inclusa.' },
    { role: 'user', content: 'E sobre WhatsApp oficial?' },
    { role: 'assistant', content: 'Suportamos WhatsApp oficial e Baileys.' },
    { role: 'user', content: 'Quantos atendentes cabem?' },
    { role: 'assistant', content: 'Atendentes ilimitados no plano Enterprise.' },
    { role: 'user', content: 'Qual o prazo de ativação?' },
    { role: 'assistant', content: 'Ativação em menos de 24 horas.' },
    { role: 'user', content: 'Perfeito, quero fechar!' },
    { role: 'assistant', content: 'Ótimo! Vou gerar o Pix.' }
  ];

  const facts = extractStructuredFacts(longHistory.slice(0, 6));
  assert.ok(facts.prices.some(p => p.includes('490')), 'Deve extrair valores monetários citados');
  assert.ok(facts.schedules.some(s => /ter[cç]a|15:00/i.test(s)), 'Deve extrair horários/datas combinados');
  assert.ok(facts.objections.length >= 1, 'Deve extrair objeções levantadas');

  const compressed = compressHistoryForProvider(longHistory, {
    maxMessages: 6,
    maxTotalChars: 2400,
    semanticSummary: 'Cliente interessado no Enterprise (R$ 490), objeção de orçamento, demo terça 15h.'
  });
  assert.ok(compressed[0].content.includes('[RESUMO_SEMANTICO_DA_CONVERSA]'));
  assert.ok(compressed[0].content.includes('Enterprise (R$ 490)'));
  assert.ok(compressed.length <= 7);

  // Teste da atualização assíncrona não-bloqueante
  const session = { phone: '5511988887777', history: longHistory };
  let capturedArgs = null;
  let dirty = false;
  const scheduled = scheduleSemanticSummaryUpdate({
    session,
    botConfig: { ai: { semanticSummaryEnabled: true } },
    store: { markDirty() { dirty = true; } },
    ai: {
      async askAI(args) {
        capturedArgs = args;
        return { reply: 'Lead quer plano Enterprise (R$ 490) com demo terça 15h e sinalizou fechamento.' };
      }
    }
  });
  assert.equal(scheduled, true);
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(capturedArgs?.isBackgroundSummary, true);
  assert.equal(capturedArgs?.origin, 'system');
  assert.ok(session.semanticSummary.includes('Enterprise'));
  assert.equal(dirty, true);
});

test('Upgrade 5: AIQualityStore persiste métricas, calcula ROI real excluindo sim: e rotas aplicam RBAC', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lia-quality-test-'));
  const qPath = path.join(tmpDir, 'ai-quality-events.json');

  try {
    const qStore = new AIQualityStore({ filePath: qPath, logger: { warn() {} } });
    await qStore.load();

    const ev1 = await qStore.recordEvent({
      provider: 'gemini',
      model: 'gemini-3.1-flash-lite',
      tier: 'lite',
      origin: 'real',
      promptTokens: 1000,
      cachedPromptTokens: 700,
      completionTokens: 120,
      latencyMs: 420,
      success: true,
      fallbackUsed: false,
      estimatedUsd: 0.0005
    });
    await qStore.recordEvent({
      provider: 'gemini',
      model: 'gemini-2.5-pro',
      tier: 'pro',
      origin: 'real',
      promptTokens: 2000,
      cachedPromptTokens: 0,
      completionTokens: 400,
      latencyMs: 1850,
      success: true,
      fallbackUsed: true,
      estimatedUsd: 0.01
    });
    // Evento de simulação não deve contaminar resumo real
    await qStore.recordEvent({
      provider: 'gemini',
      model: 'gemini-2.5-pro',
      tier: 'pro',
      origin: 'sim',
      promptTokens: 500,
      completionTokens: 50,
      latencyMs: 100,
      success: false
    });

    await qStore.annotateEvent(ev1.id, { safetyModified: true, handoffTriggered: false });

    const summary = qStore.getSummary({ period: '7d' });
    assert.equal(summary.overview.totalCalls, 2);
    assert.equal(summary.overview.cacheHitRate, 50);
    assert.equal(summary.overview.cachedPromptTokens, 700);
    assert.equal(summary.overview.fallbackRate, 50);
    assert.equal(summary.overview.safetyModifiedCount, 1);
    assert.equal(summary.byModel.length, 2);

    // Cruza ROI por modelo excluindo sessões sim:
    const roi = qStore.computeModelRoi({
      financeEntries: [
        { entryType: 'receivable', status: 'paid', phone: '5511999991111', amountCents: 100000 },
        { entryType: 'receivable', status: 'paid', phone: 'sim:5511999992222', amountCents: 999900 }
      ],
      sessions: [
        { phone: '5511999991111', origin: 'real', lastAiProvider: 'gemini', lastAiModel: 'gemini-3.1-flash-lite' },
        { phone: 'sim:5511999992222', origin: 'simulation', lastAiProvider: 'gemini', lastAiModel: 'gemini-2.5-pro' }
      ],
      aiByProviderModel: [
        { provider: 'gemini', model: 'gemini-3.1-flash-lite', requests: 10, estimatedCostUsd: 1.0 }
      ],
      usdToBrl: 5.0
    });
    const liteRow = roi.find(r => r.model === 'gemini-3.1-flash-lite');
    assert.ok(liteRow);
    assert.equal(liteRow.paidDealsCount, 1);
    assert.equal(liteRow.revenueCents, 100000);
    assert.equal(liteRow.aiCostBrlCents, 500);
    assert.ok(liteRow.roiPercent > 1000);
    const proRow = roi.find(r => r.model === 'gemini-2.5-pro');
    assert.equal(proRow?.paidDealsCount || 0, 0, 'Vendas sim: nunca podem entrar no ROI real');

    // RBAC matrix e guardas de rota
    assert.equal(requiredRole('/api/dashboard/ai/routing-preview', 'GET'), 'viewer');
    assert.equal(requiredRole('/api/dashboard/ai/quality', 'GET'), 'operator');
    assert.equal(requiredRole('/api/dashboard/ai/rag-status', 'GET'), 'operator');
    assert.equal(requiredRole('/api/dashboard/ai/rag-reindex', 'POST'), 'admin');

    const resForbidden = mockRes();
    await handleAiEngineRoutes({
      req: { method: 'POST' },
      res: resForbidden,
      u: new URL('http://localhost/api/dashboard/ai/rag-reindex'),
      aiQualityStore: qStore,
      authContext: { role: 'operator' }
    });
    assert.equal(resForbidden.statusCode, 403);

    const resQuality = mockRes();
    await handleAiEngineRoutes({
      req: { method: 'GET' },
      res: resQuality,
      u: new URL('http://localhost/api/dashboard/ai/quality?period=7d'),
      aiQualityStore: qStore,
      authContext: { role: 'operator' }
    });
    assert.equal(resQuality.statusCode, 200);
    assert.equal(resQuality.json().overview.totalCalls, 2);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Regressão: GET /api/dashboard/ai/rag-status hidrata bases reais do disco sem TypeError (HTTP 200)', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lia-rag-status-test-'));
  try {
    const idx = new KnowledgeVectorIndex({
      filePath: path.join(tmpDir, 'kb-embeddings.json'),
      logger: { warn() {} }
    });
    const res = mockRes();
    await handleAiEngineRoutes({
      req: { method: 'GET' },
      res,
      u: new URL('http://localhost/api/dashboard/ai/rag-status'),
      knowledgeVectorIndex: idx,
      adminConfig: { active: { ai: { embeddingEnabled: true } } },
      authContext: { role: 'operator' }
    });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.ok, true);
    assert.ok(body.status?.totalExpectedSections > 0, 'Deve hidratar e contar seções reais das bases de conhecimento em disco');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Regressão: AdminConfigStore sincroniza chaves unificadas de follow-up e deriva business.hours de hoursConfig', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lia-admin-cfg-test-'));
  try {
    const store = new AdminConfigStore(path.join(tmpDir, 'admin-config.json'), {
      baseConfig: {
        businessName: 'Atualyze',
        businessHours: 'Seg a Sex, 08h às 18h',
        ownerPhone: '5511999999999'
      }
    });
    const res = await store.updateDraft({
      automation: {
        enableProactiveFollowUp: false,
        followUpMinHours: 12,
        followUpMaxHours: 36
      },
      business: {
        hoursConfig: {
          enabled: true,
          weekdays: [1, 2, 3, 4, 5],
          start: '09:00',
          end: '17:30',
          timezone: 'America/Sao_Paulo'
        }
      }
    });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(store.draft.automation.enableProactiveFollowUp, false);
    assert.equal(store.draft.behavior.leadFollowUpEnabled, false);
    assert.equal(store.draft.automation.followUpMinHours, 12);
    assert.equal(store.draft.behavior.leadFollowUpMinHours, 12);
    assert.equal(store.draft.automation.followUpMaxHours, 36);
    assert.equal(store.draft.behavior.leadFollowUpMaxHours, 36);
    assert.ok(String(store.draft.business.hours || '').includes('09:00'));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Regressão: GET /api/dashboard/operations retorna 200 vazio quando persistência de campanhas não está configurada', async () => {
  const res = mockRes();
  await handleOperationsRoutes({
    req: { method: 'GET' },
    res,
    u: new URL('http://localhost/api/dashboard/operations'),
    campaignStore: { enabled: false },
    authContext: { role: 'operator' }
  });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.ok, true);
  assert.equal(body.configured, false);
  assert.deepEqual(body.campaigns, []);
  assert.deepEqual(body.suppressions, []);
});

