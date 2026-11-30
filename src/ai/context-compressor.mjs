/**
 * Compressão híbrida de histórico de conversa:
 * 1. Extração determinística instantânea (custo zero) de fatos críticos de turnos antigos
 *    (valores monetários, datas/horários, objeções, decisões e solicitações).
 * 2. Injeção do resumo semântico persistido na sessão (`semanticSummary`), gerado de forma
 *    assíncrona em segundo plano pelo tier Lite sem atrasar a resposta ao cliente.
 */

const MONEY_RE = /R\$\s*\d[\d.,]*/gi;
const DATE_TIME_RE = /\b(?:\d{1,2}\/\d{1,2}(?:\/\d{2,4})?|\d{1,2}h(?:\d{2})?|\d{1,2}:\d{2}|amanh[aã]|hoje|segunda|ter[cç]a|quarta|quinta|sexta|s[aá]bado|domingo)\b/gi;
const OBJECTION_RE = /\b(?:caro|pre[cç]o\s+alto|n[aã]o\s+tenho\s+tempo|vou\s+pensar|falar\s+com\s+(?:meu|minha)|cancelar|desistir|demora|atraso|reclama[cç][aã]o|problema|erro|n[aã]o\s+funciona)\b/i;
const INTENT_DECISION_RE = /\b(?:quero|preciso|fechar|contratar|agendar|marcar|pagar|pix|boleto|cart[aã]o|checkout|proposta|or[cç]amento|suporte|ajuda|d[uú]vida)\b/i;

const inFlightSummaries = new Set();

