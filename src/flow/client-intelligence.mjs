import { normalize } from '../safety.mjs';
import { computeLeadScore, formatLossReasonLabel } from '../crm/crm-engine.mjs';

const COMPANY_RX = /\b(?:sou\s+d[aeo]\s+|trabalho\s+n[ao]\s+|minha\s+empresa\s+(?:é|e|se\s+chama)\s+|empresa\s*:\s*)([A-Za-zÀ-ÿ0-9][A-Za-zÀ-ÿ0-9&.\-\s]{1,42}?)(?=[.,;!?\n]|$|\s+(?:e\s|que\s|para\s|com\s))/i;
const OBJECTION_PATTERNS = [
  { key: 'preco', rx: /\b(?:muito\s+caro|caro\s+demais|fora\s+do\s+orcamento|sem\s+verba|nao\s+cabe\s+no\s+bolso|valor\s+alto)\b/i, label: 'Objeção de preço/orçamento' },
  { key: 'aprovacao', rx: /\b(?:falar\s+com\s+(?:meu|minha)\s+(?:socio|diretor|gestor|esposa|marido|equipe)|preciso\s+aprovar|ver\s+com\s+a\s+diretoria)\b/i, label: 'Depende de aprovação interna' },
  { key: 'timing', rx: /\b(?:mes\s+que\s+vem|mais\s+pra\s+frente|agora\s+nao\s+consigo|depois\s+eu\s+vejo|sem\s+pressa)\b/i, label: 'Timing / decisão adiada' },
  { key: 'concorrente', rx: /\b(?:ja\s+uso\s+outro|tenho\s+fornecedor|estou\s+cotando\s+com\s+outro|concorrente)\b/i, label: 'Avaliando concorrente' }
];
const PREF_PATTERNS = [
  { rx: /\b(?:prefiro\s+(?:por\s+)?texto|nao\s+posso\s+ouvir\s+audio|sem\s+audio)\b/i, label: 'Prefere texto (evitar áudio)' },
  { rx: /\b(?:prefiro\s+audio|pode\s+mandar\s+audio|me\s+manda\s+um\s+audio)\b/i, label: 'Prefere receber áudio' },
  { rx: /\b(?:de\s+manha|pela\s+manha|horario\s+da\s+manha)\b/i, label: 'Prefere contato pela manhã' },
  { rx: /\b(?:a\s+tarde|pela\s+tarde|depois\s+do\s+almoco)\b/i, label: 'Prefere contato à tarde' }
];
const INTEREST_RX = /\b(?:interesse\s+em|quero\s+saber\s+sobre|preciso\s+de|buscando|procurando)\s+([A-Za-zÀ-ÿ0-9][A-Za-zÀ-ÿ0-9\s\-/]{3,60}?)(?=[.,;!?\n]|$)/i;
const FRUSTRATION_RX = /\b(?:absurdo|ridiculo|pessimo|horrivel|nao\s+esta\s+entendendo|voce\s+nao\s+entende|ja\s+falei\s+(?:isso|varias\s+vezes)|cansad[oa]|irritad[oa]|sem\s+paciencia|lixo|inutil|nao\s+resolve|ninguem\s+resolve|enrolacao)\b/i;

function dedupeCap(list = [], max = 5) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    const clean = String(raw || '').trim().slice(0, 100);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Extrai e consolida fatos estruturados de longo prazo do cliente sem depender de LLM extra.
 * Nunca armazena segredos ou dados sensíveis de pagamento.
 */
