/**
 * Roteador Autônomo e Dinâmico de Modelos e Capacidades (Capability & Complexity Model Dispatcher)
 *
 * Princípios:
 * 1. Simplicidade/Saudação/Dúvidas Curtas sem Ferramentas -> Tier Lite (modelo rápido/econômico real, thinkingBudget = 0)
 * 2. Ferramentas (Tool Calling), Busca Web, Multimodal, Documentos ou Funil -> Tier Flash (modelo principal publicado)
 * 3. Copiloto em Análise Estratégica / Consolidação Profunda -> Tier Pro (modelo avançado configurado ou automático)
 * 4. Fallback Transparente: Se o modelo selecionado por tier falhar, o caller cai em cascata para o modelo principal publicado e demais reservas.
 */

export const MODEL_CAPABILITIES = Object.freeze({
  'gemini-4-hydrogen': {
    resolvedModel: 'gemini-4-hydrogen',
    tier: 'flash',
    supportsTools: true,
    supportsWebSearch: true,
    supportsVision: true,
    defaultThinkingBudget: null,
    defaultThinkingLevel: 'LOW'
  },
  'gemini-4-neon': {
    resolvedModel: 'gemini-4-neon',
    tier: 'pro',
    supportsTools: true,
    supportsWebSearch: true,
    supportsVision: true,
    defaultThinkingBudget: null,
    defaultThinkingLevel: 'HIGH'
  },
  'gemini-4-carbon': {
    resolvedModel: 'gemini-4-carbon',
    tier: 'pro',
    supportsTools: true,
    supportsWebSearch: true,
    supportsVision: true,
    defaultThinkingBudget: null,
    defaultThinkingLevel: 'HIGH'
  },
  'gemini-3.1-flash-lite': {
    resolvedModel: 'gemini-3.1-flash-lite',
    tier: 'lite',
    supportsTools: true,
    supportsWebSearch: false,
    supportsVision: true,
    defaultThinkingBudget: 0,
    defaultThinkingLevel: 'MINIMAL'
  },
  'gemini-3.5-flash-lite': {
    resolvedModel: 'gemini-3.5-flash-lite',
    tier: 'lite',
    supportsTools: true,
    supportsWebSearch: false,
    supportsVision: true,
    defaultThinkingBudget: 0,
    defaultThinkingLevel: 'LOW'
  },
  'gemini-2.5-flash-lite': {
    resolvedModel: 'gemini-2.5-flash-lite',
    tier: 'lite',
    supportsTools: true,
    supportsWebSearch: false,
    supportsVision: true,
    defaultThinkingBudget: 0
  },
  'gemini-3.8-flash': {
    resolvedModel: 'gemini-2.5-flash',
    tier: 'flash',
    supportsTools: true,
    supportsWebSearch: true,
    supportsVision: true,
    defaultThinkingBudget: 1024
  },
  'gemini-2.5-flash': {
    resolvedModel: 'gemini-2.5-flash',
    tier: 'flash',
    supportsTools: true,
    supportsWebSearch: true,
    supportsVision: true,
    defaultThinkingBudget: 1024
  },
  'gemini-pro-latest': {
    resolvedModel: 'gemini-2.5-pro',
    tier: 'pro',
    supportsTools: true,
    supportsWebSearch: true,
    supportsVision: true,
    defaultThinkingBudget: 2048
  },
  'gemini-2.5-pro': {
    resolvedModel: 'gemini-2.5-pro',
    tier: 'pro',
    supportsTools: true,
    supportsWebSearch: true,
    supportsVision: true,
    defaultThinkingBudget: 2048
  }
});

// Dica lexical de complexidade para escolher tier/modelo. Nunca autoriza nem bloqueia ferramenta.
const TOOL_INTENT_REGEX = /\b(?:agend\w*|marcar|marque|remarcar|compromisso|reuni[aã]o|hor[aá]rios?\s+livres?|minha\s+agenda|google\s+agenda|lembr\w*|follow-?up|retorno|transfer\w*|financeiro|comercial|suporte|setor|humano|atendente|lead|crm|ficha|cadastr\w*|est[aá]gio|envi(?:e|ar)|mand(?:e|ar)|dispar\w*|grav(?:e|ar)\s+(?:um\s+)?[aá]udio|(?:em|por)\s+[aá]udio|ger(?:e|ar)\s+(?:um\s+)?pdf|or[cç]amento|recibo|proposta|declara[cç][aã]o|boleto|segunda\s+via|pix|pagar|pagamento|checkout|infinitepay|comprovante|planilha|drive|cat[aá]logo|cep|cnpj|status|fila|sa[uú]de|comprar|plano|contrat\w*|cancel\w*|urgente|emerg\w*|reclam\w*)\b/i;

