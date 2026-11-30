import { json, readBody, NOT_HANDLED } from './utils.mjs';
import { aiQualityStore as defaultAiQualityStore } from '../ai/quality-store.mjs';
import { knowledgeVectorIndex as defaultKnowledgeVectorIndex } from '../ai/vector-index.mjs';
import { resolveTierModels } from '../model-router.mjs';
import { listKnowledgeBases, getKnowledgeBaseContentSync } from '../knowledge-bases.mjs';

function isAdminRole(authContext = {}) {
  return String(authContext?.role || '').toLowerCase() === 'admin';
}

async function loadHydratedKnowledgeBases() {
  const list = await listKnowledgeBases();
  return list
    .map(kb => {
      const doc = getKnowledgeBaseContentSync(kb.id);
      const content = typeof doc === 'string' ? doc : String(doc?.content || '');
      return {
        id: kb.id,
        title: kb.title,
        content
      };
    })
    .filter(kb => kb.content.trim());
}

/**
 * Rotas do Motor de IA:
 * - GET  /api/dashboard/ai/quality         (operator)
 * - GET  /api/dashboard/ai/rag-status      (operator)
 * - POST /api/dashboard/ai/rag-reindex     (admin)
 * - GET  /api/dashboard/ai/routing-preview (viewer)
 */
export async function handleAiEngineRoutes({
  req,
  res,
  u,
  adminConfig = null,
  runtimeAI = null,
  aiQualityStore = defaultAiQualityStore,
  knowledgeVectorIndex = defaultKnowledgeVectorIndex,
  authContext = {}
}) {
  const pathname = u.pathname;
  if (!pathname.startsWith('/api/dashboard/ai/')) {
    return NOT_HANDLED;
  }

  const botConfig = adminConfig?.active || adminConfig?.getActiveConfig?.() || {};
  const activeAiConfig = botConfig?.ai || {};
  const rt = typeof runtimeAI === 'function' ? (runtimeAI() || {}) : {};

  if (req.method === 'GET' && pathname === '/api/dashboard/ai/routing-preview') {
    const provider = String(u.searchParams.get('provider') || activeAiConfig.activeProvider || rt.provider || 'gemini').trim();
    const model = String(u.searchParams.get('model') || activeAiConfig.activeModel || rt.model || '').trim();
    const liteModel = u.searchParams.has('liteModel')
      ? String(u.searchParams.get('liteModel') || '').trim()
      : String(activeAiConfig.liteModel || '').trim();
    const proModel = u.searchParams.has('proModel')
      ? String(u.searchParams.get('proModel') || '').trim()
      : String(activeAiConfig.proModel || '').trim();
    const openrouterFreeOnly = u.searchParams.has('openrouterFreeOnly')
      ? u.searchParams.get('openrouterFreeOnly') !== 'false'
      : activeAiConfig.openrouterFreeOnly !== false;

    const tiers = resolveTierModels({
      provider,
      configuredModel: model,
      liteModel,
      proModel,
      openrouterFreeOnly
    });

    return json(res, 200, {
      ok: true,
      autoRouting: activeAiConfig.autoRouting !== false,
      tiers
    });
  }

  if (req.method === 'GET' && pathname === '/api/dashboard/ai/quality') {
    const rawPeriod = String(u.searchParams.get('period') || '7d').trim().toLowerCase();
    const period = ['24h', '7d', '30d'].includes(rawPeriod) ? rawPeriod : '7d';
    const includeSim = u.searchParams.get('includeSim') === 'true';

    const summary = aiQualityStore.getSummary({
      period,
      pricingRates: activeAiConfig.pricingRates || [],
      includeSim
    });
    const tiers = resolveTierModels({
      provider: activeAiConfig.activeProvider || rt.provider || 'gemini',
      configuredModel: activeAiConfig.activeModel || rt.model || '',
      liteModel: activeAiConfig.liteModel || '',
      proModel: activeAiConfig.proModel || '',
      openrouterFreeOnly: activeAiConfig.openrouterFreeOnly !== false
    });

    return json(res, 200, {
      ok: true,
      ...summary,
      routing: {
        autoRouting: activeAiConfig.autoRouting !== false,
        semanticSummaryEnabled: activeAiConfig.semanticSummaryEnabled !== false,
        tiers
      }
    });
  }

  if (req.method === 'GET' && pathname === '/api/dashboard/ai/rag-status') {
    const knowledgeBases = await loadHydratedKnowledgeBases();
    const status = knowledgeVectorIndex.getStatus({ knowledgeBases, botConfig });
    return json(res, 200, { ok: true, status });
  }

  if (req.method === 'POST' && pathname === '/api/dashboard/ai/rag-reindex') {
    if (!isAdminRole(authContext)) {
      return json(res, 403, {
        ok: false,
        error: 'dashboard_role_not_authorized',
        requiredRole: 'admin',
        message: 'Apenas administradores podem reindexar os vetores da base de conhecimento.'
      });
    }
    let body;
    try {
      body = await readBody(req);
    } catch {
      body = {};
    }
    const force = body?.force === true;
    const knowledgeBases = await loadHydratedKnowledgeBases();
    const result = await knowledgeVectorIndex.reindexKnowledgeBases(knowledgeBases, {
      botConfig,
      force
    });
    const status = knowledgeVectorIndex.getStatus({ knowledgeBases, botConfig });
    if (!result.ok) {
      return json(res, 400, {
        ok: false,
        error: result.reason || 'rag_reindex_unavailable',
        message: 'Ative os Embeddings Vetoriais e configure um provedor (Gemini ou OpenAI) antes de reindexar.',
        result,
        status
      });
    }
    return json(res, 200, { ok: true, result, status });
  }

  return NOT_HANDLED;
}