function uniqLimit(items = [], limit = 5) {
  const seen = new Set();
  const out = [];
  for (const raw of items) {
    const clean = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Extrai fatos estruturados de mensagens antigas de forma 100% determinística (0ms / custo zero).
 */
export function extractStructuredFacts(history = []) {
  const list = Array.isArray(history)
    ? history.filter(item => item && typeof item.content === 'string' && item.content.trim())
    : [];
  if (!list.length) return null;

  const prices = [];
  const schedules = [];
  const objections = [];
  const keyUserPoints = [];

  for (const item of list) {
    const content = String(item.content || '').replace(/\s+/g, ' ').trim();
    if (!content) continue;

    const moneyMatches = content.match(MONEY_RE);
    if (moneyMatches) prices.push(...moneyMatches);

    const dateMatches = content.match(DATE_TIME_RE);
    if (dateMatches) schedules.push(...dateMatches);

    if (item.role !== 'assistant' && OBJECTION_RE.test(content)) {
      objections.push(content.slice(0, 140));
    }
    if (item.role !== 'assistant' && INTENT_DECISION_RE.test(content)) {
      keyUserPoints.push(content.slice(0, 140));
    }
  }

  const facts = {
    prices: uniqLimit(prices, 5),
    schedules: uniqLimit(schedules, 5),
    objections: uniqLimit(objections, 3),
    keyPoints: uniqLimit(keyUserPoints, 3)
  };

  if (!facts.prices.length && !facts.schedules.length && !facts.objections.length && !facts.keyPoints.length) {
    return null;
  }
  return facts;
}

export function formatStructuredFactsBlock({ semanticSummary = '', facts = null } = {}) {
  const lines = [];
  const cleanSummary = String(semanticSummary || '').replace(/\s+/g, ' ').trim().slice(0, 650);
  if (cleanSummary) {
    lines.push(`Resumo da conversa: ${cleanSummary}`);
  }
  if (facts) {
    if (facts.keyPoints?.length) lines.push(`Demandas/decisões citadas: ${facts.keyPoints.join(' | ')}`);
    if (facts.prices?.length) lines.push(`Valores mencionados: ${facts.prices.join(', ')}`);
    if (facts.schedules?.length) lines.push(`Datas/horários citados: ${facts.schedules.join(', ')}`);
    if (facts.objections?.length) lines.push(`Objeções/alertas: ${facts.objections.join(' | ')}`);
  }
  if (!lines.length) return '';
  return `[RESUMO_SEMANTICO_DA_CONVERSA]\n${lines.join('\n')}\n[/RESUMO_SEMANTICO_DA_CONVERSA]`;
}

/**
 * Compressão inteligente de histórico para provedores com janela/TPM limitada
 * ou conversas longas, preservando turnos recentes íntegros + fatos/resumo dos turnos antigos.
 */
export function compressHistoryForProvider(history = [], {
  maxMessages = 16,
  maxTotalChars = 12000,
  keepRecent = 6,
  olderTurnMaxChars = 220,
  semanticSummary = ''
} = {}) {
  const list = Array.isArray(history)
    ? history.filter(item => item && typeof item.content === 'string' && item.content.trim())
    : [];
  if (!list.length) return [];

  const droppedTurns = list.length > maxMessages ? list.slice(0, list.length - maxMessages) : [];
  const sliced = list.length > maxMessages ? list.slice(-maxMessages) : list;
  const splitIdx = Math.max(0, sliced.length - keepRecent);
  const olderTurns = [...droppedTurns, ...sliced.slice(0, splitIdx)];

  const compressed = sliced.map((item, idx) => {
    const content = String(item.content || '').trim();
    if (idx >= splitIdx || content.length <= olderTurnMaxChars) {
      return { role: item.role === 'assistant' ? 'assistant' : 'user', content };
    }
    const head = Math.floor(olderTurnMaxChars * 0.65);
    const tail = Math.max(24, olderTurnMaxChars - head - 7);
    return {
      role: item.role === 'assistant' ? 'assistant' : 'user',
      content: `${content.slice(0, head)} [...] ${content.slice(-tail)}`
    };
  });

  const facts = olderTurns.length ? extractStructuredFacts(olderTurns) : null;
  const summaryBlock = formatStructuredFactsBlock({ semanticSummary, facts });
  if (summaryBlock) {
    compressed.unshift({ role: 'user', content: summaryBlock });
  }

  let totalChars = compressed.reduce((sum, item) => sum + item.content.length, 0);
  while (compressed.length > 2 && totalChars > maxTotalChars) {
    // Remove turnos antigos após o bloco de resumo antes de descartar o resumo
    const removeIdx = summaryBlock && compressed.length > 3 ? 1 : 0;
    const [removed] = compressed.splice(removeIdx, 1);
    totalChars -= removed.content.length;
  }
  return compressed;
}

/**
 * Agenda atualização assíncrona (não-bloqueante) do resumo semântico da sessão
 * usando o modelo rápido (tier Lite) quando a conversa cresce além do gatilho.
 */
export function scheduleSemanticSummaryUpdate({
  session,
  ai,
  botConfig = {},
  store = null,
  minTurns = 12,
  refreshEveryTurns = 6
} = {}) {
  if (!session || typeof ai?.askAI !== 'function') return false;
  if (botConfig?.ai?.semanticSummaryEnabled === false) return false;
  const history = Array.isArray(session.history)
    ? session.history.filter(item => item && typeof item.content === 'string' && item.content.trim())
    : [];
  if (history.length < minTurns) return false;

  const lastCount = Number(session.semanticSummaryTurnCount || 0);
  if (history.length - lastCount < refreshEveryTurns) return false;

  const lockKey = String(session.phone || session.id || 'session');
  if (inFlightSummaries.has(lockKey)) return false;
  inFlightSummaries.add(lockKey);

  const olderSlice = history.slice(0, Math.max(4, history.length - 4)).slice(-20);
  const transcript = olderSlice
    .map(m => `${m.role === 'assistant' ? 'Lia' : 'Contato'}: ${String(m.content || '').replace(/\s+/g, ' ').trim().slice(0, 260)}`)
    .join('\n');
  const prevSummary = String(session.semanticSummary || session.contextSummary || '').trim().slice(0, 400);

  Promise.resolve().then(async () => {
    try {
      const res = await ai.askAI({
        system: [
          'Você gera um resumo operacional ultra-enxuto (máximo 3 frases curtas em português brasileiro) para continuidade interna de atendimento.',
          'Preserve apenas fatos concretos: objetivo do contato, produtos/serviços ou valores citados, objeções levantadas, datas combinadas e próxima pendência.',
          'Não invente informações, não repita saudações e responda em JSON: {"reply":"<resumo curto>"}.'
        ].join('\n'),
        history: [],
        userText: `${prevSummary ? `Resumo anterior: ${prevSummary}\n\n` : ''}Trecho da conversa:\n${transcript}`,
        botConfig: {
          ...botConfig,
          ai: {
            ...(botConfig?.ai || {}),
            maxOutputTokens: 320
          }
        },
        disableToolCalling: true,
        isBackgroundSummary: true,
        origin: 'system',
        deadline: Date.now() + 5000
      });
      const summary = String(res?.reply || '').replace(/\s+/g, ' ').trim().slice(0, 600);
      if (summary && summary.length >= 12) {
        session.semanticSummary = summary;
        session.semanticSummaryTurnCount = history.length;
        session.semanticSummaryUpdatedAt = new Date().toISOString();
        if (!session.contextSummary || session.contextSummary.length < 20) {
          session.contextSummary = summary.slice(0, 320);
        }
        store?.markDirty?.();
      }
    } catch {
      // Melhor esforço: nunca afeta o atendimento ativo
    } finally {
      inFlightSummaries.delete(lockKey);
    }
  });

  return true;
}