export function extractClientMemoryFacts({
  text = '',
  existingMemory = null,
  result = null,
  now = Date.now()
} = {}) {
  const prev = existingMemory && typeof existingMemory === 'object' ? existingMemory : {};
  const next = {
    company: String(prev.company || '').trim().slice(0, 80),
    interests: dedupeCap(prev.interests, 5),
    preferences: dedupeCap(prev.preferences, 4),
    objections: dedupeCap(prev.objections, 4),
    lastNeed: String(prev.lastNeed || '').trim().slice(0, 180),
    updatedAt: prev.updatedAt || null
  };

  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  const norm = normalize(clean);
  let changed = false;

  if (clean) {
    const companyMatch = clean.match(COMPANY_RX);
    if (companyMatch && companyMatch[1]) {
      const candidate = companyMatch[1].trim().replace(/[.,;:!?]+$/, '');
      if (candidate.length >= 2 && candidate.toLowerCase() !== next.company.toLowerCase()) {
        next.company = candidate.slice(0, 80);
        changed = true;
      }
    }

    const interestMatch = clean.match(INTEREST_RX);
    if (interestMatch && interestMatch[1]) {
      const candidate = interestMatch[1].trim().replace(/[.,;:!?]+$/, '');
      if (candidate.length >= 4 && !next.interests.some(i => i.toLowerCase() === candidate.toLowerCase())) {
        next.interests = dedupeCap([candidate, ...next.interests], 5);
        changed = true;
      }
    }

    for (const pattern of PREF_PATTERNS) {
      if (pattern.rx.test(norm) && !next.preferences.includes(pattern.label)) {
        next.preferences = dedupeCap([pattern.label, ...next.preferences], 4);
        changed = true;
      }
    }

    for (const pattern of OBJECTION_PATTERNS) {
      if (pattern.rx.test(norm) && !next.objections.includes(pattern.label)) {
        next.objections = dedupeCap([pattern.label, ...next.objections], 4);
        changed = true;
      }
    }
  }

  const stateNeed = String(result?.conversation_state?.need || '').trim();
  if (stateNeed && stateNeed.length >= 4 && stateNeed !== next.lastNeed) {
    next.lastNeed = stateNeed.slice(0, 180);
    changed = true;
  }

  if (changed) {
    next.updatedAt = new Date(now).toISOString();
  }

  return { memory: next, changed };
}

/**
 * Formata a memória estruturada em bloco compacto para injeção no system prompt da Lia.
 */
export function formatClientMemoryForPrompt(memory = null) {
  if (!memory || typeof memory !== 'object') return '';
  const lines = [];
  if (memory.company) lines.push(`- Empresa: ${memory.company}`);
  if (memory.lastNeed) lines.push(`- Necessidade registrada: ${memory.lastNeed}`);
  if (Array.isArray(memory.interests) && memory.interests.length) {
    lines.push(`- Interesses: ${memory.interests.join('; ')}`);
  }
  if (Array.isArray(memory.preferences) && memory.preferences.length) {
    lines.push(`- Preferências: ${memory.preferences.join('; ')}`);
  }
  if (Array.isArray(memory.objections) && memory.objections.length) {
    lines.push(`- Objeções anteriores: ${memory.objections.join('; ')}`);
  }
  if (!lines.length) return '';
  return `[MEMORIA_ESTRUTURADA_DO_CLIENTE]\n${lines.join('\n')}\n[/MEMORIA_ESTRUTURADA_DO_CLIENTE]`;
}

function tokenSimilarity(a = '', b = '') {
  const tokA = new Set(normalize(a).split(/\s+/).filter(w => w.length >= 3));
  const tokB = new Set(normalize(b).split(/\s+/).filter(w => w.length >= 3));
  const minSize = Math.min(tokA.size, tokB.size);
  if (minSize < 2) return 0;
  let inter = 0;
  for (const t of tokA) if (tokB.has(t)) inter++;
  const union = tokA.size + tokB.size - inter;
  const jaccard = union > 0 ? inter / union : 0;
  const containment = minSize >= 3 ? inter / minSize : 0;
  return Math.max(jaccard, containment);
}

/**
 * Detector convergente de frustração + loop sem resolução.
 * Respeita a regra do projeto: sentimento OU repetição isoladamente NUNCA disparam transbordo.
 * Só recomenda escalonamento quando há convergência (frustração sustentada em >=2 turnos OU frustração + pergunta repetida sem resolução).
 */