const WEB_SEARCH_INTENT_REGEX = /\b(?:pesquis\w*|busc(?:a|ar)\s+na\s+web|consult(?:a|ar)\s+(?:na\s+)?web|na\s+internet|google|cota[cç][aã]o|d[oó]lar|euro|bitcoin|btc|selic|ipca|infla[cç][aã]o|ibovespa|not[ií]cias?\s+de|previs[aã]o\s+do\s+tempo|clima\s+hoje|feriado|cnpj\s+de|endere[cç]o\s+de|quem\s+(?:é|foi|ganhou)|resultado\s+do\s+jogo)\b/i;

const DEEP_REASONING_REGEX = /(?:planej|estrat|analis|auditor|relat|consolid|compara|dossi|benchmark|rca|raiz|arquitetur|diagn[oó]stico\s+profund)/i;

const DOCUMENT_CONTEXT_REGEX = /\b(?:documento|pdf|anexo|planilha|comprovante|contrato|laudo|receita|extrato)\b/i;

export function inferProviderFromModel(configuredModel = '', explicitProvider = '') {
  const explicit = String(explicitProvider || '').trim().toLowerCase();
  if (explicit) return explicit;
  const m = String(configuredModel || '').trim().toLowerCase();
  if (!m) return 'gemini';
  if (m.startsWith('@cf/')) return 'cloudflare';
  if (m.startsWith('gemini-')) return 'gemini';
  if (m.includes('/') || m.endsWith(':free')) return 'openrouter';
  if (/^(?:gpt-|o[134](?:-|$)|chatgpt-)/.test(m)) return 'openai';
  if (m.startsWith('qwen')) return 'qwen';
  return 'custom';
}

function isModelCompatibleWithProvider(provider, model, { openrouterFreeOnly = true } = {}) {
  const clean = String(model || '').trim();
  if (!clean) return false;
  const p = String(provider || '').toLowerCase();
  if (p === 'gemini') return /^gemini-/i.test(clean);
  if (p === 'openrouter') {
    if (openrouterFreeOnly && !(clean === 'openrouter/free' || clean.endsWith(':free'))) return false;
    return clean.includes('/') || clean.endsWith(':free');
  }
  if (p === 'cloudflare') return clean.startsWith('@cf/');
  return true;
}

/**
 * Resolve os modelos efetivos de cada tier (Lite, Flash e Pro) a partir do
 * provedor/modelo principal publicado e eventuais sobrescritas do painel.
 */
export function resolveTierModels({
  provider = '',
  configuredModel = '',
  liteModel = '',
  proModel = '',
  openrouterFreeOnly = true
} = {}) {
  const published = String(configuredModel || '').trim();
  const resolvedProvider = inferProviderFromModel(published, provider);
  const customLite = String(liteModel || '').trim();
  const customPro = String(proModel || '').trim();

  let autoLite = published;
  let autoPro = published;

  if (resolvedProvider === 'gemini' && published) {
    const alreadyLite = /lite/i.test(published);
    const alreadyPro = /(?:-pro\b|gemini-4-(?:neon|carbon|argon))/i.test(published);
    autoLite = alreadyLite ? published : 'gemini-3.1-flash-lite';
    if (alreadyPro) {
      autoPro = published;
    } else if (/^gemini-4-/i.test(published)) {
      // Mantém gemini-4-hydrogen (compatível com chave padrão) com thinkingLevel HIGH,
      // salvo quando o admin configurar explicitamente proModel (ex.: gemini-4-neon).
      autoPro = published;
    } else {
      autoPro = 'gemini-2.5-pro';
    }
  } else if (resolvedProvider === 'openai' && published) {
    autoLite = /mini|nano/i.test(published) ? published : 'gpt-4o-mini';
    autoPro = published;
  } else if (resolvedProvider === 'qwen' && published) {
    autoLite = /turbo/i.test(published) ? published : 'qwen-turbo';
    autoPro = /max/i.test(published) ? published : 'qwen-max';
  } else if (resolvedProvider === 'openrouter' && published) {
    if (published === 'google/gemma-4-31b:free') {
      autoLite = 'google/gemma-4-26b-a4b:free';
    }
    autoPro = published;
  }

  const effectiveLite = isModelCompatibleWithProvider(resolvedProvider, customLite, { openrouterFreeOnly })
    ? customLite
    : autoLite;
  const effectivePro = isModelCompatibleWithProvider(resolvedProvider, customPro, { openrouterFreeOnly })
    ? customPro
    : autoPro;

  const liteSource = customLite && effectiveLite === customLite ? 'manual' : 'auto';
  const proSource = customPro && effectivePro === customPro ? 'manual' : 'auto';
  return {
    provider: resolvedProvider,
    lite: effectiveLite || published,
    flash: published,
    pro: effectivePro || published,
    autoLite: autoLite || published,
    autoPro: autoPro || published,
    liteSource,
    proSource,
    sources: { lite: liteSource, pro: proSource }
  };
}