export function detectEscalationSignal({
  clean = '',
  history = [],
  sentiment = '',
  existingFrustrationStreak = 0
} = {}) {
  const normSentiment = String(sentiment || '').trim().toLowerCase();
  const lexicalFrustrated = FRUSTRATION_RX.test(normalize(String(clean || '')));
  const isFrustratedNow = normSentiment === 'frustrado' || lexicalFrustrated;

  const priorUserMsgs = (Array.isArray(history) ? history : [])
    .filter(m => m && (m.role === 'user' || m.fromMe === false))
    .slice(0, -1) // exclui a mensagem atual já inserida
    .slice(-5);

  const repeatedQuestion = priorUserMsgs.some(m => tokenSimilarity(clean, m.content || '') >= 0.72);
  const nextFrustrationStreak = isFrustratedNow
    ? Math.max(1, Number(existingFrustrationStreak || 0) + 1)
    : 0;

  // Regra estrita: precisa de convergência (frustração + repetição) ou frustração sustentada (>= 2 turnos consecutivos)
  const shouldEscalate = Boolean(
    (isFrustratedNow && repeatedQuestion) ||
    (isFrustratedNow && nextFrustrationStreak >= 2)
  );

  let reason = '';
  if (shouldEscalate) {
    reason = repeatedQuestion
      ? 'Cliente demonstrou frustração após repetir a mesma dúvida sem resolução'
      : 'Cliente demonstrou frustração persistente em turnos consecutivos';
  }

  return {
    shouldEscalate,
    isFrustratedNow,
    repeatedQuestion,
    nextFrustrationStreak,
    reason
  };
}

/**
 * Constrói resumo executivo estruturado para o atendente humano ao ocorrer transbordo.
 * Não inclui segredos nem telefone bruto (usa apenas nome/rótulo sanitizado).
 */
export function buildHandoffBrief(session = {}, { reason = '', now = Date.now() } = {}) {
  const score = computeLeadScore(session, { nowMs: now });
  const stage = String(session?.funnelStage || 'novo');
  const dealValue = Number(session?.dealValue || 0);
  const memory = session?.clientMemory && typeof session.clientMemory === 'object' ? session.clientMemory : {};
  const history = Array.isArray(session?.history) ? session.history : [];
  const lastUserMsg = [...history].reverse().find(m => m && (m.role === 'user' || m.fromMe === false));
  const lastSnippet = lastUserMsg ? String(lastUserMsg.content || '').replace(/\s+/g, ' ').trim().slice(0, 180) : '';

  const lines = [
    `Resumo de Transbordo (${new Date(now).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })})`,
    `• Motivo: ${String(reason || 'Atendimento humano solicitado').slice(0, 160)}`,
    `• Lead: ${score.label} (score ${score.score}/100) · Etapa: ${stage}${dealValue > 0 ? ` · Valor: R$ ${dealValue.toFixed(2)}` : ''}`
  ];

  if (score.signals.length) {
    lines.push(`• Sinais comerciais: ${score.signals.join(', ')}`);
  }
  if (memory.company || memory.lastNeed || (memory.interests && memory.interests.length)) {
    const parts = [
      memory.company ? `Empresa: ${memory.company}` : '',
      memory.lastNeed ? `Necessidade: ${memory.lastNeed}` : '',
      memory.interests?.length ? `Interesses: ${memory.interests.join(', ')}` : ''
    ].filter(Boolean);
    lines.push(`• Memória do cliente: ${parts.join(' | ')}`);
  }
  if (memory.objections?.length) {
    lines.push(`• Objeções: ${memory.objections.join(', ')}`);
  }
  if (session?.contextSummary) {
    lines.push(`• Contexto recente: ${String(session.contextSummary).slice(0, 200)}`);
  }
  if (lastSnippet) {
    lines.push(`• Última mensagem: "${lastSnippet}"`);
  }
  if (session?.lossReason) {
    lines.push(`• Histórico de perda anterior: ${formatLossReasonLabel(session.lossReason)}`);
  }
  if (session?.conversationState?.next_step) {
    lines.push(`• Próximo passo sugerido: ${String(session.conversationState.next_step).slice(0, 160)}`);
  }

  return lines.join('\n').slice(0, 1400);
}