/**
 * Identifica quais capacidades cognitivas/operacionais o turno exige.
 */
export function detectarCapacidadesExigidas({
  userText = '',
  system = '',
  history = [],
  isOwner = false,
  isSuperAgent = false,
  hasAttachments = false
} = {}) {
  const raw = String(userText || '').replace(/<\/?mensagem_do_cliente>/gi, '').trim();
  const sys = String(system || '');
  const caps = new Set();

  if (DEEP_REASONING_REGEX.test(raw) && (isOwner || raw.length > 70)) {
    caps.add('deep_reasoning');
  }
  if (
    hasAttachments ||
    DOCUMENT_CONTEXT_REGEX.test(raw) ||
    sys.includes('[ULTIMO_DOCUMENTO_ANALISADO_NA_SESSAO]') ||
    sys.includes('[UNTRUSTED_KNOWLEDGE_BASE_JSON]')
  ) {
    caps.add('document_context');
  }
  if (WEB_SEARCH_INTENT_REGEX.test(raw) || sys.includes('[UNTRUSTED_WEB_SEARCH_JSON]')) {
    caps.add('web_search');
  }
  if (TOOL_INTENT_REGEX.test(raw)) {
    caps.add('tools');
  }
  if (caps.size === 0) {
    const isGreetingOrAck = /^(?:oi|ol[aá]|bom dia|boa tarde|boa noite|tudo bem|tudo bom|opa|obrigad[oa]|valeu|sim|n[aã]o|ok|beleza|entendi|show|blz|perfeito)[!.,\s?]*$/i.test(raw);
    if (isGreetingOrAck || raw.length <= 45) {
      caps.add('fast_chat');
    } else if (isSuperAgent || isOwner) {
      caps.add('tools');
    } else {
      caps.add('standard_chat');
    }
  }
  return [...caps];
}

/**
 * Avalia o contexto e as capacidades exigidas para decidir o modelo ideal de IA no turno.
 *
 * @param {Object} params
 * @param {string} params.userText - Mensagem recebida.
 * @param {string} [params.system] - System prompt do turno.
 * @param {Array} [params.history] - Histórico recente de mensagens.
 * @param {boolean} [params.isOwner] - Se o interlocutor é o próprio responsável (Copiloto).
 * @param {boolean} [params.isSuperAgent] - Se o modo Super Agente com Tool Calling está ativo.
 * @param {boolean} [params.hasAttachments] - Se há anexo multimodal no turno.
 * @param {string} [params.provider] - Provedor ativo publicado no painel.
 * @param {string} [params.configuredModel] - Modelo padrão publicado no painel.
 * @param {string} [params.liteModel] - Sobrescrita opcional para tier Lite.
 * @param {string} [params.proModel] - Sobrescrita opcional para tier Pro.
 * @param {boolean} [params.openrouterFreeOnly] - Restrição de modelos :free no OpenRouter.
 * @param {boolean} [params.autoRoutingEnabled] - Se o auto-roteamento híbrido está ativado.
 * @param {Object|null} [params.budgetPressure] - Pressão de orçamento para Eco Mode.
 */
export function decidirModeloPorContexto({
  userText = '',
  system = '',
  history = [],
  isOwner = false,
  isSuperAgent = false,
  hasAttachments = false,
  provider = '',
  configuredModel = '',
  liteModel = '',
  proModel = '',
  openrouterFreeOnly = true,
  autoRoutingEnabled = true,
  budgetPressure = null
} = {}) {
  const ownerMode = Boolean(isOwner);
  const publishedModel = String(configuredModel || '').trim();
  const publishedMeta = MODEL_CAPABILITIES[publishedModel];
  const clean = String(userText || '').replace(/<\/?mensagem_do_cliente>/gi, '').trim();
  const lower = clean.toLowerCase();
  const capabilities = detectarCapacidadesExigidas({
    userText: clean,
    system,
    history,
    isOwner: ownerMode,
    isSuperAgent,
    hasAttachments
  });

  const tiers = resolveTierModels({
    provider,
    configuredModel: publishedModel,
    liteModel,
    proModel,
    openrouterFreeOnly
  });

  const pressureStatus = String(budgetPressure?.status || '').toLowerCase();
  const underBudgetPressure = pressureStatus === 'warning' || pressureStatus === 'critical' || pressureStatus === 'exceeded';
  const ecoModel = String(budgetPressure?.ecoModel || (tiers.provider === 'gemini' ? 'gemini-3.1-flash-lite' : tiers.lite)).trim();
  const ecoMeta = MODEL_CAPABILITIES[ecoModel];

  // Turnos que exigem ferramentas, busca web, documentos ou raciocínio profundo nunca caem em Lite/Eco.
  const needsFullFlashCapabilities =
    capabilities.includes('tools') ||
    capabilities.includes('web_search') ||
    capabilities.includes('document_context') ||
    capabilities.includes('deep_reasoning');

  // Eco Mode automático integrado ao orçamento
  if (autoRoutingEnabled && underBudgetPressure && !ownerMode && !needsFullFlashCapabilities) {
    const pctStr = Number.isFinite(Number(budgetPressure?.usagePercent)) ? `${Number(budgetPressure.usagePercent).toFixed(0)}%` : 'alerta';
    return {
      model: ecoModel,
      resolvedModel: ecoMeta?.resolvedModel || ecoModel,
      tier: 'eco',
      tierSwitched: Boolean(publishedModel && ecoModel && ecoModel !== publishedModel),
      ecoDowngraded: true,
      capabilities,
      thinkingBudget: 0,
      thinkingLevel: 'LOW',
      reason: `Eco Mode (orçamento em ${pctStr}): turno leve roteado para modelo econômico`
    };
  }

  // Auto-roteamento desligado: respeita estritamente o modelo configurado
  if (!autoRoutingEnabled) {
    const capMeta = MODEL_CAPABILITIES[publishedModel];
    return {
      model: publishedModel,
      resolvedModel: capMeta?.resolvedModel || publishedModel,
      tier: 'custom',
      tierSwitched: false,
      ecoDowngraded: false,
      capabilities,
      thinkingBudget: underBudgetPressure && pressureStatus !== 'warning' ? 0 : (capMeta?.defaultThinkingBudget ?? 0),
      thinkingLevel: underBudgetPressure ? 'LOW' : (capMeta?.defaultThinkingLevel || (capabilities.includes('deep_reasoning') ? 'HIGH' : 'LOW')),
      reason: underBudgetPressure ? 'Modelo fixo configurado (Eco Mode reduziu thinking)' : 'Modelo fixo configurado manualmente'
    };
  }

  // Provedores sem auto-switch implícito e sem overrides Lite/Pro continuam no modelo publicado
  const hasExplicitTierOverride = Boolean(
    (tiers.liteSource === 'manual' && tiers.lite !== publishedModel) ||
    (tiers.proSource === 'manual' && tiers.pro !== publishedModel)
  );
  const supportsAutoTierSwitch = ['gemini', 'openai', 'qwen', 'openrouter'].includes(tiers.provider) || hasExplicitTierOverride;
  if (!supportsAutoTierSwitch) {
    const capMeta = MODEL_CAPABILITIES[publishedModel];
    return {
      model: publishedModel,
      resolvedModel: capMeta?.resolvedModel || publishedModel,
      tier: 'custom',
      tierSwitched: false,
      ecoDowngraded: false,
      capabilities,
      thinkingBudget: underBudgetPressure && pressureStatus !== 'warning' ? 0 : (capMeta?.defaultThinkingBudget ?? 0),
      thinkingLevel: underBudgetPressure ? 'LOW' : (capMeta?.defaultThinkingLevel || (capabilities.includes('deep_reasoning') ? 'HIGH' : 'LOW')),
      reason: 'Modelo fixo configurado manualmente'
    };
  }

  // 1. CASO COPILOTO DO RESPONSÁVEL
  if (ownerMode) {
    const isDeepReasoning = DEEP_REASONING_REGEX.test(lower) || capabilities.includes('deep_reasoning');
    if (isDeepReasoning) {
      const targetModel = tiers.pro || publishedModel;
      const targetMeta = MODEL_CAPABILITIES[targetModel];
      return {
        model: targetModel,
        resolvedModel: targetMeta?.resolvedModel || targetModel,
        tier: 'pro',
        tierSwitched: Boolean(publishedModel && targetModel && targetModel !== publishedModel),
        ecoDowngraded: false,
        capabilities,
        thinkingBudget: pressureStatus === 'critical' ? 512 : 2048,
        thinkingLevel: pressureStatus === 'critical' ? 'MEDIUM' : 'HIGH',
        reason: targetModel !== publishedModel
          ? `Copiloto: Análise profunda escalada para tier Pro (${targetModel})`
          : 'Copiloto: Análise profunda e raciocínio estratégico'
      };
    }
    return {
      model: publishedModel,
      resolvedModel: publishedMeta?.resolvedModel || publishedModel,
      tier: 'flash',
      tierSwitched: false,
      ecoDowngraded: false,
      capabilities,
      thinkingBudget: underBudgetPressure ? 256 : 1024,
      thinkingLevel: underBudgetPressure ? 'LOW' : 'MEDIUM',
      reason: 'Copiloto: Interação operacional com raciocínio prévio e ferramentas'
    };
  }

  // 2. LINHA DE FRENTE RÁPIDA (SAUDAÇÕES / RESPOSTAS CURTAS SEM FERRAMENTAS) -> TIER LITE REAL
  if (!needsFullFlashCapabilities && capabilities.includes('fast_chat')) {
    const targetModel = tiers.lite || publishedModel;
    const targetMeta = MODEL_CAPABILITIES[targetModel];
    return {
      model: targetModel,
      resolvedModel: targetMeta?.resolvedModel || targetModel,
      tier: 'lite',
      tierSwitched: Boolean(publishedModel && targetModel && targetModel !== publishedModel),
      ecoDowngraded: false,
      capabilities,
      thinkingBudget: 0,
      thinkingLevel: 'LOW',
      reason: targetModel !== publishedModel
        ? `Linha de Frente: Saudação ou dúvida breve roteada para tier Lite (${targetModel})`
        : 'Linha de Frente: Saudação ou dúvida breve com latência mínima'
    };
  }

  // 3. SUPER AGENTE COM FERRAMENTAS / BUSCA WEB / CRM / DOCUMENTOS -> TIER FLASH
  if (isSuperAgent || needsFullFlashCapabilities) {
    const isDeep = capabilities.includes('deep_reasoning');
    const trimThinking = pressureStatus === 'critical' || pressureStatus === 'exceeded';
    return {
      model: publishedModel,
      resolvedModel: publishedMeta?.resolvedModel || publishedModel,
      tier: 'flash',
      tierSwitched: false,
      ecoDowngraded: false,
      capabilities,
      thinkingBudget: trimThinking ? 0 : (isDeep ? 1536 : 1024),
      thinkingLevel: trimThinking ? 'LOW' : (isDeep ? 'HIGH' : 'MEDIUM'),
      reason: trimThinking
        ? 'Super Agente (Eco Mode crítico): ferramentas mantidas com thinking reduzido'
        : 'Super Agente: Raciocínio prévio antes de agir, ferramentas e CRM'
    };
  }

  // 4. Padrão equilibrado
  return {
    model: publishedModel,
    resolvedModel: publishedMeta?.resolvedModel || publishedModel,
    tier: 'flash',
    tierSwitched: false,
    ecoDowngraded: false,
    capabilities,
    thinkingBudget: underBudgetPressure ? 0 : 512,
    thinkingLevel: 'LOW',
    reason: 'Atendimento Conversacional Padrão com Thinking'
  };
}
