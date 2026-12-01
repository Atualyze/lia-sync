const state = {
  sessions: [],
  sessionCounts: { total: 0, real: 0, simulation: 0, handoff: 0 },
  selected: null,
  lastSelectedPhone: null,
  lastRenderedChatSig: '',
  inboxFilter: 'all',
  chatSearchQuery: '',
  replyTo: null,
  view: 'overview',
  mode: 'real',
  agent: null,
  metrics: null,
  integrations: null,
  health: null,
  refreshTimer: null,
  metricsTimer: null,
  vpsTimer: null,
  adminConfig: null,
  adminSaveTimer: null,
  adminFormDirty: false,
  adminChangeVersion: 0,
  adminSaveInFlight: false,
  adminSaveQueued: false,
  role: 'viewer',
  userEmail: '',
  userName: '',
  tools: null,
  operations: null,
  modelCatalogProvider: null,
  modelCatalog: [],
  fallbackCatalogs: {},
  overviewSamples: [],
  overviewPollTimer: null,
  soundEnabled: localStorage.getItem('lia_click_sound') !== '0',
  theme: localStorage.getItem('lia_theme') === 'light' ? 'light' : 'dark',
  initialized: false
};

const $ = (selector) => document.querySelector(selector);
const esc = (value = '') =>
  String(value).replace(/[&<>'"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[char]));

// ============================================================================
// NATIVE CLICK SOUND SYNTHESIZER, TOP PROGRESS BAR, SKELETONS & SPINNERS
// ============================================================================
let _audioCtx = null;
function playUiSound(kind = 'click') {
  if (!state.soundEnabled) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!_audioCtx) _audioCtx = new AudioCtx();
    if (_audioCtx.state === 'suspended') _audioCtx.resume().catch(() => {});
    const now = _audioCtx.currentTime;
    const tone = (freqStart, freqEnd, startOffset, dur, vol = 0.05, type = 'triangle') => {
      const osc = _audioCtx.createOscillator();
      const gain = _audioCtx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freqStart, now + startOffset);
      if (freqEnd !== freqStart) {
        osc.frequency.exponentialRampToValueAtTime(freqEnd, now + startOffset + dur);
      }
      gain.gain.setValueAtTime(vol, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(0.001, now + startOffset + dur);
      osc.connect(gain);
      gain.connect(_audioCtx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + dur + 0.005);
    };

    if (kind === 'send') {
      tone(520, 780, 0, 0.055, 0.045, 'sine');
    } else if (kind === 'success') {
      tone(587, 587, 0, 0.06, 0.04, 'sine');
      tone(880, 880, 0.065, 0.09, 0.04, 'sine');
    } else if (kind === 'error') {
      tone(220, 170, 0, 0.08, 0.05, 'triangle');
      tone(170, 140, 0.09, 0.09, 0.045, 'triangle');
    } else {
      tone(680, 220, 0, 0.024, 0.05, 'triangle');
    }
  } catch { /* ignore audio context restrictions */ }
}

function playNativeClick() {
  playUiSound('click');
}

function syncThemeToggleBtn() {
  const btn = $('#theme-toggle-btn');
  const isLight = state.theme === 'light';
  document.documentElement.setAttribute('data-theme', isLight ? 'light' : 'dark');
  if (!btn) return;
  btn.title = isLight ? 'Tema claro ativo (clique para escuro)' : 'Tema escuro ativo (clique para claro)';
  btn.setAttribute('aria-pressed', isLight ? 'true' : 'false');
}

function toggleTheme() {
  state.theme = state.theme === 'light' ? 'dark' : 'light';
  localStorage.setItem('lia_theme', state.theme);
  syncThemeToggleBtn();
}

function syncSoundToggleBtn() {
  const btn = $('#sound-toggle-btn');
  if (!btn) return;
  btn.classList.toggle('is-muted', !state.soundEnabled);
  btn.title = state.soundEnabled ? 'Som de clique ativo (clique para silenciar)' : 'Som de clique silenciado (clique para ativar)';
}

function toggleClickSound() {
  state.soundEnabled = !state.soundEnabled;
  localStorage.setItem('lia_click_sound', state.soundEnabled ? '1' : '0');
  syncSoundToggleBtn();
  if (state.soundEnabled) playNativeClick();
}

document.addEventListener('pointerdown', (e) => {
  const target = e.target?.closest?.('button, .nav-item, .mob-nav-btn, .segment-btn, .inbox-tab, .conv, .quick-chip, summary, .cmd-item');
  if (target && !target.disabled) playNativeClick();
}, { passive: true });

let _progressDepth = 0;
function setTopProgress(active) {
  const bar = $('#global-top-progress');
  if (!bar) return;
  if (active) {
    _progressDepth++;
    bar.classList.add('active');
  } else {
    _progressDepth = Math.max(0, _progressDepth - 1);
    if (_progressDepth === 0) bar.classList.remove('active');
  }
}

function renderConversationSkeletons(count = 6) {
  return Array.from({ length: count }, () => `
    <div class="conv-skeleton" aria-hidden="true">
      <div class="conv-skeleton-avatar"></div>
      <div class="conv-skeleton-lines"><span></span><span></span></div>
    </div>
  `).join('');
}

function renderSkeletonCards(count = 3) {
  return Array.from({ length: count }, () => `
    <div class="skeleton-card">
      <div class="skeleton-line short"></div>
      <div class="skeleton-line mid"></div>
      <div class="skeleton-line"></div>
    </div>
  `).join('');
}

function setButtonLoading(btn, loading, loadingLabel = '') {
  if (!btn) return;
  if (loading) {
    if (!btn.dataset.origHtml) btn.dataset.origHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<span class="btn-spinner" aria-hidden="true"></span>${loadingLabel ? `<span>${esc(loadingLabel)}</span>` : ''}`;
  } else {
    btn.disabled = false;
    if (btn.dataset.origHtml) {
      btn.innerHTML = btn.dataset.origHtml;
      delete btn.dataset.origHtml;
    }
  }
}

const API_BASE = '';
let supabase;
let accessToken = '';
let captcha = { token: '', reset: null, configured: false };

const ROLE_LABELS = {
  admin: 'Administrador',
  operator: 'Operador',
  viewer: 'Visualizador'
};

// ============================================================================
// APPLE NATIVE NOTIFICATION ENGINE (TOAST CENTER)
// ============================================================================
const TOAST_ICONS = {
  success: `<svg width="16" height="16" viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg>`,
  error: `<svg width="16" height="16" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`,
  warn: `<svg width="16" height="16" viewBox="0 0 24 24"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`,
  info: `<svg width="16" height="16" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>`
};

function showToast({ title, message = '', type = 'info', duration = 4200, onClick = null } = {}) {
  const container = $('#toast-container');
  if (!container) return;
  const normalizedType = type === 'warning' ? 'warn' : (TOAST_ICONS[type] ? type : 'info');
  const defaultTitles = {
    success: 'Operação Concluída',
    error: 'Atenção · Falha Detectada',
    warn: 'Aviso Operacional',
    info: 'Notificação do Sistema'
  };
  const resolvedTitle = title || defaultTitles[normalizedType];
  const cleanMessage = String(message || '').replace(/^[✓⚡⚠🤖👤\s]+/u, '').trim();
  const dedupeKey = `${normalizedType}::${resolvedTitle}::${cleanMessage}`;

  // Smart deduplication: pulse existing toast instead of stacking duplicates
  const existing = Array.from(container.querySelectorAll('.apple-toast:not(.toast-leaving)'))
    .find((el) => el.dataset.toastKey === dedupeKey);
  if (existing) {
    existing.classList.remove('toast-pulse');
    void existing.offsetWidth;
    existing.classList.add('toast-pulse');
    clearTimeout(Number(existing.dataset.timerId || 0));
    if (duration > 0) {
      const tid = setTimeout(() => existing.querySelector('.apple-toast-close')?.click(), duration);
      existing.dataset.timerId = String(tid);
    }
    return;
  }

  if (normalizedType === 'error') playUiSound('error');
  else if (normalizedType === 'success') playUiSound('success');

  const toast = document.createElement('div');
  toast.className = `apple-toast toast-${normalizedType}${typeof onClick === 'function' ? ' is-clickable' : ''}`;
  toast.dataset.toastKey = dedupeKey;
  toast.innerHTML = `
    <div class="apple-toast-icon">${TOAST_ICONS[normalizedType]}</div>
    <div class="apple-toast-body">
      <div class="apple-toast-title">${esc(resolvedTitle)}</div>
      ${cleanMessage ? `<div class="apple-toast-msg">${esc(cleanMessage)}</div>` : ''}
    </div>
    <button type="button" class="apple-toast-close" aria-label="Fechar notificação">
      <svg class="svg-icon sm" width="13" height="13" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
    </button>
  `;

  const dismiss = () => {
    clearTimeout(Number(toast.dataset.timerId || 0));
    if (toast.classList.contains('toast-leaving')) return;
    toast.classList.add('toast-leaving');
    setTimeout(() => toast.remove(), 220);
  };

  toast.querySelector('.apple-toast-close')?.addEventListener('click', (e) => {
    e.stopPropagation();
    dismiss();
  });
  if (typeof onClick === 'function') {
    toast.addEventListener('click', () => {
      try { onClick(); } catch { /* ignore */ }
      dismiss();
    });
  }
  container.appendChild(toast);

  // Limit max simultaneous toasts to 3
  const allToasts = container.querySelectorAll('.apple-toast:not(.toast-leaving)');
  if (allToasts.length > 3) {
    allToasts[0].remove();
  }

  if (duration > 0) {
    toast.dataset.timerId = String(setTimeout(dismiss, duration));
  }
}

// ============================================================================
// APPLE FLOATING CONTEXT MENU & TECHNICAL GLOSSARY ENGINE
// ============================================================================
const TECH_GLOSSARY = {
  PTT: {
    term: 'PTT · Push-to-Talk (Nota de Voz)',
    category: 'Voz & Áudio',
    summary: 'Mensagem de voz gravada na hora no WhatsApp (como um walkie-talkie), exibida com ondas sonoras no celular do cliente em vez de um arquivo de áudio comum.',
    view: 'admin',
    accId: 'acc-voice'
  },
  TTS: {
    term: 'TTS · Text-to-Speech (Síntese de Voz)',
    category: 'Voz & IA',
    summary: 'Tecnologia que converte automaticamente a resposta em texto da Lia em áudio falado natural (vozes Aoede, Kore, Fenrir, etc.).',
    view: 'admin',
    accId: 'acc-voice'
  },
  WAV: {
    term: 'WAV · Formato de Áudio sem Compressão',
    category: 'Voz & Áudio',
    summary: 'Formato de áudio de alta fidelidade gerado pelo motor Gemini TTS (24kHz PCM) antes de ser entregue como nota de voz no WhatsApp.',
    view: 'admin',
    accId: 'acc-voice'
  },
  SLA: {
    term: 'SLA · Service Level Agreement (Acordo de Nível de Serviço)',
    category: 'Operação',
    summary: 'Meta de tempo máximo para responder ao cliente ou assumir um atendimento humano antes que o contato esfrie.',
    view: 'handoff'
  },
  Handoff: {
    term: 'Handoff · Transbordo para Atendimento Humano',
    category: 'Atendimento',
    summary: 'Transferência segura da conversa da IA (Lia) para um atendente humano quando o cliente pede ajuda direta ou o caso exige decisão humana.',
    view: 'handoff'
  },
  Transbordo: {
    term: 'Transbordo · Fila de Atendimento Humano',
    category: 'Atendimento',
    summary: 'Passagem do atendimento automático da Lia para um operador humano, pausando as respostas automáticas da IA naquela conversa.',
    view: 'handoff'
  },
  'Circuit Breaker': {
    term: 'Circuit Breaker · Disjuntor de Proteção de IA',
    category: 'Resiliência',
    summary: 'Mecanismo automático que detecta falhas repetidas em um provedor de IA (ex: Gemini ou OpenRouter), coloca-o em quarentena temporária e redireciona o tráfego para o modelo reserva.',
    view: 'metrics'
  },
  Disjuntor: {
    term: 'Disjuntor · Circuit Breaker de Provedor',
    category: 'Resiliência',
    summary: 'Proteção que isola automaticamente um provedor de IA instável para evitar travamentos e aciona o modelo reserva (Fallback).',
    view: 'metrics'
  },
  Fallback: {
    term: 'Fallback · Modelo Reserva de Contingência',
    category: 'Motor IA',
    summary: 'Modelo de IA secundário acionado automaticamente em milissegundos caso o modelo principal atinja limite de cota, demore ou apresente erro.',
    view: 'admin',
    accId: 'acc-ai'
  },
  'Thinking Budget': {
    term: 'Thinking Budget · Orçamento de Raciocínio Interno',
    category: 'Motor IA',
    summary: 'Quantidade máxima de tokens que o modelo Gemini 2.5/3.8 pode usar para "pensar passo a passo" antes de redigir a resposta final ao cliente.',
    view: 'agent'
  },
  'Tool Calling': {
    term: 'Tool Calling · Chamada Autônoma de Ferramentas',
    category: 'Agente IA',
    summary: 'Capacidade da Lia de executar funções reais do sistema durante a conversa - como consultar agenda no Google Calendar, buscar na web ou transferir para humano.',
    view: 'tools'
  },
  'Super Agente': {
    term: 'Super Agente · Modo Autônomo com Ferramentas',
    category: 'Agente IA',
    summary: 'Modo avançado em que a Lia não apenas conversa, mas também decide e executa ferramentas (agenda, busca web, CRM, diagnósticos) de forma autônoma.',
    view: 'admin',
    accId: 'acc-ai'
  },
  RBAC: {
    term: 'RBAC · Role-Based Access Control (Controle de Acesso por Papel)',
    category: 'Segurança',
    summary: 'Sistema de permissões em três níveis: Viewer (somente leitura), Operator (atende conversas) e Admin (configura motor, prompts e usuários).',
    view: 'users'
  },
  Liveness: {
    term: 'Liveness · Sonda de Vida do Servidor',
    category: 'Infraestrutura',
    summary: 'Verificação instantânea (/health) que confirma se o processo Node.js da Lia está ativo e respondendo na memória.',
    view: 'overview'
  },
  Readiness: {
    term: 'Readiness · Sonda de Prontidão Operacional',
    category: 'Infraestrutura',
    summary: 'Verificação profunda (/ready) que testa se as dependências críticas (Supabase, Evolution API, configuração publicada) estão prontas para atender clientes.',
    view: 'overview'
  },
  P95: {
    term: 'Latência P95 · Percentil 95 de Tempo de Resposta',
    category: 'Telemetria',
    summary: 'Indica que 95% das respostas da IA foram mais rápidas que este valor (em milissegundos), eliminando distorções de picos isolados.',
    view: 'metrics'
  },
  Idempotência: {
    term: 'Idempotência · Proteção contra Duplicidade',
    category: 'Segurança',
    summary: 'Garantia técnica de que, se o WhatsApp ou a rede reenviar o mesmo webhook ou clique duas vezes, a Lia processará e responderá apenas uma única vez.',
    view: 'integrations'
  },
  Ledger: {
    term: 'Ledger · Livro-Razão Imutável de Eventos',
    category: 'Auditoria',
    summary: 'Registro histórico persistido no banco de dados com todas as chamadas de IA, webhooks recebidos, tokens consumidos e status de entrega.',
    view: 'integrations'
  },
  ETag: {
    term: 'ETag · Identificador de Versão para Cache Sincronizado',
    category: 'Integrações',
    summary: 'Assinatura criptográfica da revisão publicada que permite ao Chatwoot saber instantaneamente se a configuração da Lia mudou sem baixar dados repetidos.',
    view: 'integrations'
  },
  'Ponte Chatwoot': {
    term: 'Ponte Chatwoot Lia · Sincronização Bidirecional',
    category: 'Integrações',
    summary: 'Canal autenticado por HMAC que mantém horários comerciais, setores, status de handoff e configurações sincronizados entre o Chatwoot e a Lia.',
    view: 'integrations'
  },
  Tokens: {
    term: 'Tokens · Unidades de Processamento de Texto da IA',
    category: 'Custos & IA',
    summary: 'Fragmentos de palavras processados pelo modelo de IA (1.000 tokens equivalem a cerca de 750 palavras). Dividem-se em Prompt (entrada) e Completion (saída).',
    view: 'metrics'
  },
  RLS: {
    term: 'RLS · Row-Level Security (Segurança em Nível de Linha)',
    category: 'Segurança',
    summary: 'Política nativa do PostgreSQL/Supabase que restringe no próprio banco de dados quais linhas cada usuário autenticado pode ler ou alterar.',
    view: 'users'
  },
  'Evolution API': {
    term: 'Evolution API · Gateway de Conexão WhatsApp',
    category: 'Integrações',
    summary: 'Servidor responsável por manter a sessão do WhatsApp conectada, enviar mensagens/áudios e entregar eventos em tempo real via Webhook para a Lia.',
    view: 'integrations'
  },
  Supabase: {
    term: 'Supabase · Banco de Dados PostgreSQL & Autenticação',
    category: 'Infraestrutura',
    summary: 'Plataforma onde ficam salvos de forma persistente o histórico de conversas, configurações publicadas, perfis de acesso (RBAC), campanhas e telemetria.',
    view: 'integrations'
  },
  OpenRouter: {
    term: 'OpenRouter · Hub Multi-Provedor de Modelos de IA',
    category: 'Motor IA',
    summary: 'Gateway unificado que permite à Lia usar dezenas de modelos alternativos (Llama, Qwen, DeepSeek, Nemotron, Claude) como modelo principal ou reserva.',
    view: 'admin',
    accId: 'acc-ai'
  },
  FAQ: {
    term: 'FAQ · Base de Perguntas Frequentes Prioritárias',
    category: 'Conhecimento',
    summary: 'Respostas oficiais cadastradas pela sua equipe que têm prioridade máxima no prompt da Lia quando o cliente menciona as palavras-chave correspondentes.',
    view: 'admin',
    accId: 'acc-faq'
  },
  CRM: {
    term: 'CRM · Gestão de Relacionamento com o Cliente',
    category: 'Atendimento',
    summary: 'Dados comerciais extraídos automaticamente pela Lia durante a conversa, como interesse do cliente, estágio do funil e observações de atendimento.',
    view: 'inbox'
  }
};

function findTechTermEntry(rawText = '') {
  const clean = String(rawText || '').trim();
  if (!clean) return null;
  if (TECH_GLOSSARY[clean]) return { key: clean, ...TECH_GLOSSARY[clean] };
  const lower = clean.toLowerCase();
  for (const [key, entry] of Object.entries(TECH_GLOSSARY)) {
    if (key.toLowerCase() === lower || entry.term.toLowerCase().includes(lower)) {
      return { key, ...entry };
    }
  }
  return null;
}

function hideTechTooltip() {
  const pop = $('#tech-tooltip-popover');
  if (pop) {
    pop.classList.add('hidden');
    pop.innerHTML = '';
  }
}

function showTechTooltip(targetEl, key) {
  const pop = $('#tech-tooltip-popover');
  const entry = TECH_GLOSSARY[key];
  if (!pop || !entry || !targetEl) return;

  pop.innerHTML = `
    <div class="tech-tooltip-head">
      <strong>${esc(entry.term)}</strong>
      <span class="tech-tooltip-badge">${esc(entry.category)}</span>
    </div>
    <p>${esc(entry.summary)}</p>
    <div class="tech-tooltip-foot">
      <span>Clique ou use o botão direito para ações</span>
      <span>Glossário Lia</span>
    </div>
  `;
  pop.classList.remove('hidden');

  const rect = targetEl.getBoundingClientRect();
  const popRect = pop.getBoundingClientRect();
  let left = rect.left + rect.width / 2 - popRect.width / 2;
  let top = rect.bottom + 10;
  if (top + popRect.height > window.innerHeight - 12) {
    top = Math.max(12, rect.top - popRect.height - 10);
  }
  left = Math.max(12, Math.min(left, window.innerWidth - popRect.width - 12));
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
}

function openTechTermContextMenu(key, x, y) {
  const entry = TECH_GLOSSARY[key];
  if (!entry) return;
  hideTechTooltip();
  const items = [];
  if (entry.view) {
    items.push({
      label: entry.accId ? 'Abrir ajuste relacionado nas Configurações' : `Ir para painel: ${VIEW_TITLES[entry.view] || entry.view}`,
      icon: `<svg width="15" height="15" viewBox="0 0 24 24"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>`,
      action: () => {
        if (entry.accId) openAdminSection(entry.accId);
        else showView(entry.view);
      }
    });
  }
  items.push(
    {
      label: 'Copiar explicação técnica',
      shortcut: '⌘C',
      icon: `<svg width="15" height="15" viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
      action: () => {
        const text = `${entry.term}: ${entry.summary}`;
        navigator.clipboard?.writeText(text);
        showToast({ title: 'Explicação Copiada', message: entry.term, type: 'success' });
      }
    },
    {
      label: 'Ouvir explicação em voz alta (TTS)',
      icon: `<svg width="15" height="15" viewBox="0 0 24 24"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>`,
      action: () => {
        if ('speechSynthesis' in window) {
          window.speechSynthesis.cancel();
          const u = new SpeechSynthesisUtterance(`${entry.term}. ${entry.summary}`);
          u.lang = 'pt-BR';
          window.speechSynthesis.speak(u);
          showToast({ title: 'Lendo Definição Técnica', message: entry.term, type: 'info' });
        }
      }
    },
    { divider: true },
    {
      label: 'Ver todos os termos no Glossário (⌘K)',
      icon: `<svg width="15" height="15" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`,
      action: () => $('#glossary-trigger-btn')?.click()
    }
  );

  openAppleContextMenu({
    x,
    y,
    header: `Termo Técnico · ${entry.category}`,
    explain: {
      title: entry.term,
      text: entry.summary
    },
    items
  });
}

const TECH_KEYS_SORTED = Object.keys(TECH_GLOSSARY).sort((a, b) => b.length - a.length);
const TECH_REGEX = new RegExp(`\\b(${TECH_KEYS_SORTED.map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`, 'g');

function decorateTechnicalTerms(root = document.body) {
  if (!root) return;
  const selectors = [
    '.kpi-label', '.kpi-sub', '.panel-head span', '.panel-head strong',
    '.acc-title-group strong', '.acc-title-group span', '.field-hint',
    '.ops-muted', '.section-tag', '.admin-lead', '.metrics-table th',
    '.integrations-table td strong', '.integrations-table .integrations-detail', '.tool-meta'
  ];
  const targets = root.querySelectorAll(selectors.join(','));
  targets.forEach((el) => {
    if (el.dataset.techDecorated === '1' || el.querySelector('.tech-term, input, select, textarea, button')) return;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
    const textNodes = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.parentElement && !node.parentElement.closest('.tech-term, code, pre, script, style')) {
        textNodes.push(node);
      }
    }
    let modified = false;
    textNodes.forEach((textNode) => {
      const val = textNode.nodeValue || '';
      if (!TECH_REGEX.test(val)) return;
      TECH_REGEX.lastIndex = 0;
      const frag = document.createDocumentFragment();
      let lastIdx = 0;
      let match;
      while ((match = TECH_REGEX.exec(val)) !== null) {
        const matchedWord = match[1];
        if (!TECH_GLOSSARY[matchedWord]) continue;
        if (match.index > lastIdx) {
          frag.appendChild(document.createTextNode(val.slice(lastIdx, match.index)));
        }
        const span = document.createElement('span');
        span.className = 'tech-term';
        span.dataset.techKey = matchedWord;
        span.tabIndex = 0;
        span.setAttribute('role', 'button');
        span.setAttribute('aria-label', `Explicação técnica para ${matchedWord}`);
        span.textContent = matchedWord;
        frag.appendChild(span);
        lastIdx = match.index + matchedWord.length;
        modified = true;
      }
      if (modified && lastIdx < val.length) {
        frag.appendChild(document.createTextNode(val.slice(lastIdx)));
      }
      if (modified && frag.childNodes.length) {
        textNode.parentNode?.replaceChild(frag, textNode);
      }
    });
    el.dataset.techDecorated = '1';
  });
}

function closeAppleContextMenu() {
  const menu = $('#apple-context-menu');
  if (menu) {
    menu.classList.add('hidden');
    menu.innerHTML = '';
  }
  $('#chat-more-menu')?.classList.remove('active');
}

function openAppleContextMenu({ x, y, header, explain, items = [] }) {
  const menu = $('#apple-context-menu');
  if (!menu || (!items.length && !explain)) return;

  menu.innerHTML = `
    ${header ? `<div class="ctx-menu-header">${esc(header)}</div>` : ''}
    ${explain ? `<div class="ctx-menu-explain"><strong>${esc(explain.title || '')}</strong><p>${esc(explain.text || '')}</p></div>` : ''}
    ${items.map((item, idx) => {
      if (item.divider) return `<div class="ctx-menu-divider"></div>`;
      return `<button type="button" class="ctx-menu-item ${item.danger ? 'danger' : ''}" data-ctx-idx="${idx}">
        ${item.icon || ''}
        <span>${esc(item.label)}</span>
        ${item.shortcut ? `<kbd>${esc(item.shortcut)}</kbd>` : ''}
      </button>`;
    }).join('')}
  `;

  menu.classList.remove('hidden');

  // Position safely inside viewport
  const rect = menu.getBoundingClientRect();
  const maxX = window.innerWidth - rect.width - 12;
  const maxY = window.innerHeight - rect.height - 12;
  menu.style.left = `${Math.max(12, Math.min(x, maxX))}px`;
  menu.style.top = `${Math.max(12, Math.min(y, maxY))}px`;

  menu.querySelectorAll('[data-ctx-idx]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const target = items[Number(btn.dataset.ctxIdx)];
      closeAppleContextMenu();
      target?.action?.();
    });
  });
}

// Global listeners for .tech-term hover, click, and contextmenu
document.addEventListener('mouseover', (e) => {
  const termEl = e.target.closest('.tech-term[data-tech-key]');
  if (termEl) {
    showTechTooltip(termEl, termEl.dataset.techKey);
  }
});
document.addEventListener('mouseout', (e) => {
  const termEl = e.target.closest('.tech-term[data-tech-key]');
  if (termEl && !termEl.contains(e.relatedTarget)) {
    hideTechTooltip();
  }
});
document.addEventListener('click', (e) => {
  const termEl = e.target.closest('.tech-term[data-tech-key]');
  if (termEl) {
    e.preventDefault();
    e.stopPropagation();
    const rect = termEl.getBoundingClientRect();
    openTechTermContextMenu(termEl.dataset.techKey, rect.left, rect.bottom + 6);
    return;
  }
  if (!e.target.closest('#apple-context-menu') && !e.target.closest('#chat-more-menu') && !e.target.closest('#composer-attach-btn') && !e.target.closest('[data-msg-menu]')) {
    closeAppleContextMenu();
  }
  if (!e.target.closest('#chat-smart-bar') && !e.target.closest('#composer-attach-btn')) {
    closeComposerAttachPanel();
  }
});
document.addEventListener('contextmenu', (e) => {
  const termEl = e.target.closest('.tech-term[data-tech-key]');
  if (termEl) {
    e.preventDefault();
    e.stopPropagation();
    openTechTermContextMenu(termEl.dataset.techKey, e.clientX, e.clientY);
    return;
  }
  const selectedText = window.getSelection?.()?.toString()?.trim();
  if (selectedText && selectedText.length <= 36) {
    const found = findTechTermEntry(selectedText);
    if (found) {
      e.preventDefault();
      openTechTermContextMenu(found.key, e.clientX, e.clientY);
    }
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeAppleContextMenu();
    closeComposerAttachPanel();
    hideTechTooltip();
    if (state.replyTo) clearReplyTo();
  }
});

// ============================================================================
// AUTHENTICATION & CAPTCHA
// ============================================================================
function readableAuthError(error) {
  if (!error) return 'Não foi possível entrar.';
  const raw = typeof error === 'string' ? error : error.message || error.error_description || error.msg || error.error || '';
  if (/^Conclua a validação CAPTCHA/i.test(raw)) return raw;
  if (/captcha protection|captcha_token|captcha/i.test(raw)) return 'O Supabase exige CAPTCHA para este login. Configure o widget CAPTCHA neste dashboard ou desative a proteção CAPTCHA em Authentication > Bot and Abuse Protection.';
  if (typeof error === 'string') return error;
  return raw || 'Não foi possível entrar.';
}

async function setupCaptcha(authConfig) {
  const container = $('#login-captcha');
  if (!container || !authConfig.captchaSiteKey) return;
  const provider = authConfig.captchaProvider === 'hcaptcha' ? 'hcaptcha' : 'turnstile';
  const scriptId = `captcha-script-${provider}`;
  const scriptSrc = provider === 'hcaptcha' ? 'https://js.hcaptcha.com/1/api.js?render=explicit' : 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
  container.classList.remove('hidden');
  container.dataset.provider = provider;
  if (!document.getElementById(scriptId)) {
    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.id = scriptId;
      script.src = scriptSrc;
      script.onload = resolve;
      script.onerror = () => reject(new Error('Não foi possível carregar o widget CAPTCHA.'));
      document.head.appendChild(script);
    });
  }
  const api = provider === 'hcaptcha' ? window.hcaptcha : window.turnstile;
  if (!api?.render) throw new Error('Widget CAPTCHA indisponível.');
  const widgetId = api.render(container, {
    sitekey: authConfig.captchaSiteKey,
    theme: 'dark',
    size: 'normal',
    appearance: 'always',
    action: 'login',
    callback: token => { captcha.token = token; },
    'expired-callback': () => { captcha.token = ''; },
    'error-callback': () => { captcha.token = ''; }
  });
  captcha = { token: '', reset: () => api.reset(widgetId), configured: true };
  captcha.getToken = () => provider === 'turnstile' && typeof api.getResponse === 'function' ? api.getResponse(widgetId) || '' : captcha.token;
}

// SMART LOGIN DEFENSE & MODIFIER DETECTION
const LOGIN_SECURITY = {
  maxAttempts: 5,
  lockoutSeconds: 60,
  storageKey: 'lia_sync_login_sec'
};

function getLoginSecState() {
  try {
    const raw = sessionStorage.getItem(LOGIN_SECURITY.storageKey);
    if (!raw) return { attempts: 0, lockoutUntil: 0 };
    const data = JSON.parse(raw);
    return {
      attempts: Number(data.attempts) || 0,
      lockoutUntil: Number(data.lockoutUntil) || 0
    };
  } catch {
    return { attempts: 0, lockoutUntil: 0 };
  }
}

function saveLoginSecState(st) {
  try {
    sessionStorage.setItem(LOGIN_SECURITY.storageKey, JSON.stringify(st));
  } catch {}
}

let loginLockoutInterval = null;
function checkLoginLockout() {
  const st = getLoginSecState();
  const now = Date.now();
  const alertEl = $('#login-lockout-alert');
  const timerEl = $('#login-lockout-timer');
  const submitBtn = $('#login-submit-btn') || $('#login-form button[type="submit"]');
  const emailInput = $('#login-email');
  const passInput = $('#login-password');

  if (st.lockoutUntil && st.lockoutUntil > now) {
    const remaining = Math.ceil((st.lockoutUntil - now) / 1000);
    if (alertEl) alertEl.classList.remove('hidden');
    if (timerEl) timerEl.textContent = remaining;
    if (submitBtn) submitBtn.disabled = true;
    if (emailInput) emailInput.disabled = true;
    if (passInput) passInput.disabled = true;

    if (!loginLockoutInterval) {
      loginLockoutInterval = setInterval(() => {
        const curSt = getLoginSecState();
        const curNow = Date.now();
        if (curSt.lockoutUntil && curSt.lockoutUntil > curNow) {
          const rem = Math.ceil((curSt.lockoutUntil - curNow) / 1000);
          if (timerEl) timerEl.textContent = rem;
        } else {
          clearInterval(loginLockoutInterval);
          loginLockoutInterval = null;
          curSt.attempts = 0;
          curSt.lockoutUntil = 0;
          saveLoginSecState(curSt);
          if (alertEl) alertEl.classList.add('hidden');
          if (submitBtn) submitBtn.disabled = false;
          if (emailInput) emailInput.disabled = false;
          if (passInput) passInput.disabled = false;
        }
      }, 1000);
    }
    return true;
  } else {
    if (alertEl) alertEl.classList.add('hidden');
    if (submitBtn) submitBtn.disabled = false;
    if (emailInput) emailInput.disabled = false;
    if (passInput) passInput.disabled = false;
    if (loginLockoutInterval) {
      clearInterval(loginLockoutInterval);
      loginLockoutInterval = null;
    }
    return false;
  }
}

function recordFailedLoginAttempt() {
  const st = getLoginSecState();
  st.attempts = (st.attempts || 0) + 1;
  if (st.attempts >= LOGIN_SECURITY.maxAttempts) {
    st.lockoutUntil = Date.now() + (LOGIN_SECURITY.lockoutSeconds * 1000);
  }
  saveLoginSecState(st);
  checkLoginLockout();
}

function resetLoginAttempts() {
  saveLoginSecState({ attempts: 0, lockoutUntil: 0 });
  checkLoginLockout();
}

function setupLoginModifierDetection() {
  const pass = $('#login-password');
  const email = $('#login-email');
  const caps = $('#login-caps-badge');
  const numlock = $('#login-numlock-badge');

  function updateModifiers(e) {
    if (!e || typeof e.getModifierState !== 'function') return;
    const isCaps = e.getModifierState('CapsLock');
    const isNumLock = e.getModifierState('NumLock');

    if (caps) {
      if (isCaps) caps.classList.remove('hidden');
      else caps.classList.add('hidden');
    }

    if (numlock) {
      if (e.code && e.code.startsWith('Numpad') && !isNumLock) {
        numlock.classList.remove('hidden');
      } else if (isNumLock) {
        numlock.classList.add('hidden');
      }
    }
  }

  [pass, email].forEach(inp => {
    if (!inp) return;
    inp.addEventListener('keydown', updateModifiers);
    inp.addEventListener('keyup', updateModifiers);
    inp.addEventListener('blur', () => {
      if (caps) caps.classList.add('hidden');
      if (numlock) numlock.classList.add('hidden');
    });
  });
}

function hydrateSessionUser(session) {
  const user = session?.user;
  if (!user) return;
  state.userEmail = user.email || '';
  state.userName = user.user_metadata?.full_name || user.user_metadata?.name || (user.email ? user.email.split('@')[0] : 'Usuário');
  updateSidebarUserProfile();
}

function updateSidebarUserProfile() {
  const nameEl = $('#sidebar-user-name');
  const roleEl = $('#sidebar-user-role');
  const avatarEl = $('#sidebar-user-avatar');
  const display = state.userName || state.userEmail || 'Usuário Autenticado';
  if (nameEl) nameEl.textContent = display;
  if (roleEl) roleEl.textContent = `${ROLE_LABELS[state.role] || state.role}${state.userEmail ? ` · ${state.userEmail}` : ''}`;
  if (avatarEl) avatarEl.textContent = initials(display);
}


async function initAuth() {
  try {
    const response = await fetch(`${API_BASE}/api/dashboard/auth/config`);
    const config = await response.json().catch(() => ({}));
    if (config.previewBypass === true) {
      state.userName = 'AI Studio Preview';
      state.userRole = 'admin';
      showDashboard();
      return;
    }
    if (!config.supabaseUrl || !config.publishableKey) {
      showLogin();
      $('#login-error').textContent = 'Autenticação indisponível: configure o provedor de login.';
      return;
    }
    const { createClient } = await import('/dashboard/vendor/supabase.js');
    supabase = createClient(config.supabaseUrl, config.publishableKey);
    const { data } = await supabase.auth.getSession();
    if (data.session?.access_token) {
      accessToken = data.session.access_token;
      hydrateSessionUser(data.session);
      showDashboard();
      return;
    }
    showLogin();
    setupLoginModifierDetection();
    checkLoginLockout();
    if (config.captchaSiteKey) await setupCaptcha(config);
    $('#login-form')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (checkLoginLockout()) return;
      $('#login-error').textContent = '';
      const submit = $('#login-form button[type="submit"]');
      if (submit) submit.disabled = true;
      try {
        const captchaToken = captcha.getToken ? captcha.getToken() : captcha.token;
        if (captcha.configured && !captchaToken) {
          throw new Error('Conclua a validação CAPTCHA antes de entrar.');
        }
        const { data: result, error } = await supabase.auth.signInWithPassword({
          email: $('#login-email').value.trim(),
          password: $('#login-password').value,
          captchaToken: captchaToken || undefined
        });
        if (error) {
          if (captcha.reset) captcha.reset();
          captcha.token = '';
          recordFailedLoginAttempt();
          const msg = readableAuthError(error);
          $('#login-error').textContent = msg;
          showToast({ title: 'Falha na Autenticação', message: msg, type: 'error' });
          return;
        }
        accessToken = result.session?.access_token || '';
        if (!accessToken) throw new Error('O Supabase não retornou um token de acesso.');
        resetLoginAttempts();
        hydrateSessionUser(result.session);
        showToast({ title: 'Sessão Iniciada', message: `Bem-vindo ao Lia Sync Console, ${state.userName || 'operador'}.`, type: 'success' });
        showDashboard();
      } catch (error) {
        recordFailedLoginAttempt();
        const msg = readableAuthError(error);
        $('#login-error').textContent = msg;
        showToast({ title: 'Erro no Login', message: msg, type: 'error' });
      } finally {
        if (submit && !checkLoginLockout()) submit.disabled = false;
      }
    });
    supabase.auth.onAuthStateChange((_event, session) => {
      accessToken = session?.access_token || '';
      if (session) {
        hydrateSessionUser(session);
        showDashboard();
      } else {
        showLogin();
      }
    });
  } catch (error) {
    showLogin();
    $('#login-error').textContent = readableAuthError(error);
  }
}

function showLogin() {
  getNotificationEngine().stop();
  $('#login-screen').classList.remove('hidden');
  const shell = $('#dashboard-shell');
  const mobileNav = $('#mobile-bottom-nav');
  shell?.classList.add('hidden');
  shell?.setAttribute('aria-hidden', 'true');
  mobileNav?.classList.add('hidden');
  mobileNav?.setAttribute('aria-hidden', 'true');
  setupLoginModifierDetection();
  checkLoginLockout();
}
function showDashboard() {
  $('#login-screen').classList.add('hidden');
  const shell = $('#dashboard-shell');
  const mobileNav = $('#mobile-bottom-nav');
  shell?.classList.remove('hidden');
  shell?.setAttribute('aria-hidden', 'false');
  mobileNav?.classList.remove('hidden');
  mobileNav?.setAttribute('aria-hidden', 'false');
  if (!state.initialized) {
    state.initialized = true;
    startDashboard();
  }
}

async function syncSession({ forceRefresh = false } = {}) {
  if (!supabase) return false;
  const { data } = await supabase.auth.getSession({ forceRefresh });
  accessToken = data.session?.access_token || '';
  if (data.session) hydrateSessionUser(data.session);
  return Boolean(accessToken);
}

async function api(path, options = {}) {
  const url = path.startsWith('http') ? path : `${API_BASE}${path}`;
  let response;
  for (let attempt = 0; attempt < 2; attempt++) {
    await syncSession({ forceRefresh: attempt === 1 });
    const headers = { 'content-type': 'application/json', ...(options.headers || {}) };
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    response = await fetch(url, { ...options, headers });
    if (response.status !== 401 || attempt === 1) break;
  }
  if (response.status === 401) {
    await supabase?.auth.signOut();
    throw new Error('Sessão expirada. Faça login novamente.');
  }
  if (!response.ok) {
    const detail = await response.text();
    if (response.status === 403) throw new Error('Seu usuário autenticou, mas ainda não possui um perfil ativo/autorizado no Supabase. Ative o perfil em public.profiles.');
    if (response.status === 503) throw new Error('O serviço de autorização do Supabase está temporariamente indisponível.');
    let parsedMsg = `HTTP ${response.status}`;
    let parsedPayload = null;
    try {
      parsedPayload = JSON.parse(detail);
      const errList = Array.isArray(parsedPayload?.errors) ? parsedPayload.errors.filter(Boolean).join(' ') : '';
      parsedMsg = errList || parsedPayload?.error || parsedPayload?.message || parsedMsg;
    } catch {
      if (detail && detail.length < 300) parsedMsg = detail;
    }
    const err = new Error(parsedMsg);
    err.status = response.status;
    err.payload = parsedPayload;
    throw err;
  }
  return response.json();
}

function initials(name = '') {
  return (
    String(name)
      .split(/[\s@._-]+/)
      .filter(Boolean)
      .map((part) => part[0])
      .join('')
      .slice(0, 2)
      .toUpperCase() || '??'
  );
}

function selectedSession() {
  return state.sessions.find((item) => item.phone === state.selected);
}

// ============================================================================
// INTELLIGENT MULTIMODAL CHAT & CONVERSATION LIST
// ============================================================================
function detectConversationMediaBadge(preview = '') {
  const text = String(preview || '');
  if (/^\[Áudio|^\[PTT|áudio enviado/i.test(text)) {
    return `<svg class="svg-icon xs" width="12" height="12" viewBox="0 0 24 24"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/></svg>`;
  }
  if (/^\[Foto|^\[Imagem|foto enviada/i.test(text)) {
    return `<svg class="svg-icon xs" width="12" height="12" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>`;
  }
  if (/^\[Documento|\.pdf|documento anexado/i.test(text)) {
    return `<svg class="svg-icon xs" width="12" height="12" viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`;
  }
  return '';
}

function formatWhatsAppMarkdown(rawText = '') {
  let safe = esc(rawText);
  // Code blocks / inline code
  safe = safe.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  // Bold *text* or **text**
  safe = safe.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  safe = safe.replace(/\*([^*\n]+)\*/g, '<strong>$1</strong>');
  // Italic _text_
  safe = safe.replace(/(^|\s)_([^_\n]+)_(?=\s|$|[.,!?])/g, '$1<em>$2</em>');
  return safe;
}

function parseMultimodalMessage(message = {}) {
  const raw = String(message.content || '');
  const explicitType = message.mediaType || '';

  // 1. Audio / PTT detection
  const audioMatch = raw.match(/^\[(?:Áudio|PTT|Audio)(?: transcrito)?\]:\s*["“]?([\s\S]*?)["”]?$/i)
    || raw.match(/^\[Áudio enviado(?:\s*·\s*(.*?))?\]\s*([\s\S]*)$/i);
  if (explicitType === 'audio' || audioMatch) {
    const transcript = audioMatch ? (audioMatch[2] || audioMatch[1] || raw) : raw.replace(/^\[Áudio.*?\]:?\s*/i, '');
    return {
      kind: 'audio',
      transcript: transcript.replace(/^["“]|["”]$/g, '').trim() || 'Mensagem de voz (PTT)',
      duration: '0:08'
    };
  }

  // 2. Image / Vision detection
  const imgMatch = raw.match(/^\[(?:Foto|Imagem)([^\]]*)\]:?\s*([\s\S]*)$/i)
    || raw.match(/^\[(foto enviada[^\]]*)\]\s*([\s\S]*)$/i);
  if (explicitType === 'image' || imgMatch) {
    const label = imgMatch ? (imgMatch[1]?.trim() || 'Imagem analisada via Visão Computacional') : 'Imagem recebida';
    const caption = imgMatch ? (imgMatch[2]?.trim() || raw) : raw;
    return {
      kind: 'image',
      label: label.replace(/^[:\s-]+/, '') || 'Visão Computacional',
      caption: caption || 'Análise visual processada pela Lia.'
    };
  }

  // 3. Document / PDF detection
  const docMatch = raw.match(/^\[Documento\s+([^\]]+?)\s+analisado\]:\s*([\s\S]*)$/i)
    || raw.match(/^\[(?:Documento|PDF|Arquivo)([^\]]*)\]:?\s*([\s\S]*)$/i);
  if (explicitType === 'document' || docMatch) {
    const fileName = message.fileName || (docMatch && docMatch[1]?.trim()) || 'documento_anexo.pdf';
    const summary = docMatch ? (docMatch[2]?.trim() || raw) : raw;
    return {
      kind: 'document',
      fileName,
      summary
    };
  }

  return {
    kind: 'text',
    text: raw
  };
}

function renderWaveformBars(seed = 1) {
  const heights = [28, 52, 75, 42, 90, 64, 38, 82, 95, 50, 34, 72, 88, 60, 44, 78, 92, 55, 36, 68, 80, 48, 62, 35, 70, 54, 40, 30];
  return heights
    .map((h, i) => {
      const mod = ((h + seed * 11 + i * 7) % 70) + 22;
      return `<span style="height:${mod}%"></span>`;
    })
    .join('');
}

let activeAudioInstance = null;

async function playNeuralAudio(text, { voiceName = '', provider = '', model = '', tone = '', onStart, onEnd, onError } = {}) {
  if (activeAudioInstance) {
    try {
      activeAudioInstance.pause();
      activeAudioInstance.currentTime = 0;
    } catch {}
    activeAudioInstance = null;
  }
  if (window.speechSynthesis) window.speechSynthesis.cancel();

  const clean = String(text || '').replace(/[*_#`~]/g, '').slice(0, 320).trim();
  if (!clean) {
    onError?.(new Error('Texto vazio'));
    return;
  }

  try {
    const res = await api('/api/dashboard/tts', {
      method: 'POST',
      body: JSON.stringify({
        text: clean,
        voiceName: voiceName || state.adminConfig?.draft?.voice?.voiceName || state.draft?.voice?.voiceName,
        provider: provider || state.adminConfig?.draft?.voice?.provider || state.draft?.voice?.provider || '',
        model: model || state.adminConfig?.draft?.voice?.model || state.draft?.voice?.model || '',
        tone: tone || state.adminConfig?.draft?.voice?.tone || state.draft?.voice?.tone || ''
      })
    });
    if (res?.ok && res.audioBase64) {
      const src = `data:${res.mimeType || 'audio/wav'};base64,${res.audioBase64}`;
      const audio = new Audio(src);
      activeAudioInstance = audio;
      audio.onplay = () => onStart?.(res);
      audio.onended = () => {
        activeAudioInstance = null;
        onEnd?.();
      };
      audio.onerror = (e) => {
        activeAudioInstance = null;
        onError?.(e);
      };
      await audio.play();
      return res;
    }
    throw new Error(res?.error || 'tts_failed');
  } catch (err) {
    console.warn('[tts] Fallback para síntese de fala local:', err.message);
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(clean);
      utter.lang = 'pt-BR';
      utter.rate = 1.05;
      utter.onstart = () => onStart?.({ engine: 'browser-speech-fallback', isFallback: true, error: err.message });
      utter.onend = () => onEnd?.();
      utter.onerror = () => onEnd?.();
      window.speechSynthesis.speak(utter);
    } else {
      onError?.(err);
      onEnd?.();
    }
  }
}

function playAudioPreview(button, textToSpeak = '') {
  const card = button.closest('.media-audio-card');
  if (!card) return;
  if (card.classList.contains('playing')) {
    if (activeAudioInstance) {
      activeAudioInstance.pause();
      activeAudioInstance = null;
    }
    window.speechSynthesis?.cancel();
    card.classList.remove('playing');
    button.innerHTML = `<svg class="svg-icon sm" width="14" height="14" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3" fill="currentColor"/></svg>`;
    return;
  }

  document.querySelectorAll('.media-audio-card.playing').forEach((other) => {
    other.classList.remove('playing');
  });

  const finish = () => {
    card.classList.remove('playing');
    button.innerHTML = `<svg class="svg-icon sm" width="14" height="14" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3" fill="currentColor"/></svg>`;
  };

  playNeuralAudio(textToSpeak || 'Áudio recebido no WhatsApp', {
    onStart: (info) => {
      card.classList.add('playing');
      button.innerHTML = `<svg class="svg-icon sm" width="14" height="14" viewBox="0 0 24 24"><rect x="6" y="4" width="4" height="16" fill="currentColor"/><rect x="14" y="4" width="4" height="16" fill="currentColor"/></svg>`;
    },
    onEnd: finish,
    onError: finish
  });
}

function setReplyTo(message, index) {
  if (!message) return;
  const sender = message.role === 'user' ? (selectedSession()?.displayName || 'Contato') : 'Lia (Assistente)';
  const content = String(message.content || '').slice(0, 180);
  state.replyTo = { sender, content, index };
  const bar = $('#composer-reply-bar');
  const senderEl = $('#reply-bar-sender');
  const textEl = $('#reply-bar-text');
  if (bar && senderEl && textEl) {
    senderEl.textContent = `Respondendo a ${sender}`;
    textEl.textContent = content;
    bar.classList.remove('hidden');
  }
  $('#message-input')?.focus();
}

function closeComposerAttachPanel() {
  const panel = $('#chat-smart-bar');
  const btn = $('#composer-attach-btn');
  panel?.classList.add('hidden');
  btn?.classList.remove('open');
  btn?.setAttribute('aria-expanded', 'false');
}

function clearReplyTo() {
  state.replyTo = null;
  $('#composer-reply-bar')?.classList.add('hidden');
}

function exportConversationTranscript(session) {
  if (!session) return;
  const lines = [
    `====================================================`,
    `TRANSCRIÇÃO DE ATENDIMENTO · LIA SYNC CONSOLE`,
    `Contato: ${session.displayName || session.name || 'Contato'} (${session.phoneFormatted || session.phone})`,
    `Modo: ${session.human ? 'Atendimento Humano' : 'Lia Automática'}`,
    `Exportado em: ${new Date().toLocaleString('pt-BR')}`,
    `====================================================`,
    ''
  ];
  for (const msg of session.history || []) {
    const time = msg.createdAt ? new Date(msg.createdAt).toLocaleString('pt-BR') : '';
    const who = msg.role === 'user' ? 'CLIENTE' : 'LIA';
    lines.push(`[${time}] ${who}:`);
    lines.push(`${msg.content || ''}`);
    lines.push('');
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `conversa-${String(session.phone || 'sessao').replace(/\D/g, '') || 'simulacao'}.txt`;
  a.click();
  URL.revokeObjectURL(url);
  showToast({ title: 'Transcrição Exportada', message: 'O arquivo .txt da conversa foi baixado.', type: 'success' });
}

const avatarCache = new Map();
const avatarInFlight = new Set();

function isAvatarEligiblePhone(phone = '') {
  const p = String(phone || '').trim();
  return Boolean(p && p !== 'owner_self' && !/^[a-z0-9_]+_self$/i.test(p) && !p.startsWith('sim:'));
}

function applyAvatarToElements(phone, url) {
  if (!url) return;
  document.querySelectorAll(`[data-avatar-phone="${CSS.escape(phone)}"]`).forEach((el) => {
    if (!el.querySelector('img.avatar-img')) {
      const img = document.createElement('img');
      img.className = 'avatar-img';
      img.alt = '';
      img.src = url;
      img.onerror = () => img.remove();
      el.appendChild(img);
    }
  });
}

async function ensureContactAvatar(phone) {
  if (!isAvatarEligiblePhone(phone)) return;
  if (avatarCache.has(phone)) {
    const cached = avatarCache.get(phone);
    if (cached) applyAvatarToElements(phone, cached);
    return;
  }
  if (avatarInFlight.has(phone)) return;
  avatarInFlight.add(phone);
  try {
    const headers = {};
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    const res = await fetch(`/api/dashboard/avatar?phone=${encodeURIComponent(phone)}`, { headers });
    if (res.status === 200) {
      const blob = await res.blob();
      if (blob && blob.size > 0 && blob.type.startsWith('image/')) {
        const url = URL.createObjectURL(blob);
        avatarCache.set(phone, url);
        applyAvatarToElements(phone, url);
        return;
      }
    }
    avatarCache.set(phone, null);
  } catch {
    avatarCache.set(phone, null);
  } finally {
    avatarInFlight.delete(phone);
  }
}

function avatarHtml(phone, fallbackName) {
  const init = esc(initials(fallbackName));
  if (!isAvatarEligiblePhone(phone)) {
    return `<div class="contact-avatar">${init}</div>`;
  }
  const cached = avatarCache.get(phone);
  const imgTag = cached ? `<img class="avatar-img" src="${cached}" alt="" onerror="this.remove()" />` : '';
  return `<div class="contact-avatar" data-avatar-phone="${esc(phone)}">${init}${imgTag}</div>`;
}

function renderList() {
  const query = ($('#search')?.value || '').toLowerCase();
  const filterMode = state.inboxFilter || 'all';
  const stageFilter = $('#inbox-stage-filter')?.value || '';
  const items = state.sessions.filter((item) => {
    if (filterMode === 'human' && !item.human) return false;
    if (filterMode === 'bot' && item.human) return false;
    if (stageFilter === '__not_lead__' && !item.notALead) return false;
    if (stageFilter && stageFilter !== '__not_lead__' && (item.funnelStage || 'novo') !== stageFilter) return false;
    return `${item.name || ''} ${item.displayName || ''} ${item.phone || ''} ${item.phoneFormatted || ''} ${item.email || ''} ${(item.tags || []).join(' ')} ${item.preview || ''}`.toLowerCase().includes(query);
  });

  const convCountEl = $('#conversation-count');
  if (convCountEl) convCountEl.textContent = state.sessions.length;
  const handoffCountEl = $('#handoff-count');
  if (handoffCountEl) handoffCountEl.textContent = state.sessionCounts?.handoff ?? state.sessions.filter((item) => item.human).length;

  const container = $('#conversation-items');
  if (!container) return;

  if (!items.length) {
    const counts = state.sessionCounts || {};
    const otherReal = state.mode !== 'real' && counts.real > 0;
    const otherSim = state.mode !== 'simulation' && counts.simulation > 0;
    let switchHint = '';
    if (otherReal) {
      switchHint = `<button type="button" class="btn-primary btn-sm" data-switch-mode="real" style="margin-top:10px;">Ver ${counts.real} conversa(s) do WhatsApp Real</button>`;
    } else if (otherSim) {
      switchHint = `<button type="button" class="btn-primary btn-sm" data-switch-mode="simulation" style="margin-top:10px;">Ver ${counts.simulation} sessão(ões) no Simulador</button>`;
    } else if (counts.total > 0 && state.mode !== 'all') {
      switchHint = `<button type="button" class="btn-primary btn-sm" data-switch-mode="all" style="margin-top:10px;">Exibir Todas (${counts.total})</button>`;
    }
    container.innerHTML = `<div class="detail-placeholder" style="padding:28px 18px;text-align:center;">
      <div>Nenhuma conversa encontrada para o filtro atual (<b>${state.mode === 'real' ? 'WhatsApp' : state.mode === 'simulation' ? 'Simulador' : 'Todas'}</b>).</div>
      <div style="margin-top:6px;font-size:11.5px;color:var(--text-tertiary);">Use o botão “+” acima para iniciar uma simulação ou alterne o modo.</div>
      ${switchHint}
    </div>`;
    container.querySelectorAll('[data-switch-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetMode = btn.dataset.switchMode;
        const select = $('#mode-selector');
        if (select) {
          select.value = targetMode;
          select.dispatchEvent(new Event('change', { bubbles: true }));
        }
      });
    });
    return;
  }

  container.innerHTML = items
    .map((item) => {
      const titleName = esc(item.displayName || item.name || 'Contato');
      const phoneLabel = esc(item.phoneFormatted || item.phone || '');
      const timeLabel = esc(item.time || '');
      const previewText = esc(item.preview || 'Sem mensagens ainda');
      const isSelected = item.phone === state.selected ? 'selected' : '';
      const statusTitle = item.human ? 'Atendimento humano' : 'Lia ativa (Bot)';
      const statusClass = item.human ? 'human' : 'bot';
      const statusIcon = item.human
        ? '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>'
        : '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v3"/><rect x="4" y="7" width="16" height="12" rx="3"/><circle cx="9.5" cy="13" r="1" fill="currentColor" stroke="none"/><circle cx="14.5" cy="13" r="1" fill="currentColor" stroke="none"/></svg>';
      const mediaIcon = detectConversationMediaBadge(item.preview);
      const originTag = item.origin === 'simulation' ? '<span class="ops-inline-sep">· Simulador</span>' : '';
      const stageObj = FUNNEL_STAGES.find((st) => st.id === (item.funnelStage || 'novo'));
      const crmChip = item.notALead
        ? '<span class="inbox-crm-chip warn">Não é lead</span>'
        : (item.supportModeEnabled || item.knowledgeBaseId || item.knowledgeBaseIds?.length)
          ? '<span class="inbox-crm-chip mint">Suporte</span>'
          : `<span class="inbox-crm-chip">${esc(stageObj ? stageObj.label : 'Novo')}</span>`;
      const dealChip = Number(item.dealValue || 0) > 0 ? `<span class="inbox-crm-val">${formatBRL(item.dealValue)}</span>` : '';

      return `<div class="conversation ${isSelected}" data-phone="${esc(item.phone)}">
        ${avatarHtml(item.phone, titleName)}
        <div class="conversation-body">
          <div class="conversation-top"><strong title="${titleName}">${titleName}</strong><time>${timeLabel}</time></div>
          <div class="conversation-phone-tag">${phoneLabel}${originTag}${dealChip}</div>
          <p>${mediaIcon}${previewText}</p>
          <div class="conversation-badges">${crmChip}<span class="mode-mini ${statusClass}" title="${statusTitle}" aria-label="${statusTitle}">${statusIcon}</span></div>
        </div>
      </div>`;
    })
    .join('');

  container.querySelectorAll('.conversation').forEach((el) => {
    void ensureContactAvatar(el.dataset.phone);
    el.addEventListener('click', () => {
      state.selected = el.dataset.phone;
      clearReplyTo();
      const grid = $('#inbox-grid');
      if (grid) {
        grid.classList.add('mobile-chat-open');
        grid.classList.remove('mobile-context-open');
      }
      const ctxBtn = $('#chat-context-toggle');
      if (ctxBtn && window.innerWidth <= 1120) {
        ctxBtn.classList.remove('active');
        ctxBtn.setAttribute('aria-expanded', 'false');
      }
      render();
    });

    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const phone = el.dataset.phone;
      const sess = state.sessions.find((s) => s.phone === phone);
      if (!sess) return;
      state.selected = phone;
      render();
      openAppleContextMenu({
        x: e.clientX,
        y: e.clientY,
        header: sess.displayName || sess.phoneFormatted || sess.phone,
        items: [
          {
            label: sess.human ? 'Reativar Lia (Automático)' : 'Assumir Atendimento Humano',
            icon: `<svg width="15" height="15" viewBox="0 0 24 24"><path d="M16 3h5v5"/><path d="M4 20 21 3"/></svg>`,
            action: () => setMode(sess.human ? 'bot' : 'human')
          },
          {
            label: 'Copiar Telefone / ID',
            icon: `<svg width="15" height="15" viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
            action: () => {
              navigator.clipboard?.writeText(sess.phoneFormatted || sess.phone);
              showToast({ title: 'Telefone Copiado', message: sess.phoneFormatted || sess.phone, type: 'success' });
            }
          },
          {
            label: 'Exportar Transcrição (.txt)',
            icon: `<svg width="15" height="15" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
            action: () => exportConversationTranscript(sess)
          },
          { divider: true },
          {
            label: sess.origin === 'simulation' ? 'Limpar Sessão de Teste' : 'Arquivar Conversa',
            danger: true,
            icon: `<svg width="15" height="15" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/></svg>`,
            action: () => clearSession()
          }
        ]
      });
    });
  });
}

function updateChatScrollButton() {
  const messagesEl = $('#messages');
  const btn = $('#chat-scroll-bottom');
  if (!messagesEl || !btn) return;
  const distanceFromBottom = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight;
  btn.classList.toggle('hidden', distanceFromBottom < 120);
}

function renderChat({ forceRender = false } = {}) {
  const session = selectedSession();
  syncFinishButton();
  if (!session) {
    state.lastSelectedPhone = null;
    state.lastRenderedChatSig = '';
    $('#chat-empty')?.classList.remove('hidden');
    $('#chat-active')?.classList.add('hidden');
    if ($('#detail-content')) $('#detail-content').innerHTML = '<div class="detail-placeholder">Nenhuma conversa selecionada.</div>';
    return;
  }
  $('#chat-empty')?.classList.add('hidden');
  $('#chat-active')?.classList.remove('hidden');
  const dName = session.displayName || session.name || 'Contato';
  const cleanNum = String(session.phone || '').replace(/\D/g, '');
  const fPhone = session.phoneFormatted || session.phone || '';

  const chatAvatarEl = $('#chat-avatar');
  if (chatAvatarEl) {
    chatAvatarEl.textContent = initials(dName);
    if (isAvatarEligiblePhone(session.phone)) {
      chatAvatarEl.setAttribute('data-avatar-phone', session.phone);
      void ensureContactAvatar(session.phone);
    } else {
      chatAvatarEl.removeAttribute('data-avatar-phone');
    }
  }
  $('#chat-name').textContent = dName;
  const phoneLink = $('#chat-phone-link');
  if (phoneLink) phoneLink.href = cleanNum ? `https://wa.me/${cleanNum}` : '#';
  $('#chat-phone').textContent = fPhone;

  const crmStrip = $('#chat-crm-strip');
  const fichaBtn = $('#chat-open-ficha-btn');
  const isInternalOrSim = session.origin === 'simulation' || session.isInternal;
  if (fichaBtn) {
    fichaBtn.classList.toggle('hidden', isInternalOrSim);
    fichaBtn.onclick = isInternalOrSim ? null : () => openCrmModal(session.phone);
  }
  if (crmStrip) {
    if (isInternalOrSim) {
      crmStrip.classList.add('hidden');
    } else {
      const hasSector = Boolean(session.sectorId);
      const secPill = $('#chat-sector-pill');
      if (secPill) {
        secPill.textContent = session.sectorId || 'Sem setor';
        secPill.classList.toggle('hidden', !hasSector);
      }
      const hasValue = Number(session.dealValue || 0) > 0;
      const valPill = $('#chat-value-pill');
      if (valPill) {
        valPill.textContent = hasValue ? formatBRL(session.dealValue) : '';
        valPill.classList.toggle('hidden', !hasValue);
      }
      let hasProfile = false;
      const profPill = $('#chat-profile-pill');
      if (profPill) {
        if (session.notALead) {
          profPill.textContent = 'Não é lead';
          profPill.className = 'pill mini warn';
          profPill.classList.remove('hidden');
          hasProfile = true;
        } else if (session.supportModeEnabled || session.knowledgeBaseId || session.knowledgeBaseIds?.length) {
          profPill.textContent = 'Suporte (.md)';
          profPill.className = 'pill mini mint';
          profPill.classList.remove('hidden');
          hasProfile = true;
        } else {
          profPill.classList.add('hidden');
        }
      }
      crmStrip.classList.toggle('hidden', !(hasSector || hasValue || hasProfile));
    }
  }

  const pendingOptimistic = state.pendingOutboundByPhone?.get(session.phone) || [];
  const rawHistory = [...(session.history || []), ...pendingOptimistic];
  const searchQ = (state.chatSearchQuery || '').trim().toLowerCase();
  const filteredHistory = rawHistory
    .map((m, idx) => ({ ...m, _idx: idx }))
    .filter((m) => !searchQ || String(m.content || '').toLowerCase().includes(searchQ));

  const searchCountEl = $('#chat-search-count');
  if (searchCountEl) {
    searchCountEl.textContent = searchQ ? `${filteredHistory.length}/${rawHistory.length}` : '';
  }

  const lastMsg = rawHistory[rawHistory.length - 1];
  const lastMsgStamp = lastMsg ? `${lastMsg.createdAt || ''}:${String(lastMsg.content || '').length}` : '0';
  const chatSig = `${session.phone}::${rawHistory.length}::${pendingOptimistic.length}::${lastMsgStamp}::${searchQ}::${session.human}`;
  const switchedSession = state.lastSelectedPhone !== session.phone;
  state.lastSelectedPhone = session.phone;

  const messagesEl = $('#messages');
  if (messagesEl && (forceRender || switchedSession || state.lastRenderedChatSig !== chatSig)) {
    const prevScrollTop = messagesEl.scrollTop;
    const prevDistanceFromBottom = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight;
    const shouldStickToBottom = switchedSession || prevDistanceFromBottom < 140;
    state.lastRenderedChatSig = chatSig;

    messagesEl.innerHTML = filteredHistory.length
      ? filteredHistory
          .map((message) => {
            const idx = message._idx;
            const isUser = message.role === 'user';
            const time = message.createdAt
              ? new Date(message.createdAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' })
              : '';
            const parsed = parseMultimodalMessage(message);

            // Quoted Reply block
            let quoteHtml = '';
            if (message.replyTo && (message.replyTo.content || message.replyTo.text)) {
              const qSender = esc(message.replyTo.sender || 'Mensagem anterior');
              const qText = esc(String(message.replyTo.content || message.replyTo.text).slice(0, 140));
              const qIdx = message.replyTo.index ?? '';
              quoteHtml = `<div class="bubble-quote" data-scroll-msg="${esc(qIdx)}">
                <strong>${qSender}</strong>
                <span>${qText}</span>
              </div>`;
            }

            // Content block by media type
            let bodyHtml;
            if (parsed.kind === 'audio') {
              bodyHtml = `
                <div class="media-card media-audio-card">
                  <div class="media-audio-row">
                    <button type="button" class="audio-play-btn" data-play-audio="${esc(parsed.transcript)}" title="Ouvir prévia de voz">
                      <svg class="svg-icon sm" width="14" height="14" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3" fill="currentColor"/></svg>
                    </button>
                    <div class="audio-waveform">${renderWaveformBars(idx + 1)}</div>
                    <span class="audio-duration">${esc(parsed.duration)}</span>
                  </div>
                  <div class="audio-transcript">
                    <strong>Transcrição de Voz · IA</strong>
                    <div>${formatWhatsAppMarkdown(parsed.transcript)}</div>
                  </div>
                </div>
              `;
            } else if (parsed.kind === 'image') {
              bodyHtml = `
                <div class="media-card">
                  <div class="media-image-preview">
                    <svg class="svg-icon lg" width="20" height="20" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>
                    <span>${esc(parsed.label)}</span>
                  </div>
                  <div class="bubble-body">${formatWhatsAppMarkdown(parsed.caption)}</div>
                </div>
              `;
            } else if (parsed.kind === 'document') {
              bodyHtml = `
                <div class="media-card">
                  <div class="media-doc-row">
                    <div class="media-doc-icon">
                      <svg class="svg-icon" width="16" height="16" viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
                    </div>
                    <div class="media-doc-info">
                      <strong>${esc(parsed.fileName)}</strong>
                      <span>Documento Processado · Memória Ativa</span>
                    </div>
                  </div>
                  <div class="bubble-body" style="margin-top:8px;">${formatWhatsAppMarkdown(parsed.summary)}</div>
                </div>
              `;
            } else {
              const rawText = String(parsed.text || '');
              bodyHtml = `<div class="bubble-body">${formatWhatsAppMarkdown(rawText)}</div>`;
            }

            const readCheck = !isUser
              ? `<svg class="svg-icon xs" width="12" height="12" viewBox="0 0 24 24"><path d="M18 6 7 17l-5-5"/><path d="m22 10-7.5 7.5L13 16"/></svg>`
              : '';

            return `<div class="bubble ${isUser ? 'in' : 'out'}" data-msg-index="${idx}">
              <div class="bubble-actions">
                <button type="button" class="bubble-act-btn" data-msg-reply="${idx}" title="Responder mensagem">
                  <svg class="svg-icon xs" width="12" height="12" viewBox="0 0 24 24"><polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/></svg>
                </button>
                <button type="button" class="bubble-act-btn" data-msg-copy="${idx}" title="Copiar texto">
                  <svg class="svg-icon xs" width="12" height="12" viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
                </button>
                <button type="button" class="bubble-act-btn" data-msg-menu="${idx}" title="Mais opções">
                  <svg class="svg-icon xs" width="12" height="12" viewBox="0 0 24 24"><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/><circle cx="5" cy="12" r="1.5"/></svg>
                </button>
              </div>
              ${quoteHtml}
              ${bodyHtml}
              <small>${isUser ? esc(dName.split(' ')[0].toLowerCase()) : 'lia'}${time ? ` · ${time}` : ''} ${readCheck}</small>
            </div>`;
          })
          .join('')
      : `<div class="detail-placeholder" style="margin:auto">${searchQ ? 'Nenhuma mensagem corresponde à busca neste chat.' : 'Envie uma mensagem ou use os atalhos inteligentes abaixo para iniciar.'}</div>`;

    if (shouldStickToBottom) {
      messagesEl.scrollTop = messagesEl.scrollHeight;
    } else {
      messagesEl.scrollTop = prevScrollTop;
    }
    updateChatScrollButton();

    // Bind audio play buttons
    messagesEl.querySelectorAll('[data-play-audio]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        playAudioPreview(btn, btn.dataset.playAudio);
      });
    });

    // Bind scroll to quoted message
    messagesEl.querySelectorAll('[data-scroll-msg]').forEach((quoteEl) => {
      quoteEl.addEventListener('click', () => {
        const targetIdx = quoteEl.dataset.scrollMsg;
        if (targetIdx === '' || targetIdx == null) return;
        const targetBubble = messagesEl.querySelector(`.bubble[data-msg-index="${targetIdx}"]`);
        if (targetBubble) {
          targetBubble.scrollIntoView({ behavior: 'smooth', block: 'center' });
          targetBubble.style.boxShadow = '0 0 0 2px var(--accent-blue)';
          setTimeout(() => { targetBubble.style.boxShadow = ''; }, 1600);
        }
      });
    });

    // Bind bubble hover actions & context menu
    const openBubbleMenu = (idx, x, y) => {
      const msg = rawHistory[idx];
      if (!msg) return;
      openAppleContextMenu({
        x,
        y,
        header: msg.role === 'user' ? 'Mensagem do Contato' : 'Resposta da Lia',
        items: [
          {
            label: 'Responder com Citação',
            shortcut: 'R',
            icon: `<svg width="15" height="15" viewBox="0 0 24 24"><polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/></svg>`,
            action: () => setReplyTo(msg, idx)
          },
          {
            label: 'Copiar Texto da Mensagem',
            shortcut: '⌘C',
            icon: `<svg width="15" height="15" viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
            action: () => {
              navigator.clipboard?.writeText(msg.content || '');
              showToast({ title: 'Mensagem Copiada', message: String(msg.content || '').slice(0, 80), type: 'success' });
            }
          },
          {
            label: 'Ouvir em Voz Alta (Voz Neural)',
            icon: `<svg width="15" height="15" viewBox="0 0 24 24"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>`,
            action: () => {
              showToast({ title: 'Sintetizando Áudio', message: 'Gerando voz neural no servidor...', type: 'info' });
              playNeuralAudio(msg.content, {
                onStart: (info) => {
                  showToast({ title: 'Reproduzindo Voz Neural', message: `Motor: ${info?.engine || 'neural'}`, type: 'success' });
                },
                onError: (err) => {
                  showToast({ title: 'Falha na Síntese', message: err?.message || 'Erro ao sintetizar áudio', type: 'error' });
                }
              });
            }
          },
          { divider: true },
          {
            label: 'Reutilizar Texto no Campo de Envio',
            icon: `<svg width="15" height="15" viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>`,
            action: () => {
              const input = $('#message-input');
              if (input) {
                input.value = String(msg.content || '');
                input.focus();
              }
            }
          }
        ]
      });
    };

    messagesEl.querySelectorAll('[data-msg-reply]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = Number(btn.dataset.msgReply);
        setReplyTo(rawHistory[idx], idx);
      });
    });

    messagesEl.querySelectorAll('[data-msg-copy]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = Number(btn.dataset.msgCopy);
        const text = rawHistory[idx]?.content || '';
        navigator.clipboard?.writeText(text);
        showToast({ title: 'Texto Copiado', message: text.slice(0, 75), type: 'success' });
      });
    });

    messagesEl.querySelectorAll('[data-msg-menu]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = Number(btn.dataset.msgMenu);
        const rect = btn.getBoundingClientRect();
        openBubbleMenu(idx, rect.left, rect.bottom + 6);
      });
    });

    messagesEl.querySelectorAll('.bubble[data-msg-index]').forEach((bubble) => {
      bubble.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        const idx = Number(bubble.dataset.msgIndex);
        openBubbleMenu(idx, e.clientX, e.clientY);
      });
    });
  }

  const isRealSession = session.origin !== 'simulation' && state.mode === 'real';
  $('#message-input').disabled = false;
  const submitBtn = $('#composer button[type="submit"]');
  if (submitBtn) submitBtn.disabled = false;
  $('#message-input').placeholder = isRealSession
    ? (session.human ? 'Responder cliente via WhatsApp (modo humano ativo)…' : 'Responder cliente via WhatsApp (assume atendimento)…')
    : 'Digite uma mensagem de teste ou use o botão +…';

  const doc = session.lastAnalyzedDocument;
  const docHtml = doc
    ? `<div class="detail-block"><h3>Documento na Memória</h3><div class="detail-row"><span>Arquivo</span><b>${esc(doc.fileName || doc.mediaType || 'Anexo')}</b></div><p class="ops-muted" style="margin:4px 0 0;">${esc(String(doc.analysis || '').slice(0, 220))}${String(doc.analysis || '').length > 220 ? '…' : ''}</p></div>`
    : '';
  const crmHtml = (session.productInterest || session.dealStage || session.contactNotes || session.crmNotes)
    ? `<div class="detail-block"><h3>Dados CRM Extraídos</h3>
        ${session.dealStage ? `<div class="detail-row"><span>Estágio</span><b>${esc(session.dealStage)}</b></div>` : ''}
        ${session.productInterest ? `<div class="detail-row"><span>Interesse</span><b>${esc(session.productInterest)}</b></div>` : ''}
        ${(session.contactNotes || session.crmNotes) ? `<p class="ops-muted" style="margin:6px 0 0;">${esc(session.contactNotes || session.crmNotes)}</p>` : ''}
      </div>`
    : '';

  const stageOptsHtml = FUNNEL_STAGES.map((st) => `<option value="${st.id}"${st.id === (session.funnelStage || 'novo') ? ' selected' : ''}>${st.label}</option>`).join('');
  const kbLinked = (Array.isArray(session.knowledgeBaseIds) && session.knowledgeBaseIds.length
    ? session.knowledgeBaseIds
    : (session.knowledgeBaseId ? [session.knowledgeBaseId] : [])).map(id => `${esc(id)}.md`).join(', ');
  const tagsHtml = (session.tags || []).length
    ? (session.tags || []).map((t) => `<span class="pill mini amber">${esc(t)}</span>`).join(' ')
    : '<span class="ops-muted" style="font-size:11.5px;">Sem tags</span>';

  $('#detail-content').innerHTML = `
    <div class="detail-block">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <h3 style="margin:0;">Contato CRM</h3>
        <button type="button" class="btn-handoff" style="padding:3px 9px;font-size:11px;" id="detail-edit-ficha">Editar Ficha</button>
      </div>
      <div class="detail-profile">
        ${avatarHtml(session.phone, dName)}
        <div style="min-width:0;">
          <strong>${esc(dName)}</strong>
          <span style="display:block;font-family:var(--font-mono);font-size:11.5px;color:var(--text-secondary);">${esc(fPhone)}</span>
          ${session.email ? `<span style="display:block;font-size:11.5px;color:var(--text-tertiary);">${esc(session.email)}</span>` : ''}
          ${cleanNum ? `<a href="https://wa.me/${cleanNum}" target="_blank" rel="noopener" class="detail-wa-link"><span>Abrir no WhatsApp</span><svg class="svg-icon xs" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17 17 7"/><path d="M7 7h10v10"/></svg></a>` : ''}
        </div>
      </div>
    </div>
    <div class="detail-block">
      <h3>Pipeline &amp; Perfil</h3>
      <div class="detail-row">
        <span>Etapa</span>
        <select id="detail-stage-select" class="kanban-stage-select" style="padding:2px 6px;font-size:11.5px;">${stageOptsHtml}</select>
      </div>
      <div class="detail-row"><span>Classificação</span><b>${session.notALead ? 'Não é lead' : 'Lead / Cliente'}</b></div>
      <div class="detail-row"><span>Setor</span><b>${esc(session.sectorId || 'Geral')}</b></div>
      <div class="detail-row"><span>Valor</span><b>${Number(session.dealValue || 0) > 0 ? formatBRL(session.dealValue) : '—'}</b></div>
      <div class="detail-row"><span>Suporte (.md)</span><b>${kbLinked || (session.supportModeEnabled ? 'Ativo' : 'Padrão')}</b></div>
      <div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:6px;">${tagsHtml}</div>
    </div>
    <div class="detail-block">
      <h3>Contexto para a Lia</h3>
      <p class="ops-muted" style="font-size:12px;white-space:pre-wrap;margin:4px 0 0;">${esc(session.aiContext || 'Nenhuma instrução específica cadastrada.')}</p>
    </div>
    ${(session.notes || session.contactNotes || session.crmNotes) ? `<div class="detail-block"><h3>Notas Internas</h3><p class="ops-muted" style="font-size:12px;white-space:pre-wrap;margin:4px 0 0;">${esc(session.notes || session.contactNotes || session.crmNotes)}</p></div>` : ''}
    ${(() => {
      const cfEntries = Object.entries(session.customFields || {});
      return cfEntries.length
        ? `<div class="detail-block"><h3>Campos Customizados</h3>${cfEntries.map(([k, v]) => `<div class="detail-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}</div>`
        : '';
    })()}
    <div class="detail-block">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
        <h3 style="margin:0;">Notas Privadas (Internas)</h3>
        ${session.sla?.active ? `<span class="pill mini ${session.sla.overdue ? 'err' : 'mint'}">${session.sla.overdue ? `SLA atrasado (${session.sla.idleHours}h)` : `SLA ok (${session.sla.idleHours}h)`}</span>` : ''}
      </div>
      <div style="display:flex;gap:6px;margin-bottom:8px;">
        <input type="text" id="detail-note-input" class="kanban-stage-select" style="flex:1;font-size:12px;" placeholder="Nota interna (não vai ao WhatsApp)..." />
        <button type="button" class="btn-handoff primary" style="padding:4px 10px;font-size:11px;" id="detail-note-btn">Salvar</button>
      </div>
      ${(session.internalNotes || []).slice(0, 5).map(n => `<div style="background:rgba(245,158,11,0.12);border-left:3px solid #f59e0b;padding:6px 8px;border-radius:4px;margin-top:4px;font-size:11.5px;"><div style="opacity:0.75;font-size:10.5px;">${esc(n.author || 'Equipe')} · ${esc(n.at ? new Date(n.at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '')}</div><div>${esc(n.text)}</div></div>`).join('') || '<span class="ops-muted" style="font-size:11.5px;">Sem notas privadas ainda.</span>'}
    </div>
    <div class="detail-block">
      <h3>Timeline de Atividades</h3>
      ${(session.activities || []).slice(0, 8).map(a => `<div style="padding:4px 0;border-bottom:1px solid var(--border-hairline,rgba(255,255,255,0.06));font-size:11.5px;"><div><strong>${esc(a.title)}</strong> <span class="ops-muted" style="font-size:10.5px;">· ${esc(a.actor || '')} · ${esc(a.at ? new Date(a.at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '')}</span></div>${a.detail ? `<div class="ops-muted" style="font-size:11px;">${esc(a.detail)}</div>` : ''}</div>`).join('') || '<span class="ops-muted" style="font-size:11.5px;">Nenhuma atividade registrada ainda.</span>'}
    </div>
    <div class="detail-block">
      <h3>Sessão</h3>
      <div class="detail-row"><span>Modo atual</span><b>${session.human ? 'Atendimento Humano' : 'Lia (Automático)'}</b></div>
      <div class="detail-row"><span>Origem</span><b>${session.origin === 'simulation' ? 'Simulador Isolado' : 'WhatsApp Real'}</b></div>
      <div class="detail-row"><span>Última atividade</span><b>${esc(session.time || 'agora')}</b></div>
      <div class="detail-row"><span>Mensagens</span><b>${rawHistory.length}</b></div>
      ${session.handoffReason ? `<div class="detail-row"><span>Motivo Handoff</span><b>${esc(session.handoffReason)}</b></div>` : ''}
    </div>
    ${crmHtml}
    ${docHtml}
    ${(() => {
      const tr = session.metadata?.lastLiaTrace;
      if (!tr) {
        return `<div class="detail-block lia-xray-block">
          <div class="lia-xray-head"><h3>Raio-X da Lia</h3><span class="pill mini">Ao vivo</span></div>
          <p class="ops-muted" style="font-size:11.5px;margin:4px 0 0;">Aguardando próxima resposta da Lia para registrar modelo, bases e ferramentas usadas.</p>
        </div>`;
      }
      const kbMeta = tr.knowledge || {};
      const kbPills = [];
      (kbMeta.supportKbs || []).forEach(kb => kbPills.push(`<span class="lia-xray-pill kb">${esc(kb.title || kb.id)}</span>`));
      if (kbMeta.guidanceKb) kbPills.push(`<span class="lia-xray-pill guidance">${esc(kbMeta.guidanceKb.title || kbMeta.guidanceKb.id)}</span>`);
      if (kbMeta.hasFaq) kbPills.push('<span class="lia-xray-pill">FAQ</span>');
      if (kbMeta.hasAiContext) kbPills.push('<span class="lia-xray-pill">Contexto CRM</span>');
      if (kbMeta.notALead) kbPills.push('<span class="lia-xray-pill warn">Não é lead</span>');
      const toolsList = Array.isArray(tr.tools) ? tr.tools : [];
      const toolsHtml = toolsList.length
        ? toolsList.map(t => `<span class="lia-xray-pill ${t.ok ? 'ok' : 'warn'}">${t.ok ? '✓' : '!'} ${esc(t.name)}</span>`).join('')
        : '<span class="ops-muted" style="font-size:11.5px;">Nenhuma ferramenta acionada</span>';
      const latencyLabel = Number.isFinite(Number(tr.latencyMs)) ? `${(Number(tr.latencyMs) / 1000).toFixed(1)}s` : 'Ao vivo';
      const tokLabel = tr.tokens?.totalTokens ? `${tr.tokens.totalTokens} tok` : '';
      return `<div class="detail-block lia-xray-block">
        <div class="lia-xray-head"><h3>Raio-X da Lia</h3><span class="pill mini mint">${esc(latencyLabel)}${tokLabel ? ` · ${esc(tokLabel)}` : ''}</span></div>
        <div class="detail-row"><span>Modelo</span><b>${esc([tr.provider, tr.model].filter(Boolean).join(' / ') || '—')}${tr.fallbackUsed ? ' (fallback)' : ''}</b></div>
        ${(tr.intent || tr.sector || tr.sentiment) ? `<div class="detail-row"><span>Leitura</span><b>${esc([tr.intent, tr.sector, tr.sentiment].filter(Boolean).join(' · '))}</b></div>` : ''}
        <div class="lia-xray-group"><span>Conhecimento usado</span><div class="lia-xray-pills">${kbPills.length ? kbPills.join('') : '<span class="ops-muted" style="font-size:11.5px;">Apenas prompt base</span>'}</div></div>
        <div class="lia-xray-group"><span>Ferramentas</span><div class="lia-xray-pills">${toolsHtml}</div></div>
        ${tr.contextSummary ? `<p class="ops-muted" style="font-size:11.5px;margin:6px 0 0;line-height:1.4;">${esc(tr.contextSummary)}</p>` : ''}
      </div>`;
    })()}
    <div class="detail-actions">
      <button type="button" class="detail-action primary" id="toggle-mode">${session.human ? 'Reativar Lia (Bot)' : 'Transferir para Humano'}</button>
      <button type="button" class="detail-action danger" id="clear-session">${session.origin === 'simulation' ? 'Limpar Sessão de Teste' : 'Arquivar Conversa'}</button>
    </div>
  `;
  $('#detail-edit-ficha')?.addEventListener('click', () => openCrmModal(session.phone));
  $('#detail-stage-select')?.addEventListener('change', async (e) => {
    const stage = e.target.value;
    await api('/api/dashboard/funnel-stage', { method: 'POST', body: JSON.stringify({ phone: session.phone, stage }) });
    session.funnelStage = stage;
    renderList();
    renderFunnel();
    renderChat({ forceRender: false });
    showToast({ title: 'Etapa Atualizada', message: FUNNEL_STAGES.find(s => s.id === stage)?.label || stage, type: 'success' });
  });
  $('#toggle-mode')?.addEventListener('click', () => setMode(session.human ? 'bot' : 'human'));
  $('#clear-session')?.addEventListener('click', clearSession);
  decorateTechnicalTerms($('#detail-content'));
}

// ============================================================================
// AGENT ARCHITECTURE & ROUTER
// ============================================================================
async function renderAgent({ force = false } = {}) {
  try {
    if (!state.agent || force) {
      state.agent = await api('/api/dashboard/agent-structure');
    }
    const data = state.agent || {};
    const rt = data.runtime || {};

    const capTbody = $('#agent-capabilities-tbody');
    if (capTbody && data.modelCapabilities) {
      const entries = Object.entries(data.modelCapabilities);
      capTbody.innerHTML = entries.map(([modelId, meta]) => {
        const isPrimary = modelId === rt.activeModel;
        const isFallback = Array.isArray(rt.fallbackModels) && rt.fallbackModels.some(f => f.includes(modelId));
        const roleTag = isPrimary
          ? '<span class="inline-role-tag is-primary">Principal</span>'
          : isFallback
          ? '<span class="inline-role-tag is-fallback">Fallback</span>'
          : '<span class="inline-role-tag is-demand">Sob demanda</span>';
        const caps = (meta.capabilities || []).map(c => esc(c)).join(' · ') || '—';
        return `<tr>
          <td><strong>${esc(modelId)}</strong></td>
          <td>${esc((meta.provider || 'gemini').toUpperCase())}</td>
          <td class="ai-hub-caps-cell">${caps}</td>
          <td><code class="tabular-nums">${Number(meta.thinkingBudget || 0)} tokens</code></td>
          <td>${roleTag}</td>
        </tr>`;
      }).join('');
    }

  } catch (error) {
    const capTbody = $('#agent-capabilities-tbody');
    if (capTbody) capTbody.innerHTML = `<tr><td colspan="5" class="table-empty">Não foi possível carregar a matriz de capacidades: ${esc(error.message)}</td></tr>`;
  }
}

// ============================================================================
// TELEMETRY & METRICS
// ============================================================================
async function renderMetrics() {
  try {
    const data = await api('/api/dashboard/metrics');
    state.metrics = data;
    const { overview, circuitBreakers, recentCalls, recentErrors, system, estimatedCost, byProviderModel, source, scope, truncated } = data || {};

    // 1. Latência
    const avg = overview?.avgLatencyMs || 0;
    const elAvg = $('#metric-avg-latency');
    if (elAvg) elAvg.textContent = avg;
    const elLast = $('#metric-last-latency');
    if (elLast) elLast.textContent = overview?.lastLatencyMs ? `${overview.lastLatencyMs} ms` : '-';
    const elP95 = $('#metric-p95-latency');
    if (elP95) elP95.textContent = overview?.p95LatencyMs ? `${overview.p95LatencyMs} ms` : '-';
    const latBadge = $('#metric-latency-badge');
    if (latBadge) {
      if (avg === 0) {
        latBadge.textContent = 'Sem dados';
        latBadge.className = 'pill mini pale';
      } else if (avg < 1200) {
        latBadge.textContent = 'Rápido';
        latBadge.className = 'pill mini mint';
      } else if (avg < 3000) {
        latBadge.textContent = 'Normal';
        latBadge.className = 'pill mini mint';
      } else {
        latBadge.textContent = 'Alto';
        latBadge.className = 'pill mini err';
      }
    }

    // 2. Consumo de Tokens
    const totalTok = overview?.totalTokens || 0;
    const elTok = $('#metric-total-tokens');
    if (elTok) elTok.textContent = totalTok >= 1000 ? `${(totalTok / 1000).toFixed(1)}k` : totalTok;
    const elPromptTok = $('#metric-prompt-tokens');
    if (elPromptTok) elPromptTok.textContent = overview?.totalPromptTokens || 0;
    const elCompTok = $('#metric-completion-tokens');
    if (elCompTok) elCompTok.textContent = overview?.totalCompletionTokens || 0;
    const elCost = $('#metric-cost-badge');
    if (elCost) {
      elCost.textContent = estimatedCost?.complete
        ? `US$ ${Number(estimatedCost.totalUsd || 0).toFixed(4)} / mês`
        : estimatedCost?.knownUsd > 0 ? `≥ US$ ${Number(estimatedCost.knownUsd).toFixed(4)}*` : 'Não calculado';
      elCost.className = `pill mini ${estimatedCost?.complete ? 'mint' : 'pale'}`;
      elCost.title = estimatedCost?.note || 'Custo monetário não calculado.';
    }

    const sourceEl = $('#metrics-data-source');
    if (sourceEl) sourceEl.textContent = `Origem: ${source === 'supabase' ? 'histórico persistido no Supabase' : 'memória desta instância'} · ${scope || 'escopo indisponível'}${truncated ? ' · histórico limitado a 5.000 chamadas' : ''}${estimatedCost?.complete === false ? ' · custo incompleto por tarifa ausente, uso desconhecido ou histórico limitado' : ''}${overview?.tokenUsageComplete === false ? ' · tokens de falhas não contabilizados' : ''}`;

    renderBudgetManager(data);

    const providerTable = $('#metrics-provider-model');
    if (providerTable) {
      const canEditBudgets = state.role === 'admin';
      const configuredRules = Array.isArray(data?.budgetSummary?.budgets) ? data.budgetSummary.budgets : [];
      providerTable.innerHTML = byProviderModel?.length ? byProviderModel.map(item => {
        const monthCost = item.monthlyEstimatedUsd === null
          ? '<span class="ops-muted">Sem tarifa</span>'
          : `<span class="mono-num">US$ ${Number(item.monthlyEstimatedUsd || 0).toFixed(4)}</span>`;
        const tokenUse = item.tokenUsageComplete
          ? `${Number(item.promptTokens || 0).toLocaleString('pt-BR')} / ${Number(item.completionTokens || 0).toLocaleString('pt-BR')}`
          : `${Number(item.promptTokens || 0).toLocaleString('pt-BR')} / ${Number(item.completionTokens || 0).toLocaleString('pt-BR')} · parcial`;
        const hasExactRule = configuredRules.some(
          r => String(r.provider || '').toLowerCase() === String(item.provider || '').toLowerCase() && String(r.model || '') === String(item.model || '')
        );
        const statusMeta = budgetStatusLabel(item.budgetStatus, item.budgetWarnPercent, item.budgetCriticalPercent);
        const pct = item.budgetUsagePercent;
        const barWidth = pct !== null && pct !== undefined ? Math.min(100, Math.max(0, Number(pct))) : 0;
        const scopeHint = item.budgetScope === 'provider' ? 'via provedor' : (item.budgetScope === 'global' ? 'via global' : '');
        let budgetHtml;
        if (item.budgetUsd !== null && item.budgetUsd !== undefined) {
          budgetHtml = `
            <div class="metrics-budget-cell">
              <div class="metrics-budget-top">
                <span class="mono-num">US$ ${Number(item.budgetUsd).toFixed(2)}</span>
                <span class="budget-status-text is-${esc(item.budgetStatus || 'ok')}">${pct !== null && pct !== undefined ? `${Number(pct).toFixed(1)}% · ` : ''}${esc(statusMeta.short)}</span>
              </div>
              <div class="metrics-budget-mini-track" aria-hidden="true">
                <div class="metrics-budget-mini-fill is-${esc(item.budgetStatus || 'ok')}" style="width:${barWidth}%"></div>
              </div>
              <div class="metrics-budget-foot">
                <span class="ops-muted">${scopeHint ? esc(scopeHint) : 'limite do modelo'}</span>
                ${canEditBudgets ? `<button type="button" class="metrics-row-action-btn" data-budget-action="configure" data-provider="${esc(item.provider)}" data-model="${esc(item.model)}">${hasExactRule ? 'Editar' : 'Definir por modelo'}</button>` : ''}
              </div>
            </div>`;
        } else {
          budgetHtml = `
            <div class="metrics-budget-empty-cell">
              <span class="ops-muted">Sem limite</span>
              ${canEditBudgets ? `<button type="button" class="metrics-row-action-btn" data-budget-action="configure" data-provider="${esc(item.provider)}" data-model="${esc(item.model)}">Definir alerta</button>` : ''}
            </div>`;
        }
        return `<tr><td><strong>${esc(item.provider)}</strong><div class="ops-muted">${esc(item.model)}</div></td><td class="mono-num">${item.requests} <span class="ops-muted">(${item.failedRequests} falhas)</span></td><td class="mono-num" title="Chamadas com falha não têm tokens presumidos">${tokenUse}</td><td class="mono-num">${Number(item.avgLatencyMs || 0)} ms</td><td>${monthCost}</td><td>${budgetHtml}</td></tr>`;
      }).join('') : '<tr><td colspan="6" class="table-empty">Nenhuma chamada persistida no escopo informado.</td></tr>';
    }

    if (state.role === 'admin') await loadPricingDraft();

    // 3. Taxa de Sucesso
    const rate = overview?.successRate ?? 100;
    const elRate = $('#metric-success-rate');
    if (elRate) elRate.textContent = `${rate}%`;
    const elReqs = $('#metric-total-reqs');
    if (elReqs) elReqs.textContent = overview?.totalRequests || 0;
    const elFails = $('#metric-total-fails');
    if (elFails) elFails.textContent = overview?.failedRequests || 0;
    const rateBadge = $('#metric-rate-badge');
    if (rateBadge) {
      if (overview?.failedRequests > 0) {
        rateBadge.textContent = `${overview.failedRequests} falhas`;
        rateBadge.className = 'pill mini err';
      } else {
        rateBadge.textContent = '100% estável';
        rateBadge.className = 'pill mini mint';
      }
    }

    // 4. Provedor Ativo
    const elProv = $('#metric-active-provider');
    if (elProv) elProv.textContent = (system?.activeProvider || 'Gemini').toUpperCase();
    const elModel = $('#metric-active-model');
    if (elModel) elModel.textContent = system?.activeModel || '-';
    renderActiveModelLabel();

    // 5. Badge no menu lateral
    const anyQuarantine = Object.values(circuitBreakers || {}).some((c) => c.status === 'aberto');
    const badgeMini = $('#metrics-status-badge');
    if (badgeMini) {
      if (anyQuarantine) {
        badgeMini.textContent = 'alerta';
        badgeMini.className = 'badge-mini err';
      } else if (overview?.failedRequests > 0) {
        badgeMini.textContent = 'atenção';
        badgeMini.className = 'badge-mini warn';
      } else {
        badgeMini.textContent = 'ok';
        badgeMini.className = 'badge-mini ok';
      }
    }

    // 6. Tabela de chamadas recentes
    const elHistCount = $('#metrics-history-count');
    if (elHistCount) elHistCount.textContent = `${recentCalls?.length || 0} registradas`;
    const tbody = $('#metrics-history-tbody');
    if (tbody) {
      if (!recentCalls || recentCalls.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" class="table-empty">Nenhuma chamada registrada ainda. Envie uma mensagem na aba Conversas ou faça um teste de ping.</td></tr>';
      } else {
        tbody.innerHTML = recentCalls
          .map((item) => {
            const time = new Date(item.timestamp).toLocaleTimeString('pt-BR');
            const speedClass = item.latencyMs < 1200 ? 'fast' : item.latencyMs < 3000 ? 'medium' : 'slow';
            const barWidth = Math.min(80, Math.max(10, Math.round((item.latencyMs / 4000) * 80)));
            const statusHtml = item.success
              ? '<span class="pill mini mint">ok</span>'
              : '<span class="pill mini err">falha</span>';
            return `<tr>
            <td><time class="ops-muted">${time}</time></td>
            <td><strong>${esc(item.provider)}</strong><div class="ops-muted">${esc(item.model || '')}</div></td>
            <td><span class="cap-chip">${esc(item.intent || 'outro')}</span></td>
            <td>
              <div class="latency-bar-container">
                <div class="latency-bar ${speedClass}" style="width:${barWidth}px"></div>
                <span>${item.latencyMs} ms</span>
              </div>
            </td>
            <td>${item.tokenUsageKnown === false ? '<span class="ops-muted">tokens desconhecidos</span>' : `<span class="ops-muted">Ent. ${item.promptTokens || 0} · Saí. ${item.completionTokens || 0}</span> <b>(${item.totalTokens || 0})</b>`}</td>
            <td>${statusHtml}</td>
          </tr>`;
          })
          .join('');
      }
    }

    // 7. Lista de Circuit Breakers
    const circuitList = $('#metrics-circuit-list');
    const freeTierList = $('#metrics-freetier-list');
    if (freeTierList) {
      const quotas = Array.isArray(data?.freeTierQuotas) ? data.freeTierQuotas : [];
      freeTierList.innerHTML = quotas.length
        ? quotas.map(q => `<div class="circuit-item"><div><strong>${esc(q.provider)}</strong> <span class="ops-muted" style="font-size:12px;">${esc(q.model || '')}</span></div><div style="display:flex;gap:8px;align-items:center;"><span class="ops-muted" style="font-size:12px;">${q.calls} req · ${q.tokens} tok · ${q.rateLimits}×429</span><span class="pill mini ${q.inCooldown ? 'err' : 'mint'}">${q.inCooldown ? `Cooldown ${Math.ceil(q.cooldownRemainingMs / 1000)}s` : 'Ativo'}</span></div></div>`).join('')
        : '<div class="ops-muted" style="font-size:12px;padding:6px 0;">Nenhum consumo registrado nesta instância ainda.</div>';
    }
    if (circuitList) {
      const provEntries = Object.entries(circuitBreakers || {});
      circuitList.innerHTML = provEntries
        .map(([prov, info]) => {
          const isCurrent = prov === system?.activeProvider;
          let statusBadge = '<span class="pill mini mint">operacional</span>';
          if (!info.configured) statusBadge = '<span class="pill mini pale">não configurado</span>';
          else if (info.status === 'aberto') statusBadge = `<span class="pill mini err">aberto (${info.quarantineSeconds}s)</span>`;
          else if (info.status === 'degradado') statusBadge = `<span class="pill mini amber">degradado (${info.failures} err)</span>`;

          return `<div class="provider-status-card">
          <div>
            <strong>${esc(prov.toUpperCase())}${isCurrent ? ' <span class="ops-inline-accent">· em uso</span>' : ''}</strong>
            <span>${info.configured ? `Disjuntor: ${info.status} · Falhas: ${info.failures}` : 'Chave não configurada no servidor'}</span>
          </div>
          <div>${statusBadge}</div>
        </div>`;
        })
        .join('');
    }

    // 8. Lista de erros sanitizada
    const elErrCount = $('#metrics-errors-count');
    if (elErrCount) elErrCount.textContent = recentErrors?.length || 0;
    const errorsList = $('#metrics-errors-list');
    if (errorsList) {
      if (!recentErrors || recentErrors.length === 0) {
        errorsList.innerHTML = '<div class="detail-placeholder" style="padding:12px 0;color:var(--text-secondary);">Nenhum incidente recente registrado.</div>';
      } else {
        errorsList.innerHTML = recentErrors
          .map((err) => {
            const time = new Date(err.timestamp).toLocaleTimeString('pt-BR');
            return `<div class="error-item">
            <div>
              <strong>${esc(err.provider?.toUpperCase() || 'ERRO')}</strong>
              <div class="ops-muted">${esc(err.message || 'Falha de comunicação')}</div>
            </div>
            <time class="ops-muted">${time}</time>
          </div>`;
          })
          .join('');
      }
    }
  } catch (err) {
    console.error('[metrics]', err);
  }
}

function budgetStatusLabel(status, warnPercent = 75, criticalPercent = 95) {
  switch (status) {
    case 'exceeded':
      return { short: 'Excedido', full: 'Limite excedido (≥100%)' };
    case 'critical':
      return { short: 'Crítico', full: `Alerta crítico (≥${criticalPercent || 95}%)` };
    case 'warning':
      return { short: 'Atenção', full: `Aviso atingido (≥${warnPercent || 75}%)` };
    case 'unpriced':
      return { short: 'Sem tarifa', full: 'Configure a tarifa do modelo para calcular' };
    case 'ok':
      return { short: 'Normal', full: 'Dentro do orçamento' };
    default:
      return { short: 'Sem limite', full: 'Sem limite definido' };
  }
}

function getBudgetRulesFromState() {
  const fromMetrics = state.metrics?.budgetSummary?.budgets;
  if (Array.isArray(fromMetrics)) {
    return fromMetrics.map(rule => ({
      provider: String(rule.provider || '').trim().toLowerCase(),
      model: String(rule.model || '').trim(),
      amountUsd: Number(rule.amountUsd),
      warnPercent: Number(rule.warnPercent || 75),
      criticalPercent: Number(rule.criticalPercent || 95),
      notifyEnabled: rule.notifyEnabled !== false
    }));
  }
  const fromConfig = state.adminConfig?.active?.ai?.monthlyBudgets || state.adminConfig?.draft?.ai?.monthlyBudgets || [];
  return Array.isArray(fromConfig) ? fromConfig.map(rule => ({
    provider: String(rule.provider || '').trim().toLowerCase(),
    model: String(rule.model || '').trim(),
    amountUsd: Number(rule.amountUsd),
    warnPercent: Number(rule.warnPercent || 75),
    criticalPercent: Number(rule.criticalPercent || 95),
    notifyEnabled: rule.notifyEnabled !== false
  })) : [];
}

function populateBudgetModelDatalist(metricsData) {
  const datalist = $('#metrics-budget-models-list');
  const providerSelect = $('#budget-field-provider');
  const seenModels = new Set();
  const seenProviders = new Set(Array.from(providerSelect?.options || []).map(o => o.value));

  const addModel = (m) => {
    const clean = String(m || '').trim();
    if (clean) seenModels.add(clean);
  };
  const addProvider = (p) => {
    const clean = String(p || '').trim().toLowerCase();
    if (clean && providerSelect && !seenProviders.has(clean)) {
      seenProviders.add(clean);
      const opt = document.createElement('option');
      opt.value = clean;
      opt.textContent = clean;
      providerSelect.appendChild(opt);
    }
  };

  for (const row of metricsData?.byProviderModel || []) {
    addProvider(row.provider);
    addModel(row.model);
  }
  if (metricsData?.system?.activeProvider) addProvider(metricsData.system.activeProvider);
  if (metricsData?.system?.activeModel) addModel(metricsData.system.activeModel);
  for (const rule of metricsData?.budgetSummary?.budgets || []) {
    if (rule.provider) addProvider(rule.provider);
    if (rule.model) addModel(rule.model);
  }

  if (datalist) {
    datalist.innerHTML = [...seenModels].sort().map(m => `<option value="${esc(m)}"></option>`).join('');
  }
}

function renderBudgetManager(metricsData) {
  const summary = metricsData?.budgetSummary || {
    ruleCount: 0, totalBudgetUsd: 0, totalSpentUsd: 0, overallUsagePercent: null,
    alertCount: 0, warningCount: 0, criticalCount: 0, exceededCount: 0, budgets: []
  };
  populateBudgetModelDatalist(metricsData);

  const elTotal = $('#budget-kpi-total');
  const elRules = $('#budget-kpi-rules');
  const elSpent = $('#budget-kpi-spent');
  const elPct = $('#budget-kpi-pct');
  const elAlerts = $('#budget-kpi-alerts');
  const elAlertDesc = $('#budget-kpi-alert-desc');

  if (elTotal) elTotal.textContent = summary.ruleCount > 0 ? `US$ ${Number(summary.totalBudgetUsd || 0).toFixed(2)}` : 'Não definido';
  if (elRules) elRules.textContent = summary.ruleCount === 0 ? 'Nenhuma regra ativa' : `${summary.ruleCount} ${summary.ruleCount === 1 ? 'limite ativo' : 'limites ativos'}`;
  if (elSpent) elSpent.textContent = `US$ ${Number(summary.totalSpentUsd || 0).toFixed(4)}`;
  if (elPct) elPct.textContent = summary.overallUsagePercent !== null && summary.overallUsagePercent !== undefined
    ? `${Number(summary.overallUsagePercent).toFixed(1)}% do teto mensal`
    : 'Configure um limite para acompanhar %';
  if (elAlerts) {
    elAlerts.textContent = String(summary.alertCount || 0);
    elAlerts.className = `budget-kpi-value mono-num${summary.exceededCount > 0 || summary.criticalCount > 0 ? ' is-danger' : (summary.warningCount > 0 ? ' is-warn' : '')}`;
  }
  if (elAlertDesc) {
    if (summary.exceededCount > 0) elAlertDesc.textContent = `${summary.exceededCount} excedido(s) · ação imediata`;
    else if (summary.criticalCount > 0) elAlertDesc.textContent = `${summary.criticalCount} em nível crítico`;
    else if (summary.warningCount > 0) elAlertDesc.textContent = `${summary.warningCount} em nível de atenção`;
    else elAlertDesc.textContent = 'Todos os modelos dentro do limite';
  }

  const banner = $('#metrics-budget-alerts-banner');
  if (banner) {
    const activeAlerts = (summary.budgets || []).filter(b => b.status === 'exceeded' || b.status === 'critical' || b.status === 'warning');
    if (!activeAlerts.length) {
      banner.classList.add('hidden');
      banner.innerHTML = '';
    } else {
      const worstStatus = activeAlerts[0].status;
      banner.className = `budget-alert-banner is-${worstStatus}`;
      const itemsText = activeAlerts.slice(0, 3).map(b => {
        const label = b.model ? `${b.provider ? `${b.provider} / ` : ''}${b.model}` : (b.provider || 'Global');
        return `<strong>${esc(label)}</strong> (${b.usagePercent !== null ? `${b.usagePercent}%` : '—'} · US$ ${Number(b.spentUsd || 0).toFixed(4)} / US$ ${Number(b.amountUsd).toFixed(2)})`;
      }).join(' · ');
      const extra = activeAlerts.length > 3 ? ` e +${activeAlerts.length - 3}` : '';
      const heading = worstStatus === 'exceeded'
        ? 'Orçamento excedido'
        : (worstStatus === 'critical' ? 'Alerta crítico de consumo' : 'Alerta de atenção de orçamento');
      banner.innerHTML = `<span class="budget-alert-title">${esc(heading)}:</span> <span class="budget-alert-copy">${itemsText}${esc(extra)}</span>`;
    }
  }

  const listEl = $('#metrics-budget-list');
  if (!listEl) return;
  const rules = Array.isArray(summary.budgets) ? summary.budgets : [];
  const canEdit = state.role === 'admin';

  if (!rules.length) {
    listEl.innerHTML = `
      <div class="budget-empty-state">
        <div>
          <strong>Nenhum limite de orçamento configurado</strong>
          <p>Defina um teto mensal por modelo de IA ou clique em <em>Definir alerta</em> em qualquer linha da tabela de consumo abaixo.</p>
        </div>
        ${canEdit ? '<button type="button" class="admin-ghost-btn btn-sm" data-budget-action="new">Criar primeiro alerta</button>' : ''}
      </div>`;
    return;
  }

  listEl.innerHTML = rules.map((rule, idx) => {
    const scopeLabel = rule.scope === 'model' ? 'Modelo' : (rule.scope === 'provider' ? 'Provedor' : 'Global');
    const title = rule.model
      ? `${rule.provider ? `${rule.provider} / ` : ''}${rule.model}`
      : (rule.provider ? `${rule.provider} (todos os modelos)` : 'Todos os provedores e modelos');
    const statusMeta = budgetStatusLabel(rule.status, rule.warnPercent, rule.criticalPercent);
    const pct = rule.usagePercent !== null && rule.usagePercent !== undefined ? Number(rule.usagePercent) : 0;
    const clampedPct = Math.min(100, Math.max(0, pct));
    const spentText = rule.missingRate
      ? 'Tarifa ausente'
      : `US$ ${Number(rule.spentUsd || 0).toFixed(4)}`;
    const projectedText = rule.projectedUsagePercent !== null && rule.projectedUsagePercent !== undefined
      ? `Projeção mês: ${Number(rule.projectedUsagePercent).toFixed(0)}% (US$ ${Number(rule.projectedMonthlyUsd || 0).toFixed(2)})`
      : (rule.missingRate ? 'Cadastre tarifas abaixo para monitorar' : 'Sem projeção');
    return `
      <div class="budget-rule-row is-${esc(rule.status || 'ok')}">
        <div class="budget-rule-meta">
          <div class="budget-rule-title-line">
            <span class="budget-scope-label">${esc(scopeLabel)}</span>
            <strong>${esc(title)}</strong>
          </div>
          <div class="budget-rule-sub">
            <span class="mono-num">${Number(rule.requests || 0).toLocaleString('pt-BR')} req/mês</span>
            <span>·</span>
            <span>Aviso ${rule.warnPercent}% · Crítico ${rule.criticalPercent}%</span>
            <span>·</span>
            <span>${rule.notifyEnabled ? 'Notificação PC/web ativa' : 'Notificação silenciada'}</span>
          </div>
        </div>
        <div class="budget-rule-progress">
          <div class="budget-progress-numbers">
            <span class="mono-num"><strong>${esc(spentText)}</strong> <span class="ops-muted">/ US$ ${Number(rule.amountUsd).toFixed(2)}</span></span>
            <span class="mono-num budget-pct-label is-${esc(rule.status || 'ok')}">${rule.usagePercent !== null && rule.usagePercent !== undefined ? `${Number(rule.usagePercent).toFixed(1)}%` : '—'}</span>
          </div>
          <div class="budget-progress-track" title="${esc(statusMeta.full)}">
            <div class="budget-progress-fill is-${esc(rule.status || 'ok')}" style="width:${clampedPct}%"></div>
            <span class="budget-marker is-warn" style="left:${rule.warnPercent}%" title="Alerta atenção: ${rule.warnPercent}%"></span>
            <span class="budget-marker is-crit" style="left:${rule.criticalPercent}%" title="Alerta crítico: ${rule.criticalPercent}%"></span>
          </div>
          <div class="budget-progress-foot">
            <span class="ops-muted">${esc(projectedText)}</span>
            <span class="budget-status-text is-${esc(rule.status || 'ok')}">${esc(statusMeta.short)}</span>
          </div>
        </div>
        ${canEdit ? `
        <div class="budget-rule-actions">
          <button type="button" class="admin-ghost-btn btn-sm" data-budget-action="edit" data-budget-index="${idx}">Editar</button>
          <button type="button" class="admin-ghost-btn btn-sm budget-del-btn" data-budget-action="delete" data-budget-index="${idx}">Remover</button>
        </div>` : ''}
      </div>`;
  }).join('');
}

function openBudgetForm({ editIndex = -1, provider = '', model = '', amountUsd = '', warnPercent = 75, criticalPercent = 95, notifyEnabled = true } = {}) {
  const form = $('#metrics-budget-form');
  if (!form) return;
  const provEl = $('#budget-field-provider');
  const normProv = String(provider || '').trim().toLowerCase();
  if (normProv && provEl && !Array.from(provEl.options).some(o => o.value === normProv)) {
    const opt = document.createElement('option');
    opt.value = normProv;
    opt.textContent = normProv;
    provEl.appendChild(opt);
  }
  $('#budget-edit-index').value = String(editIndex);
  if (provEl) provEl.value = normProv;
  if ($('#budget-field-model')) $('#budget-field-model').value = String(model || '');
  if ($('#budget-field-amount')) $('#budget-field-amount').value = amountUsd === '' || amountUsd === null || amountUsd === undefined ? '' : String(amountUsd);
  if ($('#budget-field-warn')) $('#budget-field-warn').value = String(warnPercent ?? 75);
  if ($('#budget-field-critical')) $('#budget-field-critical').value = String(criticalPercent ?? 95);
  if ($('#budget-field-notify')) $('#budget-field-notify').checked = notifyEnabled !== false;
  if ($('#budget-form-title')) {
    $('#budget-form-title').textContent = editIndex >= 0
      ? 'Editar alerta de orçamento'
      : (model ? `Novo alerta para ${normProv ? `${normProv} / ` : ''}${model}` : 'Novo alerta de orçamento');
  }
  const fb = $('#metrics-budget-feedback');
  if (fb) fb.classList.add('hidden');
  form.classList.remove('hidden');
  form.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  if (editIndex < 0 && model) {
    $('#budget-field-amount')?.focus();
  } else {
    provEl?.focus();
  }
}

function closeBudgetForm() {
  const form = $('#metrics-budget-form');
  if (!form) return;
  form.classList.add('hidden');
  const fb = $('#metrics-budget-feedback');
  if (fb) fb.classList.add('hidden');
}

async function persistBudgetRules(nextRules, successMessage) {
  const res = await api('/api/dashboard/metrics/budgets', {
    method: 'PUT',
    body: JSON.stringify({ monthlyBudgets: nextRules, publishNow: true })
  });
  if (!res?.ok) {
    const msg = Array.isArray(res?.errors) && res.errors.length ? res.errors.join(' ') : (res?.error || 'Falha ao salvar orçamento.');
    throw new Error(msg);
  }
  if (res.snapshot) {
    state.adminConfig = res.snapshot;
    updateSectionDiffBadges();
  }
  if ($('#metrics-monthly-budgets')) {
    $('#metrics-monthly-budgets').value = JSON.stringify(res.monthlyBudgets || nextRules, null, 2);
  }
  closeBudgetForm();
  if (typeof showToast === 'function') showToast(successMessage, 'success');
  await renderMetrics();
}

function renderHandoff() {
  const container = $('#handoff-list');
  if (!container) return;
  const list = state.sessions.filter((item) => item.human);
  const counter = $('#handoff-count');
  if (counter) counter.textContent = list.length;

  if (!list.length) {
    container.innerHTML = '<div class="empty-state panel"><p>Nenhum transbordo pendente. A Lia está atendendo normalmente.</p></div>';
    return;
  }

  container.innerHTML = list
    .map((item) => {
      const dName = esc(item.displayName || item.name || 'Contato');
      const fPhone = esc(item.phoneFormatted || item.phone || '');
      const cleanNum = String(item.phone || '').replace(/\D/g, '');
      const reason = esc(item.handoffReason || 'Solicitação para falar diretamente com o responsável');
      const timeWait = esc(item.time || 'recente');
      const urgency = item.handoffUrgency === 'urgente' ? '<span class="pill mini err">URGENTE</span>' : '';

      return `
      <div class="handoff-card">
        <div class="handoff-info">
          <div class="handoff-header">
            <strong>${dName}</strong>
            <span style="font-family:var(--font-mono);font-size:12px;color:var(--text-secondary);">${fPhone}</span>
            ${urgency}
          </div>
          <div class="handoff-reason">Motivo: <em>${reason}</em></div>
          <div class="handoff-meta">
            <span>Última atividade: ${timeWait}</span>
            <span>Origem: ${item.origin === 'simulation' ? 'Simulador Isolado' : 'WhatsApp Real'}</span>
          </div>
        </div>
        <div class="handoff-actions">
          <button class="btn-handoff primary" data-open-chat="${esc(item.phone)}">Abrir no Console</button>
          ${cleanNum ? `<a href="https://wa.me/${cleanNum}" target="_blank" rel="noopener" class="btn-handoff wa"><span>WhatsApp</span><svg class="svg-icon xs" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17 17 7"/><path d="M7 7h10v10"/></svg></a>` : ''}
          <button class="btn-handoff resume" data-resume-bot="${esc(item.phone)}">Reativar Lia</button>
        </div>
      </div>`;
    })
    .join('');

  container.querySelectorAll('[data-open-chat]').forEach((btn) => {
    btn.onclick = () => {
      state.selected = btn.dataset.openChat;
      $('#inbox-grid')?.classList.add('mobile-chat-open');
      showView('inbox');
    };
  });

  container.querySelectorAll('[data-resume-bot]').forEach((btn) => {
    btn.onclick = async () => {
      const phone = btn.dataset.resumeBot;
      btn.disabled = true;
      btn.textContent = 'Reativando…';
      try {
        await api('/api/dashboard/mode', { method: 'POST', body: JSON.stringify({ phone, mode: 'bot' }) });
        showToast({ title: 'Lia Reativada', message: `O atendimento automático foi retomado para ${phone}.`, type: 'success' });
        await refresh();
      } catch (e) {
        showToast({ title: 'Erro ao Reativar', message: e.message || 'Não foi possível reativar a Lia.', type: 'error' });
      }
    };
  });
}

// ============================================================================
// ADMIN CONFIGURATION & COLLAPSIBLE ACCORDIONS
// ============================================================================
const adminGet = (object, path) => path.split('.').reduce((value, key) => value?.[key], object);
const adminSet = (object, path, value) => {
  const keys = path.split('.');
  const last = keys.pop();
  const target = keys.reduce((value, key) => (value[key] ||= {}), object);
  target[last] = value;
};

function adminFeedback(message, type = 'success') {
  const el = $('#admin-feedback');
  if (el) {
    el.textContent = message;
    el.className = `admin-feedback ${type}`;
    clearTimeout(adminFeedback.timer);
    adminFeedback.timer = setTimeout(() => el.classList.add('hidden'), 5000);
  }
  showToast({
    title: type === 'error' ? 'Erro na Configuração' : 'Configuração da Lia',
    message,
    type: type === 'error' ? 'error' : 'success'
  });
}

function renderAdminFaq() {
  const list = $('#admin-faq-list');
  if (!list) return;
  const faq = state.adminConfig?.draft?.knowledge?.faq || [];
  $('#admin-faq-summary').textContent = `${faq.length} perguntas registradas · alterações entram após publicação`;
  list.innerHTML = faq.map((item, index) => `<div class="admin-faq-row" data-faq-index="${index}">
    <div class="admin-faq-key"><span class="faq-index">#${String(index + 1).padStart(2, '0')}</span><input type="text" data-faq-keys value="${esc((item.keys || []).join(', '))}" aria-label="Palavras-chave" placeholder="palavras-chave separadas por vírgula" /></div>
    <textarea data-faq-answer rows="2" aria-label="Resposta">${esc(item.answer || '')}</textarea>
    <label class="faq-enabled"><input type="checkbox" data-faq-enabled ${item.enabled !== false ? 'checked' : ''} /> ativo</label>
    <button type="button" class="icon-btn faq-remove" data-faq-remove="${index}" aria-label="Remover item">
      <svg class="svg-icon xs" width="12" height="12" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
    </button>
  </div>`).join('') || '<div class="detail-placeholder admin-empty">Nenhum item cadastrado. Adicione a primeira resposta da base.</div>';
}

function renderAdminHistory() {
  const listEl = $('#admin-history-list');
  const countEl = $('#admin-history-count');
  if (!listEl) return;
  const history = Array.isArray(state.adminConfig?.history) ? [...state.adminConfig.history].reverse() : [];
  const publishedEntries = history.filter(item => item.action === 'published' || item.action === 'rollback');
  if (countEl) countEl.textContent = `${publishedEntries.length} publicações recentes`;
  if (!history.length) {
    listEl.innerHTML = '<div class="detail-placeholder">Nenhum histórico de revisão registrado ainda.</div>';
    return;
  }
  listEl.innerHTML = history.map((entry) => {
    const time = entry.at ? new Date(entry.at).toLocaleString('pt-BR') : '-';
    const canRollback = Boolean(entry.snapshot) && Number(entry.revision) !== Number(state.adminConfig?.revision);
    const label = entry.action === 'published' ? 'Publicação' : entry.action === 'rollback' ? `Rollback (de v${entry.sourceRevision})` : 'Rascunho salvo';
    return `<article class="ops-row">
      <div>
        <strong>Revisão v${Number(entry.revision || 0)} · ${esc(label)}</strong>
        <div class="ops-muted">Ator: ${esc(entry.actor || 'dashboard')} · Data: ${esc(time)}</div>
      </div>
      <div class="ops-actions">
        ${canRollback ? `<button type="button" class="admin-ghost-btn btn-sm" data-rollback-rev="${Number(entry.revision)}">Restaurar v${Number(entry.revision)}</button>` : ''}
      </div>
    </article>`;
  }).join('');
}

function countLeafDiffs(a, b) {
  if (a === b) return 0;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return JSON.stringify(a) === JSON.stringify(b) ? 0 : 1;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return JSON.stringify(a) === JSON.stringify(b) ? 0 : 1;
  }
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  let count = 0;
  for (const key of keys) {
    count += countLeafDiffs(a[key], b[key]);
  }
  return count;
}

function updateSectionDiffBadges() {
  const active = state.adminConfig?.active;
  const draft = state.adminConfig?.draft;
  if (!active || !draft) return;

  let modifiedSections = 0;
  document.querySelectorAll('.config-accordion[data-section-keys]').forEach((acc) => {
    const keys = (acc.dataset.sectionKeys || '').split(',').map(k => k.trim()).filter(Boolean);
    const differs = keys.some(key => JSON.stringify(adminGet(active, key)) !== JSON.stringify(adminGet(draft, key)));
    acc.classList.toggle('has-draft-diff', differs);
    if (differs) modifiedSections++;
    const badge = acc.querySelector('[data-section-badge]') || (acc.id === 'acc-ai' ? $('#ai-hub-section-badge') : null);
    if (badge) {
      badge.textContent = differs ? 'Modificado no rascunho' : 'Sincronizado';
      badge.className = `admin-status ${differs ? 'dirty' : ''}`;
    }
    if (acc.id === 'acc-ai') {
      const kpiSync = $('#ai-hub-kpi-sync');
      if (kpiSync) {
        kpiSync.textContent = differs ? 'Alterado no rascunho' : 'Sincronizado';
        kpiSync.classList.toggle('is-warn', differs);
      }
    }
  });

  const modifiedFields = countLeafDiffs(active, draft);
  const hasAnyDiff = modifiedFields > 0;
  for (const selector of ['#admin-publish', '#global-publish-btn', '#ai-hub-publish']) {
    const button = $(selector);
    if (button) {
      button.disabled = !hasAnyDiff;
      button.title = hasAnyDiff ? `Publicar ${modifiedFields} alteração(ões) do rascunho` : 'Não há alterações para publicar';
      const baseLabel = selector === '#ai-hub-publish' ? 'Publicar Motor IA' : 'Publicar';
      button.textContent = hasAnyDiff ? `${baseLabel} (${modifiedFields})` : baseLabel;
    }
  }
  window.syncAiHubUI?.();
  $('#admin-draft-badge')?.classList.toggle('hidden', !hasAnyDiff);
  const globalBanner = $('#global-draft-banner');
  if (globalBanner && state.role === 'admin') {
    globalBanner.classList.toggle('hidden', !hasAnyDiff);
    const textEl = $('#global-draft-text');
    if (textEl) {
      textEl.textContent = hasAnyDiff
        ? `${modifiedFields} alteração(ões) em ${modifiedSections || 1} seção(ões)`
        : 'Alterações em rascunho';
    }
  }
  const diffSummary = $('#admin-diff-summary');
  if (diffSummary) {
    diffSummary.textContent = hasAnyDiff
      ? `Há ${modifiedFields} alteração(ões) em rascunho (${modifiedSections || 1} seção(ões)). Publique para atualizar o motor em produção.`
      : `Todas as seções estão sincronizadas com a versão publicada (v${state.adminConfig?.revision || 0}).`;
  }
}

function updateVoiceOptionsVisibility({ autoSelectFirst = false } = {}) {
  const providerSelect = $('#admin-voice-provider');
  const voiceSelect = $('#admin-voice-select');
  if (!providerSelect || !voiceSelect) return;

  const provider = providerSelect.value || 'auto';
  const showAll = provider === 'auto';
  let currentVisible = false;
  let firstVisibleValue = '';

  voiceSelect.querySelectorAll('optgroup[data-voice-provider]').forEach((group) => {
    const matches = showAll || group.dataset.voiceProvider === provider;
    group.hidden = !matches;
    group.disabled = !matches;
    group.querySelectorAll('option').forEach((opt) => {
      opt.hidden = !matches;
      opt.disabled = !matches;
      if (matches) {
        if (!firstVisibleValue) firstVisibleValue = opt.value;
        if (opt.value === voiceSelect.value) currentVisible = true;
      }
    });
  });

  if (autoSelectFirst && !currentVisible && firstVisibleValue) {
    voiceSelect.value = firstVisibleValue;
    voiceSelect.dispatchEvent(new Event('change', { bubbles: true }));
  }
}

function updateHumanDestinationVisibility() {
  const destSelect = $('#admin-human-destination');
  const phoneGroup = $('#admin-human-phone-group');
  if (destSelect && phoneGroup) {
    const isCustom = destSelect.value === 'custom';
    phoneGroup.style.display = isCustom ? 'flex' : 'none';
  }
}

function renderAdmin({ force = false } = {}) {
  if (state.adminFormDirty && !force) return;
  const draft = state.adminConfig?.draft;
  if (!draft) return;
  if (draft.voice && !draft.voice.deliveryMode) {
    draft.voice.deliveryMode = draft.voice.sendTranscriptionWithAudio === false ? 'audio_only' : 'audio_and_text';
  }
  const supportedVoiceNames = new Set([
    'Aoede', 'Kore', 'Leda', 'Zephyr', 'Puck', 'Charon', 'Fenrir',
    'pt-BR-FranciscaNeural', 'pt-BR-ThalitaNeural', 'pt-BR-AntonioNeural',
    'pt-BR-GiovannaNeural', 'pt-BR-BrendaNeural', 'pt-BR-DonatoNeural',
    'alloy', 'ash', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer'
  ]);
  if (draft.voice && !supportedVoiceNames.has(draft.voice.voiceName)) {
    draft.voice.voiceName = 'Aoede';
    if (!state.adminFormDirty && state.adminConfig?.draft?.voice) state.adminConfig.draft.voice.voiceName = 'Aoede';
  }
  // O autosave chama renderAdmin() enquanto o usuário digita: não sobrescreve o
  // campo focado (o valor dele já foi lido para o rascunho) e preserva a seleção,
  // senão o cursor salta para o fim a cada pausa. Cargas explícitas (force) e
  // publish/discard continuam reescrevendo todos os campos.
  const focusedInput = document.activeElement;
  const preserveFocus = !force && Boolean(focusedInput) && focusedInput.matches?.('[data-config]');
  const savedSelection = preserveFocus && typeof focusedInput.selectionStart === 'number'
    ? { start: focusedInput.selectionStart, end: focusedInput.selectionEnd, direction: focusedInput.selectionDirection || 'none' }
    : null;
  document.querySelectorAll('[data-config]').forEach(input => {
    if (preserveFocus && input === focusedInput) return;
    const value = adminGet(draft, input.dataset.config);
    if (input.type === 'checkbox') input.checked = Boolean(value);
    else if (input.dataset.config === 'identity.aliases') input.value = Array.isArray(value) ? value.join(', ') : (value ?? '');
    else input.value = value ?? '';
  });
  if (savedSelection && document.activeElement === focusedInput) {
    try {
      focusedInput.setSelectionRange(savedSelection.start, savedSelection.end, savedSelection.direction);
    } catch {
      // inputs sem suporte a seleção (number, email, date) — nada a restaurar
    }
  }
  renderActiveModelLabel();
  updateHumanDestinationVisibility();
  updateVoiceOptionsVisibility({ autoSelectFirst: false });
  loadProviderModels();
  loadFallbackCatalogs();
  renderHoursWeekdays(draft);
  renderHoursPreview();
  const revision = state.adminConfig.revision || 0;
  $('#admin-version-badge').textContent = `publicado · v${revision}`;
  renderAdminFaq();
  renderAdminHistory();
  updateSectionDiffBadges();
}

function renderActiveModelLabel() {
  const label = $('#admin-ai-active-model');
  if (!label) return;
  const runtime = state.metrics?.system;
  const draft = state.adminConfig?.draft?.ai;
  const active = state.adminConfig?.active?.ai;
  const model = draft?.activeModel || active?.activeModel || runtime?.activeModel || 'gemini-3.8-flash';
  const provider = draft?.activeProvider || active?.activeProvider || runtime?.activeProvider || 'gemini';
  label.textContent = `${provider.toUpperCase()} · ${model}`;
  window.syncAiHubUI?.();
}

function renderHoursWeekdays(draft) {
  const days = Array.isArray(draft?.business?.hoursConfig?.weekdays) ? draft.business.hoursConfig.weekdays.map(Number) : [];
  document.querySelectorAll('.admin-hours-weekday').forEach(input => {
    input.checked = days.includes(Number(input.value));
  });
}

function renderHoursPreview() {
  const badge = $('#admin-hours-published');
  const summary = $('#admin-hours-summary');
  if (!badge || !summary) return;
  const published = state.adminConfig?.hoursPreview || null;
  const draftPreview = state.adminConfig?.hoursDraftPreview || null;
  if (!published && !draftPreview) {
    badge.textContent = 'sem prévia';
    summary.textContent = 'Publique uma versão para ver o expediente efetivo usado pela Lia e lido pelo Chatwoot.';
    return;
  }
  badge.textContent = published
    ? (published.enabled ? (published.isOpenNow ? 'publicado · aberto' : 'publicado · fechado') : 'publicado · 24 horas')
    : 'sem publicação';
  const pending = published && draftPreview && JSON.stringify(published) !== JSON.stringify(draftPreview);
  const next = draftPreview?.enabled && !draftPreview.isOpenNow && draftPreview.nextOpenAt
    ? ` Reabertura em ${new Date(draftPreview.nextOpenAt).toLocaleString('pt-BR')}.` : '';
  summary.textContent = `Rascunho: ${draftPreview?.summary || '–'}.${next}${pending ? ' Ainda vale o expediente publicado até você publicar.' : ''}`;
}

async function loadProviderModels({ refresh = false } = {}) {
  const provider = $('#admin-ai-provider')?.value;
  const primary = $('#admin-ai-model');
  const status = $('#admin-ai-models-status');
  if (!provider || !primary) return;
  if (!refresh && state.modelCatalogProvider === provider && state.modelCatalog.length) {
    renderModelOptions(state.modelCatalog, primary);
    return;
  }
  if (status) status.textContent = 'Consultando catálogo seguro do provedor…';
  try {
    const result = await api(`/api/dashboard/models?provider=${encodeURIComponent(provider)}${refresh ? '&refresh=true' : ''}`);
    if (!result.ok || !Array.isArray(result.models)) throw new Error(result.error || 'catalog_unavailable');
    state.modelCatalogProvider = provider;
    state.modelCatalog = result.models;
    renderModelOptions(result.models, primary);
    if (status) status.textContent = `${result.models.length} modelos disponíveis${result.truncated ? ' (lista parcial)' : ''}${result.cached ? ' (cache)' : ''}. As chaves permanecem protegidas no servidor.`;
  } catch (error) {
    state.modelCatalogProvider = provider;
    state.modelCatalog = [];
    if (status) {
      let code = error.message;
      try { code = JSON.parse(code).error || code; } catch {}
      status.textContent = code === 'provider_not_configured'
        ? 'Este provedor não está configurado no servidor; nenhuma chave é solicitada ou exibida aqui.'
        : `Não foi possível consultar modelos (${code}).`;
    }
    const savedModel = String(state.adminConfig?.draft?.ai?.activeModel || '').trim();
    primary.replaceChildren(new Option(savedModel ? `${savedModel} (salvo no banco)` : 'Catálogo indisponível', savedModel));
    if (savedModel) primary.value = savedModel;
  }
}

function renderModelOptions(models, primary) {
  const draft = state.adminConfig?.draft?.ai || {};
  const selectedPrimary = primary.value || draft.activeModel || '';
  const addOptions = (select, selected, includePrimary) => {
    const allowed = models.filter(model => includePrimary || model.id !== selectedPrimary);
    const ids = new Set(allowed.map(model => model.id));
    select.replaceChildren(new Option(includePrimary ? 'Selecione modelo principal' : 'Nenhum', ''));
    for (const model of allowed) select.add(new Option(`${model.name} · ${model.id}`, model.id));
    if (selected && !ids.has(selected)) select.add(new Option(`${selected} (salvo no banco)`, selected));
    select.value = selected || '';
  };
  addOptions(primary, selectedPrimary, true);
  renderActiveModelLabel();
}

const BUILTIN_PROVIDER_LABELS = {
  gemini: 'Google Gemini',
  groq: 'Groq Cloud',
  nvidia: 'NVIDIA NIM',
  openrouter: 'OpenRouter',
  cloudflare: 'Cloudflare Workers AI',
  openai: 'OpenAI (ChatGPT)',
  qwen: 'Qwen (Alibaba)'
};

function getProviderDisplayLabel(id, info = null) {
  const key = String(id || '').toLowerCase();
  if (info?.name) return info.name;
  return BUILTIN_PROVIDER_LABELS[key] || key.toUpperCase();
}

function getSelectableProviders(extraIds = []) {
  const map = state.configuredProvidersMap;
  const fallbackAll = Object.entries(BUILTIN_PROVIDER_LABELS);
  if (!map || typeof map !== 'object' || !Object.keys(map).length) {
    return fallbackAll;
  }
  const configured = Object.entries(map)
    .filter(([, info]) => info && info.configured === true)
    .map(([id, info]) => [id, getProviderDisplayLabel(id, info)]);

  const result = configured.length ? [...configured] : [...fallbackAll];
  const seen = new Set(result.map(([id]) => id));
  for (const extra of extraIds) {
    const id = String(extra || '').trim().toLowerCase();
    if (!id || seen.has(id)) continue;
    const info = map[id];
    const suffix = info && info.configured === false ? ' (sem chave)' : '';
    result.push([id, `${getProviderDisplayLabel(id, info)}${suffix}`]);
    seen.add(id);
  }
  return result;
}

function syncPrimaryProviderSelect() {
  const select = $('#admin-ai-provider');
  if (!select) return;
  const current = String(select.value || state.adminConfig?.draft?.ai?.activeProvider || 'gemini').trim().toLowerCase();
  const options = getSelectableProviders(current ? [current] : []);
  select.innerHTML = options
    .map(([id, label]) => `<option value="${esc(id)}">${esc(label)}</option>`)
    .join('');
  if (current && options.some(([id]) => id === current)) {
    select.value = current;
  } else if (options.length) {
    select.value = options[0][0];
  }
}

async function refreshConfiguredProviders({ reloadCatalogs = false } = {}) {
  try {
    const data = await api('/api/dashboard/models');
    if (data?.providers && typeof data.providers === 'object') {
      state.configuredProvidersMap = data.providers;
    }
  } catch {}
  syncPrimaryProviderSelect();
  if (reloadCatalogs) {
    await loadProviderModels({ refresh: true });
    await loadFallbackCatalogs({ forceRefreshList: false });
  } else {
    renderFallbackRows();
  }
  window.syncAiHubUI?.();
}

function fallbackEntry(value = '') {
  const raw = String(value || '').trim();
  const match = raw.match(/^([a-z][a-z0-9_-]{1,31}):(.*)$/i);
  if (match) return { provider: match[1].toLowerCase(), model: match[2].trim() };
  const selectable = getSelectableProviders();
  const defaultProv = selectable[0]?.[0] || 'openrouter';
  return { provider: defaultProv, model: raw };
}
function populateFallbackModelSelect(select, provider, selectedModel = '') {
  if (!select) return;
  const models = state.fallbackCatalogs[provider] || [];
  const options = models.map(model => `<option value="${esc(model.id)}" ${model.id === selectedModel ? 'selected' : ''}>${esc(model.name || model.id)} · ${esc(model.id)}</option>`).join('');
  const extra = selectedModel && !models.some(model => model.id === selectedModel)
    ? `<option value="${esc(selectedModel)}" selected>${esc(selectedModel)} (salvo)</option>`
    : '';
  select.innerHTML = `<option value="">Nenhum modelo selecionado</option>${options}${extra}`;
  if (selectedModel) select.value = selectedModel;
}
function renderFallbackRows() {
  const container = $('#admin-fallback-rows');
  if (!container || state.adminFormDirty || container.contains(document.activeElement)) return;
  const values = Array.isArray(state.adminConfig?.draft?.ai?.fallbackModels) ? state.adminConfig.draft.ai.fallbackModels.slice(0, 3) : [];
  const savedProviders = values.map(v => fallbackEntry(v).provider).filter(Boolean);
  const selectableProviders = getSelectableProviders(savedProviders);
  container.innerHTML = [0, 1, 2].map(index => {
    const selected = fallbackEntry(values[index] || '');
    return `<div class="fallback-row-card">
      <span class="fallback-slot-title">Reserva #${index + 1}</span>
      <select class="admin-fallback-provider" data-index="${index}">${selectableProviders.map(([id, name]) => `<option value="${esc(id)}" ${id === selected.provider ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select>
      <select class="admin-fallback-model" data-index="${index}"></select>
    </div>`;
  }).join('');
  [0, 1, 2].forEach(index => {
    const selected = fallbackEntry(values[index] || '');
    const modelSelect = container.querySelector(`.admin-fallback-model[data-index="${index}"]`);
    populateFallbackModelSelect(modelSelect, selected.provider, selected.model);
  });
  container.querySelectorAll('.admin-fallback-provider').forEach(select => select.addEventListener('change', async event => {
    const index = event.target.dataset.index;
    const provider = event.target.value;
    const modelSelect = container.querySelector(`.admin-fallback-model[data-index="${index}"]`);
    state.adminFormDirty = true;
    state.adminChangeVersion += 1;
    clearTimeout(state.adminSaveTimer);
    if (modelSelect) modelSelect.innerHTML = '<option value="">Carregando modelos...</option>';
    await loadFallbackCatalog(provider, { refresh: true });
    populateFallbackModelSelect(modelSelect, provider, '');
  }));
  container.querySelectorAll('.admin-fallback-model').forEach(select => select.addEventListener('change', syncFallbackModelInputs));
}
async function loadFallbackCatalog(provider, { refresh = false } = {}) {
  if (!refresh && state.fallbackCatalogs[provider]) return;
  try {
    const result = await api(`/api/dashboard/models?provider=${encodeURIComponent(provider)}${refresh ? '&refresh=true' : ''}`);
    state.fallbackCatalogs[provider] = result.ok && Array.isArray(result.models) ? result.models : [];
  } catch { state.fallbackCatalogs[provider] = []; }
}
async function loadFallbackCatalogs({ forceRefreshList = true } = {}) {
  if (forceRefreshList || !state.configuredProvidersMap) {
    try {
      const data = await api('/api/dashboard/models');
      if (data?.providers && typeof data.providers === 'object') {
        state.configuredProvidersMap = data.providers;
      }
    } catch {}
    syncPrimaryProviderSelect();
  }
  const values = Array.isArray(state.adminConfig?.draft?.ai?.fallbackModels) ? state.adminConfig.draft.ai.fallbackModels.slice(0, 3) : [];
  const savedProviders = values.map(v => fallbackEntry(v).provider).filter(Boolean);
  const selectable = getSelectableProviders(savedProviders);
  await Promise.all(selectable.map(([provider]) => loadFallbackCatalog(provider)));
  renderFallbackRows();
}

function syncFallbackModelInputs() {
  const hidden = $('#admin-ai-fallbacks');
  if (!hidden) return;
  const primary = $('#admin-ai-model')?.value;
  const selected = [...document.querySelectorAll('.admin-fallback-model')].map(select => {
    const provider = document.querySelector(`.admin-fallback-provider[data-index="${select.dataset.index}"]`)?.value;
    return provider && select.value && !(provider === $('#admin-ai-provider')?.value && select.value === primary) ? `${provider}:${select.value}` : '';
  }).filter(Boolean).slice(0, 3);
  hidden.value = selected.join('\n');
  if (state.adminConfig?.draft?.ai) state.adminConfig.draft.ai.fallbackModels = selected;
  window.syncAiHubUI?.();
  queueAdminSave();
}

function adminReadForm() {
  const draft = state.adminConfig.draft;
  document.querySelectorAll('[data-config]').forEach(input => {
    let value = input.type === 'checkbox' ? input.checked : input.type === 'number' ? Number(input.value) : input.value.trim();
    if (input.dataset.config === 'ai.activeModel' && !value) {
      value = String(draft.ai?.activeModel || '').trim();
    }
    if (input.dataset.config === 'identity.aliases') {
      value = String(input.value).split(/[\n,]/).map(item => item.trim()).filter(Boolean);
    }
    adminSet(draft, input.dataset.config, value);
  });
  draft.business ||= {};
  draft.business.hoursConfig ||= {};
  draft.business.hoursConfig.weekdays = [...document.querySelectorAll('.admin-hours-weekday')]
    .filter(input => input.checked)
    .map(input => Number(input.value))
    .sort((a, b) => a - b);
  const fallbackInput = $('#admin-ai-fallbacks');
  if (fallbackInput) draft.ai.fallbackModels = fallbackInput.value.split(/[\n,]/).map(value => value.trim()).filter(Boolean).slice(0, 3);
  document.querySelectorAll('.admin-faq-row').forEach(row => {
    const index = Number(row.dataset.faqIndex);
    const item = draft.knowledge.faq[index];
    if (!item) return;
    item.keys = row.querySelector('[data-faq-keys]').value.split(',').map(value => value.trim()).filter(Boolean);
    item.answer = row.querySelector('[data-faq-answer]').value.trim();
    item.enabled = row.querySelector('[data-faq-enabled]').checked;
  });
  draft.ai.enableToolCalling = draft.ai.agentMode === 'super_agente';
  if (draft.voice) {
    const delivery = draft.voice.deliveryMode || (draft.voice.sendTranscriptionWithAudio === false ? 'audio_only' : 'audio_and_text');
    draft.voice.deliveryMode = delivery;
    draft.voice.sendTranscriptionWithAudio = delivery !== 'audio_only';
  }
}

async function saveAdminDraft(showMessage = false) {
  if (!state.adminConfig) return;
  if (state.adminSaveInFlight) {
    state.adminSaveQueued = true;
    return;
  }
  adminReadForm();
  const requestVersion = state.adminChangeVersion;
  const payload = JSON.parse(JSON.stringify(state.adminConfig.draft));
  state.adminSaveInFlight = true;
  let result;
  try {
    result = await api('/api/admin/config/draft', { method: 'PATCH', body: JSON.stringify({ ...payload, baseRevision: state.adminConfig?.revision }) });
  } finally {
    state.adminSaveInFlight = false;
  }
  if (!result.ok) throw new Error((result.errors || []).join(' '));
  if (result.persistence && result.persistence !== 'supabase') throw new Error(result.persistenceError || 'O backend não confirmou a persistência do rascunho.');
  if (requestVersion === state.adminChangeVersion) {
    state.adminConfig = result.snapshot;
    state.adminFormDirty = false;
    renderAdmin();
  } else {
    queueAdminSave();
  }
  if (state.adminSaveQueued) {
    state.adminSaveQueued = false;
    clearTimeout(state.adminSaveTimer);
    state.adminSaveTimer = setTimeout(() => saveAdminDraft().catch(error => adminFeedback(error.message, 'error')), 0);
  }
  if (showMessage) adminFeedback('Rascunho salvo no Supabase. Publique quando desejar aplicar no WhatsApp.', 'success');
}

function queueAdminSave() {
  state.adminFormDirty = true;
  state.adminChangeVersion += 1;
  clearTimeout(state.adminSaveTimer);
  state.adminSaveTimer = setTimeout(() => saveAdminDraft().catch(error => adminFeedback(error.message, 'error')), 650);
}

async function renderAdminData() {
  const requestVersion = state.adminChangeVersion;
  try {
    const snapshot = await api('/api/admin/config');
    if (state.adminFormDirty || requestVersion !== state.adminChangeVersion) return;
    state.adminConfig = snapshot;
    state.adminFormDirty = false;
    renderAdmin();
    if (state.adminConfig.persistence !== 'supabase') adminFeedback(state.adminConfig.persistenceError ? `Banco não gravando: ${state.adminConfig.persistenceError}` : 'Banco não configurado: alterações estão somente no arquivo local.', 'error');
  } catch (error) {
    adminFeedback(`Não foi possível carregar a configuração: ${error.message}`, 'error');
  }
}

async function publishAdminChanges() {
  const btn = $('#admin-publish');
  const globalBtn = $('#global-publish-btn');
  setButtonLoading(btn, true, 'Publicando…');
  setButtonLoading(globalBtn, true, 'Publicando…');
  try {
    if (state.adminConfig && state.adminFormDirty) {
      await saveAdminDraft();
    }
    const result = await api('/api/admin/config/publish', { method: 'POST', body: JSON.stringify({ baseRevision: state.adminConfig?.revision }) });
    if (!result.ok) throw new Error((result.errors || []).join(' '));
    state.adminConfig = result.snapshot;
    renderAdmin({ force: true });
    adminFeedback(`Revisão v${result.snapshot.revision} publicada e ativa em tempo real!`, 'success');
    if (state.view === 'tools') await renderTools();
    if (state.view === 'metrics') await renderOverview();
  } catch (error) {
    if (error?.payload?.noChanges || /Não há alterações no rascunho para publicar/i.test(error?.message || '')) {
      if (error?.payload?.snapshot) state.adminConfig = error.payload.snapshot;
      renderAdmin({ force: true });
      const rev = state.adminConfig?.revision ? ` (v${state.adminConfig.revision})` : '';
      adminFeedback(`Todas as alterações já estão publicadas${rev}.`, 'info');
      opsFeedback('tools-feedback', `Todas as alterações já estão publicadas${rev}.`, 'info');
      return;
    }
    adminFeedback(`Erro na publicação: ${error.message}`, 'error');
    opsFeedback('tools-feedback', `Erro na publicação: ${error.message}`, 'error');
  } finally {
    setButtonLoading(btn, false);
    setButtonLoading(globalBtn, false);
    updateSectionDiffBadges();
  }
}

async function discardAdminDraft() {
  if (!state.adminConfig) return;
  const cancelBtn = $('#global-cancel-btn');
  setButtonLoading(cancelBtn, true, 'Cancelando…');
  try {
    const result = await api('/api/admin/config/discard', { method: 'POST', body: '{}' });
    if (!result.ok) throw new Error((result.errors || []).join(' ') || 'Falha ao descartar rascunho.');
    state.adminConfig = result.snapshot;
    state.adminFormDirty = false;
    renderAdmin({ force: true });
    adminFeedback('Rascunho descartado. Configurações restauradas para a versão publicada.', 'success');
    if (state.view === 'tools') await renderTools();
    if (state.view === 'metrics') await renderOverview();
  } catch (error) {
    adminFeedback(`Erro ao cancelar rascunho: ${error.message}`, 'error');
    opsFeedback('tools-feedback', `Erro ao cancelar rascunho: ${error.message}`, 'error');
  } finally {
    setButtonLoading(cancelBtn, false);
  }
}

const ROLE_LEVEL = { viewer: 0, operator: 1, admin: 2 };
function syncModeSelectorVisibility() {
  const level = ROLE_LEVEL[state.role] ?? 0;
  const showModeControl = state.view === 'inbox' && level >= ROLE_LEVEL.operator;
  $('.segmented-control')?.classList.toggle('hidden', !showModeControl);
  $('#mode-selector')?.classList.toggle('hidden', !showModeControl);
}
function applyRoleVisibility() {
  const level = ROLE_LEVEL[state.role] ?? 0;
  document.querySelectorAll('[data-role]').forEach(el => el.classList.toggle('hidden', level < (ROLE_LEVEL[el.dataset.role] ?? 2)));
  const operationalControls = ['#refresh', '#new-sim', '#overview-open-simulation'];
  operationalControls.forEach(selector => $(selector)?.classList.toggle('hidden', level < ROLE_LEVEL.operator));
  syncModeSelectorVisibility();
  if (level < ROLE_LEVEL.operator && ['inicio', 'inbox', 'handoff', 'admin'].includes(state.view)) showView('metrics');
  updateSidebarUserProfile();
}

function opsFeedback(id, message, type = 'success') {
  const element = $(`#${id}`);
  if (element) {
    element.textContent = message;
    element.className = `admin-feedback ${type}`;
    element.classList.remove('hidden');
  }
  showToast({
    title: type === 'error' ? 'Falha na Operação' : 'Atualização do Sistema',
    message,
    type: type === 'error' ? 'error' : 'success'
  });
}

// ============================================================================
// OVERVIEW, TOOLS, CAMPAIGNS, USERS, INTEGRATIONS
// ============================================================================
function drawOverviewLatencySvg(latEl) {
  if (!latEl) return;
  const wrap = latEl.querySelector('.chart-svg-wrap');
  if (!wrap) return;

  const samples = state.overviewSamples.length
    ? state.overviewSamples
    : [{ ts: '--:--:--', latencyMs: 0, requests: 0 }];

  const w = Math.max(220, Math.round(wrap.clientWidth || 520));
  const h = Math.max(148, Math.round(wrap.clientHeight || 156));
  wrap._lastW = wrap.clientWidth;
  wrap._lastH = wrap.clientHeight;

  const maxLat = Math.max(100, ...samples.map((s) => s.latencyMs));
  const insetX = 6;
  const padTop = 10;
  const padBottom = 10;
  const plotW = Math.max(1, w - insetX * 2);
  const plotH = Math.max(1, h - padTop - padBottom);

  const pts = samples.map((s, idx) => {
    const x = samples.length === 1 ? w / 2 : insetX + (idx / (samples.length - 1)) * plotW;
    const y = padTop + plotH - (Math.min(s.latencyMs, maxLat) / maxLat) * plotH;
    return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)), ...s };
  });

  const midY = Number((padTop + plotH / 2).toFixed(1));
  const baseY = h - padBottom;
  const innerPoints = pts.map((p) => `L${p.x},${p.y}`).join(' ');
  const linePath = `M0,${pts[0].y} ${innerPoints} L${w},${pts[pts.length - 1].y}`;
  const areaPath = `${linePath} L${w},${h} L0,${h} Z`;
  const circles = pts.map((p) => `<circle cx="${p.x}" cy="${p.y}" r="3.2" fill="var(--accent-mint)" stroke="var(--bg-surface)" stroke-width="1.4"><title>${esc(p.ts)}: ${p.latencyMs} ms (${p.requests} req)</title></circle>`).join('');

  wrap.innerHTML = `
    <svg width="100%" height="100%" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-label="Gráfico de latência em tempo real">
      <line x1="0" y1="${padTop}" x2="${w}" y2="${padTop}" stroke="var(--border-hairline)" stroke-dasharray="3 3" stroke-width="1" vector-effect="non-scaling-stroke" />
      <line x1="0" y1="${midY}" x2="${w}" y2="${midY}" stroke="var(--border-hairline)" stroke-dasharray="3 3" stroke-width="1" vector-effect="non-scaling-stroke" />
      <line x1="0" y1="${baseY}" x2="${w}" y2="${baseY}" stroke="var(--border-hairline)" stroke-width="1" vector-effect="non-scaling-stroke" />
      <path d="${areaPath}" fill="var(--accent-blue-soft)" />
      <path d="${linePath}" fill="none" stroke="var(--accent-green)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" />
      ${circles}
    </svg>
  `;
}

function renderOverviewCharts(metrics, health) {
  const latEl = $('#overview-chart-latency');
  const modEl = $('#overview-chart-models');
  const succBadge = $('#chart-success-badge');
  const latSub = $('#chart-latency-subtitle');
  const modSub = $('#chart-models-subtitle');
  if (!latEl || !modEl) return;

  const avgLat = Number(metrics?.overview?.avgLatencyMs || 0);
  const totalReq = Number(metrics?.overview?.totalRequests || 0);
  const successRate = Number(metrics?.overview?.successRate ?? 100);
  const nowLabel = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  state.overviewSamples.push({ ts: nowLabel, latencyMs: avgLat, requests: totalReq });
  if (state.overviewSamples.length > 16) state.overviewSamples.shift();

  if (succBadge) {
    succBadge.textContent = `${successRate}% sucesso`;
    succBadge.className = `pill mini ${successRate >= 95 ? 'mint' : successRate >= 80 ? 'amber' : 'err'}`;
  }
  if (latSub) latSub.textContent = `${state.overviewSamples.length} amostra(s) em sessão · última às ${nowLabel}`;

  const samples = state.overviewSamples;
  const uptimeText = health?.liveness?.uptimeSeconds != null ? `${Math.floor(health.liveness.uptimeSeconds / 60)} min` : 'ativo';

  let wrap = latEl.querySelector('.chart-svg-wrap');
  let legend = latEl.querySelector('.chart-legend-row');
  if (!wrap || !legend) {
    latEl.innerHTML = `
      <div class="chart-svg-wrap"></div>
      <div class="chart-legend-row"></div>
    `;
    wrap = latEl.querySelector('.chart-svg-wrap');
    legend = latEl.querySelector('.chart-legend-row');
  }

  legend.innerHTML = `
    <span>Pico observado: <strong>${Math.max(0, ...samples.map((s) => s.latencyMs))} ms</strong></span>
    <span>Chamadas acumuladas: <strong>${totalReq}</strong></span>
    <span>Uptime: <strong>${uptimeText}</strong></span>
  `;

  drawOverviewLatencySvg(latEl);

  if (wrap && !wrap._ro && typeof ResizeObserver === 'function') {
    wrap._ro = new ResizeObserver(() => {
      if (!wrap.clientWidth || !wrap.clientHeight) return;
      if (wrap.clientWidth === wrap._lastW && wrap.clientHeight === wrap._lastH) return;
      requestAnimationFrame(() => drawOverviewLatencySvg(latEl));
    });
    wrap._ro.observe(wrap);
  }

  const byModelRaw = metrics?.byModel || metrics?.models || {};
  const entries = Array.isArray(byModelRaw)
    ? byModelRaw.map((m) => [m.model || m.name || 'modelo', Number(m.requests || m.count || 0)])
    : Object.entries(byModelRaw).map(([k, v]) => [k, typeof v === 'object' ? Number(v.requests || v.count || 0) : Number(v || 0)]);

  entries.sort((a, b) => b[1] - a[1]);
  const top = entries.slice(0, 5);
  const maxCount = Math.max(1, ...top.map(([, c]) => c));

  if (modSub) modSub.textContent = top.length ? `${top.length} modelo(s) ativos no ledger` : 'Aguardando chamadas de IA no período';

  if (!top.length) {
    const activeProvider = `${(health?.system?.provider || 'gemini').toUpperCase()} · ${health?.system?.model || '-'}`;
    modEl.innerHTML = `
      <div class="model-bar-list">
        <div class="model-bar-row">
          <div class="model-bar-meta"><strong>${esc(activeProvider)}</strong><span>${totalReq} chamada(s)</span></div>
          <div class="model-bar-track"><div class="model-bar-fill" style="width:${totalReq > 0 ? 100 : 12}%"></div></div>
        </div>
        <div class="ops-muted">Taxa de sucesso global: ${successRate}% · fonte ${metrics?.source === 'supabase' ? 'Supabase' : 'Memória'}</div>
      </div>
    `;
    return;
  }

  modEl.innerHTML = `<div class="model-bar-list">${top.map(([name, count], idx) => {
    const pct = Math.max(6, Math.round((count / maxCount) * 100));
    return `
      <div class="model-bar-row">
        <div class="model-bar-meta"><strong>${esc(name)}</strong><span>${count} req</span></div>
        <div class="model-bar-track"><div class="model-bar-fill ${idx > 0 ? 'secondary' : ''}" style="width:${pct}%"></div></div>
      </div>
    `;
  }).join('')}</div>`;
}

function startOverviewPolling() {
  if (state.overviewPollTimer) clearInterval(state.overviewPollTimer);
  state.overviewPollTimer = setInterval(() => {
    if (!document.hidden && state.initialized && state.view === 'metrics') {
      renderOverview({ silent: true }).catch(() => {});
    }
  }, 10000);
}

async function renderOverview(opts = {}) {
  const healthEl = $('#overview-health');
  const costsEl = $('#overview-costs');
  const modelsEl = $('#overview-models');
  const operationsEl = $('#overview-operations');
  if (!healthEl) return;
  if (!opts.silent) {
    setTopProgress(true);
    if (!state.health) {
      healthEl.innerHTML = renderSkeletonCards(3);
      if (costsEl) costsEl.innerHTML = renderSkeletonCards(2);
      if (modelsEl) modelsEl.innerHTML = renderSkeletonCards(2);
      if (operationsEl) operationsEl.innerHTML = renderSkeletonCards(2);
    }
  }
  try {
    const tasks = [
      api('/api/dashboard/health-summary'),
      api('/api/dashboard/metrics'),
      api('/api/dashboard/integrations').catch(() => null)
    ];
    const [healthResult, metricsResult, integResult] = await Promise.allSettled(tasks);
    const health = healthResult.status === 'fulfilled' ? healthResult.value : null;
    const metrics = metricsResult.status === 'fulfilled' ? metricsResult.value : null;
    const integrations = integResult.status === 'fulfilled' ? integResult.value : null;

    state.health = health;
    state.metrics = metrics;
    if (integrations) state.integrations = integrations;

    const ev = integrations?.evolution;
    if ($('#ov-kpi-wa')) {
      $('#ov-kpi-wa').textContent = ev ? (ev.connected ? 'Conectado' : ev.status) : (health?.readiness?.ok ? 'Online' : 'Verificando');
      $('#ov-kpi-wa-sub').textContent = ev
        ? (ev.isBaileysNative ? `Baileys Nativo · ${ev.instance || '-'}` : `Instância ${ev.instance || '-'} · ${ev.latencyMs ?? '-'} ms`)
        : `Instância ${health?.system?.instance || '-'}`;
    }
    if ($('#ov-kpi-ai')) {
      $('#ov-kpi-ai').textContent = `${(health?.system?.provider || 'gemini').toUpperCase()} · ${health?.system?.model || '-'}`;
      $('#ov-kpi-ai-sub').textContent = `Revisão publicada v${health?.system?.revision ?? state.adminConfig?.revision ?? 0}`;
    }
    if ($('#ov-kpi-sessions')) {
      const sys = metrics?.system || {};
      $('#ov-kpi-sessions').textContent = `${Number(sys.totalSessions ?? state.sessionCounts?.total ?? state.sessions.length)}`;
      $('#ov-kpi-sessions-sub').textContent = `${Number(sys.handoffWaiting ?? state.sessionCounts?.handoff ?? state.sessions.filter(s => s.human).length)} em atendimento humano`;
    }
    if ($('#ov-kpi-bridge')) {
      const br = integrations?.chatwootBridge;
      const sec = integrations?.sectorsProjection;
      $('#ov-kpi-bridge').textContent = br?.status === 'ok' || br?.lastReadAt ? `Sincronizada (v${br.revision ?? 0})` : (br?.status || 'Aguardando leitura');
      $('#ov-kpi-bridge-sub').textContent = `${Number(sec?.count || 0)} setor(es) projetados pelo Chatwoot`;
    }

    healthEl.innerHTML = '';

    const cost = metrics?.estimatedCost;
    if (costsEl) {
      costsEl.innerHTML = `
        <div class="ops-row"><strong>Custo estimado no mês (UTC)</strong><span>${cost?.complete ? `US$ ${Number(cost.totalUsd || 0).toFixed(4)}` : cost?.knownUsd > 0 ? `≥ US$ ${Number(cost.knownUsd).toFixed(4)}` : 'não calculado'}</span></div>
        <div class="ops-row"><strong>Telemetria & Chamadas</strong><span>${metrics?.source === 'supabase' ? 'persistente (Supabase)' : 'memória local'} · ${Number(metrics?.overview?.totalRequests || 0)} chamadas</span></div>
        <div class="ops-row"><strong>Latência média / Taxa de sucesso</strong><span>${Number(metrics?.overview?.avgLatencyMs || 0)} ms · ${Number(metrics?.overview?.successRate ?? 100)}%</span></div>
      `;
    }
    if (modelsEl) {
      modelsEl.innerHTML = Object.entries(metrics?.circuitBreakers || {}).map(([provider, item]) => `
        <div class="ops-row">
          <strong>${esc(provider.toUpperCase())}</strong>
          <span class="pill mini ${!item.configured ? 'pale' : item.status === 'aberto' ? 'err' : 'mint'}">${esc(item.status || 'desconhecido')} · ${item.configured ? `${Number(item.failures || 0)} falhas` : 'não configurado'}</span>
        </div>`).join('') || '<div class="ops-row">Nenhum provedor reportado.</div>';
    }
    if (operationsEl) {
      const sys = metrics?.system || {};
      operationsEl.innerHTML = `
        <div class="ops-row"><strong>Sessões Ativas / Simulação</strong><span>${Number(sys.totalSessions ?? state.sessionCounts?.total ?? 0)} totais · ${Number(state.sessionCounts?.simulation ?? 0)} sim</span></div>
        <div class="ops-row"><strong>Transbordos Humanos</strong><span>${Number(sys.handoffWaiting ?? state.sessionCounts?.handoff ?? 0)} aguardando</span></div>
        <div class="ops-row"><strong>Persistência de Estado</strong><span class="pill mini ${metrics?.source === 'supabase' ? 'mint' : 'amber'}">${metrics?.source === 'supabase' ? 'Supabase ativo' : 'memória local'}</span></div>
      `;
    }
    renderOverviewCharts(metrics, health);
    startOverviewPolling();
    decorateTechnicalTerms($('#metrics-view'));
  } finally {
    if (!opts.silent) setTopProgress(false);
  }
}

async function renderTools() {
  try {
    state.tools = await api('/api/dashboard/tools');
    const catalog = state.role === 'admin' && state.tools.draft ? state.tools.draft : state.tools;
    const activeTools = new Map((state.tools.active?.tools || state.tools.tools || []).map(tool => [tool.name, tool.enabled]));
    const list = $('#tools-catalog');
    $('#tools-catalog-count').textContent = `${catalog.tools.length} ferramentas · ${state.tools.persistence || 'configuração local'} · rev v${state.tools.revision || 0}`;
    const webEnabled = Boolean(catalog.webSearch.enabled);
    const activeWebEnabled = state.tools.active?.webSearch?.enabled !== false;
    const webDraftDiffers = state.role === 'admin' && webEnabled !== activeWebEnabled;
    $('#tools-web-search').checked = webEnabled;
    $('#tools-web-search').disabled = state.role !== 'admin';
    const updateWebSearchBadge = (isEnabled) => {
      const webBadge = $('#tools-web-badge');
      if (!webBadge) return;
      if (!isEnabled) {
        webBadge.textContent = 'Desativado';
        webBadge.className = 'pill mini amber';
      } else if (catalog.webSearch.geminiConfigured) {
        webBadge.textContent = 'Ativo · Gemini';
        webBadge.className = 'pill mini mint';
      } else {
        webBadge.textContent = 'Ativo · Fallback Web';
        webBadge.className = 'pill mini mint';
      }
    };
    updateWebSearchBadge(webEnabled);
    const webModelLabel = catalog.webSearch.model ? ` (${catalog.webSearch.model})` : '';
    const webStatusLabel = catalog.webSearch.geminiConfigured
      ? 'Google Search Grounding ativo'
      : 'Busca web pública ativa (adicione GEMINI_API_KEY para Google Search Grounding)';
    const webDiffLabel = webDraftDiffers ? ` · rascunho difere do publicado (${activeWebEnabled ? 'ligado' : 'desligado'})` : '';
    $('#tools-web-search-meta').textContent = `${catalog.webSearch.provider}${webModelLabel} · ${webStatusLabel} · aplicado a ${catalog.webSearch.appliesTo.join(' e ')}${webDiffLabel}`;
    list.innerHTML = catalog.tools.map(tool => {
      const active = activeTools.get(tool.name) !== false;
      const draftDiffers = tool.enabled !== active;
      const schema = Array.isArray(tool.settingsSchema) ? tool.settingsSchema : [];
      const currentSettings = tool.settings && typeof tool.settings === 'object' ? tool.settings : {};
      const settingsHtml = schema.length ? `
        <details class="tool-settings-details">
          <summary><span>Configurações da ferramenta (${schema.length})</span><svg class="chevron-svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg></summary>
          <div class="tool-settings-body">
            ${schema.map(field => `
              <label class="tool-setting-field">
                <span>${esc(field.label || field.key)}</span>
                <input
                  type="${esc(field.type || 'text')}"
                  data-tool-setting-tool="${esc(tool.name)}"
                  data-tool-setting-key="${esc(field.key)}"
                  value="${esc(currentSettings[field.key] ?? '')}"
                  placeholder="${esc(field.placeholder || '')}"
                  ${state.role === 'admin' ? '' : 'disabled'}
                />
              </label>
            `).join('')}
          </div>
        </details>
      ` : '';
      return `<article class="tool-card">
        <div class="tool-card-head">
          <strong><code>${esc(tool.name)}</code></strong>
          <input type="checkbox" class="tool-toggle" data-tool="${esc(tool.name)}" aria-label="Ativar ${esc(tool.name)}" ${tool.enabled ? 'checked' : ''} ${state.role === 'admin' ? '' : 'disabled'} />
        </div>
        <p>${esc(tool.description)}</p>
        ${settingsHtml}
        <div class="tool-meta">${tool.clientAllowed ? 'Fluxo de clientes & Copiloto' : 'Exclusiva do Copiloto (Proprietário)'}${draftDiffers ? ` · <b style="color:var(--accent-amber)">rascunho difere do publicado (${active ? 'ligado' : 'desligado'})</b>` : ''}</div>
      </article>`;
    }).join('');
    // Sincronização bidirecional entre o toggle de Busca Web e o card consultar_web
    const webToggle = $('#tools-web-search');
    const webToolCardToggle = list.querySelector('.tool-toggle[data-tool="consultar_web"]');
    if (webToggle && webToolCardToggle) {
      webToggle.onchange = () => {
        webToolCardToggle.checked = webToggle.checked;
        updateWebSearchBadge(webToggle.checked);
      };
      webToolCardToggle.onchange = () => {
        webToggle.checked = webToolCardToggle.checked;
        updateWebSearchBadge(webToolCardToggle.checked);
      };
    }
    decorateTechnicalTerms($('#tools-view'));
  } catch (error) { opsFeedback('tools-feedback', `Falha ao carregar catálogo: ${error.message}`, 'error'); }
}

async function saveToolsDraft() {
  const webSearchChecked = Boolean($('#tools-web-search')?.checked);
  const enabled = Object.fromEntries([...document.querySelectorAll('.tool-toggle')].map(input => [input.dataset.tool, input.checked]));
  enabled.consultar_web = webSearchChecked;
  const settings = {};
  document.querySelectorAll('[data-tool-setting-tool]').forEach(input => {
    const t = input.dataset.toolSettingTool;
    const k = input.dataset.toolSettingKey;
    if (!t || !k) return;
    if (!settings[t]) settings[t] = {};
    settings[t][k] = input.value.trim();
  });
  const result = await api('/api/dashboard/tools', { method: 'PATCH', body: JSON.stringify({ enabled, settings, webSearchEnabled: webSearchChecked }) });
  state.adminConfig = await api('/api/admin/config').catch(() => state.adminConfig);
  updateSectionDiffBadges();
  return result;
}

async function renderUsers() {
  try {
    const [usersResult, auditResult] = await Promise.all([api('/api/dashboard/users'), api('/api/dashboard/audit')]);
    $('#users-table').innerHTML = usersResult.users.map(user => `<tr><td>${esc(user.fullName || 'Sem nome')}</td><td>${esc(user.email || '-')}</td><td><select class="user-action-select" data-user-role="${esc(user.id)}"><option value="viewer" ${user.role === 'viewer' ? 'selected' : ''}>viewer</option><option value="operator" ${user.role === 'operator' ? 'selected' : ''}>operator</option><option value="admin" ${user.role === 'admin' ? 'selected' : ''}>admin</option></select></td><td><input type="checkbox" data-user-active="${esc(user.id)}" ${user.active ? 'checked' : ''} aria-label="Perfil ativo" /></td><td>${esc(user.lastSignInAt || '-')}</td><td><button class="admin-ghost-btn btn-sm" data-user-save="${esc(user.id)}">Salvar</button></td></tr>`).join('') || '<tr><td colspan="6" class="table-empty">Nenhum perfil encontrado.</td></tr>';
    $('#audit-list').innerHTML = auditResult.entries.map(entry => `<article class="ops-row"><div><strong>${esc(entry.action)}</strong><div class="ops-muted">${esc(entry.entityType || 'sistema')} · ator ${esc(entry.actorId || 'não identificado')} · ${esc(entry.createdAt || '')}</div><div class="ops-muted">${esc(JSON.stringify(entry.metadata || {}))}</div></div></article>`).join('') || '<div class="detail-placeholder">Nenhum evento de auditoria registrado.</div>';
    decorateTechnicalTerms($('#users-view'));
  } catch (error) { opsFeedback('users-feedback', `Falha ao carregar usuários/auditoria: ${error.message}`, 'error'); }
}

const integUiState = {
  activeTab: 'whatsapp',
  statusFilter: 'all',
  eventFilter: 'all',
  eventSearch: '',
  statuses: [],
  events: [],
  webhooks: [],
  apiKeys: [],
  tenants: [],
  baileys: null,
  ledgerConfigured: false,
};

function switchIntegrationsTab(tabName) {
  const next = ['whatsapp', 'webhooks', 'api', 'health'].includes(tabName) ? tabName : 'whatsapp';
  integUiState.activeTab = next;
  document.querySelectorAll('#integ-tabs [data-integ-tab]').forEach((btn) => {
    const active = btn.dataset.integTab === next;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  document.querySelectorAll('#integrations-view [data-integ-panel]').forEach((panel) => {
    panel.classList.toggle('is-active', panel.dataset.integPanel === next);
  });
}

function hydrateIntegrationGuideUrls() {
  const origin = (window.location?.origin || '').replace(/\/+$/, '');
  if (!origin) return;
  document.querySelectorAll('#integrations-view [data-origin-path]').forEach((el) => {
    const path = el.getAttribute('data-origin-path') || '';
    if (path) el.textContent = `${origin}${path}`;
  });
}

function armInlineConfirm(btn, confirmLabel = 'Confirmar?', timeoutMs = 4000) {
  if (!btn) return false;
  if (btn.dataset.armed === '1') {
    clearTimeout(Number(btn.dataset.armTimer || 0));
    delete btn.dataset.armed;
    delete btn.dataset.armTimer;
    btn.classList.remove('is-armed');
    if (btn.dataset.origLabel) btn.textContent = btn.dataset.origLabel;
    return true;
  }
  btn.dataset.origLabel = btn.textContent;
  btn.dataset.armed = '1';
  btn.textContent = confirmLabel;
  btn.classList.add('is-armed');
  const timer = setTimeout(() => {
    if (btn.dataset.armed === '1') {
      delete btn.dataset.armed;
      btn.classList.remove('is-armed');
      if (btn.dataset.origLabel) btn.textContent = btn.dataset.origLabel;
    }
  }, timeoutMs);
  btn.dataset.armTimer = String(timer);
  return false;
}

function updateIntegrationsKpis() {
  const waVal = $('#integ-kpi-wa-val');
  const waSub = $('#integ-kpi-wa-sub');
  const b = integUiState.baileys;
  const ev = state.integrations?.evolution;
  const isBaileys = b?.activeEngine === 'baileys' || state.integrations?.activeWhatsappEngine === 'baileys' || ev?.isBaileysNative;
  const waStatus = b?.status || ev?.status || 'disconnected';
  const waConnected = /connected|open|ok/i.test(waStatus);
  if (waVal) {
    waVal.textContent = waConnected ? 'Conectado' : (waStatus === 'qr_ready' ? 'Aguardando QR' : (waStatus === 'connecting' ? 'Conectando…' : 'Desconectado'));
    waVal.classList.toggle('is-accent', waConnected);
  }
  if (waSub) {
    const engineLabel = isBaileys ? 'Baileys Nativo' : 'Evolution API';
    const phone = b?.phone || (ev?.instance && ev.instance !== '-' ? ev.instance : '');
    waSub.textContent = phone ? `${engineLabel} · +${String(phone).replace(/^\+/, '')}` : engineLabel;
  }

  const activeWh = (integUiState.webhooks || []).filter((w) => w.enabled !== false).length;
  const totalWh = (integUiState.webhooks || []).length;
  const totalEvents = (integUiState.events || []).length;
  const whVal = $('#integ-kpi-wh-val');
  const whSub = $('#integ-kpi-wh-sub');
  if (whVal) whVal.textContent = `${activeWh} webhook${activeWh === 1 ? '' : 's'} ativo${activeWh === 1 ? '' : 's'}`;
  if (whSub) whSub.textContent = `${totalWh} cadastrado${totalWh === 1 ? '' : 's'} · ${totalEvents} evento${totalEvents === 1 ? '' : 's'} recente${totalEvents === 1 ? '' : 's'}`;

  const activeKeys = (integUiState.apiKeys || []).filter((k) => !k.revokedAt).length;
  const tenantCount = (integUiState.tenants || []).length;
  const apiVal = $('#integ-kpi-api-val');
  const apiSub = $('#integ-kpi-api-sub');
  if (apiVal) apiVal.textContent = `${activeKeys} chave${activeKeys === 1 ? '' : 's'} ativa${activeKeys === 1 ? '' : 's'}`;
  if (apiSub) apiSub.textContent = `${tenantCount} subconta${tenantCount === 1 ? '' : 's'} configurada${tenantCount === 1 ? '' : 's'}`;

  const allServices = integUiState.statuses || [];
  const okCount = allServices.filter((s) => s.tone === 'ok').length;
  const issueCount = allServices.length - okCount;
  const healthVal = $('#integ-kpi-health-val');
  const healthSub = $('#integ-kpi-health-sub');
  const headerSum = $('#integ-health-summary');
  if (healthVal) healthVal.textContent = allServices.length ? `${okCount}/${allServices.length} operacionais` : '—';
  if (healthSub) {
    healthSub.textContent = !allServices.length
      ? 'Consultando provedores…'
      : (issueCount === 0 ? 'Todos os serviços estáveis' : `${issueCount} serviço${issueCount === 1 ? '' : 's'} requer${issueCount === 1 ? '' : 'em'} atenção`);
  }
  if (headerSum && allServices.length) {
    headerSum.textContent = `${okCount}/${allServices.length} serviços ativos`;
  }
}

function renderIntegrationsStatusTable() {
  const tbody = $('#integrations-status');
  if (!tbody) return;
  const list = integUiState.statuses || [];
  const filtered = list.filter((item) => {
    if (integUiState.statusFilter === 'ok') return item.tone === 'ok';
    if (integUiState.statusFilter === 'issue') return item.tone !== 'ok';
    return true;
  });
  const countBadge = $('#integrations-status-count');
  if (countBadge) countBadge.textContent = `${filtered.length} de ${list.length} itens`;
  if (!filtered.length) {
    tbody.innerHTML = '<tr><td colspan="4" class="table-empty">Nenhum serviço corresponde ao filtro selecionado.</td></tr>';
    return;
  }
  tbody.innerHTML = filtered.map((item) => `<tr>
    <td><strong>${esc(item.name)}</strong></td>
    <td><span class="integ-cat-text">${esc(item.category)}</span></td>
    <td><span class="status-text ${item.tone}">${esc(item.status)}</span></td>
    <td class="integrations-detail-cell">
      <div class="integrations-detail">${esc(item.detail)}</div>
      ${item.extra ? `<div class="ops-muted">${esc(item.extra)}</div>` : ''}
    </td>
  </tr>`).join('');
}

function renderWebhookEventsTable() {
  const tbody = $('#webhook-events');
  if (!tbody) return;
  const all = integUiState.events || [];
  const q = integUiState.eventSearch.trim().toLowerCase();
  const filtered = all.filter((event) => {
    const statusStr = String(event.status || '').toLowerCase();
    const isErr = Boolean(event.errorCode) || /err|fail|reject|denied|timeout|4\d\d|5\d\d/i.test(statusStr);
    if (integUiState.eventFilter === 'ok' && isErr) return false;
    if (integUiState.eventFilter === 'err' && !isErr) return false;
    if (q) {
      const hay = `${event.eventType || ''} ${event.instance || ''} ${event.status || ''} ${event.errorCode || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const summary = $('#webhook-summary');
  if (summary) {
    summary.textContent = `${filtered.length} de ${all.length} evento${all.length === 1 ? '' : 's'} recente${all.length === 1 ? '' : 's'} · ${integUiState.ledgerConfigured ? 'ledger persistente' : 'ledger indisponível'}`;
  }
  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="table-empty">${all.length ? 'Nenhum evento encontrado para o filtro aplicado.' : 'Nenhum evento recente ou ledger não aplicado.'}</td></tr>`;
    return;
  }
  tbody.innerHTML = filtered.map((event) => {
    const statusStr = String(event.status || '');
    const isErr = Boolean(event.errorCode) || /err|fail|reject|denied|timeout/i.test(statusStr);
    const tone = isErr ? 'err' : (/ok|processed|done|sent|received|ignored|dup/i.test(statusStr) ? 'ok' : 'warn');
    const when = event.receivedAt && !Number.isNaN(Date.parse(event.receivedAt))
      ? new Date(event.receivedAt).toLocaleString('pt-BR')
      : (event.receivedAt || '-');
    return `<tr>
      <td class="integ-mono">${esc(when)}</td>
      <td><code>${esc(event.eventType || '-')}</code></td>
      <td>${esc(event.instance || '-')}</td>
      <td><span class="status-text ${tone}">${esc(statusStr || '-')}</span></td>
      <td class="is-right integ-mono">${Number(event.attempts || 1)}</td>
      <td class="integ-mono">${esc(event.errorCode || '—')}</td>
    </tr>`;
  }).join('');
}

async function renderIntegrations() {
  try {
    hydrateIntegrationGuideUrls();
    const data = await api('/api/dashboard/integrations');
    state.integrations = data;
    const hours = data.businessHours || {};
    const sectors = data.sectorsProjection || {};
    const hoursDetail = `${hours.summary || 'Expediente indisponível.'}${hours.enabled && !hours.isOpenNow && hours.nextOpenAt ? ` · reabertura ${new Date(hours.nextOpenAt).toLocaleString('pt-BR')}` : ''}`;
    const sectorsDetail = `${Number(sectors.count) || 0} setor(es) na projeção · última leitura ${sectors.updatedAt ? new Date(sectors.updatedAt).toLocaleString('pt-BR') : 'ainda não sincronizada'}`;
    const isBaileysEngine = data.activeWhatsappEngine === 'baileys' || data.evolution?.isBaileysNative;
    const whatsappChannelRow = isBaileysEngine
      ? [
          'WhatsApp Nativo (Baileys)',
          'WhatsApp & Canal',
          data.evolution?.status || 'connected',
          `WebSocket Direto na Lia · número ${data.evolution?.instance || '-'} · ${data.baileys?.stats?.rssMb ? `${data.baileys.stats.rssMb} MB RSS` : 'latência 0 ms'}`,
          `Recebidas: ${data.baileys?.stats?.messagesReceived ?? 0} · Enviadas: ${data.baileys?.stats?.messagesSent ?? 0} · Filtradas (Gate): ${data.baileys?.stats?.messagesFiltered ?? 0}`
        ]
      : [
          'Evolution API',
          'WhatsApp & Canal',
          data.evolution.status,
          `Host ${data.evolution.apiHost || '-'} · instância ${data.evolution.instance || '-'} · latência ${data.evolution.latencyMs ?? '-'} ms`,
          data.evolution.ownerLinked ? 'Instância vinculada a um telefone' : 'Telefone proprietário não vinculado'
        ];
    const rawStatuses = [
      ['Ponte Chatwoot Lia', 'Ponte Chatwoot', data.chatwootBridge?.status || 'unknown', `Revisão ${data.chatwootBridge?.revision ?? '-'} · última leitura ${data.chatwootBridge?.lastReadAt ? new Date(data.chatwootBridge.lastReadAt).toLocaleString('pt-BR') : 'aguardando primeira leitura'}`],
      ['Expediente da Lia', 'Operação', !hours.enabled ? '24 horas' : (hours.isOpenNow ? 'aberto' : 'fechado'), hoursDetail],
      ['Setores do Chatwoot', 'Ponte Chatwoot', sectors.synced ? 'sincronizado' : 'aguardando sincronização', sectorsDetail],
      whatsappChannelRow,
      ['Supabase', 'Banco de Dados', data.supabase.configured ? 'configurado' : 'não configurado', `Projeto ${data.supabase.urlHost || '-'} · backend-only`],
      ['Eventos & Ledger WhatsApp', 'Canal & Webhook', data.webhook.authenticated ? 'token configurado' : 'ativo', `Transporte ${data.webhook.route} · ledger ${data.webhook.ledgerConfigured ? 'ativo' : 'indisponível'}`],
      ...(data.providers || []).map(item => [item.name, 'Provedor IA', item.state, `${item.configured ? 'configurado' : 'não configurado'} · ${item.failures} falhas · quarentena ${item.quarantineSeconds}s`])
    ];
    integUiState.statuses = rawStatuses.map(([name, category, status, detail, extra]) => {
      const tone = /connected|ok|configured|token configured|token configurado|operacional|aberto|24 horas|sincronizado|configurado|ativo/i.test(status)
        ? 'ok'
        : /not_configured|não configurado|nao_configurado|disconnected|unreachable|timeout|awaiting_first_read|stale|unknown|fechado|aguardando/i.test(status)
          ? 'warn'
          : 'err';
      return { name, category, status, detail, extra, tone };
    });
    renderIntegrationsStatusTable();

    integUiState.events = data.webhook.recentEvents || [];
    integUiState.ledgerConfigured = Boolean(data.webhook.ledgerConfigured);
    renderWebhookEventsTable();

    if (state.role === 'admin') {
      await loadApiIntegrationsPanel();
    }
    if ((ROLE_LEVEL[state.role] ?? 0) >= ROLE_LEVEL.operator && typeof window.loadBaileysPanel === 'function') {
      await window.loadBaileysPanel();
    }
    updateIntegrationsKpis();
    decorateTechnicalTerms($('#integrations-view'));
  } catch (error) { opsFeedback('integrations-feedback', `Falha ao consultar integrações: ${error.message}`, 'error'); }
}

async function loadPricingDraft() {
  if (state.role !== 'admin' || !$('#metrics-pricing-rates') || document.activeElement === $('#metrics-pricing-rates') || document.activeElement === $('#metrics-monthly-budgets')) return;
  try {
    if (!state.adminConfig) state.adminConfig = await api('/api/admin/config');
    $('#metrics-pricing-rates').value = JSON.stringify(state.adminConfig.draft?.ai?.pricingRates || [], null, 2);
    $('#metrics-monthly-budgets').value = JSON.stringify(state.adminConfig.draft?.ai?.monthlyBudgets || [], null, 2);
  } catch (error) { opsFeedback('metrics-rates-feedback', `Configuração não carregada: ${error.message}`, 'error'); }
}

function render({ background = false } = {}) {
  try { renderList(); } catch (e) { console.error('[renderList]', e); }
  try { renderChat(); } catch (e) { console.error('[renderChat]', e); }
  try { renderHandoff(); } catch (e) { console.error('[renderHandoff]', e); }
  try { renderFunnel(); } catch (e) { console.error('[renderFunnel]', e); }
  try { renderContacts(); } catch (e) { console.error('[renderContacts]', e); }
  if (state.view === 'inicio') { try { renderInicio(); } catch (e) { console.error('[renderInicio]', e); } }
  if (!background) {
    if (state.view === 'admin') { try { renderAdmin(); } catch (e) { console.error('[renderAdmin]', e); } }
    if (state.view === 'agent') { try { renderAgent(); } catch (e) { console.error('[renderAgent]', e); } }
    if (state.view === 'metrics') {
      try { renderMetrics(); } catch (e) { console.error('[renderMetrics]', e); }
      try { renderOverview({ silent: true }); } catch (e) { console.error('[renderOverview]', e); }
    }
    if (state.view === 'tools') { try { renderTools(); } catch (e) { console.error('[renderTools]', e); } }
    if (state.view === 'users') { try { renderUsers(); } catch (e) { console.error('[renderUsers]', e); } }
    if (state.view === 'integrations') { try { renderIntegrations(); } catch (e) { console.error('[renderIntegrations]', e); } }
  }
  const lastSync = $('#last-sync');
  if (lastSync) lastSync.textContent = `sincronizado ${new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
  if (!background) setTimeout(() => decorateTechnicalTerms(document.body), 60);
}

let refreshSeq = 0;
let latestAppliedRefreshSeq = 0;

async function refresh({ background = false } = {}) {
  const reqSeq = ++refreshSeq;
  if (!background) setTopProgress(true);
  try {
    const incOther = state.includeOtherInstances ? '&includeOtherInstances=1' : '';
    const data = await api(`/api/dashboard/state?mode=${encodeURIComponent(state.mode)}${incOther}`);
    if (reqSeq < latestAppliedRefreshSeq) return;
    latestAppliedRefreshSeq = reqSeq;
    state.sessions = Array.isArray(data.sessions) ? data.sessions : [];
    state.activeInstancePhone = data.activeInstancePhone || null;
    state.otherInstancesCount = Number(data.otherInstancesCount || 0);
    if (data.counts) state.sessionCounts = data.counts;
    const subtitle = $('#inbox-subtitle');
    if (subtitle) {
      const baseText = data.persistence === 'supabase'
        ? `${state.sessions.length} sessões (${state.mode === 'real' ? 'WhatsApp' : state.mode === 'simulation' ? 'Simulador' : 'Todas'}) · Supabase`
        : data.persistenceError
        ? 'fallback local - Supabase indisponível'
        : `${state.sessions.length} sessões ativas`;
      if (state.otherInstancesCount > 0) {
        const toggleLabel = state.includeOtherInstances
          ? 'Filtrar só número atual'
          : `Ver outros números (${state.otherInstancesCount})`;
        subtitle.innerHTML = `${esc(baseText)} · <button type="button" id="toggle-other-instances-btn" class="link-btn" style="background:none;border:0;padding:0;color:var(--accent,#6366f1);cursor:pointer;font-size:inherit;text-decoration:underline">${esc(toggleLabel)}</button>`;
        const btn = $('#toggle-other-instances-btn');
        if (btn) {
          btn.onclick = () => {
            state.includeOtherInstances = !state.includeOtherInstances;
            refresh({ background: false }).catch(() => {});
          };
        }
      } else {
        subtitle.textContent = baseText;
      }
    }
    if (!state.sessions.some((item) => item.phone === state.selected)) {
      state.selected = state.sessions[0]?.phone || null;
    }
    render({ background });
  } finally {
    if (!background) setTopProgress(false);
  }
}

function syncFinishButton() {
  const btn = document.getElementById('chat-finish-btn');
  if (!btn) return;
  const sess = selectedSession();
  // Regra: chat já em modo bot => botão desabilitado (nada a concluir).
  btn.disabled = !sess || !sess.human;
  btn.title = sess && sess.human ? 'Concluir atendimento' : 'Atendimento já em modo automático';
}

async function finishSession() {
  if (!state.selected) return;
  const sess = selectedSession();
  if (!sess || !sess.human) {
    showToast({ title: 'Nada a Concluir', message: 'Esta conversa já está em modo automático (Lia).', type: 'info' });
    return;
  }
  const who = sess.displayName || sess.phoneFormatted || sess.phone;
  // Confirmação simples, uma única vez, antes de qualquer ação.
  if (!window.confirm(`Concluir o atendimento de ${who}? A Lia voltará a responder automaticamente.`)) return;
  const btn = document.getElementById('chat-finish-btn');
  if (btn) btn.disabled = true;
  try {
    const result = await api('/api/dashboard/finish', { method: 'POST', body: JSON.stringify({ phone: state.selected }) });
    if (!result.ok) throw new Error(result.error || 'Falha ao concluir atendimento');
    await refresh();
    showToast({
      title: 'Atendimento Concluído',
      message: `O atendimento de ${who} foi finalizado e a Lia retomou o contato.`,
      type: 'success'
    });
  } catch (err) {
    showToast({ title: 'Falha ao Concluir', message: err.message, type: 'error' });
  } finally {
    syncFinishButton();
  }
}

async function setMode(mode) {
  if (!state.selected) return;
  const toggleBtn = $('#toggle-mode');
  if (toggleBtn) {
    toggleBtn.disabled = true;
    toggleBtn.textContent = mode === 'bot' ? 'Reativando Lia…' : 'Transferindo para humano…';
  }
  try {
    await api('/api/dashboard/mode', { method: 'POST', body: JSON.stringify({ phone: state.selected, mode }) });
    await refresh();
    showToast({
      title: mode === 'bot' ? 'Lia Reativada' : 'Atendimento Humano',
      message: mode === 'bot' ? 'A Lia voltou a responder esta conversa automaticamente.' : 'Conversa transferida para atendimento humano.',
      type: 'success'
    });
  } catch (err) {
    showToast({ title: 'Falha ao Alternar Modo', message: err.message, type: 'error' });
  } finally {
    if (toggleBtn) toggleBtn.disabled = false;
  }
}

async function clearSession() {
  if (!state.selected) return;
  const sess = selectedSession();
  try {
    const real = sess ? sess.origin !== 'simulation' : state.mode === 'real';
    if (real && !window.confirm('Arquivar esta conversa real?')) return;
    await api('/api/dashboard/clear', {
      method: 'POST',
      body: JSON.stringify({
        phone: state.selected,
        mode: real ? 'real' : 'simulation',
        confirm: !real || true,
        reason: real ? 'Arquivamento solicitado no dashboard' : 'Limpeza de simulação'
      })
    });
    showToast({
      title: real ? 'Conversa Arquivada' : 'Simulação Reiniciada',
      message: real ? 'A sessão foi arquivada com sucesso.' : 'O histórico de teste foi limpo.',
      type: 'info'
    });
    await refresh();
  } catch (error) {
    showToast({ title: 'Erro ao Arquivar', message: error.message || 'Não foi possível concluir a operação.', type: 'error' });
  }
}

const VIEW_TITLES = {
  inicio: 'Início',
  overview: 'Monitoramento & Saúde',
  inbox: 'Conversas',
  handoff: 'Fila Humana',
  'ai-hub': 'Motor de IA & APIs',
  admin: 'Configurações do Bot',
  tools: 'Ferramentas & Busca Web',
  agent: 'Motor de IA & APIs',
  integrations: 'Integrações & Webhooks',
  users: 'Acessos & Auditoria',
  metrics: 'Monitoramento & Saúde',
  vps: 'Monitor da VPS',
  runtime: 'Autonomia & Memória',
  funnel: 'CRM · Funil de Leads',
  contacts: 'Contatos',
  agenda: 'Agenda Unificada',
  finance: 'Financeiro Comercial',
  catalog: 'Catálogo de Produtos e Serviços',
  sectors: 'Setores & Triagem',
  automations: 'Automações & Réguas',
  prospecting: 'Prospecção Ativa'
};

function resolveViewFromUrl() {
  const m = window.location.pathname.match(/^(?:\/dashboard)?\/([a-z0-9-]+)\/?$/i);
  let candidate = m ? m[1].toLowerCase() : '';
  if (candidate === 'overview') candidate = 'metrics';
  if (candidate === 'agent') candidate = 'ai-hub';
  return candidate && document.querySelector(`#${candidate}-view`) ? candidate : null;
}

window.addEventListener('popstate', () => {
  const defaultView = (ROLE_LEVEL[state.role] ?? 0) >= ROLE_LEVEL.operator ? 'inicio' : 'metrics';
  const v = resolveViewFromUrl() || defaultView;
  showView(v, { skipHistory: true });
});

function showView(view, opts = {}) {
  if (view === 'agent') view = 'ai-hub';
  if (view === 'overview') view = 'metrics';
  state.view = view;
  const targetUrl = view === 'inicio' ? '/dashboard' : `/${view}`;
  if (!opts.skipHistory && window.location.pathname !== targetUrl) {
    try { window.history.pushState({ view }, '', targetUrl); } catch {}
  }
  document.querySelectorAll('.view').forEach((item) => item.classList.remove('active-view'));
  const activeViewEl = document.querySelector(`#${view}-view`);
  activeViewEl?.classList.add('active-view');
  if (activeViewEl && view !== 'inbox') {
    activeViewEl.scrollTop = 0;
  }
  document.querySelectorAll('.nav-item, .mob-nav-btn').forEach((item) => item.classList.toggle('active', item.dataset.view === view));
  $('#page-title').textContent = VIEW_TITLES[view] || 'Console Lia Sync';

  $('#app-sidebar')?.classList.remove('mobile-open');
  $('#sidebar-backdrop')?.classList.add('hidden');
  $('#inbox-grid')?.classList.remove('mobile-context-open');
  const ctxBtn = $('#chat-context-toggle');
  if (ctxBtn && window.innerWidth <= 1120) {
    ctxBtn.classList.remove('active');
    ctxBtn.setAttribute('aria-expanded', 'false');
  }
  syncModeSelectorVisibility();

  if (view === 'inicio') {
    renderInicio();
    api('/api/dashboard/sectors-custom').then((d) => { syncSectorDropdowns(d?.sectors || []); renderInicio(); }).catch(() => {});
    loadAgendaView().then(() => { if (state.view === 'inicio') renderInicio(); }).catch(() => {});
    if ((ROLE_LEVEL[state.role] ?? 0) >= ROLE_LEVEL.operator) {
      refresh({ background: true }).catch(() => {});
      refreshInicioMetrics().catch(() => {});
    }
  }
  if (view === 'inbox') {
    renderList();
    renderChat();
    if ((ROLE_LEVEL[state.role] ?? 0) >= ROLE_LEVEL.operator) refresh().catch(() => {});
  }
  if (view === 'sectors') {
    loadCustomSectors().catch(() => {});
  }
  if (view === 'automations') {
    renderAdminData();
    Promise.allSettled([
      loadCadence(),
      loadReputation(),
      loadAccessAndStageAutomations(),
      loadMissedCall(),
      loadCannedResponses(),
    ]).then(() => updateAutomationsKpis());
    if ((ROLE_LEVEL[state.role] ?? 0) >= ROLE_LEVEL.operator) {
      refresh({ background: true }).then(() => updateAutomationsKpis()).catch(() => {});
    }
  }
  if (view === 'prospecting') {
    renderAdminData();
    window.loadProspectLists?.().catch?.(() => {});
  }
  if (view === 'integrations') {
    loadTenants().catch(() => {});
  }
  if (view === 'funnel') {
    api('/api/dashboard/sectors-custom').then(d => syncSectorDropdowns(d?.sectors || [])).catch(() => {});
    renderFunnel();
    if ((ROLE_LEVEL[state.role] ?? 0) >= ROLE_LEVEL.operator) refresh().catch(() => {});
  }
  if (view === 'agenda') {
    loadAgendaView().catch(() => {});
  }
  if (view === 'finance') {
    loadFinanceView().catch(() => {});
  }
  if (view === 'catalog') {
    loadCatalogView().catch(() => {});
  }
  if (view === 'contacts') {
    api('/api/dashboard/sectors-custom').then(d => syncSectorDropdowns(d?.sectors || [])).catch(() => {});
    renderContacts();
    if ((ROLE_LEVEL[state.role] ?? 0) >= ROLE_LEVEL.operator) refresh().catch(() => {});
  }
  if (view === 'handoff') {
    renderHandoff();
    if ((ROLE_LEVEL[state.role] ?? 0) >= ROLE_LEVEL.operator) refresh().catch(() => {});
  }
  if (view === 'ai-hub') {
    renderAdminData();
    renderAgent();
    window.loadAiHubExtras?.();
  }
  if (view === 'metrics') {
    renderMetrics();
    renderOverview();
  }
  if (view === 'vps') renderVpsMonitor();
  if (view === 'admin') renderAdminData();
  if (view === 'tools') {
    renderTools();
    window.loadApiSettingsGroup?.();
  }
  if (view === 'users') renderUsers();
  if (view === 'integrations') {
    renderIntegrations();
    window.loadApiSettingsGroup?.();
  }
  if (view === 'runtime') window.renderRuntimeView?.();
  setTimeout(() => decorateTechnicalTerms(document.body), 90);
}

function setupCommandPalette() {
  const modal = $('#cmd-palette-modal');
  const input = $('#cmd-palette-input');
  const list = $('#cmd-palette-list');
  if (!modal || !input || !list) return;

  const commands = [
    { title: 'Atendimento: Início (CRM)', sub: 'Indicadores, funil interativo, gráficos e prioridades do CRM', role: 'operator', action: () => showView('inicio') },
    { title: 'Monitoramento & Saúde', sub: 'Saúde operacional, telemetria, latência, orçamento e circuit breakers', action: () => showView('metrics') },
    { title: 'Monitor VPS (Somente Leitura)', sub: 'CPU, RAM, Swap/ZRAM, Docker e processos em tempo real', action: () => showView('vps') },
    { title: 'Conversas (Inbox)', sub: 'Atendimento em tempo real e simulador', role: 'operator', action: () => showView('inbox') },
    { title: 'Fila de Transbordos', sub: 'Atendimentos aguardando humano', role: 'operator', action: () => showView('handoff') },
    { title: 'Atendimento: Contatos', sub: 'Base de contatos, ficha técnica e menu de contexto', role: 'operator', action: () => showView('contacts') },
    { title: 'Ferramentas & Consulta Web', sub: 'Catálogo de Tool Calling e Google Search', action: () => showView('tools') },
    { title: 'Capacidades & Roteador IA', sub: 'Matriz de modelos e simulador de rota', action: () => showView('agent') },
    { title: 'Integrações & Webhooks', sub: 'Evolution API, Supabase e Ponte Chatwoot', action: () => showView('integrations') },
    { title: 'Configurações: Identidade & System Prompt', sub: 'Persona, empresa e diretriz mestre', role: 'admin', action: () => openAdminSection('acc-identity') },
    { title: 'Configurações: Motor IA & Fallbacks', sub: 'Provedor, modelo ativo e reservas', role: 'admin', action: () => openAdminSection('acc-ai') },
    { title: 'Configurações: Voz Nativa (TTS WAV)', sub: 'Aoede, Kore, velocidade e PTT automático', role: 'admin', action: () => openAdminSection('acc-voice') },
    { title: 'Atendimento: Automações & Follow-up', sub: 'Follow-up proativo, cadências, ligação perdida e reputação', role: 'admin', action: () => showView('automations') },
    { title: 'Atendimento: Prospecção Ativa', sub: 'Motor de prospecção, janela de envio e listas CSV/JSON', role: 'admin', action: () => showView('prospecting') },
    { title: 'Configurações: Operações & Transbordo', sub: 'Mídias, sincronização WhatsApp e alertas humanos', role: 'admin', action: () => openAdminSection('acc-automation') },
    { title: 'Configurações: Janela de Atendimento', sub: 'Expediente comercial e aviso fora de hora', role: 'admin', action: () => openAdminSection('acc-hours') },
    { title: 'Configurações: Google Calendar', sub: 'Horários livres, duração de slots e agenda', role: 'admin', action: () => openAdminSection('acc-calendar') },
    { title: 'Configurações: Base de Conhecimento (FAQ)', sub: 'Perguntas e respostas prioritárias', role: 'admin', action: () => openAdminSection('acc-faq') },
    { title: 'Configurações: Histórico & Rollback', sub: 'Restaurar versões anteriores publicadas', role: 'admin', action: () => openAdminSection('acc-history') },
    { title: 'Usuários & Auditoria', sub: 'Perfis RBAC e trilha de auditoria', role: 'admin', action: () => showView('users') },
    ...Object.entries(TECH_GLOSSARY).map(([key, entry]) => ({
      title: `Glossário · ${entry.term}`,
      sub: entry.summary,
      badge: entry.category,
      isGlossary: true,
      action: () => {
        showToast({ title: entry.term, message: entry.summary, type: 'info', duration: 6500 });
        if (entry.accId) openAdminSection(entry.accId);
        else if (entry.view) showView(entry.view);
      }
    }))
  ];

  let glossaryOnlyMode = false;
  let activeIndex = 0;
  let currentFiltered = [];

  const getCmdIcon = (cmd) => {
    if (cmd.isGlossary) {
      return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>`;
    }
    if (cmd.title.startsWith('Configurações')) {
      return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`;
    }
    return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="12 2 19 21 12 17 5 21 12 2"/></svg>`;
  };

  const updateActiveHighlight = () => {
    const items = list.querySelectorAll('.cmd-item');
    items.forEach((btn, i) => {
      const isActive = i === activeIndex;
      btn.classList.toggle('active', isActive);
      if (isActive) btn.scrollIntoView({ block: 'nearest' });
    });
  };

  const renderCmds = () => {
    const q = input.value.trim().toLowerCase();
    const level = ROLE_LEVEL[state.role] ?? 0;
    currentFiltered = commands.filter(cmd => {
      if (glossaryOnlyMode && !cmd.isGlossary) return false;
      if (cmd.role && level < (ROLE_LEVEL[cmd.role] ?? 2)) return false;
      return !q || `${cmd.title} ${cmd.sub} ${cmd.badge || ''}`.toLowerCase().includes(q);
    });
    activeIndex = 0;
    const countEl = $('#cmd-footer-count');
    if (countEl) countEl.textContent = `${currentFiltered.length} item${currentFiltered.length === 1 ? '' : 's'}`;

    if (!currentFiltered.length) {
      list.innerHTML = `<div class="detail-placeholder" style="padding:22px 14px;text-align:center;">Nenhum comando ou termo encontrado para "${esc(q)}".</div>`;
      return;
    }

    list.innerHTML = currentFiltered.map((cmd, idx) => `
      <button type="button" class="cmd-item ${idx === 0 ? 'active' : ''}" data-cmd-idx="${idx}">
        <div class="cmd-item-icon">${getCmdIcon(cmd)}</div>
        <div class="cmd-item-body">
          <div class="cmd-item-title">${esc(cmd.title)}</div>
          <div class="cmd-item-sub">${esc(cmd.sub)}</div>
        </div>
        <span class="cmd-item-badge ${cmd.isGlossary ? 'badge-glossary' : 'badge-nav'}">${esc(cmd.badge || 'Ir ↵')}</span>
      </button>
    `).join('');

    list.querySelectorAll('[data-cmd-idx]').forEach(btn => {
      btn.onclick = () => {
        const target = currentFiltered[Number(btn.dataset.cmdIdx)];
        modal.classList.add('hidden');
        target?.action();
      };
      btn.onmouseenter = () => {
        activeIndex = Number(btn.dataset.cmdIdx);
        updateActiveHighlight();
      };
    });
  };

  const openModal = ({ glossary = false } = {}) => {
    glossaryOnlyMode = Boolean(glossary);
    modal.classList.remove('hidden');
    input.value = '';
    input.placeholder = glossaryOnlyMode
      ? 'Buscar sigla ou termo técnico (ex: PTT, TTS, SLA, Circuit Breaker, RBAC, P95)…'
      : 'Ir para seção, buscar configuração, sigla técnica ou executar ação…';
    renderCmds();
    input.focus();
  };

  $('#cmd-palette-trigger')?.addEventListener('click', () => openModal({ glossary: false }));
  $('#glossary-trigger-btn')?.addEventListener('click', () => openModal({ glossary: true }));
  $('#cmd-palette-close')?.addEventListener('click', () => modal.classList.add('hidden'));
  modal.addEventListener('click', (e) => { if (e.target === modal) modal.classList.add('hidden'); });
  input.addEventListener('input', renderCmds);
  input.addEventListener('keydown', (e) => {
    if (!currentFiltered.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      activeIndex = (activeIndex + 1) % currentFiltered.length;
      updateActiveHighlight();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      activeIndex = (activeIndex - 1 + currentFiltered.length) % currentFiltered.length;
      updateActiveHighlight();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = currentFiltered[activeIndex];
      if (target) {
        modal.classList.add('hidden');
        target.action();
      }
    }
  });

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (modal.classList.contains('hidden')) openModal({ glossary: false });
      else modal.classList.add('hidden');
    } else if (e.key === 'Escape' && !modal.classList.contains('hidden')) {
      modal.classList.add('hidden');
    }
  });
}

function openAdminSection(accId) {
  const target = document.getElementById(accId);
  const ownerView = target?.closest('.view')?.id?.replace(/-view$/, '') || 'admin';
  showView(ownerView);
  if (accId === 'acc-ai') {
    window.switchAiHubTab?.('engine');
  }
  setTimeout(() => {
    const el = document.getElementById(accId);
    if (el) {
      if ('open' in el) el.open = true;
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, 80);
}

async function sendChatMessage({ text, mediaType = 'text', fileName = '' } = {}) {
  const cleanText = String(text || '').trim();
  if (!cleanText || !state.selected) return;
  const targetPhone = state.selected;
  const sess = selectedSession();
  const isSim = sess ? sess.origin === 'simulation' : state.mode === 'simulation';
  const isInternal = Boolean(sess?.isInternalChat || targetPhone === 'owner_self' || /^[a-z0-9_]+_self$/i.test(targetPhone));
  const endpoint = isSim ? '/api/dashboard/simulate' : '/api/dashboard/send';
  const replyPayload = state.replyTo ? { ...state.replyTo } : null;
  clearReplyTo();

  if (!state.pendingOutboundByPhone) state.pendingOutboundByPhone = new Map();
  const optimisticId = `opt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const optimisticMsg = {
    id: optimisticId,
    role: (isInternal || isSim) ? 'user' : 'assistant',
    content: `${cleanText}\n\n⏳ _Enviando..._`,
    createdAt: new Date().toISOString(),
    _optimistic: true
  };
  const existingPending = state.pendingOutboundByPhone.get(targetPhone) || [];
  state.pendingOutboundByPhone.set(targetPhone, [...existingPending, optimisticMsg]);
  const sendBtn = $('#composer button[type="submit"]');
  if (sendBtn) sendBtn.disabled = true;
  renderChat({ forceRender: true });

  const removeOptimistic = () => {
    const list = (state.pendingOutboundByPhone.get(targetPhone) || []).filter(m => m.id !== optimisticId);
    if (list.length) state.pendingOutboundByPhone.set(targetPhone, list);
    else state.pendingOutboundByPhone.delete(targetPhone);
  };

  try {
    const res = await api(endpoint, {
      method: 'POST',
      body: JSON.stringify({
        phone: targetPhone,
        text: cleanText,
        replyTo: replyPayload,
        mediaType,
        fileName
      })
    });
    removeOptimistic();
    if (res?.selectedPhone) state.selected = res.selectedPhone;
    await refresh();
    renderChat({ forceRender: true });
    if (state.view === 'metrics') renderMetrics();
  } catch (err) {
    removeOptimistic();
    const input = $('#message-input');
    if (input && !input.value.trim()) input.value = cleanText;
    renderChat({ forceRender: true });
    showToast({ title: 'Falha ao Enviar Mensagem', message: err.message || 'Erro de comunicação', type: 'error' });
  } finally {
    if (sendBtn) sendBtn.disabled = false;
  }
}

function startDashboard() {
  showView(resolveViewFromUrl() || 'inicio', { skipHistory: true });
  setupCommandPalette();

  $('#mode-selector').value = state.mode;
  $('#mode-selector').addEventListener('change', () => {
    state.mode = $('#mode-selector').value;
    state.selected = null;
    clearReplyTo();
    refresh();
  });
  syncSoundToggleBtn();
  syncThemeToggleBtn();
  getNotificationEngine().start();
  $('#sound-toggle-btn')?.addEventListener('click', toggleClickSound);
  $('#theme-toggle-btn')?.addEventListener('click', toggleTheme);
  $('#logout')?.addEventListener('click', async () => {
    const btn = $('#logout');
    setButtonLoading(btn, true, 'Saindo…');
    getNotificationEngine().stop();
    try {
      await supabase?.auth?.signOut?.().catch(() => {});
      for (const k of Object.keys(localStorage)) {
        if (k.startsWith('sb-') || k.includes('supabase')) localStorage.removeItem(k);
      }
    } catch { /* ignore storage errors */ }
    accessToken = '';
    state.initialized = false;
    state.sessions = [];
    if (state.refreshTimer) { clearInterval(state.refreshTimer); state.refreshTimer = null; }
    if (state.overviewPollTimer) { clearInterval(state.overviewPollTimer); state.overviewPollTimer = null; }
    setButtonLoading(btn, false);
    showLogin();
    showToast({ title: 'Sessão Encerrada', message: 'Você saiu da conta com segurança.', type: 'info' });
  });

  // Inbox filter tabs
  document.querySelectorAll('.inbox-tab[data-inbox-filter]').forEach(tab => {
    tab.addEventListener('click', () => {
      state.inboxFilter = tab.dataset.inboxFilter || 'all';
      document.querySelectorAll('.inbox-tab').forEach(t => t.classList.toggle('active', t === tab));
      renderList();
    });
  });

  // In-chat search bar & context panel helpers
  const toggleChatSearch = () => {
    const bar = $('#chat-search-bar');
    if (!bar) return;
    bar.classList.toggle('hidden');
    if (!bar.classList.contains('hidden')) {
      $('#chat-search-input')?.focus();
    } else {
      state.chatSearchQuery = '';
      if ($('#chat-search-input')) $('#chat-search-input').value = '';
      renderChat({ forceRender: true });
    }
  };
  const isChatContextOpen = () => {
    const grid = $('#inbox-grid');
    if (!grid) return false;
    if (window.innerWidth <= 1120) {
      return grid.classList.contains('mobile-context-open');
    }
    return !grid.classList.contains('context-collapsed');
  };
  const syncChatContextToggle = () => {
    const btn = $('#chat-context-toggle');
    if (!btn) return;
    const open = isChatContextOpen();
    btn.classList.toggle('active', open);
    btn.setAttribute('aria-expanded', String(open));
  };
  const toggleChatContextPanel = () => {
    const grid = $('#inbox-grid');
    if (!grid) return;
    if (window.innerWidth <= 1120) {
      grid.classList.toggle('mobile-context-open');
    } else {
      grid.classList.toggle('context-collapsed');
    }
    syncChatContextToggle();
  };
  syncChatContextToggle();
  window.addEventListener('resize', syncChatContextToggle);
  $('#chat-context-toggle')?.addEventListener('click', toggleChatContextPanel);

  $('#chat-search-close')?.addEventListener('click', () => {
    $('#chat-search-bar')?.classList.add('hidden');
    state.chatSearchQuery = '';
    if ($('#chat-search-input')) $('#chat-search-input').value = '';
    renderChat({ forceRender: true });
  });
  $('#chat-search-input')?.addEventListener('input', (e) => {
    state.chatSearchQuery = e.target.value;
    renderChat({ forceRender: true });
  });

  // Smart scroll listener & "Ir para o final" button
  $('#messages')?.addEventListener('scroll', updateChatScrollButton, { passive: true });
  $('#chat-scroll-bottom')?.addEventListener('click', () => {
    const messagesEl = $('#messages');
    if (messagesEl) {
      messagesEl.scrollTo({ top: messagesEl.scrollHeight, behavior: 'smooth' });
      setTimeout(updateChatScrollButton, 260);
    }
  });

  // Chat Header Hamburger Menu (Unified Actions)
  const openChatHeaderMenu = (e) => {
    e.stopPropagation();
    const sess = selectedSession();
    if (!sess) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const searchOpen = !$('#chat-search-bar')?.classList.contains('hidden');
    const contextOpen = isChatContextOpen();
    openAppleContextMenu({
      x: rect.right - 230,
      y: rect.bottom + 8,
      header: 'Ações da Conversa',
      items: [
        {
          label: searchOpen ? 'Fechar busca na conversa' : 'Buscar nesta conversa',
          shortcut: '⌘F',
          icon: `<svg width="15" height="15" viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>`,
          action: toggleChatSearch
        },
        {
          label: sess.human ? 'Reativar Lia (Automático)' : 'Transferir para Humano',
          icon: `<svg width="15" height="15" viewBox="0 0 24 24"><path d="M16 3h5v5"/><path d="M4 20 21 3"/><path d="M21 16v5h-5"/><path d="M15 15l6 6"/><path d="M4 4l5 5"/></svg>`,
          action: () => setMode(sess.human ? 'bot' : 'human')
        },
        {
          label: contextOpen ? 'Ocultar Contexto & Memória' : 'Mostrar Contexto & Memória',
          icon: `<svg width="15" height="15" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="15" y1="3" x2="15" y2="21"/></svg>`,
          action: toggleChatContextPanel
        },
        {
          label: 'Exportar Transcrição (.txt)',
          icon: `<svg width="15" height="15" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
          action: () => exportConversationTranscript(sess)
        },
        { divider: true },
        {
          label: sess.origin === 'simulation' ? 'Limpar Sessão de Teste' : 'Arquivar Conversa',
          danger: true,
          icon: `<svg width="15" height="15" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/></svg>`,
          action: () => clearSession()
        }
      ]
    });
  };
  $('#chat-more-menu')?.addEventListener('click', openChatHeaderMenu);
  $('#chat-finish-btn')?.addEventListener('click', finishSession);

  // Composer Attach (+) Integrated WhatsApp Panel
  $('#composer-attach-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    closeAppleContextMenu();
    const panel = $('#chat-smart-bar');
    const btn = e.currentTarget;
    if (!panel) return;
    const willOpen = panel.classList.contains('hidden');
    panel.classList.toggle('hidden', !willOpen);
    btn.classList.toggle('open', willOpen);
    btn.setAttribute('aria-expanded', String(willOpen));
  });

  // Composer Reply Cancel
  $('#reply-bar-cancel')?.addEventListener('click', clearReplyTo);

  // Integrated Panel: Media Simulation, Quick Replies & Transcript Export
  document.querySelectorAll('[data-sim-media]').forEach((chip) => {
    chip.addEventListener('click', async () => {
      closeComposerAttachPanel();
      if (!state.selected) {
        showToast({ title: 'Selecione uma Conversa', message: 'Abra uma conversa ou inicie uma simulação primeiro.', type: 'warn' });
        return;
      }
      const kind = chip.dataset.simMedia;
      if (kind === 'audio') {
        await sendChatMessage({
          text: '[Áudio]: "Olá Lia, pode me explicar como funcionam os horários de agendamento e valores?"',
          mediaType: 'audio'
        });
      } else if (kind === 'image') {
        await sendChatMessage({
          text: '[Foto enviada: comprovante_pagamento.jpg] Segue a imagem do documento solicitado para análise.',
          mediaType: 'image'
        });
      } else if (kind === 'document') {
        await sendChatMessage({
          text: '[Documento contrato_prestacao.pdf analisado]: Solicito revisão das cláusulas de prazo e agendamento.',
          mediaType: 'document',
          fileName: 'contrato_prestacao.pdf'
        });
      }
    });
  });

  document.querySelectorAll('[data-quick-reply]').forEach((chip) => {
    chip.addEventListener('click', () => {
      closeComposerAttachPanel();
      const input = $('#message-input');
      if (!input) return;
      input.value = chip.dataset.quickReply || '';
      input.focus();
    });
  });

  $('#wa-export-transcript')?.addEventListener('click', () => {
    closeComposerAttachPanel();
    exportConversationTranscript(selectedSession());
  });

  // Mobile Inbox & Context Drawer controls
  $('#chat-mobile-back')?.addEventListener('click', () => {
    $('#inbox-grid')?.classList.remove('mobile-chat-open', 'mobile-context-open');
    syncChatContextToggle();
  });
  $('#detail-close-mobile')?.addEventListener('click', () => {
    $('#inbox-grid')?.classList.remove('mobile-context-open');
    syncChatContextToggle();
  });

  $('#composer')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = $('#message-input');
    const text = input.value.trim();
    if (!text || !state.selected) return;
    input.value = '';
    playUiSound('send');
    await sendChatMessage({ text });
  });
  $('#search')?.addEventListener('input', renderList);

  const triggerRefreshWithIcon = async (btn) => {
    if (btn) btn.classList.add('spinning');
    try {
      await refresh();
      if (state.view === 'metrics') { await renderMetrics(); await renderOverview(); }
      if (state.view === 'integrations') await renderIntegrations();
      showToast({ title: 'Dados Sincronizados', message: 'Sessões e indicadores atualizados em tempo real.', type: 'info', duration: 2400 });
    } finally {
      if (btn) setTimeout(() => btn.classList.remove('spinning'), 600);
    }
  };
  const withIconSpin = async (btn, fn) => {
    if (btn) {
      btn.disabled = true;
      btn.classList.add('spinning');
    }
    try {
      await fn();
    } finally {
      if (btn) {
        setTimeout(() => {
          btn.classList.remove('spinning');
          btn.disabled = false;
        }, 480);
      }
    }
  };

  $('#refresh')?.addEventListener('click', () => triggerRefreshWithIcon($('#refresh')));
  $('#overview-go-config')?.addEventListener('click', () => showView('admin'));
  $('#overview-ping-quick')?.addEventListener('click', () => {
    showView('metrics');
    setTimeout(() => $('#btn-ping-ai')?.click(), 120);
  });

  // Agent controls
  $('#agent-refresh-btn')?.addEventListener('click', () => withIconSpin($('#agent-refresh-btn'), async () => {
    await Promise.allSettled([
      renderAgent({ force: true }),
      refreshConfiguredProviders({ reloadCatalogs: true }),
      window.loadAiHubExtras?.()
    ]);
  }));

  // Tools controls
  $('#tools-refresh')?.addEventListener('click', () => withIconSpin($('#tools-refresh'), renderTools));
  $('#tools-save')?.addEventListener('click', async () => {
    const btn = $('#tools-save');
    setButtonLoading(btn, true, 'Salvando…');
    try {
      const result = await saveToolsDraft();
      opsFeedback('tools-feedback', `Rascunho salvo (revisão v${result.revision}). Clique em "Publicar" para ativar no runtime.`, 'success');
      await renderTools();
    } catch (error) { opsFeedback('tools-feedback', `Não foi possível salvar: ${error.message}`, 'error'); }
    finally { setButtonLoading(btn, false); }
  });
  $('#tools-publish')?.addEventListener('click', async () => {
    const btn = $('#tools-publish');
    setButtonLoading(btn, true, 'Publicando…');
    try {
      await saveToolsDraft();
      await publishAdminChanges();
      opsFeedback('tools-feedback', `Ferramentas e busca web publicadas e ativas no motor!`, 'success');
      await renderTools();
    } catch (error) { opsFeedback('tools-feedback', `Não foi possível publicar: ${error.message}`, 'error'); }
    finally { setButtonLoading(btn, false); }
  });
  $('#tools-enable-all')?.addEventListener('click', () => {
    document.querySelectorAll('.tool-toggle').forEach(el => { if (!el.disabled) el.checked = true; });
    const webToggle = $('#tools-web-search');
    if (webToggle && !webToggle.disabled) {
      webToggle.checked = true;
      webToggle.dispatchEvent(new Event('change'));
    }
    showToast({ title: 'Ferramentas Selecionadas', message: 'Todas as ferramentas e a busca web foram marcadas. Salve ou publique para aplicar.', type: 'info' });
  });
  $('#tools-web-search-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    const input = $('#tools-web-search-query');
    const btn = $('#tools-web-search-run');
    const box = $('#tools-web-search-result');
    const query = String(input?.value || '').trim();
    if (!query || !box) return;
    setButtonLoading(btn, true, 'Pesquisando…');
    box.classList.remove('hidden');
    box.innerHTML = '<div class="ops-muted">Consultando a web em tempo real…</div>';
    try {
      const data = await api('/api/dashboard/web-search', {
        method: 'POST',
        body: JSON.stringify({ query })
      });
      const safeSources = (Array.isArray(data.sources) ? data.sources : []).filter(src => src && /^https?:\/\//i.test(String(src.uri || '')));
      const safeQueries = Array.isArray(data.queries) ? data.queries.filter(Boolean) : [];
      const answerText = esc(data.text || 'Nenhum resumo retornado para esta consulta.').replace(/\n/g, '<br>');
      const queriesHtml = safeQueries.length
        ? `<div class="web-search-queries"><span class="ops-muted">Consultas executadas:</span> ${safeQueries.map(q => `<code>${esc(q)}</code>`).join(' ')}</div>`
        : '';
      const sourcesHtml = safeSources.length
        ? `<div class="web-search-sources"><span class="ops-muted">Fontes verificadas (${safeSources.length}):</span><ul>${safeSources.map(src => `<li><a href="${esc(src.uri)}" target="_blank" rel="noopener noreferrer">${esc(src.title || src.uri)}</a></li>`).join('')}</ul></div>`
        : '<div class="ops-muted">Nenhuma fonte externa retornada nos metadados desta resposta.</div>';
      const titleLabel = data.provider === 'public_web'
        ? 'Resultado via Busca Web Pública (Fallback)'
        : 'Resultado com Google Search Grounding';
      box.innerHTML = `
        <div class="web-search-result-head">
          <strong>${titleLabel}</strong>
          <span class="badge-mini ok">${esc(data.model || 'gemini-4-hydrogen')}</span>
        </div>
        <div class="web-search-answer">${answerText}</div>
        ${queriesHtml}
        ${sourcesHtml}
      `;
    } catch (error) {
      box.innerHTML = `<div class="ops-muted" style="color:var(--accent-red)">Falha na pesquisa web: ${esc(error.message)}</div>`;
    } finally {
      setButtonLoading(btn, false);
    }
  });

  $('#integrations-refresh')?.addEventListener('click', () => withIconSpin($('#integrations-refresh'), renderIntegrations));
  $('#users-refresh')?.addEventListener('click', () => withIconSpin($('#users-refresh'), renderUsers));
  $('#users-table')?.addEventListener('click', async event => {
    const button = event.target.closest('[data-user-save]');
    if (!button) return;
    const id = button.dataset.userSave;
    const role = $(`[data-user-role="${id}"]`)?.value;
    const active = $(`[data-user-active="${id}"]`)?.checked;
    button.disabled = true;
    try {
      await api(`/api/dashboard/users/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ role, active }) });
      opsFeedback('users-feedback', 'Perfil atualizado e evento auditado.', 'success');
      await renderUsers();
    } catch (error) { opsFeedback('users-feedback', `Não foi possível atualizar perfil: ${error.message}`, 'error'); }
    finally { button.disabled = false; }
  });

  // Metrics Tariffs & Default Loader (CSP-safe stopPropagation inside <summary>)
  $('#metrics-fill-defaults')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const defaultRates = [
      { provider: 'gemini', model: 'gemini-3.8-flash', inputUsdPerMillion: 0.10, outputUsdPerMillion: 0.40 },
      { provider: 'gemini', model: 'gemini-2.5-flash', inputUsdPerMillion: 0.15, outputUsdPerMillion: 0.60 },
      { provider: 'gemini', model: 'gemini-2.5-pro', inputUsdPerMillion: 1.25, outputUsdPerMillion: 5.00 },
      { provider: 'openrouter', model: 'nvidia/nemotron-3.5-lightning:free', inputUsdPerMillion: 0, outputUsdPerMillion: 0 }
    ];
    const defaultBudgets = [
      { provider: 'gemini', model: '', amountUsd: 25 }
    ];
    if ($('#metrics-pricing-rates')) $('#metrics-pricing-rates').value = JSON.stringify(defaultRates, null, 2);
    if ($('#metrics-monthly-budgets') && !$('#metrics-monthly-budgets').value.trim()) {
      $('#metrics-monthly-budgets').value = JSON.stringify(defaultBudgets, null, 2);
    }
    const acc = $('#metrics-tariffs-accordion');
    if (acc) acc.open = true;
    opsFeedback('metrics-rates-feedback', 'Tarifas sugeridas preenchidas. Clique em "Salvar no Rascunho" e depois publique.', 'success');
  });

  $('#metrics-rates-save')?.addEventListener('click', async (e) => {
    e.stopPropagation();
    try {
      const pricingRates = JSON.parse($('#metrics-pricing-rates').value || '[]');
      const monthlyBudgets = JSON.parse($('#metrics-monthly-budgets').value || '[]');
      if (!Array.isArray(pricingRates) || !Array.isArray(monthlyBudgets)) throw new Error('Tarifas e orçamentos precisam ser listas JSON.');
      const snapshot = state.adminConfig || await api('/api/admin/config');
      snapshot.draft.ai ||= {};
      snapshot.draft.ai.pricingRates = pricingRates;
      snapshot.draft.ai.monthlyBudgets = monthlyBudgets;
      const result = await api('/api/admin/config/draft', { method: 'PATCH', body: JSON.stringify(snapshot.draft) });
      if (!result.ok) throw new Error((result.errors || []).join(' '));
      state.adminConfig = result.snapshot;
      updateSectionDiffBadges();
      opsFeedback('metrics-rates-feedback', 'Tarifas e limites salvos no rascunho. Publique para que passem a valer.', 'success');
      await renderMetrics();
    } catch (error) { opsFeedback('metrics-rates-feedback', `Não foi possível salvar: ${error.message}`, 'error'); }
  });

  // Gerenciamento visual de Orçamentos & Alertas por Modelo
  $('#metrics-budget-new-btn')?.addEventListener('click', () => {
    openBudgetForm({ editIndex: -1, provider: state.metrics?.system?.activeProvider || 'gemini', model: '' });
  });

  $('#metrics-budget-cancel-btn')?.addEventListener('click', () => {
    closeBudgetForm();
  });

  $('#metrics-budget-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const saveBtn = $('#metrics-budget-save-btn');
    const editIndex = Number($('#budget-edit-index')?.value ?? -1);
    const provider = String($('#budget-field-provider')?.value || '').trim().toLowerCase();
    const model = String($('#budget-field-model')?.value || '').trim();
    const amountUsd = Number($('#budget-field-amount')?.value);
    const warnPercent = Math.round(Number($('#budget-field-warn')?.value));
    const criticalPercent = Math.round(Number($('#budget-field-critical')?.value));
    const notifyEnabled = Boolean($('#budget-field-notify')?.checked);

    if (!Number.isFinite(amountUsd) || amountUsd <= 0) {
      opsFeedback('metrics-budget-feedback', 'Informe um teto mensal válido em USD (maior que zero).', 'error');
      return;
    }
    if (!Number.isFinite(warnPercent) || warnPercent < 1 || warnPercent > 99) {
      opsFeedback('metrics-budget-feedback', 'O limite de aviso deve ficar entre 1% e 99%.', 'error');
      return;
    }
    if (!Number.isFinite(criticalPercent) || criticalPercent < warnPercent || criticalPercent > 100) {
      opsFeedback('metrics-budget-feedback', 'O limite crítico deve ser maior ou igual ao de aviso e até 100%.', 'error');
      return;
    }

    const currentRules = getBudgetRulesFromState();
    const entry = { amountUsd, warnPercent, criticalPercent, notifyEnabled };
    if (provider) entry.provider = provider;
    if (model) entry.model = model;

    const duplicateIdx = currentRules.findIndex(
      (r, idx) => idx !== editIndex && String(r.provider || '').toLowerCase() === provider && String(r.model || '') === model
    );
    if (duplicateIdx >= 0) {
      opsFeedback('metrics-budget-feedback', 'Já existe uma regra para este mesmo provedor/modelo. Edite a regra existente.', 'error');
      return;
    }

    const nextRules = [...currentRules];
    if (editIndex >= 0 && editIndex < nextRules.length) nextRules[editIndex] = entry;
    else nextRules.push(entry);

    if (saveBtn) saveBtn.disabled = true;
    try {
      await persistBudgetRules(nextRules, editIndex >= 0 ? 'Limite de orçamento atualizado e aplicado.' : 'Alerta de orçamento criado e aplicado.');
    } catch (error) {
      opsFeedback('metrics-budget-feedback', `Não foi possível salvar: ${error.message}`, 'error');
    } finally {
      if (saveBtn) saveBtn.disabled = false;
    }
  });

  $('#metrics-budget-list')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-budget-action]');
    if (!btn) return;
    const action = btn.dataset.budgetAction;
    if (action === 'new') {
      openBudgetForm({ editIndex: -1, provider: state.metrics?.system?.activeProvider || 'gemini', model: '' });
      return;
    }
    const idx = Number(btn.dataset.budgetIndex);
    const rules = getBudgetRulesFromState();
    if (!Number.isInteger(idx) || idx < 0 || idx >= rules.length) return;
    if (action === 'edit') {
      openBudgetForm({ editIndex: idx, ...rules[idx] });
      return;
    }
    if (action === 'delete') {
      btn.disabled = true;
      try {
        const nextRules = rules.filter((_, i) => i !== idx);
        await persistBudgetRules(nextRules, 'Regra de orçamento removida.');
      } catch (error) {
        if (typeof showToast === 'function') showToast(`Erro ao remover orçamento: ${error.message}`, 'error');
      } finally {
        btn.disabled = false;
      }
    }
  });

  $('#metrics-provider-model')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-budget-action="configure"]');
    if (!btn) return;
    const provider = String(btn.dataset.provider || '').trim().toLowerCase();
    const model = String(btn.dataset.model || '').trim();
    const rules = getBudgetRulesFromState();
    const existingIdx = rules.findIndex(
      r => String(r.provider || '').toLowerCase() === provider && String(r.model || '') === model
    );
    if (existingIdx >= 0) {
      openBudgetForm({ editIndex: existingIdx, ...rules[existingIdx] });
    } else {
      openBudgetForm({ editIndex: -1, provider, model, amountUsd: '', warnPercent: 75, criticalPercent: 95, notifyEnabled: true });
    }
  });

  $('#overview-open-simulation')?.addEventListener('click', () => {
    state.mode = 'simulation';
    $('#mode-selector').value = 'simulation';
    $('#mode-selector').dispatchEvent(new Event('change', { bubbles: true }));
    showView('inbox');
    $('#new-sim')?.click();
  });

  $('#refresh-handoff')?.addEventListener('click', async () => {
    const btn = $('#refresh-handoff');
    if (btn) {
      btn.disabled = true;
      btn.classList.add('spinning');
    }
    try {
      await refresh();
      renderHandoff();
    } finally {
      if (btn) {
        setTimeout(() => {
          btn.classList.remove('spinning');
          btn.disabled = false;
        }, 500);
      }
    }
  });

  // Collapsible Settings Accordion Toolbar
  $('#admin-expand-all')?.addEventListener('click', () => {
    document.querySelectorAll('#admin-accordion-stack .config-accordion').forEach(acc => { acc.open = true; });
  });
  $('#admin-collapse-all')?.addEventListener('click', () => {
    document.querySelectorAll('#admin-accordion-stack .config-accordion').forEach(acc => { acc.open = false; });
  });
  document.querySelectorAll('[data-open-acc]').forEach(chip => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('[data-open-acc]').forEach((item) => item.classList.toggle('active', item === chip));
      const target = document.getElementById(chip.dataset.openAcc);
      if (target) {
        target.open = true;
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  });
  $('#admin-search-filter')?.addEventListener('input', (e) => {
    const q = e.target.value.trim().toLowerCase();
    document.querySelectorAll('#admin-accordion-stack .config-accordion').forEach(acc => {
      if (!q) {
        acc.classList.remove('hidden');
        return;
      }
      const text = acc.textContent.toLowerCase();
      const inputs = [...acc.querySelectorAll('input, textarea, select')].map(i => `${i.value} ${i.placeholder || ''} ${i.dataset.config || ''}`).join(' ').toLowerCase();
      const matched = text.includes(q) || inputs.includes(q);
      acc.classList.toggle('hidden', !matched);
      if (matched) acc.open = true;
    });
  });

  // Settings form listeners
  document.querySelectorAll('[data-config]').forEach(input => {
    input.addEventListener('input', () => {
      updateHumanDestinationVisibility();
  updateVoiceOptionsVisibility({ autoSelectFirst: false });
      queueAdminSave();
    });
    input.addEventListener('change', () => {
      updateHumanDestinationVisibility();
      updateVoiceOptionsVisibility({ autoSelectFirst: input.id === 'admin-voice-provider' });
      queueAdminSave();
    });
  });
  document.querySelectorAll('.admin-hours-weekday').forEach(input => {
    input.addEventListener('change', queueAdminSave);
  });
  $('#admin-ai-provider')?.addEventListener('change', () => {
    state.modelCatalogProvider = null;
    state.modelCatalog = [];
    const primary = $('#admin-ai-model');
    if (primary) {
      primary.value = '';
      primary.classList.remove('hidden');
    }
    window.syncAiHubUI?.();
    loadProviderModels({ refresh: true });
  });
  $('#admin-ai-models-refresh')?.addEventListener('click', () => loadProviderModels({ refresh: true }));
  $('#admin-ai-model')?.addEventListener('change', () => {
    renderModelOptions(state.modelCatalog, $('#admin-ai-model'));
    syncFallbackModelInputs();
    window.syncAiHubUI?.();
  });
  $('#admin-ai-change-model')?.addEventListener('click', () => {
    const select = $('#admin-ai-model');
    if (!select) return;
    select.classList.toggle('hidden');
    if (!select.classList.contains('hidden')) {
      loadProviderModels();
      select.focus();
    }
  });

  $('#admin-publish')?.addEventListener('click', publishAdminChanges);
  $('#global-publish-btn')?.addEventListener('click', publishAdminChanges);
  $('#global-cancel-btn')?.addEventListener('click', discardAdminDraft);

  $('#admin-reset-draft')?.addEventListener('click', async () => {
    if (!state.adminConfig || !window.confirm('Descartar o rascunho e voltar à versão publicada?')) return;
    state.adminConfig.draft = JSON.parse(JSON.stringify(state.adminConfig.active));
    renderAdmin({ force: true });
    await saveAdminDraft(true);
    adminFeedback('Rascunho restaurado para a versão publicada.', 'success');
  });

  $('#admin-history-list')?.addEventListener('click', async (event) => {
    const btn = event.target.closest('[data-rollback-rev]');
    if (!btn) return;
    const rev = Number(btn.dataset.rollbackRev);
    if (!window.confirm(`Restaurar e publicar imediatamente a revisão v${rev}?`)) return;
    btn.disabled = true;
    try {
      const result = await api('/api/admin/config/rollback', { method: 'POST', body: JSON.stringify({ revision: rev, baseRevision: state.adminConfig?.revision }) });
      if (!result.ok) throw new Error((result.errors || []).join(' '));
      state.adminConfig = result.snapshot;
      renderAdmin({ force: true });
      adminFeedback(`Rollback concluído! Versão restaurada e publicada como v${result.snapshot.revision}.`, 'success');
    } catch (error) {
      adminFeedback(`Falha no rollback: ${error.message}`, 'error');
    } finally {
      btn.disabled = false;
    }
  });

  $('#admin-add-faq')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!state.adminConfig) return;
    adminReadForm();
    state.adminConfig.draft.knowledge.faq.push({ keys: ['nova pergunta'], answer: 'Escreva aqui a resposta aprovada pela equipe.', enabled: true });
    const faqAcc = $('#acc-faq');
    if (faqAcc) faqAcc.open = true;
    renderAdmin({ force: true });
    queueAdminSave();
    showToast({ title: 'Pergunta FAQ Adicionada', message: 'Preencha as palavras-chave e a resposta padrão.', type: 'info' });
  });
  $('#admin-faq-list')?.addEventListener('input', queueAdminSave);
  $('#admin-faq-list')?.addEventListener('change', queueAdminSave);
  $('#admin-faq-list')?.addEventListener('click', event => {
    const button = event.target.closest('[data-faq-remove]');
    if (!button || !state.adminConfig) return;
    adminReadForm();
    state.adminConfig.draft.knowledge.faq.splice(Number(button.dataset.faqRemove), 1);
    renderAdmin({ force: true });
    queueAdminSave();
  });

  $('#admin-preview-run')?.addEventListener('click', async () => {
    const button = $('#admin-preview-run');
    const resultBox = $('#admin-preview-result');
    const phoneInput = $('#admin-preview-phone');
    const testPhone = phoneInput.value.trim() || `55119${Math.floor(10000000 + Math.random() * 89999999)}`;
    if (!phoneInput.value.trim()) phoneInput.value = testPhone;
    try {
      await saveAdminDraft();
      button.disabled = true;
      button.textContent = 'Simulando…';
      resultBox.classList.remove('hidden');
      resultBox.className = 'admin-preview-result loading';
      resultBox.textContent = 'Executando o rascunho em uma sessão isolada com a IA…';
      const result = await api('/api/admin/config/preview', {
        method: 'POST',
        body: JSON.stringify({ phone: testPhone, text: $('#admin-preview-text').value.trim() })
      });
      resultBox.className = 'admin-preview-result success';
      resultBox.innerHTML = `<div class="preview-result-head"><strong>Resposta simulada da IA (Tel: ${esc(testPhone)})</strong><span>rascunho base v${esc(result.revision)}</span></div><p style="white-space:pre-wrap;margin:6px 0;">${esc(result.answer || 'O fluxo não gerou resposta para esta mensagem.')}</p><small class="ops-muted">Esta execução ocorreu em memória temporária e não enviou mensagens reais.</small>`;
      showToast({ title: 'Preview Executado', message: 'Resposta gerada em sessão isolada.', type: 'success', duration: 2800 });
    } catch (error) {
      resultBox.classList.remove('hidden');
      resultBox.className = 'admin-preview-result error';
      resultBox.textContent = error.message || 'Não foi possível executar o preview.';
      showToast({ title: 'Falha no Preview', message: error.message, type: 'error' });
    } finally {
      button.disabled = false;
      button.textContent = 'Simular Resposta';
    }
  });

  const openNewSimModal = () => {
    const existing = document.querySelector('.sim-modal-overlay');
    if (existing) existing.remove();
    const defaultPhone = '55119' + Math.floor(10000000 + Math.random() * 90000000);
    const modal = document.createElement('div');
    modal.className = 'sim-modal-overlay';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'sim-modal-title');
    modal.innerHTML = `
      <div class="sim-modal-card">
        <h3 id="sim-modal-title">Nova Simulação Isolada</h3>
        <p class="ops-muted" style="margin-bottom:14px;">Inicie uma sessão de teste para validar prompts, ferramentas e multimídia sem acionar o WhatsApp real.</p>
        <label for="modal-sim-phone" style="display:block;font-size:11px;font-weight:700;text-transform:uppercase;color:var(--text-tertiary);margin-bottom:6px;">Identificador Numérico da Sessão</label>
        <input id="modal-sim-phone" type="text" value="${esc(defaultPhone)}" inputmode="numeric" />
        <div class="sim-modal-actions">
          <button type="button" class="sim-modal-cancel">Cancelar</button>
          <button type="button" class="sim-modal-confirm btn-primary">Iniciar Simulação</button>
        </div>
      </div>
    `;
    const previouslyFocused = document.activeElement;
    document.body.appendChild(modal);
    const input = modal.querySelector('#modal-sim-phone');
    input.focus();
    input.select();

    const focusables = () => [...modal.querySelectorAll('button, input, [href], select, textarea, [tabindex]:not([tabindex="-1"])')]
      .filter(el => !el.disabled && el.offsetParent !== null);

    const closeModal = () => {
      document.removeEventListener('keydown', onKeydown, true);
      modal.remove();
      if (previouslyFocused && typeof previouslyFocused.focus === 'function') previouslyFocused.focus();
    };

    function onKeydown(event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeModal();
        return;
      }
      if (event.key !== 'Tab') return;
      // Trap básico: mantém o foco do teclado dentro do diálogo.
      const items = focusables();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener('keydown', onKeydown, true);

    modal.querySelector('.sim-modal-cancel').onclick = closeModal;
    modal.onclick = (e) => { if (e.target === modal) closeModal(); };

    modal.querySelector('.sim-modal-confirm').onclick = async () => {
      const phone = input.value.trim() || defaultPhone;
      closeModal();
      state.mode = 'simulation';
      $('#mode-selector').value = 'simulation';
      $('#mode-selector').dispatchEvent(new Event('change', { bubbles: true }));
      showView('inbox');
      try {
        await api('/api/dashboard/simulate', {
          method: 'POST',
          body: JSON.stringify({ phone, text: 'Olá, gostaria de conhecer o atendimento.' })
        });
        state.selected = `sim:${phone.replace(/^sim:/, '')}`;
        $('#inbox-grid')?.classList.add('mobile-chat-open');
        await refresh();
        showToast({ title: 'Simulação Iniciada', message: `Sessão isolada ${phone} pronta para testes.`, type: 'success' });
      } catch (err) {
        showToast({ title: 'Erro na Simulação', message: err.message, type: 'error' });
      }
    };
  };

  $('#new-sim')?.addEventListener('click', openNewSimModal);

  // Métricas: Ping ao vivo
  const handlePing = async () => {
    const btn = $('#btn-ping-ai');
    const banner = $('#ping-result-banner');
    if (!btn || !banner) return;
    setButtonLoading(btn, true, 'Testando…');
    banner.classList.add('hidden');
    try {
      const res = await api('/api/dashboard/ping-ai', { method: 'POST', body: JSON.stringify({}) });
      banner.classList.remove('hidden');
      if (res.ok) {
        banner.className = 'ping-banner success';
        banner.innerHTML = `<strong>Conexão bem-sucedida!</strong> Provedor: <b>${esc(res.provider)}</b> | Modelo: <b>${esc(
          res.model
        )}</b> | Latência real: <b>${res.latencyMs} ms</b> | Tokens: <b>${res.tokens?.totalTokens || 0}</b>`;
        showToast({ title: 'Ping IA Bem-Sucedido', message: `${res.provider.toUpperCase()} (${res.model}) respondeu em ${res.latencyMs} ms.`, type: 'success' });
      } else {
        banner.className = 'ping-banner error';
        banner.innerHTML = `<strong>Falha no teste:</strong> Provedor <b>${esc(res.provider)}</b> (${esc(
          res.model || 'modelo padrão'
        )}) retornou erro: ${esc(res.error || 'sem resposta')}`;
        showToast({ title: 'Falha no Ping IA', message: res.error || 'Sem resposta do provedor', type: 'error' });
      }
      await renderMetrics();
    } catch (e) {
      banner.classList.remove('hidden');
      banner.className = 'ping-banner error';
      banner.innerHTML = `Erro ao testar conectividade: ${esc(e.message)}`;
      showToast({ title: 'Erro de Conectividade', message: e.message, type: 'error' });
    } finally {
      setButtonLoading(btn, false);
    }
  };

  $('#btn-ping-ai')?.addEventListener('click', handlePing);

  $('#btn-refresh-metrics')?.addEventListener('click', () => withIconSpin($('#btn-refresh-metrics'), renderMetrics));
  $('#btn-reset-metrics')?.addEventListener('click', async () => {
    if (!window.confirm('Deseja zerar as métricas de latência e consumo em memória desta instância?')) return;
    await api('/api/dashboard/metrics/reset', { method: 'POST' });
    showToast({ title: 'Métricas em Memória Zeradas', message: 'Contadores locais foram reiniciados.', type: 'info' });
    await renderMetrics();
  });

  $('#metrics-refresh-rate')?.addEventListener('change', (e) => {
    const ms = Number(e.target.value);
    if (state.metricsTimer) {
      clearInterval(state.metricsTimer);
      state.metricsTimer = null;
    }
    if (ms > 0) {
      if (state.view === 'metrics' && !document.hidden) renderMetrics();
      state.metricsTimer = setInterval(() => {
        if (state.view === 'metrics' && !document.hidden) renderMetrics();
      }, ms);
    }
  });

  state.metricsTimer = setInterval(() => {
    if (document.hidden) return;
    if (state.view === 'metrics') renderMetrics();
    else if (state.view === 'inicio' && (ROLE_LEVEL[state.role] ?? 0) >= ROLE_LEVEL.operator) {
      refreshInicioMetrics().catch(() => {});
    }
  }, 15000);

  $('#btn-refresh-vps')?.addEventListener('click', () => withIconSpin($('#btn-refresh-vps'), renderVpsMonitor));
  $('#vps-refresh-rate')?.addEventListener('change', (e) => {
    const ms = Number(e.target.value);
    if (state.vpsTimer) {
      clearInterval(state.vpsTimer);
      state.vpsTimer = null;
    }
    if (ms > 0) {
      if (state.view === 'vps' && !document.hidden) renderVpsMonitor();
      state.vpsTimer = setInterval(() => {
        if (state.view === 'vps' && !document.hidden) renderVpsMonitor();
      }, ms);
    }
  });
  state.vpsTimer = setInterval(() => {
    if (state.view === 'vps' && !document.hidden) renderVpsMonitor();
  }, 3000);

  state.sessionTimer = setInterval(() => {
    if (!document.hidden) syncSession().catch(() => {});
  }, 30000);

  document.querySelectorAll('.nav-item, .mob-nav-btn').forEach((item) =>
    item.addEventListener('click', () => showView(item.dataset.view))
  );

  // Audition de Voz Neural no painel de configurações
  $('#btn-test-voice')?.addEventListener('click', async () => {
    const btn = $('#btn-test-voice');
    const select = $('#admin-voice-select');
    const providerSelect = $('#admin-voice-provider');
    const modelInput = $('#admin-voice-model');
    const chosenVoice = select?.value || state.draft?.voice?.voiceName || 'pt-BR-FranciscaNeural';
    const chosenProvider = providerSelect?.value || state.adminConfig?.draft?.voice?.provider || '';
    const chosenModel = modelInput?.value?.trim() || state.adminConfig?.draft?.voice?.model || '';
    const chosenTone = $('[data-config="voice.tone"]')?.value?.trim() || state.adminConfig?.draft?.voice?.tone || '';
    const statusText = $('#voice-engine-status-text');
    if (btn) btn.disabled = true;
    if (statusText) statusText.textContent = `Sintetizando amostra com a voz ${chosenVoice}...`;

    showToast({ title: 'Audition Neural', message: `Testando voz ${chosenVoice}...`, type: 'info' });

    const sampleBot = state.adminConfig?.draft?.identity?.assistantName || 'Lia';
    const sampleCompany = state.adminConfig?.draft?.identity?.companyName || '';
    const sampleIntro = sampleCompany ? `assistente virtual da ${sampleCompany}` : 'sua assistente virtual';
    await playNeuralAudio(`Olá! Eu sou ${sampleBot}, ${sampleIntro}. Como posso ajudar você hoje?`, {
      voiceName: chosenVoice,
      provider: chosenProvider,
      model: chosenModel,
      tone: chosenTone,
      onStart: (info) => {
        if (info?.isFallback) {
          if (statusText) statusText.textContent = `Motor neural do servidor indisponível (${info?.error || 'fallback'}); reproduzindo voz padrão do navegador.`;
          showToast({ title: 'Fallback do Navegador', message: 'Motor neural do servidor indisponível. A voz padrão do navegador foi usada.', type: 'warning' });
          return;
        }
        const activeVoice = info?.voiceName || chosenVoice;
        if (statusText) statusText.textContent = `Reproduzindo com motor ${info?.engine || 'neural'} (${activeVoice}).`;
        showToast({ title: 'Voz Neural em Execução', message: `Voz: ${activeVoice} · Motor: ${info?.engine || 'neural'}`, type: 'success' });
      },
      onEnd: () => {
        if (btn) btn.disabled = false;
        if (statusText) statusText.textContent = 'Ouvir áudio gerado pelo motor neural do servidor com a voz selecionada.';
      },
      onError: (err) => {
        if (btn) btn.disabled = false;
        if (statusText) statusText.textContent = 'Falha ao sintetizar áudio no servidor.';
        showToast({ title: 'Erro de Síntese', message: err?.message || 'Falha ao sintetizar', type: 'error' });
      }
    });
  });

  api('/api/dashboard/session').then(async session => {
    state.role = ROLE_LEVEL[session.role] === undefined ? 'viewer' : session.role;
    applyRoleVisibility();
    if (state.role === 'admin') {
      api('/api/admin/config').then(snap => {
        state.adminConfig = snap;
        updateSectionDiffBadges();
      }).catch(() => {});
    }
    if ((ROLE_LEVEL[state.role] ?? 0) >= ROLE_LEVEL.operator) {
      try {
        const convBox = $('#conversation-items');
        if (convBox && !convBox.children.length) convBox.innerHTML = renderConversationSkeletons(6);
        await refresh();
        if (state.view === 'inicio') refreshInicioMetrics().catch(() => {});
        if (state.refreshTimer) clearInterval(state.refreshTimer);
        state.refreshTimer = setInterval(() => { if (!document.hidden) refresh({ background: true }).catch(() => {}); }, 2500);
      } catch (error) {
        $('#conversation-items').innerHTML = `<div class="detail-placeholder" style="padding:18px">Não foi possível carregar o dashboard.<br>${esc(error.message)}</div>`;
        showToast({ title: 'Erro ao Carregar Conversas', message: error.message, type: 'error' });
      }
    } else {
      state.sessions = [];
      renderOverview();
    }
  }).catch(error => {
    opsFeedback('overview-health', `Não foi possível verificar permissões: ${error.message}`, 'error');
  });
}

initAuth().catch((error) => {
  showLogin();
  $('#login-error').textContent = error.message || 'Não foi possível carregar o login.';
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (state.refreshTimer) {
      clearInterval(state.refreshTimer);
      state.refreshTimer = null;
    }
  } else if (!state.refreshTimer && state.initialized && (ROLE_LEVEL[state.role] ?? 0) >= ROLE_LEVEL.operator) {
    refresh({ background: true }).catch(() => {});
    if (state.refreshTimer) clearInterval(state.refreshTimer);
    state.refreshTimer = setInterval(() => {
      if (!document.hidden) refresh({ background: true }).catch(() => {});
    }, 2500);
  }
});

// Collapsible Sidebar & Mobile Drawer Controller
(() => {
  const sidebar = document.querySelector('.sidebar');
  const toggleBtn = document.getElementById('sidebar-toggle');
  const topbarLeft = document.querySelector('.topbar-left');
  const sidebarHeader = sidebar?.querySelector('.sidebar-header');
  const closeMobileBtn = document.getElementById('sidebar-close-mobile');
  const backdrop = document.getElementById('sidebar-backdrop');
  if (!sidebar || !toggleBtn || !topbarLeft || !sidebarHeader) return;

  const STORAGE_KEY = 'lia_sidebar_collapsed';
  const isMobile = () => window.innerWidth <= 820;

  const applyState = (collapsed) => {
    const activeCollapsed = !isMobile() && collapsed;
    sidebar.classList.toggle('collapsed', activeCollapsed);
    toggleBtn.setAttribute('aria-expanded', String(!activeCollapsed));
    toggleBtn.setAttribute('title', activeCollapsed ? 'Expandir menu lateral' : 'Recolher menu lateral');
    toggleBtn.setAttribute('aria-label', activeCollapsed ? 'Expandir barra lateral' : 'Recolher barra lateral');

    if (activeCollapsed) {
      if (toggleBtn.parentElement !== sidebarHeader) {
        sidebarHeader.insertBefore(toggleBtn, sidebarHeader.firstChild);
      }
    } else if (toggleBtn.parentElement !== topbarLeft) {
      topbarLeft.insertBefore(toggleBtn, topbarLeft.firstChild);
    }
  };

  if (!isMobile() && localStorage.getItem(STORAGE_KEY) === '1') {
    applyState(true);
  } else {
    applyState(false);
  }

  const closeMobile = () => {
    sidebar.classList.remove('mobile-open');
    backdrop?.classList.add('hidden');
  };

  toggleBtn.addEventListener('click', () => {
    if (isMobile()) {
      const nextOpen = !sidebar.classList.contains('mobile-open');
      sidebar.classList.toggle('mobile-open', nextOpen);
      backdrop?.classList.toggle('hidden', !nextOpen);
      return;
    }
    const next = !sidebar.classList.contains('collapsed');
    applyState(next);
    localStorage.setItem(STORAGE_KEY, next ? '1' : '0');
  });

  window.addEventListener('resize', () => {
    applyState(localStorage.getItem(STORAGE_KEY) === '1');
  });

  closeMobileBtn?.addEventListener('click', closeMobile);
  backdrop?.addEventListener('click', closeMobile);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeMobile();
      $('#inbox-grid')?.classList.remove('mobile-context-open');
      const ctxBtn = document.getElementById('chat-context-toggle');
      if (ctxBtn && window.innerWidth <= 1120) {
        ctxBtn.classList.remove('active');
        ctxBtn.setAttribute('aria-expanded', 'false');
      }
    }
  });
})();

// Segmented Control sync with #mode-selector
(() => {
  const select = document.getElementById('mode-selector');
  const buttons = document.querySelectorAll('.segmented-control .segment-btn');
  if (!select || !buttons.length) return;

  const syncButtons = () => {
    buttons.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === select.value);
    });
  };

  buttons.forEach((btn) => {
    btn.addEventListener('click', () => {
      if (select.value !== btn.dataset.mode) {
        select.value = btn.dataset.mode;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
      syncButtons();
    });
  });

  select.addEventListener('change', syncButtons);
  syncButtons();
})();

// ============================================================================
// PROSPECÇÃO ATIVA & IMPORTAÇÃO CSV/JSON
// ============================================================================
(() => {
  const fileInput = document.getElementById('prospect-file-input');
  const leadsText = document.getElementById('prospect-leads-text');
  const importBtn = document.getElementById('prospect-import-btn');
  const refreshBtn = document.getElementById('prospect-refresh-btn');
  const statusEl = document.getElementById('prospect-import-status');
  const container = document.getElementById('prospect-lists-container');
  if (!container) return;

  const setStatus = (msg, isError = false) => {
    if (!statusEl) return;
    statusEl.textContent = msg || '';
    statusEl.style.color = isError ? 'var(--danger, #f87171)' : '';
  };

  const toLocalInputValue = (iso) => {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  async function loadProspectLists() {
    try {
      const data = await api('/api/dashboard/prospecting/lists');
      const lists = data?.lists || [];
      if (!lists.length) {
        container.innerHTML = '<div class="detail-placeholder">Nenhuma lista de prospecção cadastrada ainda.</div>';
        return;
      }
      container.innerHTML = lists.map((l) => {
        const s = l.stats || {};
        const status = l.status || 'paused';
        const statusLabel = status === 'active' ? 'Ativa' : status === 'stopped' ? 'Parada' : status === 'completed' ? 'Concluída' : 'Pausada';
        const pillClass = status === 'active' ? 'mint' : status === 'stopped' ? 'err' : 'amber';
        const scheduleInfo = [
          l.start_at ? `Início: ${new Date(l.start_at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}` : '',
          l.end_at ? `Fim: ${new Date(l.end_at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}` : ''
        ].filter(Boolean).join(' · ');
        return `
          <div class="ops-item" style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
            <div>
              <strong>${esc(l.name)}</strong>
              <span class="pill mini ${pillClass}" style="margin-left:8px;">${statusLabel}</span>
              <div class="field-hint" style="margin-top:4px;">
                Segmento: ${esc(l.segment || '—')} · Total: ${s.total || 0} · Novos: ${s.new || 0} · Contatados: ${s.contacted || 0} · Opt-out: ${s.opted_out || 0}${scheduleInfo ? ` · ${esc(scheduleInfo)}` : ''}
              </div>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button type="button" class="admin-ghost-btn btn-sm prospect-edit-btn" data-list-id="${esc(l.id)}">Editar</button>
              <button type="button" class="admin-ghost-btn btn-sm prospect-status-btn" data-list-id="${esc(l.id)}" data-next-status="active" ${status === 'active' ? 'disabled' : ''}>Iniciar</button>
              <button type="button" class="admin-ghost-btn btn-sm prospect-status-btn" data-list-id="${esc(l.id)}" data-next-status="paused" ${status === 'paused' ? 'disabled' : ''}>Pausar</button>
              <button type="button" class="admin-ghost-btn btn-sm prospect-status-btn" data-list-id="${esc(l.id)}" data-next-status="stopped" ${status === 'stopped' ? 'disabled' : ''}>Parar</button>
            </div>
            <div class="prospect-edit-box hidden" data-edit-box="${esc(l.id)}" style="width:100%;margin-top:10px;padding-top:10px;border-top:1px solid var(--border-hairline);display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:8px;">
              <label>Nome <input type="text" data-edit-name="${esc(l.id)}" value="${esc(l.name)}" /></label>
              <label>Segmento <input type="text" data-edit-segment="${esc(l.id)}" value="${esc(l.segment || '')}" /></label>
              <label>Teto/dia <input type="number" min="1" max="500" data-edit-cap="${esc(l.id)}" value="${Number(l.daily_cap || 20)}" /></label>
              <label>Início <input type="datetime-local" data-edit-start="${esc(l.id)}" value="${esc(toLocalInputValue(l.start_at))}" /></label>
              <label>Término <input type="datetime-local" data-edit-end="${esc(l.id)}" value="${esc(toLocalInputValue(l.end_at))}" /></label>
              <div style="display:flex;gap:6px;align-items:flex-end;">
                <button type="button" class="admin-primary-btn btn-sm prospect-save-edit-btn" data-list-id="${esc(l.id)}">Salvar</button>
                <button type="button" class="admin-ghost-btn btn-sm prospect-cancel-edit-btn" data-list-id="${esc(l.id)}">Cancelar</button>
              </div>
            </div>
          </div>
        `;
      }).join('');

      container.querySelectorAll('.prospect-edit-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const box = container.querySelector(`[data-edit-box="${btn.dataset.listId}"]`);
          box?.classList.toggle('hidden');
        });
      });

      container.querySelectorAll('.prospect-cancel-edit-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const box = container.querySelector(`[data-edit-box="${btn.dataset.listId}"]`);
          box?.classList.add('hidden');
        });
      });

      container.querySelectorAll('.prospect-save-edit-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.dataset.listId;
          const name = container.querySelector(`[data-edit-name="${id}"]`)?.value?.trim() || '';
          const segment = container.querySelector(`[data-edit-segment="${id}"]`)?.value?.trim() || '';
          const dailyCap = Number(container.querySelector(`[data-edit-cap="${id}"]`)?.value || 20);
          const startRaw = container.querySelector(`[data-edit-start="${id}"]`)?.value || '';
          const endRaw = container.querySelector(`[data-edit-end="${id}"]`)?.value || '';
          btn.disabled = true;
          try {
            await api(`/api/dashboard/prospecting/lists/${encodeURIComponent(id)}`, {
              method: 'PATCH',
              body: JSON.stringify({
                name,
                segment,
                dailyCap,
                startAt: startRaw ? new Date(startRaw).toISOString() : null,
                endAt: endRaw ? new Date(endRaw).toISOString() : null
              })
            });
            setStatus('Lista atualizada com sucesso.');
            await loadProspectLists();
          } catch (err) {
            setStatus(err?.message || 'Erro ao salvar edição da lista.', true);
          } finally {
            btn.disabled = false;
          }
        });
      });

      container.querySelectorAll('.prospect-status-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const listId = btn.dataset.listId;
          const nextStatus = btn.dataset.nextStatus;
          btn.disabled = true;
          try {
            await api(`/api/dashboard/prospecting/lists/${encodeURIComponent(listId)}/status`, {
              method: 'POST',
              body: JSON.stringify({ status: nextStatus })
            });
            await loadProspectLists();
          } catch (err) {
            setStatus(err?.message || 'Erro ao atualizar status da lista.', true);
          } finally {
            btn.disabled = false;
          }
        });
      });
    } catch (err) {
      container.innerHTML = `<div class="detail-placeholder">${esc(err?.message || 'Não foi possível carregar as listas.')}</div>`;
    }
  }

  fileInput?.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file || !leadsText) return;
    leadsText.value = await file.text();
    const nameInput = document.getElementById('prospect-list-name');
    if (nameInput && !nameInput.value.trim()) {
      nameInput.value = file.name.replace(/\.(csv|json|txt)$/i, '');
    }
    setStatus(`Arquivo "${file.name}" carregado no campo abaixo.`);
  });

  importBtn?.addEventListener('click', async () => {
    const name = document.getElementById('prospect-list-name')?.value?.trim() || '';
    const segment = document.getElementById('prospect-list-segment')?.value?.trim() || '';
    const consentBasis = document.getElementById('prospect-list-consent')?.value?.trim() || '';
    const startRaw = document.getElementById('prospect-list-start')?.value || '';
    const endRaw = document.getElementById('prospect-list-end')?.value || '';
    const raw = leadsText?.value?.trim() || '';
    if (!name || !raw) {
      setStatus('Informe o nome da lista e cole ou carregue um CSV/JSON.', true);
      return;
    }
    importBtn.disabled = true;
    setStatus('Importando leads...');
    try {
      const res = await api('/api/dashboard/prospecting/lists', {
        method: 'POST',
        body: JSON.stringify({
          name,
          segment,
          consentBasis,
          startAt: startRaw ? new Date(startRaw).toISOString() : null,
          endAt: endRaw ? new Date(endRaw).toISOString() : null,
          leadsText: raw
        })
      });
      setStatus(`Lista importada: ${res.importedCount} lead(s) válidos, ${res.rejectedCount} rejeitado(s).`);
      if (leadsText) leadsText.value = '';
      await loadProspectLists();
    } catch (err) {
      setStatus(err?.message || 'Falha ao importar lista.', true);
    } finally {
      importBtn.disabled = false;
    }
  });

  refreshBtn?.addEventListener('click', loadProspectLists);
  document.getElementById('prospect-test-tick-btn')?.addEventListener('click', async () => {
    const btn = document.getElementById('prospect-test-tick-btn');
    if (btn) btn.disabled = true;
    setStatus('Executando ciclo de teste na lista ativa...');
    try {
      const res = await api('/api/dashboard/prospecting/tick', {
        method: 'POST',
        body: JSON.stringify({ testMode: true })
      });
      const s = res?.summary || {};
      const blockedReasons = (s.details || []).filter(d => d.status === 'blocked').map(d => d.reason).join(', ');
      setStatus(`Teste concluído: ${s.sent || 0} enviado(s), ${s.blocked || 0} bloqueado(s)${blockedReasons ? ` (${blockedReasons})` : ''}, ${s.failed || 0} falha(s).`);
      await loadProspectLists();
    } catch (err) {
      setStatus(err?.message || 'Falha ao executar teste.', true);
    } finally {
      if (btn) btn.disabled = false;
    }
  });
  window.loadProspectLists = loadProspectLists;
  document.getElementById('prospecting-publish-btn')?.addEventListener('click', () => {
    publishAdminChanges();
  });
})();


function formatUptime(totalSeconds = 0) {
  const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m ${sec % 60}s`;
}

function setVpsBar(id, pct) {
  const el = document.getElementById(id);
  if (!el) return;
  const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
  el.style.width = `${clamped.toFixed(1)}%`;
  el.classList.remove('warn', 'crit');
  if (clamped >= 85) el.classList.add('crit');
  else if (clamped >= 65) el.classList.add('warn');
}

async function renderVpsMonitor() {
  try {
    const data = await api('/api/dashboard/vps-monitor');
    const m = data?.metrics || {};
    const cpu = m.cpu || {};
    const mem = m.memory || {};
    const swap = m.swap || {};
    const disk = m.disk || {};
    const dockerDisk = m.docker_disk || {};

    const badge = $('#vps-status-badge');
    if (badge) {
      badge.textContent = data?.stale ? 'stale' : data?.source === 'local-fallback' ? 'local' : 'ok';
      badge.className = `badge-mini ${data?.stale ? 'warn' : 'ok'}`;
    }

    const banner = $('#vps-status-banner');
    if (banner) {
      if (data?.stale) {
        banner.className = 'ping-banner error';
        banner.textContent = `Coletor do host atrasado há ${data.age_seconds}s. Verifique o serviço lia-vps-monitor.service.`;
      } else if (data?.source === 'local-fallback') {
        banner.className = 'ping-banner';
        banner.textContent = 'Modo fallback local ativo (arquivo vps-metrics.json do host ainda não encontrado).';
      } else {
        banner.className = 'ping-banner hidden';
      }
    }

    const cpuPct = Number(cpu.usage_pct || 0);
    if ($('#vps-cpu-pct')) $('#vps-cpu-pct').textContent = `${cpuPct.toFixed(1)}%`;
    if ($('#vps-cpu-sub')) {
      $('#vps-cpu-sub').textContent = `Load: ${cpu.load_1m ?? '--'} / ${cpu.load_5m ?? '--'} / ${cpu.load_15m ?? '--'} · ${cpu.cores ?? '--'} vCPU`;
    }
    setVpsBar('vps-cpu-bar', cpuPct);

    const ramPct = Number(mem.used_pct || 0);
    if ($('#vps-ram-pct')) $('#vps-ram-pct').textContent = `${ramPct.toFixed(1)}%`;
    if ($('#vps-ram-sub')) {
      $('#vps-ram-sub').textContent = `${Math.round(mem.used_mb || 0)} / ${Math.round(mem.total_mb || 0)} MB (Disp: ${Math.round(mem.available_mb || 0)} MB)`;
    }
    setVpsBar('vps-ram-bar', ramPct);

    const swapPct = Number(swap.used_pct || 0);
    if ($('#vps-swap-pct')) $('#vps-swap-pct').textContent = `${swapPct.toFixed(1)}%`;
    if ($('#vps-swap-sub')) {
      $('#vps-swap-sub').textContent = `${Math.round(swap.used_mb || 0)} / ${Math.round(swap.total_mb || 0)} MB (${(swap.devices || []).length} disp.)`;
    }
    setVpsBar('vps-swap-bar', swapPct);

    const diskPct = Number(disk.used_pct || 0);
    if ($('#vps-disk-pct')) $('#vps-disk-pct').textContent = disk.total_gb ? `${diskPct.toFixed(1)}%` : '--%';
    if ($('#vps-disk-sub')) {
      $('#vps-disk-sub').textContent = disk.total_gb
        ? `${disk.used_gb} / ${disk.total_gb} GB (Livre: ${disk.avail_gb} GB)`
        : 'Indisponível no modo local';
    }
    setVpsBar('vps-disk-bar', diskPct);

    if ($('#vps-host-meta')) {
      const collectedAt = m.collected_at ? new Date(m.collected_at).toLocaleTimeString('pt-BR') : '--';
      $('#vps-host-meta').textContent = `Host: ${m.hostname || '--'} · Uptime: ${formatUptime(m.uptime_seconds)} · Coletado às ${collectedAt}`;
    }

    const swapBody = $('#vps-swap-devices-body');
    if (swapBody) {
      const devs = Array.isArray(swap.devices) ? swap.devices : [];
      swapBody.innerHTML = devs.length
        ? devs
            .map(
              (d) => `<tr>
                <td><code>${esc(d.name)}</code></td>
                <td>${esc(d.type)}</td>
                <td>${Math.round(d.size_mb || 0)} MB</td>
                <td>${Math.round(d.used_mb || 0)} MB</td>
                <td>${esc(String(d.priority ?? '--'))}</td>
              </tr>`
            )
            .join('')
        : '<tr><td colspan="5" class="muted">Nenhum dispositivo de swap ativo</td></tr>';
    }

    const dockerDiskEl = $('#vps-docker-disk-body');
    if (dockerDiskEl) {
      dockerDiskEl.innerHTML = dockerDisk && dockerDisk.images_size
        ? `
          <div class="vps-kv-row"><span>Imagens (${esc(String(dockerDisk.images_count ?? '--'))})</span><strong>${esc(dockerDisk.images_size)} <small class="muted">(recup: ${esc(dockerDisk.images_reclaimable || '0B')})</small></strong></div>
          <div class="vps-kv-row"><span>Camadas de Containers</span><strong>${esc(dockerDisk.containers_size || '0B')}</strong></div>
          <div class="vps-kv-row"><span>Volumes</span><strong>${esc(dockerDisk.volumes_size || '0B')}</strong></div>
          <div class="vps-kv-row"><span>Build Cache</span><strong>${esc(dockerDisk.build_cache_size || '0B')}</strong></div>
        `
        : '<span class="muted">Sem dados do Docker disk neste ambiente.</span>';
    }

    const containers = Array.isArray(m.containers) ? m.containers : [];
    if ($('#vps-containers-count')) $('#vps-containers-count').textContent = String(containers.length);
    const cBody = $('#vps-containers-body');
    if (cBody) {
      cBody.innerHTML = containers.length
        ? containers
            .map(
              (c) => `<tr>
                <td><strong>${esc(c.name)}</strong></td>
                <td><span class="badge-mini ${String(c.status || '').includes('Up') ? 'ok' : 'warn'}">${esc(c.status || '--')}</span></td>
                <td>${Number(c.cpu_pct || 0).toFixed(2)}%</td>
                <td>${esc(c.mem_used || '--')} <small class="muted">/ ${esc(c.mem_limit || '--')}</small></td>
                <td>${Number(c.mem_pct || 0).toFixed(1)}%</td>
                <td><small>${esc(c.net_io || '--')}</small></td>
                <td><small>${esc(c.block_io || '--')}</small></td>
                <td>${esc(String(c.pids ?? '--'))}</td>
              </tr>`
            )
            .join('')
        : '<tr><td colspan="8" class="muted">Nenhum container encontrado</td></tr>';
    }

    const procs = Array.isArray(m.processes) ? m.processes : [];
    if ($('#vps-processes-count')) $('#vps-processes-count').textContent = String(procs.length);
    const pBody = $('#vps-processes-body');
    if (pBody) {
      pBody.innerHTML = procs.length
        ? procs
            .map(
              (p) => `<tr>
                <td><code>${esc(String(p.pid))}</code></td>
                <td>${esc(p.user || '--')}</td>
                <td><code>${esc(p.stat || '--')}</code></td>
                <td>${Number(p.cpu_pct || 0).toFixed(1)}%</td>
                <td>${Number(p.rss_mb || 0).toFixed(1)} MB</td>
                <td>${Number(p.mem_pct || 0).toFixed(1)}%</td>
                <td class="vps-cmd-cell" title="${esc(p.command || '')}"><code>${esc(p.command || '--')}</code></td>
              </tr>`
            )
            .join('')
        : '<tr><td colspan="7" class="muted">Sem processos listados</td></tr>';
    }
  } catch (err) {
    const banner = $('#vps-status-banner');
    if (banner) {
      banner.className = 'ping-banner error';
      banner.textContent = `Erro ao carregar métricas da VPS: ${err?.message || 'falha desconhecida'}`;
    }
  }
}


async function copyTextWithFeedback(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
    const prev = btn ? btn.textContent : '';
    if (btn) btn.textContent = 'Copiado!';
    setTimeout(() => { if (btn) btn.textContent = prev; }, 1500);
  } catch {
    showToast({ title: 'Copiar', message: 'Não foi possível copiar automaticamente.', type: 'warn' });
  }
}

async function loadApiIntegrationsPanel() {
  try {
    const data = await api('/api/admin/integrations/keys');
    const webhooks = Array.isArray(data?.webhooks) ? data.webhooks : [];
    const keys = Array.isArray(data?.apiKeys) ? data.apiKeys : [];
    integUiState.webhooks = webhooks;
    integUiState.apiKeys = keys;

    const whCount = $('#outbound-webhooks-count');
    if (whCount) whCount.textContent = `${webhooks.length} cadastrado${webhooks.length === 1 ? '' : 's'}`;

    const whBody = $('#outbound-webhooks-list');
    if (whBody) {
      whBody.innerHTML = webhooks.length
        ? webhooks.map((w) => {
            const statusLabel = w.lastStatus ? `HTTP ${w.lastStatus}` : (w.lastError || 'aguardando');
            const badgeTone = !w.enabled ? 'warn' : (w.lastStatus >= 200 && w.lastStatus < 300 ? 'ok' : (w.lastError ? 'err' : 'ok'));
            const evList = (w.events || []).join(' · ') || '—';
            return `<tr>
              <td><strong>${esc(w.name)}</strong></td>
              <td><code class="integ-url-code" title="${esc(w.url)}">${esc(w.url)}</code></td>
              <td><span class="integ-meta-inline">${esc(evList)}</span></td>
              <td class="integ-mono">${w.lastTriggeredAt ? esc(new Date(w.lastTriggeredAt).toLocaleString('pt-BR')) : '<span class="ops-muted">Nunca</span>'}</td>
              <td><span class="status-text ${badgeTone}">${esc(w.enabled ? statusLabel : 'pausado')}</span></td>
              <td class="is-right">
                <div class="integ-row-actions">
                  <button type="button" class="btn-handoff integ-row-btn" data-wh-test="${esc(w.id)}">Testar</button>
                  <button type="button" class="btn-handoff integ-row-btn" data-wh-toggle="${esc(w.id)}" data-enabled="${w.enabled ? '1' : '0'}">${w.enabled ? 'Pausar' : 'Ativar'}</button>
                  <button type="button" class="btn-handoff integ-row-btn is-danger" data-wh-del="${esc(w.id)}">Excluir</button>
                </div>
              </td>
            </tr>`;
          }).join('')
        : '<tr><td colspan="6" class="table-empty">Nenhum webhook de saída cadastrado.</td></tr>';
    }

    const keysCount = $('#api-keys-count');
    const activeKeyCount = keys.filter((k) => !k.revokedAt).length;
    if (keysCount) keysCount.textContent = `${activeKeyCount} ativa${activeKeyCount === 1 ? '' : 's'} · ${keys.length} total`;

    const keysBody = $('#api-keys-list');
    if (keysBody) {
      keysBody.innerHTML = keys.length
        ? keys.map((k) => {
            const revoked = Boolean(k.revokedAt);
            const scopeList = (k.scopes || []).join(' · ') || '—';
            return `<tr>
              <td><strong>${esc(k.name)}</strong></td>
              <td><code class="integ-url-code">${esc(k.prefix)}</code></td>
              <td><span class="integ-meta-inline">${esc(scopeList)}</span></td>
              <td class="integ-mono">${k.lastUsedAt ? esc(new Date(k.lastUsedAt).toLocaleString('pt-BR')) : '<span class="ops-muted">Nunca</span>'}</td>
              <td><span class="status-text ${revoked ? 'err' : 'ok'}">${revoked ? 'revogada' : 'ativa'}</span></td>
              <td class="is-right">
                <div class="integ-row-actions">
                  ${revoked ? '<span class="ops-muted">—</span>' : `<button type="button" class="btn-handoff integ-row-btn is-danger" data-key-revoke="${esc(k.id)}">Revogar</button>`}
                </div>
              </td>
            </tr>`;
          }).join('')
        : '<tr><td colspan="6" class="table-empty">Nenhuma chave gerada pelo painel.</td></tr>';
    }
    updateIntegrationsKpis();
  } catch (err) {
    const detail = err?.message || String(err);
    console.warn('[api-integrations]', detail);
    const whBody = $('#outbound-webhooks-list');
    if (whBody) whBody.innerHTML = `<tr><td colspan="6" class="table-empty">Não foi possível carregar os webhooks de saída. ${esc(detail)}</td></tr>`;
    const keysBody = $('#api-keys-list');
    if (keysBody) keysBody.innerHTML = `<tr><td colspan="6" class="table-empty">Não foi possível carregar as chaves de API. ${esc(detail)}</td></tr>`;
    opsFeedback('integrations-feedback', `Falha ao carregar chaves e webhooks: ${detail}`, 'error');
  }
}

(() => {
  const whForm = $('#outbound-webhook-form');
  const keyForm = $('#api-key-form');

  // Tabs & KPI quick jumps
  document.querySelectorAll('#integ-tabs [data-integ-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchIntegrationsTab(btn.dataset.integTab));
  });
  document.querySelectorAll('#integrations-view [data-integ-jump]').forEach((btn) => {
    btn.addEventListener('click', () => switchIntegrationsTab(btn.dataset.integJump));
  });

  // Service status filter
  document.querySelectorAll('#integ-status-filter [data-st-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      integUiState.statusFilter = btn.dataset.stFilter || 'all';
      document.querySelectorAll('#integ-status-filter [data-st-filter]').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      renderIntegrationsStatusTable();
    });
  });

  // Webhook event ledger filters
  document.querySelectorAll('#webhook-events-filter [data-ev-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      integUiState.eventFilter = btn.dataset.evFilter || 'all';
      document.querySelectorAll('#webhook-events-filter [data-ev-filter]').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      renderWebhookEventsTable();
    });
  });
  $('#webhook-events-search')?.addEventListener('input', (e) => {
    integUiState.eventSearch = e.target.value || '';
    renderWebhookEventsTable();
  });

  hydrateIntegrationGuideUrls();

  $('#btn-toggle-webhook-form')?.addEventListener('click', () => {
    whForm?.classList.toggle('hidden');
    if (whForm && !whForm.classList.contains('hidden')) $('#wh-name')?.focus();
  });
  $('#btn-cancel-webhook-form')?.addEventListener('click', () => whForm?.classList.add('hidden'));
  $('#btn-toggle-apikey-form')?.addEventListener('click', () => {
    keyForm?.classList.toggle('hidden');
    if (keyForm && !keyForm.classList.contains('hidden')) $('#apikey-name')?.focus();
  });
  $('#btn-cancel-apikey-form')?.addEventListener('click', () => keyForm?.classList.add('hidden'));

  whForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('#wh-name')?.value.trim() || '';
    const url = $('#wh-url')?.value.trim() || '';
    const events = [...whForm.querySelectorAll('input[name="wh-event"]:checked')].map((el) => el.value);
    if (!events.length) {
      showToast({ title: 'Selecione ao menos um evento', message: 'Escolha quais eventos devem disparar este webhook.', type: 'error' });
      return;
    }
    try {
      const res = await api('/api/admin/integrations/webhooks', {
        method: 'POST',
        body: JSON.stringify({ name, url, events })
      });
      whForm.reset();
      whForm.classList.add('hidden');
      const banner = $('#wh-secret-banner');
      if (banner && res?.secret) {
        banner.className = 'ping-banner';
        banner.innerHTML = `Webhook criado! Segredo HMAC (<code>x-lia-signature</code>): <code id="wh-once-secret">${esc(res.secret)}</code> <button type="button" class="btn-handoff integ-row-btn" id="btn-copy-wh-secret">Copiar</button>`;
        $('#btn-copy-wh-secret')?.addEventListener('click', (ev) => copyTextWithFeedback(res.secret, ev.currentTarget));
      }
      showToast({ title: 'Webhook criado', message: `Destino ${name} cadastrado com assinatura HMAC.`, type: 'success' });
      await loadApiIntegrationsPanel();
    } catch (err) {
      opsFeedback('integrations-feedback', err?.message || 'Erro ao criar webhook.', 'error');
    }
  });

  keyForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('#apikey-name')?.value.trim() || '';
    const scopes = [...keyForm.querySelectorAll('input[name="apikey-scope"]:checked')].map((el) => el.value);
    if (!scopes.length) {
      showToast({ title: 'Selecione ao menos uma permissão', message: 'Defina os escopos de acesso da chave.', type: 'error' });
      return;
    }
    try {
      const res = await api('/api/admin/integrations/keys', {
        method: 'POST',
        body: JSON.stringify({ name, scopes })
      });
      keyForm.reset();
      keyForm.classList.add('hidden');
      const banner = $('#apikey-created-banner');
      if (banner && res?.plainKey) {
        banner.className = 'ping-banner';
        banner.innerHTML = `Chave gerada (copie agora, não será exibida novamente): <code>${esc(res.plainKey)}</code> <button type="button" class="btn-handoff integ-row-btn" id="btn-copy-new-apikey">Copiar</button>`;
        $('#btn-copy-new-apikey')?.addEventListener('click', (ev) => copyTextWithFeedback(res.plainKey, ev.currentTarget));
      }
      showToast({ title: 'Chave de API gerada', message: `Chave "${name}" pronta para uso.`, type: 'success' });
      await loadApiIntegrationsPanel();
    } catch (err) {
      opsFeedback('integrations-feedback', err?.message || 'Erro ao gerar chave.', 'error');
    }
  });

  $('#outbound-webhooks-list')?.addEventListener('click', async (e) => {
    const testBtn = e.target.closest('[data-wh-test]');
    if (testBtn) {
      const id = testBtn.getAttribute('data-wh-test');
      testBtn.disabled = true;
      try {
        const res = await api(`/api/admin/integrations/webhooks/${encodeURIComponent(id)}/test`, { method: 'POST' });
        showToast({ title: 'Teste de Webhook', message: res?.ok ? `Entregue (HTTP ${res.status})` : `Falhou (${res?.error || res?.status})`, type: res?.ok ? 'success' : 'error' });
        await loadApiIntegrationsPanel();
      } catch (err) {
        showToast({ title: 'Teste de Webhook', message: err?.message || 'Falha ao testar', type: 'error' });
      } finally {
        testBtn.disabled = false;
      }
      return;
    }
    const toggleBtn = e.target.closest('[data-wh-toggle]');
    if (toggleBtn) {
      const id = toggleBtn.getAttribute('data-wh-toggle');
      const currentlyEnabled = toggleBtn.getAttribute('data-enabled') === '1';
      await api(`/api/admin/integrations/webhooks/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !currentlyEnabled })
      });
      showToast({ title: currentlyEnabled ? 'Webhook pausado' : 'Webhook ativado', message: 'Status atualizado.', type: 'info' });
      await loadApiIntegrationsPanel();
      return;
    }
    const delBtn = e.target.closest('[data-wh-del]');
    if (delBtn) {
      if (!armInlineConfirm(delBtn, 'Confirmar?')) return;
      const id = delBtn.getAttribute('data-wh-del');
      await api(`/api/admin/integrations/webhooks/${encodeURIComponent(id)}`, { method: 'DELETE' });
      showToast({ title: 'Webhook excluído', message: 'Integração de saída removida.', type: 'info' });
      await loadApiIntegrationsPanel();
    }
  });

  $('#api-keys-list')?.addEventListener('click', async (e) => {
    const revokeBtn = e.target.closest('[data-key-revoke]');
    if (!revokeBtn) return;
    if (!armInlineConfirm(revokeBtn, 'Confirmar?')) return;
    const id = revokeBtn.getAttribute('data-key-revoke');
    await api(`/api/admin/integrations/keys/${encodeURIComponent(id)}`, { method: 'DELETE' });
    showToast({ title: 'Chave revogada', message: 'Acesso bloqueado imediatamente.', type: 'info' });
    await loadApiIntegrationsPanel();
  });

  document.addEventListener('click', (e) => {
    const copyBtn = e.target.closest('.copy-snippet-btn');
    if (!copyBtn) return;
    const targetId = copyBtn.getAttribute('data-copy-target');
    const el = targetId ? document.getElementById(targetId) : null;
    if (el) copyTextWithFeedback(el.textContent.trim(), copyBtn);
  });

  // ====================================================================
  // VIEW 6.5: LIA RUNTIME, AUTONOMIA, OBJETIVOS & CONFIGURAÇÃO DE APIS
  // ====================================================================
  const runtimeEscape = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function setRuntimeFeedback(id, msg, isError = false) {
    const el = $(id);
    if (!el) return;
    el.textContent = msg;
    el.className = `admin-feedback ${isError ? 'err' : 'ok'}`;
    el.classList.remove('hidden');
  }


  const runtimeUiState = {
    activeTab: null,
    overview: null,
    uncertainCount: 0,
    paraCounts: { total: 0 },
    editingMemoryId: null,
    confirmDeleteMemoryId: null,
    searchQuery: '',
    searchTimer: null
  };

  const RT_LABELS = {
    level: {
      passive: 'Passivo',
      assisted: 'Assistido',
      supervised_autonomous: 'Autônomo Supervisionado'
    },
    levelDesc: {
      passive: 'No modo Passivo, a Lia apenas observa, aprende e registra recomendações sem executar ações autônomas.',
      assisted: 'No modo Assistido, a Lia executa ações pré-autorizadas dentro dos tetos configurados e escala exceções para humanos.',
      supervised_autonomous: 'No modo Autônomo Supervisionado, a Lia age de forma proativa nas ações liberadas respeitando limites rígidos e auditoria completa.'
    },
    runtimeStatus: {
      ready: 'Operacional',
      ok: 'Operacional',
      active: 'Operacional',
      degraded: 'Degradado',
      unavailable: 'Indisponível'
    },
    runtimeState: {
      idle: 'Em espera',
      running: 'Ativo',
      awake: 'Ativo',
      sleeping: 'Em espera',
      paused: 'Pausado'
    },
    presence: {
      available: 'Disponível',
      busy: 'Ocupada',
      away: 'Ausente',
      sleeping: 'Em repouso'
    },
    goalStatus: {
      active: 'Ativo',
      paused: 'Pausado',
      draft: 'Rascunho',
      completed: 'Concluído',
      cancelled: 'Cancelado'
    },
    priority: {
      critical: 'Crítica',
      high: 'Alta',
      medium: 'Média',
      low: 'Baixa'
    },
    commitStatus: {
      pending: 'Pendente',
      in_progress: 'Em andamento',
      fulfilled: 'Concluído',
      cancelled: 'Cancelado',
      missed: 'Expirado'
    },
    proposalStatus: {
      pending_human_review: 'Aguardando revisão',
      approved: 'Aprovada',
      rejected: 'Rejeitada',
      implemented: 'Implementada'
    },
    decisionStatus: {
      allow: 'Permitida',
      allowed: 'Permitida',
      approved: 'Permitida',
      block: 'Bloqueada',
      blocked: 'Bloqueada',
      deny: 'Bloqueada',
      escalate: 'Escalada',
      require_human: 'Aprovação humana'
    }
  };

  function rtLabel(map, value, fallback = '—') {
    const key = String(value || '').trim().toLowerCase();
    return RT_LABELS[map]?.[key] || (value ? String(value) : fallback);
  }

  function switchRuntimeTab(tabName) {
    const isAdmin = (ROLE_LEVEL[state.role] ?? 0) >= ROLE_LEVEL.admin;
    let target = tabName || runtimeUiState.activeTab || (isAdmin ? 'policy' : 'routines');
    if (!isAdmin && (target === 'policy' || target === 'memory')) {
      target = 'routines';
    }
    runtimeUiState.activeTab = target;
    document.querySelectorAll('#runtime-view [data-rt-tab]').forEach(btn => {
      const active = btn.dataset.rtTab === target;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    document.querySelectorAll('#runtime-view [data-rt-pane]').forEach(pane => {
      pane.classList.toggle('hidden', pane.dataset.rtPane !== target);
    });
  }
  window.switchRuntimeTab = switchRuntimeTab;

  function syncRuntimePolicyContext() {
    const level = $('#rt-policy-level')?.value || 'assisted';
    const isPassive = level === 'passive';
    const expEnabled = Boolean($('#rt-toggle-experiments')?.checked);

    const explainer = $('#rt-level-explainer');
    if (explainer) explainer.textContent = RT_LABELS.levelDesc[level] || RT_LABELS.levelDesc.assisted;

    const actionsSec = $('#rt-actions-section');
    const actionsHint = $('#rt-actions-hint');
    if (actionsSec) actionsSec.classList.toggle('is-dimmed', isPassive);
    if (actionsHint) {
      actionsHint.textContent = isPassive
        ? 'No modo Passivo, nenhuma ação Categoria B é executada automaticamente.'
        : 'Selecione quais ações operacionais podem rodar sem aprovação manual prévia.';
    }

    const limitsSec = $('#rt-limits-section');
    if (limitsSec) limitsSec.classList.toggle('is-dimmed', isPassive);

    const expField = $('#rt-experiments-limit-field');
    const expInput = $('#rt-limit-experiments');
    if (expField) expField.classList.toggle('is-dimmed', !expEnabled);
    if (expInput) expInput.disabled = !expEnabled;
  }

  function renderRuntimeSummaryCards() {
    const cardsEl = $('#runtime-status-cards');
    const data = runtimeUiState.overview;
    if (!cardsEl || !data) return;

    const rd = data.readiness || {};
    const m = data.metrics || {};
    const rtStatusRaw = String(rd.runtime?.status || 'unavailable').toLowerCase();
    const rtStateRaw = String(rd.runtime?.state || 'idle').toLowerCase();
    const rtMode = rd.runtime?.mode ? (rd.runtime.mode === 'supabase' ? 'Supabase' : 'Local') : '—';
    const rtOk = rtStatusRaw === 'ready' || rtStatusRaw === 'ok' || rtStatusRaw === 'active';

    const levelRaw = String(data.policy?.autonomy_level || 'assisted').toLowerCase();
    const presenceRaw = String(data.presence?.state || 'available').toLowerCase();

    const decisionsCount = Number(m.autonomous_decisions || 0);
    const actionsCount = Number(m.autonomous_actions || 0);
    const blockedCount = Number(m.blocked_actions || 0);
    const escalatedCount = Number(m.human_escalations || 0);

    const pendingProposals = (data.proposals || []).filter(p => p.status === 'pending_human_review').length;
    const pendingReviewTotal = pendingProposals + Number(runtimeUiState.uncertainCount || 0);
    const paraTotal = Number(runtimeUiState.paraCounts?.total || 0);
    const learnedCount = (data.knowledge || []).length;

    const auditCountEl = $('#rt-audit-tab-count');
    if (auditCountEl) {
      auditCountEl.textContent = String(pendingReviewTotal);
      auditCountEl.classList.toggle('hidden', pendingReviewTotal === 0);
    }

    const reviewCardAttrs = pendingReviewTotal > 0 ? ' data-rt-jump="audit" role="button" tabindex="0"' : '';
    cardsEl.innerHTML = [
      `<article class="rt-kpi">
        <span class="rt-kpi-label">Estado do Runtime</span>
        <strong class="rt-kpi-value ${rtOk ? 'is-ok' : 'is-warn'}">${runtimeEscape(rtLabel('runtimeStatus', rtStatusRaw))} · ${runtimeEscape(rtLabel('runtimeState', rtStateRaw))}</strong>
        <span class="rt-kpi-meta">Persistência: ${runtimeEscape(rtMode)}</span>
      </article>`,
      `<article class="rt-kpi">
        <span class="rt-kpi-label">Nível de Autonomia</span>
        <strong class="rt-kpi-value">${runtimeEscape(rtLabel('level', levelRaw))}</strong>
        <span class="rt-kpi-meta">Presença: ${runtimeEscape(rtLabel('presence', presenceRaw))}</span>
      </article>`,
      `<article class="rt-kpi">
        <span class="rt-kpi-label">Decisões &amp; Ações</span>
        <strong class="rt-kpi-value">${decisionsCount} decisões · ${actionsCount} ações</strong>
        <span class="rt-kpi-meta">Bloqueadas: ${blockedCount} · Escalações: ${escalatedCount}</span>
      </article>`,
      `<article class="rt-kpi ${pendingReviewTotal > 0 ? 'is-actionable' : ''}"${reviewCardAttrs}>
        <span class="rt-kpi-label">Memória &amp; Revisões</span>
        <strong class="rt-kpi-value ${pendingReviewTotal > 0 ? 'is-warn' : ''}">${pendingReviewTotal > 0 ? `${pendingReviewTotal} pendência(s)` : `${paraTotal} memórias`}</strong>
        <span class="rt-kpi-meta">${pendingReviewTotal > 0 ? `${pendingProposals} proposta(s) · ${runtimeUiState.uncertainCount} tarefa(s) incerta(s)` : `${learnedCount} aprendizado(s) · Fila em dia`}</span>
      </article>`
    ].join('');
  }

  async function renderUncertainTasks() {
    const listEl = $('#runtime-uncertain-tasks-list');
    if (!listEl) return;
    if ((ROLE_LEVEL[state.role] ?? 0) < ROLE_LEVEL.admin) {
      runtimeUiState.uncertainCount = 0;
      listEl.innerHTML = '<p class="rt-empty">Área restrita a administradores.</p>';
      renderRuntimeSummaryCards();
      return;
    }
    try {
      const data = await api('/api/dashboard/runtime/uncertain-tasks');
      const items = data.items || [];
      runtimeUiState.uncertainCount = items.filter(t => !(t.reconciledAt && t.reconciliationOutcome !== 'still_uncertain')).length;
      renderRuntimeSummaryCards();
      if (!items.length) {
        listEl.innerHTML = '<p class="rt-empty">Nenhuma tarefa ou entrega aguarda reconciliação no momento.</p>';
        return;
      }
      listEl.innerHTML = items.map(task => {
        const id = runtimeEscape(task.id);
        const executionUncertain = task.status === 'uncertain';
        const options = executionUncertain
          ? [
              ['confirmed_succeeded', 'Execução confirmada como concluída'],
              ['confirmed_failed', 'Execução confirmada como não concluída'],
              ['still_uncertain', 'Continuar incerta']
            ]
          : [
              ['notification_confirmed_sent', 'Entrega da notificação confirmada'],
              ['notification_confirmed_not_sent', 'Entrega confirmada como não realizada'],
              ['still_uncertain', 'Continuar incerta']
            ];
        const resolved = Boolean(task.reconciledAt && task.reconciliationOutcome !== 'still_uncertain');
        const optionsHtml = options.map(item => '<option value="' + runtimeEscape(item[0]) + '">' + runtimeEscape(item[1]) + '</option>').join('');
        const prior = task.reconciledAt
          ? '<div class="rt-item-meta">Conferência anterior: ' + runtimeEscape(task.reconciliationOutcome || '-') + ' · ' + runtimeEscape(task.reconciledBy || 'admin') + ' · ' + runtimeEscape(new Date(task.reconciledAt).toLocaleString('pt-BR')) + (task.reconciliationNote ? '<br>' + runtimeEscape(task.reconciliationNote) : '') + '</div>'
          : '';
        const controls = resolved
          ? '<p class="rt-empty">Esta tarefa já foi reconciliada. Nenhuma repetição automática será executada.</p>'
          : '<div class="rt-reconcile-form" data-role="admin">'
            + '<label class="rt-field"><span>Resultado verificado</span><select id="rt-uncertain-decision-' + id + '" data-uncertain-decision>' + optionsHtml + '</select></label>'
            + '<label class="rt-field"><span>Evidência da conferência (obrigatória, 10–500 caracteres)</span><textarea id="rt-uncertain-evidence-' + id + '" rows="2" minlength="10" maxlength="500" placeholder="Ex.: Conferi o Drive e confirmei que o arquivo existe; registro verificado..." required></textarea></label>'
            + '<div class="rt-form-actions"><button type="button" class="btn-primary btn-sm" data-task-reconcile="' + id + '">Registrar conferência — sem replay</button></div>'
            + '</div>';
        return '<article class="rt-item-card">'
          + '<div class="rt-item-head"><strong>Job ' + id.slice(0, 8).toUpperCase() + '</strong><span class="rt-item-status is-warn">' + runtimeEscape(task.status) + ' · notificação: ' + runtimeEscape(task.notificationStatus) + '</span></div>'
          + '<div class="rt-item-meta">Destino: ' + runtimeEscape(task.target || 'não informado') + ' · Tentativas: ' + Number(task.attemptCount || 0) + ' · Atualizado: ' + (task.updatedAt ? runtimeEscape(new Date(task.updatedAt).toLocaleString('pt-BR')) : '—') + '</div>'
          + '<div class="rt-item-detail"><strong>Solicitação:</strong> ' + runtimeEscape(task.requestSummary || '—') + '</div>'
          + '<div class="rt-item-detail"><strong>Ferramentas:</strong> ' + runtimeEscape((task.steps || []).join(', ') || '—') + '</div>'
          + '<div class="rt-item-detail rt-prewrap"><strong>Último resultado:</strong> ' + runtimeEscape(task.resultText || task.errorCode || 'Sem detalhe registrado') + '</div>'
          + (task.errorCode ? '<div class="rt-item-meta">Código: <code>' + runtimeEscape(task.errorCode) + '</code></div>' : '')
          + prior + controls + '</article>';
      }).join('');
    } catch (error) {
      runtimeUiState.uncertainCount = 0;
      renderRuntimeSummaryCards();
      listEl.innerHTML = '<p class="rt-empty">Não foi possível carregar a fila de reconciliação: ' + runtimeEscape(error.message) + '</p>';
    }
  }

  window.renderRuntimeView = renderRuntimeView; // exposto para showView(), fora deste escopo
  async function renderRuntimeView() {
    switchRuntimeTab(runtimeUiState.activeTab);
    try {
      const data = await api('/api/dashboard/runtime/overview');
      runtimeUiState.overview = data;
      renderRuntimeSummaryCards();

      if (data.policy) {
        const p = data.policy;
        if ($('#rt-policy-level')) $('#rt-policy-level').value = p.autonomy_level || 'assisted';
        if ($('#rt-limit-actions')) $('#rt-limit-actions').value = p.daily_limits?.maxActionsPerHour ?? 30;
        if ($('#rt-limit-outbound')) $('#rt-limit-outbound').value = p.daily_limits?.maxOutboundPerDay ?? 50;
        if ($('#rt-limit-experiments')) $('#rt-limit-experiments').value = p.daily_limits?.maxExperimentsPerDay ?? 3;
        if ($('#rt-comm-cooldown')) $('#rt-comm-cooldown').value = Math.round((p.communication_policy?.cooldownMs ?? 1800000) / 60000);
        if ($('#rt-comm-max-day')) $('#rt-comm-max-day').value = p.communication_policy?.maxProactivePerDay ?? 12;
        if ($('#rt-toggle-learning')) $('#rt-toggle-learning').checked = p.learning_policy?.enabled !== false;
        if ($('#rt-toggle-experiments')) $('#rt-toggle-experiments').checked = p.experiment_policy?.enabled !== false;
        if ($('#rt-toggle-outbound-human')) $('#rt-toggle-outbound-human').checked = p.approval_policy?.requireHumanForOutbound !== false;
        const allowed = new Set(p.allowed_actions || []);
        document.querySelectorAll('.rt-action-cb').forEach(cb => { cb.checked = allowed.has(cb.value); });
        syncRuntimePolicyContext();
      }

      const goalsEl = $('#runtime-goals-list');
      if (goalsEl) {
        const goals = data.goals || [];
        goalsEl.innerHTML = goals.length ? goals.map(g => {
          const pct = Math.max(0, Math.min(100, Math.round(Number(g.progress || 0))));
          const statusClass = g.status === 'active' || g.status === 'completed' ? 'is-ok' : (g.status === 'paused' ? 'is-warn' : '');
          return `
            <article class="rt-item-card">
              <div class="rt-item-head">
                <strong>${runtimeEscape(g.title)}</strong>
                <span class="rt-item-status ${statusClass}">${runtimeEscape(rtLabel('goalStatus', g.status))} · ${runtimeEscape(rtLabel('priority', g.priority))} · <span class="tabular-nums">${pct}%</span></span>
              </div>
              ${g.indicator ? `<div class="rt-item-meta">Indicador: <code>${runtimeEscape(g.indicator)}</code></div>` : ''}
              <div class="rt-progress-track" aria-hidden="true"><span class="rt-progress-fill" style="width:${pct}%"></span></div>
              <div class="rt-item-actions" data-role="admin">
                ${g.status === 'active' ? `<button type="button" class="btn-secondary btn-sm" data-goal-act="pause" data-goal-id="${runtimeEscape(g.id)}">Pausar</button>` : ''}
                ${g.status === 'paused' || g.status === 'draft' ? `<button type="button" class="btn-secondary btn-sm" data-goal-act="resume" data-goal-id="${runtimeEscape(g.id)}">Ativar</button>` : ''}
                ${g.status !== 'completed' ? `<button type="button" class="btn-secondary btn-sm" data-goal-act="complete" data-goal-id="${runtimeEscape(g.id)}">Concluir</button>` : ''}
                ${g.status !== 'cancelled' ? `<button type="button" class="btn-secondary btn-sm" data-goal-act="cancel" data-goal-id="${runtimeEscape(g.id)}">Cancelar</button>` : ''}
              </div>
            </article>
          `;
        }).join('') : '<p class="rt-empty">Nenhum objetivo cadastrado. Clique em "+ Novo Objetivo" para definir metas contínuas.</p>';
      }

      const commEl = $('#runtime-commitments-list');
      if (commEl) {
        const items = data.commitments || [];
        const nowTs = Date.now();
        commEl.innerHTML = items.length ? items.map(c => {
          const dueDate = c.due_at ? new Date(c.due_at) : null;
          const isOverdue = Boolean(dueDate && dueDate.getTime() < nowTs && (c.status === 'pending' || c.status === 'in_progress'));
          const statusClass = isOverdue || c.status === 'missed' ? 'is-warn' : (c.status === 'fulfilled' ? 'is-ok' : '');
          const statusText = isOverdue ? 'Atrasado' : rtLabel('commitStatus', c.status);
          return `
            <article class="rt-item-card">
              <div class="rt-item-head">
                <strong>${runtimeEscape(c.title)}</strong>
                <span class="rt-item-status ${statusClass}">${runtimeEscape(statusText)}</span>
              </div>
              <div class="rt-item-meta">Contato: ${runtimeEscape(c.subject || '—')} · Prazo: ${dueDate ? runtimeEscape(dueDate.toLocaleString('pt-BR')) : '—'}</div>
              ${(c.status === 'pending' || c.status === 'in_progress') ? `
                <div class="rt-item-actions" data-role="admin">
                  <button type="button" class="btn-secondary btn-sm" data-commit-act="fulfill" data-commit-id="${runtimeEscape(c.id)}">Concluir</button>
                  <button type="button" class="btn-secondary btn-sm" data-commit-act="cancel" data-commit-id="${runtimeEscape(c.id)}">Cancelar</button>
                </div>
              ` : ''}
            </article>
          `;
        }).join('') : '<p class="rt-empty">Nenhum compromisso registrado. Use "+ Novo Compromisso" para promessas com prazo.</p>';
      }

      const propEl = $('#runtime-proposals-list');
      if (propEl) {
        const props = data.proposals || [];
        propEl.innerHTML = props.length ? props.map(pr => {
          const isPending = pr.status === 'pending_human_review';
          const statusClass = isPending ? 'is-warn' : (pr.status === 'approved' || pr.status === 'implemented' ? 'is-ok' : '');
          return `
            <article class="rt-item-card">
              <div class="rt-item-head">
                <strong>${runtimeEscape(pr.proposal_type)}</strong>
                <span class="rt-item-status ${statusClass}">${runtimeEscape(rtLabel('proposalStatus', pr.status))}</span>
              </div>
              <div class="rt-item-detail">${runtimeEscape(pr.summary)}</div>
              ${isPending ? `
                <div class="rt-item-actions" data-role="admin">
                  <button type="button" class="btn-primary btn-sm" data-prop-status="approved" data-prop-id="${runtimeEscape(pr.id)}">Aprovar</button>
                  <button type="button" class="btn-secondary btn-sm" data-prop-status="rejected" data-prop-id="${runtimeEscape(pr.id)}">Rejeitar</button>
                </div>
              ` : ''}
            </article>
          `;
        }).join('') : '<p class="rt-empty">Nenhuma proposta de melhoria pendente.</p>';
      }

      const knowEl = $('#runtime-knowledge-list');
      if (knowEl) {
        const list = (data.knowledge || []).slice(0, 10);
        knowEl.innerHTML = list.length ? `
          <div class="rt-subhead rt-knowledge-head">
            <strong>Aprendizados Recentes (${list.length})</strong>
            <span class="field-hint">Padrões identificados automaticamente com nível de confiança</span>
          </div>
          <div class="rt-list">
            ${list.map(k => `
              <article class="rt-item-card is-compact">
                <div class="rt-item-detail">${runtimeEscape(k.content)}</div>
                <div class="rt-item-meta">${runtimeEscape(k.scope || 'geral')} · ${runtimeEscape(k.status || 'ativo')} · Confiança: <span class="tabular-nums">${Math.round(Number(k.confidence || 0) * 100)}%</span> · Evidências: <span class="tabular-nums">${Number(k.evidence_count || 0)}</span></div>
              </article>
            `).join('')}
          </div>
        ` : '';
      }

      const decEl = $('#runtime-decisions-list');
      if (decEl) {
        const list = (data.decisions || []).slice(0, 15);
        decEl.innerHTML = list.length ? list.map(d => {
          const authRaw = String(d.authorization_decision || d.authorization?.decision || '').toLowerCase();
          const authClass = authRaw.includes('block') || authRaw.includes('deny') ? 'is-warn' : (authRaw.includes('allow') || authRaw.includes('approv') ? 'is-ok' : '');
          return `
            <article class="rt-item-card is-compact">
              <div class="rt-item-head">
                <strong>${runtimeEscape(d.proposed_action || d.decision_action || 'Ação registrada')}</strong>
                <span class="rt-item-status ${authClass}">${runtimeEscape(rtLabel('decisionStatus', authRaw))}</span>
              </div>
              ${d.why ? `<div class="rt-item-meta">${runtimeEscape(d.why)}</div>` : ''}
            </article>
          `;
        }).join('') : '<p class="rt-empty">Nenhuma decisão autônoma registrada ainda.</p>';
      }

      const tasks = [renderUncertainTasks()];
      if ((ROLE_LEVEL[state.role] ?? 0) >= ROLE_LEVEL.admin) {
        tasks.push(loadParaMemoriesPanel());
      }
      await Promise.allSettled(tasks);
      renderRuntimeSummaryCards();
    } catch (err) {
      setRuntimeFeedback('#runtime-feedback', `Erro ao carregar Runtime: ${err.message}`, true);
    }
  }

  let activeParaCategory = '';
  const PARA_LABELS = { project: 'Projeto', area: 'Área', resource: 'Recurso', archive: 'Arquivo' };

  async function loadParaMemoriesPanel(category = activeParaCategory) {
    const listEl = $('#para-memories-list');
    if (!listEl) return;
    activeParaCategory = category || '';
    try {
      const params = new URLSearchParams();
      if (activeParaCategory) params.set('category', activeParaCategory);
      if (runtimeUiState.searchQuery.trim()) params.set('search', runtimeUiState.searchQuery.trim());
      const qs = params.toString() ? `?${params.toString()}` : '';
      const data = await api(`/api/dashboard/memories${qs}`);
      const counts = data.counts || {};
      runtimeUiState.paraCounts = counts;
      renderRuntimeSummaryCards();

      document.querySelectorAll('.para-filter-btn').forEach(btn => {
        const cat = btn.dataset.paraCat || '';
        const count = cat ? (counts[cat] || 0) : (counts.total || 0);
        const base = cat ? (PARA_LABELS[cat] || cat) : 'Todos';
        btn.textContent = `${base} (${count})`;
        btn.classList.toggle('active', cat === activeParaCategory);
      });
      const items = data.items || [];
      if (!items.length) {
        listEl.innerHTML = runtimeUiState.searchQuery.trim()
          ? '<p class="rt-empty">Nenhuma memória encontrada para este filtro de busca.</p>'
          : '<p class="rt-empty">Nenhuma memória nesta categoria ainda.</p>';
        return;
      }
      listEl.innerHTML = items.map(m => {
        const isEditing = runtimeUiState.editingMemoryId === m.id;
        const isConfirmingDel = runtimeUiState.confirmDeleteMemoryId === m.id;
        const catLabel = PARA_LABELS[m.category] || m.category;

        if (isEditing) {
          return `
            <article class="rt-item-card is-editing" data-mem-card="${runtimeEscape(m.id)}">
              <div class="rt-para-edit-grid">
                <input type="text" class="rt-para-edit-input" data-mem-edit-input="${runtimeEscape(m.id)}" value="${runtimeEscape(m.content)}" aria-label="Conteúdo da memória">
                <select class="rt-para-edit-cat" data-mem-edit-cat="${runtimeEscape(m.id)}" aria-label="Categoria PARA">
                  <option value="area" ${m.category === 'area' ? 'selected' : ''}>Área</option>
                  <option value="project" ${m.category === 'project' ? 'selected' : ''}>Projeto</option>
                  <option value="resource" ${m.category === 'resource' ? 'selected' : ''}>Recurso</option>
                  <option value="archive" ${m.category === 'archive' ? 'selected' : ''}>Arquivo</option>
                </select>
              </div>
              <div class="rt-item-actions">
                <button type="button" class="btn-primary btn-sm" data-mem-save="${runtimeEscape(m.id)}">Salvar</button>
                <button type="button" class="btn-secondary btn-sm" data-mem-cancel="1">Cancelar</button>
              </div>
            </article>
          `;
        }

        return `
          <article class="rt-item-card rt-para-row">
            <div class="rt-para-body">
              <div class="rt-item-meta">
                <strong class="rt-para-cat">${runtimeEscape(catLabel)}</strong> · ${runtimeEscape(m.scopeKey || 'default:business')} · ${runtimeEscape(m.source || 'conversa')}
              </div>
              <div class="rt-item-detail">${runtimeEscape(m.content)}</div>
            </div>
            <div class="rt-item-actions">
              <button type="button" class="btn-secondary btn-sm para-edit-btn" data-mem-id="${runtimeEscape(m.id)}">Editar</button>
              ${isConfirmingDel
                ? `<button type="button" class="btn-primary btn-sm para-del-confirm-btn" data-mem-id="${runtimeEscape(m.id)}">Confirmar</button><button type="button" class="btn-secondary btn-sm" data-mem-cancel="1">Cancelar</button>`
                : `<button type="button" class="btn-secondary btn-sm para-del-btn" data-mem-id="${runtimeEscape(m.id)}">Apagar</button>`}
            </div>
          </article>
        `;
      }).join('');
    } catch (err) {
      listEl.innerHTML = `<p class="rt-empty">Erro ao carregar memórias: ${runtimeEscape(err.message)}</p>`;
    }
  }

  $('#para-memory-search')?.addEventListener('input', (ev) => {
    runtimeUiState.searchQuery = ev.target.value || '';
    clearTimeout(runtimeUiState.searchTimer);
    runtimeUiState.searchTimer = setTimeout(() => {
      void loadParaMemoriesPanel();
    }, 220);
  });

  document.addEventListener('click', async (ev) => {
    const filterBtn = ev.target.closest?.('.para-filter-btn');
    if (filterBtn) {
      runtimeUiState.editingMemoryId = null;
      runtimeUiState.confirmDeleteMemoryId = null;
      await loadParaMemoriesPanel(filterBtn.dataset.paraCat || '');
      return;
    }
    const cancelBtn = ev.target.closest?.('[data-mem-cancel]');
    if (cancelBtn) {
      runtimeUiState.editingMemoryId = null;
      runtimeUiState.confirmDeleteMemoryId = null;
      await loadParaMemoriesPanel();
      return;
    }
    const delBtn = ev.target.closest?.('.para-del-btn');
    if (delBtn) {
      runtimeUiState.editingMemoryId = null;
      runtimeUiState.confirmDeleteMemoryId = delBtn.dataset.memId || null;
      await loadParaMemoriesPanel();
      return;
    }
    const delConfirmBtn = ev.target.closest?.('.para-del-confirm-btn');
    if (delConfirmBtn) {
      const id = delConfirmBtn.dataset.memId;
      if (!id) return;
      runtimeUiState.confirmDeleteMemoryId = null;
      try {
        await api(`/api/dashboard/memories/${encodeURIComponent(id)}`, { method: 'DELETE' });
        setRuntimeFeedback('#runtime-feedback', 'Memória removida da base PARA.');
        await loadParaMemoriesPanel();
      } catch (err) {
        setRuntimeFeedback('#runtime-feedback', `Erro ao apagar memória: ${err.message}`, true);
      }
      return;
    }
    const editBtn = ev.target.closest?.('.para-edit-btn');
    if (editBtn) {
      runtimeUiState.confirmDeleteMemoryId = null;
      runtimeUiState.editingMemoryId = editBtn.dataset.memId || null;
      await loadParaMemoriesPanel();
      const input = document.querySelector(`[data-mem-edit-input="${CSS.escape(runtimeUiState.editingMemoryId || '')}"]`);
      input?.focus();
      return;
    }
    const saveBtn = ev.target.closest?.('[data-mem-save]');
    if (saveBtn) {
      const id = saveBtn.dataset.memSave;
      const input = document.querySelector(`[data-mem-edit-input="${CSS.escape(id)}"]`);
      const catSel = document.querySelector(`[data-mem-edit-cat="${CSS.escape(id)}"]`);
      const nextContent = String(input?.value || '').trim();
      if (!nextContent) return;
      try {
        await api(`/api/dashboard/memories/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ content: nextContent, category: catSel?.value || undefined })
        });
        runtimeUiState.editingMemoryId = null;
        setRuntimeFeedback('#runtime-feedback', 'Memória atualizada com sucesso!');
        await loadParaMemoriesPanel();
      } catch (err) {
        setRuntimeFeedback('#runtime-feedback', `Erro ao editar memória: ${err.message}`, true);
      }
    }
  });

  document.addEventListener('submit', async (ev) => {
    if (ev.target?.id !== 'para-memory-form') return;
    ev.preventDefault();
    const contentEl = $('#para-memory-content');
    const catEl = $('#para-memory-category');
    const content = contentEl?.value?.trim();
    if (!content) return;
    try {
      await api('/api/dashboard/memories', {
        method: 'POST',
        body: JSON.stringify({ content, category: catEl?.value || 'area', scopeKey: 'default:business' })
      });
      if (contentEl) contentEl.value = '';
      await loadParaMemoriesPanel();
      setRuntimeFeedback('#runtime-feedback', 'Memória salva no sistema PARA!');
    } catch (err) {
      setRuntimeFeedback('#runtime-feedback', `Erro ao salvar memória: ${err.message}`, true);
    }
  });

  function renderApiSettingsCards(items = []) {
    return items.map(item => `
      <div class="panel" style="padding:10px">
        <div style="display:flex;justify-content:space-between;gap:6px;align-items:center;margin-bottom:6px">
          <strong style="font-size:13px">${runtimeEscape(item.label)}</strong>
          <span class="badge-mini">${item.source === 'panel' ? 'Painel' : (item.source === 'env' ? 'VPS (.env)' : 'Vazio')}</span>
        </div>
        <input
          type="${item.secret ? 'password' : (item.isNumber ? 'number' : 'text')}"
          class="api-setting-input"
          data-api-key="${runtimeEscape(item.key)}"
          data-is-secret="${item.secret ? '1' : '0'}"
          placeholder="${item.secret ? (item.configured ? `Atual: ${runtimeEscape(item.masked)} (digite para trocar)` : 'Digite a chave...') : 'Digite o valor...'}"
          value="${item.secret ? '' : runtimeEscape(item.value)}"
          style="width:100%"
        >
        ${item.source === 'panel' ? `<button type="button" class="btn-secondary api-setting-clear" data-clear-key="${runtimeEscape(item.key)}" style="margin-top:6px;font-size:11px">Voltar para .env</button>` : ''}
      </div>
    `).join('');
  }

  const aiHubState = {
    activeTab: 'engine',
    aiItems: [],
    customProviders: [],
    circuitBreakers: {}
  };

  const NATIVE_AI_PROVIDER_GROUPS = [
    {
      id: 'gemini',
      name: 'Google Gemini',
      hint: 'Motor multimodal nativo, busca web (grounding) e voz.',
      primaryKeys: ['geminiKey'],
      advancedKeys: ['geminiFreeKey']
    },
    {
      id: 'groq',
      name: 'Groq Cloud',
      hint: 'Inferência ultrarrápida para modelos Llama e Qwen.',
      primaryKeys: ['groqKey'],
      advancedKeys: []
    },
    {
      id: 'openrouter',
      name: 'OpenRouter',
      hint: 'Gateway unificado com modelos gratuitos (:free) e premium.',
      primaryKeys: ['openrouterKey'],
      advancedKeys: ['openrouterBaseUrl']
    },
    {
      id: 'nvidia',
      name: 'NVIDIA NIM',
      hint: 'Endpoints corporativos de modelos abertos acelerados.',
      primaryKeys: ['nvidiaKey'],
      advancedKeys: ['nvidiaBaseUrl']
    },
    {
      id: 'openai',
      name: 'OpenAI (ChatGPT)',
      hint: 'Modelos GPT e API nativa de embeddings.',
      primaryKeys: ['openaiKey'],
      advancedKeys: []
    },
    {
      id: 'qwen',
      name: 'Qwen (Alibaba / DashScope)',
      hint: 'Família Qwen com suporte OpenAI-compatible.',
      primaryKeys: ['qwenKey'],
      advancedKeys: ['qwenBaseUrl']
    },
    {
      id: 'cloudflare',
      name: 'Cloudflare Workers AI',
      hint: 'Requer Account ID e API Token para execução na borda.',
      primaryKeys: ['cloudflareApiToken', 'cloudflareAccountId'],
      advancedKeys: []
    }
  ];

  function getActiveAiRoleMap() {
    const draftAi = state.adminConfig?.draft?.ai || state.adminConfig?.active?.ai || {};
    const primary = String($('#admin-ai-provider')?.value || draftAi.activeProvider || '').trim().toLowerCase();
    const fallbacks = Array.isArray(draftAi.fallbackModels) ? draftAi.fallbackModels : [];
    const fallbackProviders = new Set(
      fallbacks
        .map(v => String(v || '').trim())
        .map(v => {
          const m = v.match(/^([a-z][a-z0-9_-]{1,31}):/i);
          return m ? m[1].toLowerCase() : '';
        })
        .filter(Boolean)
    );
    return { primary, fallbackProviders };
  }

  function renderAiSettingFieldRow(item) {
    const isSecret = Boolean(item.secret);
    const placeholder = isSecret
      ? (item.configured ? `Atual: ${runtimeEscape(item.masked)} (digite para substituir)` : 'Cole a chave de API…')
      : (item.isUrl ? 'URL padrão do provedor (opcional)' : 'Digite o valor…');
    return `
      <div class="ai-prov-field">
        <div class="ai-prov-field-top">
          <label for="api-input-${runtimeEscape(item.key)}">${runtimeEscape(item.label)}</label>
          ${item.source === 'panel' ? `<button type="button" class="ai-prov-clear-link" data-clear-key="${runtimeEscape(item.key)}">Restaurar .env</button>` : ''}
        </div>
        <input
          id="api-input-${runtimeEscape(item.key)}"
          type="${isSecret ? 'password' : (item.isNumber ? 'number' : 'text')}"
          class="api-setting-input"
          data-api-key="${runtimeEscape(item.key)}"
          data-is-secret="${isSecret ? '1' : '0'}"
          autocomplete="off"
          placeholder="${placeholder}"
          value="${isSecret ? '' : runtimeEscape(item.value)}"
        >
      </div>
    `;
  }

  function renderGroupedAiProviders(aiItems = []) {
    const byKey = new Map(aiItems.map(item => [item.key, item]));
    const { primary, fallbackProviders } = getActiveAiRoleMap();
    const breakers = aiHubState.circuitBreakers || {};

    const cards = NATIVE_AI_PROVIDER_GROUPS.map(group => {
      const primaryFields = group.primaryKeys.map(k => byKey.get(k)).filter(Boolean);
      const advancedFields = group.advancedKeys.map(k => byKey.get(k)).filter(Boolean);
      if (!primaryFields.length && !advancedFields.length) return '';

      const isConfigured = group.id === 'cloudflare'
        ? primaryFields.every(f => f.configured)
        : primaryFields.some(f => f.configured);
      const hasPanelOverride = [...primaryFields, ...advancedFields].some(f => f.source === 'panel');
      const hasEnvSource = [...primaryFields, ...advancedFields].some(f => f.source === 'env');
      const sourceLabel = hasPanelOverride ? 'Painel' : (hasEnvSource ? 'VPS (.env)' : 'Sem chave');

      const roleLabel = group.id === primary
        ? 'Motor principal'
        : fallbackProviders.has(group.id)
          ? 'Reserva ativa'
          : '';

      const cb = breakers[group.id] || {};
      const cbStatus = String(cb.status || '').toLowerCase();
      const isTripped = cbStatus === 'open' || cbStatus === 'degraded' || Boolean(cb.lastError);
      const healthLabel = isTripped ? `Alerta (${cb.status || 'erro'})` : (isConfigured ? 'Pronto' : 'Não configurado');
      const healthClass = isTripped ? 'is-warn' : (isConfigured ? 'is-ok' : 'is-muted');

      return `
        <article class="ai-prov-card ${isConfigured ? 'is-configured' : ''} ${group.id === primary ? 'is-primary' : ''}">
          <div class="ai-prov-head">
            <div class="ai-prov-title">
              <strong>${runtimeEscape(group.name)}</strong>
              <span class="ai-prov-meta">
                ${roleLabel ? `<span class="ai-prov-role">${runtimeEscape(roleLabel)}</span> · ` : ''}
                <span class="ai-prov-status ${healthClass}">${runtimeEscape(healthLabel)}</span> · ${runtimeEscape(sourceLabel)}
              </span>
            </div>
          </div>
          <p class="ai-prov-hint">${runtimeEscape(group.hint)}</p>
          ${cb.lastError ? `<div class="ai-prov-error">${runtimeEscape(cb.lastError)}</div>` : ''}
          <div class="ai-prov-fields">
            ${primaryFields.map(renderAiSettingFieldRow).join('')}
          </div>
          ${advancedFields.length ? `
            <details class="ai-prov-advanced">
              <summary>${group.id === 'gemini' ? 'Chave gratuita auxiliar (docs e voz)' : 'Endpoint avançado (Base URL)'}</summary>
              <div class="ai-prov-advanced-body">
                ${advancedFields.map(renderAiSettingFieldRow).join('')}
              </div>
            </details>
          ` : ''}
        </article>
      `;
    }).filter(Boolean);

    return cards.join('') || '<p class="muted">Nenhum provedor de IA listado.</p>';
  }

  async function loadApiSettingsPanel() {
    if ((ROLE_LEVEL[state.role] ?? 0) < ROLE_LEVEL.admin) return;
    const aiGrid = $('#api-settings-grid');
    const googleGrid = $('#tools-google-api-grid');
    const intGrid = $('#integrations-api-grid');
    if (!aiGrid && !googleGrid && !intGrid) return;
    try {
      const data = await api('/api/dashboard/api-settings');
      const items = data.items || [];
      if (aiGrid) {
        const aiItems = items.filter(i => i.group === 'ai');
        aiHubState.aiItems = aiItems;
        aiGrid.innerHTML = renderGroupedAiProviders(aiItems);
        renderAiHubSummary();
      }
      if (googleGrid) {
        // Mostra apenas credenciais de autenticação (Client ID/Secret + Service Account);
        // os IDs de Agenda/Pasta/Planilha agora ficam nos seletores visuais (Passo 2) sem duplicação!
        const authOnlyKeys = new Set(['googleClientId', 'googleClientSecret', 'googleServiceAccountEmail', 'googleServiceAccountPrivateKey']);
        const googleItems = items.filter(i => i.group === 'google' && authOnlyKeys.has(i.key));
        googleGrid.innerHTML = googleItems.length ? renderApiSettingsCards(googleItems) : '<p class="muted">Nenhuma credencial Google listada.</p>';
      }
      if (intGrid) {
        const intItems = items.filter(i => i.group === 'whatsapp' || i.group === 'integrations');
        intGrid.innerHTML = intItems.length ? renderApiSettingsCards(intItems) : '<p class="muted">Nenhuma integração listada.</p>';
      }
    } catch (err) {
      const msg = `<p class="muted">Indisponível: ${runtimeEscape(err.message)}</p>`;
      if (aiGrid) aiGrid.innerHTML = msg;
      if (googleGrid) googleGrid.innerHTML = msg;
      if (intGrid) intGrid.innerHTML = msg;
    }
  }
  window.loadApiSettingsGroup = async () => {
    await loadApiSettingsPanel();
    await loadGoogleOAuthStatus();
    await loadGoogleWorkspaceResourcesPicker();
  };

  $('#runtime-refresh-btn')?.addEventListener('click', async () => {
    const btn = $('#runtime-refresh-btn');
    if (btn) {
      btn.classList.add('is-spinning');
      btn.disabled = true;
    }
    try {
      await renderRuntimeView();
    } finally {
      if (btn) {
        btn.classList.remove('is-spinning');
        btn.disabled = false;
      }
    }
  });
  $('#runtime-uncertain-refresh')?.addEventListener('click', () => renderUncertainTasks());
  $('#rt-policy-level')?.addEventListener('change', syncRuntimePolicyContext);
  $('#rt-toggle-experiments')?.addEventListener('change', syncRuntimePolicyContext);

  const setRtGoalFormOpen = (open) => {
    const wrap = $('#rt-goal-form-wrap');
    const btn = $('#rt-toggle-goal-form');
    if (!wrap || !btn) return;
    wrap.classList.toggle('hidden', !open);
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.textContent = open ? 'Fechar' : '+ Novo Objetivo';
    if (open) $('#rt-goal-title')?.focus();
  };
  const setRtCommitFormOpen = (open) => {
    const wrap = $('#rt-commit-form-wrap');
    const btn = $('#rt-toggle-commit-form');
    if (!wrap || !btn) return;
    wrap.classList.toggle('hidden', !open);
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.textContent = open ? 'Fechar' : '+ Novo Compromisso';
    if (open) $('#rt-commit-title')?.focus();
  };

  $('#rt-toggle-goal-form')?.addEventListener('click', () => setRtGoalFormOpen($('#rt-goal-form-wrap')?.classList.contains('hidden')));
  $('#rt-cancel-goal-form')?.addEventListener('click', () => setRtGoalFormOpen(false));
  $('#rt-toggle-commit-form')?.addEventListener('click', () => setRtCommitFormOpen($('#rt-commit-form-wrap')?.classList.contains('hidden')));
  $('#rt-cancel-commit-form')?.addEventListener('click', () => setRtCommitFormOpen(false));

  $('#runtime-wake-btn')?.addEventListener('click', async () => {
    const btn = $('#runtime-wake-btn');
    setButtonLoading(btn, true, 'Acordando…');
    try {
      const res = await api('/api/dashboard/runtime/wake', { method: 'POST', body: '{}' });
      setRuntimeFeedback('#runtime-feedback', `Runtime acordado: ${res.summary?.processedEvents || 0} evento(s), ${res.summary?.tasksCreated || 0} tarefa(s).`);
      await renderRuntimeView();
    } catch (err) {
      setRuntimeFeedback('#runtime-feedback', `Falha ao acordar Runtime: ${err.message}`, true);
    } finally {
      setButtonLoading(btn, false);
    }
  });

  $('#runtime-policy-save')?.addEventListener('click', async () => {
    const btn = $('#runtime-policy-save');
    setButtonLoading(btn, true, 'Salvando…');
    try {
      const allowed_actions = Array.from(document.querySelectorAll('.rt-action-cb:checked')).map(cb => cb.value);
      const payload = {
        tenant_id: 'default',
        autonomy_level: $('#rt-policy-level')?.value || 'assisted',
        allowed_actions,
        approval_policy: {
          requireHumanForOutbound: Boolean($('#rt-toggle-outbound-human')?.checked),
          requireHumanForPix: true
        },
        daily_limits: {
          maxActionsPerHour: Number($('#rt-limit-actions')?.value || 30),
          maxOutboundPerDay: Number($('#rt-limit-outbound')?.value || 50),
          maxExperimentsPerDay: Number($('#rt-limit-experiments')?.value || 3)
        },
        communication_policy: {
          cooldownMs: Number($('#rt-comm-cooldown')?.value || 30) * 60000,
          maxProactivePerDay: Number($('#rt-comm-max-day')?.value || 12)
        },
        learning_policy: { enabled: Boolean($('#rt-toggle-learning')?.checked) },
        experiment_policy: { enabled: Boolean($('#rt-toggle-experiments')?.checked) }
      };
      await api('/api/dashboard/runtime/policy', { method: 'PUT', body: JSON.stringify(payload) });
      setRuntimeFeedback('#runtime-feedback', 'Política de autonomia salva e persistida com sucesso!');
      await renderRuntimeView();
    } catch (err) {
      setRuntimeFeedback('#runtime-feedback', `Erro ao salvar política: ${err.message}`, true);
    } finally {
      setButtonLoading(btn, false);
    }
  });

  $('#runtime-goal-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/dashboard/runtime/goals', {
        method: 'POST',
        body: JSON.stringify({
          title: $('#rt-goal-title')?.value,
          indicator: $('#rt-goal-indicator')?.value,
          priority: $('#rt-goal-priority')?.value || 'medium',
          status: 'active'
        })
      });
      if ($('#rt-goal-title')) $('#rt-goal-title').value = '';
      if ($('#rt-goal-indicator')) $('#rt-goal-indicator').value = '';
      setRtGoalFormOpen(false);
      setRuntimeFeedback('#runtime-feedback', 'Objetivo criado com sucesso!');
      await renderRuntimeView();
    } catch (err) {
      setRuntimeFeedback('#runtime-feedback', `Erro ao criar objetivo: ${err.message}`, true);
    }
  });

  $('#runtime-commitment-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const dueRaw = $('#rt-commit-due')?.value;
      await api('/api/dashboard/runtime/commitments', {
        method: 'POST',
        body: JSON.stringify({
          title: $('#rt-commit-title')?.value,
          subject: $('#rt-commit-subject')?.value,
          dueAt: dueRaw ? new Date(dueRaw).toISOString() : ''
        })
      });
      if ($('#rt-commit-title')) $('#rt-commit-title').value = '';
      if ($('#rt-commit-subject')) $('#rt-commit-subject').value = '';
      if ($('#rt-commit-due')) $('#rt-commit-due').value = '';
      setRtCommitFormOpen(false);
      setRuntimeFeedback('#runtime-feedback', 'Compromisso registrado!');
      await renderRuntimeView();
    } catch (err) {
      setRuntimeFeedback('#runtime-feedback', `Erro ao criar compromisso: ${err.message}`, true);
    }
  });

  $('#runtime-view')?.addEventListener('click', async (e) => {
    const tabBtn = e.target.closest('[data-rt-tab]');
    if (tabBtn) {
      switchRuntimeTab(tabBtn.dataset.rtTab);
      return;
    }
    const jumpCard = e.target.closest('[data-rt-jump]');
    if (jumpCard) {
      switchRuntimeTab(jumpCard.dataset.rtJump);
      return;
    }
    const reconcileBtn = e.target.closest('[data-task-reconcile]');
    if (reconcileBtn) {
      if ((ROLE_LEVEL[state.role] ?? 0) < ROLE_LEVEL.admin) return;
      const taskId = reconcileBtn.dataset.taskReconcile;
      const decision = $('#rt-uncertain-decision-' + taskId)?.value || '';
      const evidence = $('#rt-uncertain-evidence-' + taskId)?.value || '';
      if (evidence.trim().length < 10) {
        setRuntimeFeedback('#runtime-feedback', 'Descreva a evidência da conferência (mínimo de 10 caracteres).', true);
        return;
      }
      try {
        const result = await api('/api/dashboard/runtime/tasks/' + encodeURIComponent(taskId) + '/reconcile', {
          method: 'POST',
          body: JSON.stringify({ decision, evidence })
        });
        setRuntimeFeedback('#runtime-feedback', result.auditFinalized === false
          ? 'Estado reconciliado e salvo no job. O evento final da auditoria ficou pendente; não clique novamente, pois nenhuma execução foi repetida.'
          : 'Conferência registrada e auditada. Nenhuma tarefa, cobrança ou mensagem foi repetida.');
        await renderUncertainTasks();
      } catch (error) {
        setRuntimeFeedback('#runtime-feedback', 'Falha ao reconciliar tarefa: ' + error.message, true);
      }
      return;
    }
    const goalBtn = e.target.closest('[data-goal-act]');
    if (goalBtn) {
      await api(`/api/dashboard/runtime/goals/${encodeURIComponent(goalBtn.dataset.goalId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ action: goalBtn.dataset.goalAct })
      });
      await renderRuntimeView();
      return;
    }
    const commitBtn = e.target.closest('[data-commit-act]');
    if (commitBtn) {
      await api(`/api/dashboard/runtime/commitments/${encodeURIComponent(commitBtn.dataset.commitId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ action: commitBtn.dataset.commitAct })
      });
      await renderRuntimeView();
      return;
    }
    const propBtn = e.target.closest('[data-prop-status]');
    if (propBtn) {
      await api(`/api/dashboard/runtime/proposals/${encodeURIComponent(propBtn.dataset.propId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: propBtn.dataset.propStatus })
      });
      await renderRuntimeView();
    }
  });

  async function saveApiSettingsFromContainer(gridSelector, feedbackSelector) {
    try {
      const container = $(gridSelector);
      const payload = {};
      (container || document).querySelectorAll('.api-setting-input').forEach(input => {
        const key = input.dataset.apiKey;
        const val = String(input.value || '').trim();
        if (val) payload[key] = val;
      });
      const res = await api('/api/dashboard/api-settings', { method: 'PUT', body: JSON.stringify(payload) });
      setRuntimeFeedback(feedbackSelector, `Aplicado em tempo real (hot-reload): ${(res.changedKeys || []).join(', ') || 'nenhuma alteração'}.`);
      await loadApiSettingsPanel();
      await refreshConfiguredProviders({ reloadCatalogs: true });
    } catch (err) {
      setRuntimeFeedback(feedbackSelector, `Erro ao salvar: ${err.message}`, true);
    }
  }

  async function loadGoogleWorkspaceResourcesPicker() {
    if ((ROLE_LEVEL[state.role] ?? 0) < ROLE_LEVEL.admin) return;
    const calSel = $('#google-pick-calendar');
    const folderSel = $('#google-pick-folder');
    const sheetSel = $('#google-pick-sheet');
    if (!calSel || !folderSel || !sheetSel) return;
    try {
      const data = await api('/api/dashboard/oauth/google/resources');
      if (!data?.connected) {
        calSel.innerHTML = '<option value="primary">Conecte sua conta Google acima para listar agendas</option>';
        folderSel.innerHTML = '<option value="">Conecte sua conta Google acima para listar pastas</option>';
        sheetSel.innerHTML = '<option value="">Conecte sua conta Google acima para listar planilhas</option>';
        return;
      }
      const selCal = data.selected?.googleCalendarId || 'primary';
      const selFolder = data.selected?.googleDriveFolderId || '';
      const selSheet = data.selected?.googleSheetsDefaultId || '';

      const calOpts = [{ id: 'primary', name: 'Agenda Principal (primary)' }, ...(data.calendars || []).filter(c => c.id !== 'primary')];
      if (selCal && !calOpts.some(c => c.id === selCal)) calOpts.push({ id: selCal, name: selCal });
      calSel.innerHTML = calOpts.map(c => `<option value="${runtimeEscape(c.id)}" ${c.id === selCal ? 'selected' : ''}>${runtimeEscape(c.name)}${c.primary ? ' (Principal)' : ''}</option>`).join('');

      const folderOpts = [{ id: '', name: 'Todo o Meu Drive (sem restrição)' }, ...(data.folders || [])];
      if (selFolder && !folderOpts.some(f => f.id === selFolder)) folderOpts.push({ id: selFolder, name: `Pasta atual (${selFolder})` });
      folderSel.innerHTML = folderOpts.map(f => `<option value="${runtimeEscape(f.id)}" ${f.id === selFolder ? 'selected' : ''}>${runtimeEscape(f.name)}</option>`).join('');

      const sheetOpts = [{ id: '', name: 'Nenhuma planilha padrão' }, ...(data.spreadsheets || [])];
      if (selSheet && !sheetOpts.some(s => s.id === selSheet)) sheetOpts.push({ id: selSheet, name: `Planilha atual (${selSheet})` });
      sheetSel.innerHTML = sheetOpts.map(s => `<option value="${runtimeEscape(s.id)}" ${s.id === selSheet ? 'selected' : ''}>${runtimeEscape(s.name)}</option>`).join('');
    } catch {}
  }

  $('#google-resources-refresh')?.addEventListener('click', async () => {
    setRuntimeFeedback('#tools-google-api-feedback', 'Atualizando agendas, pastas e planilhas da sua conta Google…');
    await loadGoogleWorkspaceResourcesPicker();
    setRuntimeFeedback('#tools-google-api-feedback', 'Listas do Google Workspace atualizadas!');
  });

  $('#google-resources-save')?.addEventListener('click', async () => {
    try {
      const payload = {
        googleCalendarId: $('#google-pick-calendar')?.value || 'primary',
        googleDriveFolderId: $('#google-pick-folder')?.value || '__CLEAR__',
        googleSheetsDefaultId: $('#google-pick-sheet')?.value || '__CLEAR__'
      };
      await api('/api/dashboard/api-settings', { method: 'PUT', body: JSON.stringify(payload) });
      setRuntimeFeedback('#tools-google-api-feedback', '✅ Conteúdo padrão do Google Workspace salvo e aplicado em tempo real!');
    } catch (err) {
      setRuntimeFeedback('#tools-google-api-feedback', `Erro ao salvar seleção: ${err.message}`, true);
    }
  });

  async function loadGoogleOAuthStatus() {
    if ((ROLE_LEVEL[state.role] ?? 0) < ROLE_LEVEL.admin) return;
    const badge = $('#google-oauth-badge');
    const uriEl = $('#google-oauth-redirect-uri');
    const discBtn = $('#google-oauth-disconnect-btn');
    const advEl = $('#google-oauth-advanced');
    if (!badge) return;
    try {
      const st = await api('/api/dashboard/oauth/google/status');
      const redirectUri = `${window.location.origin}/api/oauth/google/callback`;
      if (uriEl) uriEl.textContent = redirectUri;
      if (st.connected) {
        badge.textContent = 'Conectado (OAuth2)';
        badge.className = 'badge-mini ok';
        discBtn?.classList.remove('hidden');
        if (advEl) advEl.open = false;
      } else if (st.serviceAccountConfigured) {
        badge.textContent = 'Service Account Ativa';
        badge.className = 'badge-mini ok';
        discBtn?.classList.add('hidden');
      } else if (st.clientConfigured) {
        badge.textContent = 'Pronto para conectar';
        badge.className = 'badge-mini warn';
        discBtn?.classList.add('hidden');
      } else {
        badge.textContent = 'Informe Client ID + Secret';
        badge.className = 'badge-mini';
        discBtn?.classList.add('hidden');
        if (advEl) advEl.open = true;
      }
    } catch {}
  }

  $('#google-oauth-copy-uri')?.addEventListener('click', () => {
    const uri = $('#google-oauth-redirect-uri')?.textContent?.trim();
    if (!uri || uri === '-') return;
    navigator.clipboard?.writeText(uri).catch(() => {});
    setRuntimeFeedback('#tools-google-api-feedback', `Redirect URI copiada: ${uri}`);
  });

  $('#google-oauth-connect-btn')?.addEventListener('click', async () => {
    const scopes = Array.from(document.querySelectorAll('.google-scope-cb:checked')).map(cb => cb.value);
    if (!scopes.length) {
      setRuntimeFeedback('#tools-google-api-feedback', 'Selecione ao menos um serviço do Google para conceder acesso.', true);
      return;
    }
    try {
      const res = await api('/api/dashboard/oauth/google/start', {
        method: 'POST',
        body: JSON.stringify({ scopes, origin: window.location.origin })
      });
      if (!res?.authUrl) throw new Error('URL OAuth não retornada.');
      window.open(res.authUrl, 'lia_google_oauth', 'width=560,height=680,noopener=no');
      setRuntimeFeedback('#tools-google-api-feedback', 'Janela de autorização do Google aberta! Conclua o login e aceite as permissões.');
    } catch (err) {
      setRuntimeFeedback('#tools-google-api-feedback', err.message || 'Salve primeiro o Client ID e Client Secret abaixo.', true);
      const advEl = $('#google-oauth-advanced');
      if (advEl) advEl.open = true;
    }
  });

  $('#google-oauth-disconnect-btn')?.addEventListener('click', async () => {
    if (!confirm('Desconectar a conta Google Workspace da Lia?')) return;
    try {
      await api('/api/dashboard/oauth/google/disconnect', { method: 'POST', body: '{}' });
      setRuntimeFeedback('#tools-google-api-feedback', 'Conta Google desconectada.');
      await loadGoogleOAuthStatus();
      await loadApiSettingsPanel();
    } catch (err) {
      setRuntimeFeedback('#tools-google-api-feedback', `Erro ao desconectar: ${err.message}`, true);
    }
  });

  window.addEventListener('message', (ev) => {
    if (ev.origin !== window.location.origin) return;
    if (ev.data?.type === 'lia-google-oauth-success') {
      const email = ev.data.email ? ` (${ev.data.email})` : '';
      setRuntimeFeedback('#tools-google-api-feedback', `✅ Google Workspace conectado${email}! Ferramentas Google prontas em tempo real.`);
      void loadGoogleOAuthStatus();
      void loadApiSettingsPanel();
      void loadGoogleWorkspaceResourcesPicker();
      if (state.view === 'tools') renderTools();
    } else if (ev.data?.type === 'lia-google-oauth-error') {
      setRuntimeFeedback('#tools-google-api-feedback', `Falha na conexão Google: ${ev.data.error || 'erro desconhecido'}`, true);
    }
  });

  $('#api-settings-save')?.addEventListener('click', () => saveApiSettingsFromContainer('#api-settings-grid', '#api-settings-feedback'));
  $('#tools-google-api-save')?.addEventListener('click', async (ev) => {
    ev.stopPropagation();
    await saveApiSettingsFromContainer('#tools-google-api-grid', '#tools-google-api-feedback');
    await loadGoogleOAuthStatus();
  });
  $('#integrations-api-save')?.addEventListener('click', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    const panel = $('#integrations-api-panel');
    if (panel && !panel.open) panel.open = true;
    void saveApiSettingsFromContainer('#integrations-api-grid', '#integrations-api-feedback');
  });

  // ====================================================================
  // GESTOR DE MOTOR DE IA, ABAS, RESUMO & PROVEDORES (HOT-RELOAD)
  // ====================================================================
  const aiEngineUiState = {
    period: '7d',
    search: '',
    qualityData: null,
    qualityLoading: false,
    qualityError: '',
    ragStatus: null,
    ragLoading: false,
    ragReindexing: false,
    routingTiers: null,
    routingTimer: null
  };

  function switchAiHubTab(tabName = 'engine') {
    const level = ROLE_LEVEL[state.role] ?? 0;
    let targetTab = tabName;
    if (tabName === 'providers' && level < ROLE_LEVEL.admin) targetTab = 'engine';
    if (tabName === 'quality' && level < ROLE_LEVEL.operator) targetTab = 'engine';
    aiHubState.activeTab = targetTab;
    document.querySelectorAll('#ai-hub-view [data-ai-tab]').forEach(btn => {
      const active = btn.dataset.aiTab === targetTab;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    document.querySelectorAll('#ai-hub-view [data-ai-pane]').forEach(pane => {
      pane.classList.toggle('hidden', pane.dataset.aiPane !== targetTab);
    });
    if (targetTab === 'quality') {
      void loadAiQualitySummary();
    } else if (targetTab === 'advanced') {
      void loadAiRagStatus();
    } else if (targetTab === 'engine') {
      void scheduleAiRoutingPreview(0);
    }
  }
  window.switchAiHubTab = switchAiHubTab;

  function renderAiRoutingPreview(tiers) {
    const previewEl = $('#ai-hub-tiers-preview');
    const boxEl = $('#ai-hub-tiers-box');
    const autoEl = $('#admin-ai-autorouting');
    const enabled = autoEl ? autoEl.checked : (state.adminConfig?.draft?.ai?.autoRouting !== false);
    if (boxEl) boxEl.classList.toggle('is-dimmed', !enabled);
    if (!previewEl) return;
    if (!tiers) {
      previewEl.textContent = enabled
        ? 'Calculando modelos efetivos por faixa…'
        : 'Roteamento dinâmico desativado: todas as conversas usarão o Modelo Principal Ativo.';
      return;
    }
    const liteSrc = tiers.sources?.lite === 'manual' ? 'manual' : 'auto';
    const proSrc = tiers.sources?.pro === 'manual' ? 'manual' : 'auto';
    if (!enabled) {
      previewEl.innerHTML = `Modo fixo ativo · Todas as faixas usam <code>${runtimeEscape(tiers.flash || '—')}</code>`;
      return;
    }
    previewEl.innerHTML = [
      `<span><strong>Lite</strong> (${liteSrc}): <code>${runtimeEscape(tiers.lite || '—')}</code></span>`,
      `<span><strong>Flash</strong> (principal): <code>${runtimeEscape(tiers.flash || '—')}</code></span>`,
      `<span><strong>Pro</strong> (${proSrc}): <code>${runtimeEscape(tiers.pro || '—')}</code></span>`
    ].join(' <span class="ai-tier-sep" aria-hidden="true">·</span> ');
  }

  async function loadAiRoutingPreview() {
    const provider = String($('#admin-ai-provider')?.value || state.adminConfig?.draft?.ai?.activeProvider || 'gemini').trim();
    const model = String($('#admin-ai-model')?.value || state.adminConfig?.draft?.ai?.activeModel || '').trim();
    const liteModel = String($('#admin-ai-lite-model')?.value || '').trim();
    const proModel = String($('#admin-ai-pro-model')?.value || '').trim();
    try {
      const params = new URLSearchParams({ provider, model, liteModel, proModel });
      const data = await api(`/api/dashboard/ai/routing-preview?${params.toString()}`);
      aiEngineUiState.routingTiers = data?.tiers || null;
      renderAiRoutingPreview(aiEngineUiState.routingTiers);
    } catch {
      renderAiRoutingPreview(null);
    }
  }

  function scheduleAiRoutingPreview(delayMs = 180) {
    clearTimeout(aiEngineUiState.routingTimer);
    aiEngineUiState.routingTimer = setTimeout(() => {
      void loadAiRoutingPreview();
    }, delayMs);
  }

  function renderAiRagStatus() {
    const textEl = $('#ai-hub-rag-status-text');
    const btnEl = $('#ai-hub-rag-reindex-btn');
    const st = aiEngineUiState.ragStatus;
    if (btnEl) {
      btnEl.disabled = aiEngineUiState.ragReindexing;
      btnEl.textContent = aiEngineUiState.ragReindexing ? 'Reindexando…' : 'Reindexar Bases Agora';
    }
    if (!textEl) return;
    if (aiEngineUiState.ragLoading && !st) {
      textEl.textContent = 'Consultando índice vetorial…';
      return;
    }
    if (!st) {
      textEl.textContent = 'Índice vetorial pronto para consulta.';
      return;
    }
    const modeLabel = st.storageMode === 'supabase'
      ? 'Supabase nativo'
      : (st.storageMode === 'projection' ? 'Supabase (projeção)' : 'Cache local');
    const lastText = st.lastIndexedAt
      ? `Última indexação: ${new Date(st.lastIndexedAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}`
      : 'Ainda não indexado';
    const pendingLabel = st.pendingSections > 0
      ? `${st.pendingSections} seção(ões) pendente(s)`
      : '100% atualizado';
    textEl.textContent = `${modeLabel} · ${st.indexedChunks} vetores (${st.indexedKbs} base(s)) · ${pendingLabel} · ${lastText}`;
  }

  async function loadAiRagStatus() {
    if ((ROLE_LEVEL[state.role] ?? 0) < ROLE_LEVEL.operator) return;
    aiEngineUiState.ragLoading = true;
    renderAiRagStatus();
    try {
      const data = await api('/api/dashboard/ai/rag-status');
      aiEngineUiState.ragStatus = data?.status || null;
    } catch {
      aiEngineUiState.ragStatus = null;
    } finally {
      aiEngineUiState.ragLoading = false;
      renderAiRagStatus();
    }
  }

  async function reindexAiRagNow() {
    if (aiEngineUiState.ragReindexing) return;
    aiEngineUiState.ragReindexing = true;
    renderAiRagStatus();
    setRuntimeFeedback('#ai-hub-rag-feedback', 'Indexando seções em lote…');
    try {
      const data = await api('/api/dashboard/ai/rag-reindex', {
        method: 'POST',
        body: JSON.stringify({ force: false })
      });
      aiEngineUiState.ragStatus = data?.status || aiEngineUiState.ragStatus;
      const r = data?.result || {};
      setRuntimeFeedback(
        '#ai-hub-rag-feedback',
        `Índice atualizado (${r.storageMode || 'local'}): ${r.indexed || 0} novo(s), ${r.reused || 0} reaproveitado(s), ${r.removed || 0} removido(s).`
      );
    } catch (err) {
      setRuntimeFeedback('#ai-hub-rag-feedback', err?.message || 'Não foi possível reindexar as bases.', true);
    } finally {
      aiEngineUiState.ragReindexing = false;
      renderAiRagStatus();
    }
  }

  function renderAiQualityView() {
    const kpiStrip = $('#ai-quality-kpi-strip');
    const tierStrip = $('#ai-quality-tier-strip');
    const tbody = $('#ai-quality-tbody');
    const subtitle = $('#ai-quality-subtitle');
    if (!kpiStrip || !tbody) return;

    if (aiEngineUiState.qualityLoading && !aiEngineUiState.qualityData) {
      tbody.innerHTML = '<tr><td colspan="9" class="table-empty">Carregando telemetria de qualidade…</td></tr>';
      return;
    }
    if (aiEngineUiState.qualityError) {
      tbody.innerHTML = `<tr><td colspan="9" class="table-empty">${runtimeEscape(aiEngineUiState.qualityError)}</td></tr>`;
      return;
    }

    const data = aiEngineUiState.qualityData;
    const ov = data?.overview || {};
    const totalCalls = Number(ov.totalCalls || 0);
    const storageLabel = data?.storageMode === 'supabase'
      ? 'Supabase nativo'
      : (data?.storageMode === 'projection' ? 'Supabase (projeção)' : 'Fallback local');
    if (subtitle) {
      subtitle.textContent = `Telemetria anonimizada das respostas reais · Armazenamento: ${storageLabel} · ${totalCalls} chamada(s) no período.`;
    }

    kpiStrip.innerHTML = `
      <div class="ai-quality-kpi-cell">
        <span class="ai-quality-kpi-label">Taxa de Sucesso</span>
        <strong class="ai-quality-kpi-val ${ov.successRate >= 95 ? 'is-ok' : (ov.successRate < 85 ? 'is-danger' : 'is-warn')}">${totalCalls ? `${Number(ov.successRate || 0).toFixed(1)}%` : '—'}</strong>
        <span class="ai-quality-kpi-sub">${totalCalls} chamada(s) · ${ov.jsonRecoveredCount || 0} JSON recuperado(s)</span>
      </div>
      <div class="ai-quality-kpi-cell">
        <span class="ai-quality-kpi-label">Prompt Cache Hit</span>
        <strong class="ai-quality-kpi-val is-ok">${totalCalls ? `${Number(ov.cacheHitRate || 0).toFixed(1)}%` : '—'}</strong>
        <span class="ai-quality-kpi-sub">${Number(ov.cachedPromptTokens || 0).toLocaleString('pt-BR')} tokens em cache (${Number(ov.cachedTokenShare || 0).toFixed(1)}%)</span>
      </div>
      <div class="ai-quality-kpi-cell">
        <span class="ai-quality-kpi-label">Taxa de Fallback</span>
        <strong class="ai-quality-kpi-val ${ov.fallbackRate >= 20 ? 'is-warn' : ''}">${totalCalls ? `${Number(ov.fallbackRate || 0).toFixed(1)}%` : '—'}</strong>
        <span class="ai-quality-kpi-sub">Filtro: ${Number(ov.safetyInterventionRate || 0).toFixed(1)}% · Handoff: ${Number(ov.handoffRate || 0).toFixed(1)}%</span>
      </div>
      <div class="ai-quality-kpi-cell">
        <span class="ai-quality-kpi-label">Latência P95</span>
        <strong class="ai-quality-kpi-val">${totalCalls ? `${Number(ov.p95LatencyMs || 0).toLocaleString('pt-BR')} ms` : '—'}</strong>
        <span class="ai-quality-kpi-sub">P50: ${totalCalls ? `${Number(ov.p50LatencyMs || 0).toLocaleString('pt-BR')} ms` : '—'} · Custo: $${Number(ov.estimatedCostUsd || 0).toFixed(4)}</span>
      </div>
    `;

    if (tierStrip) {
      const tiers = Array.isArray(data?.byTier) ? data.byTier : [];
      const tierNames = { lite: 'Tier Lite (Rápido)', flash: 'Tier Flash (Principal)', pro: 'Tier Pro (Avançado)', eco: 'Eco', custom: 'Custom' };
      tierStrip.innerHTML = tiers.length
        ? tiers.map(t => `
            <div class="ai-quality-tier-item">
              <div class="ai-quality-tier-top">
                <span>${runtimeEscape(tierNames[t.tier] || t.tier)}</span>
                <strong>${Number(t.sharePct || 0).toFixed(1)}%</strong>
              </div>
              <div class="ai-quality-tier-bar"><div class="ai-quality-tier-fill is-tier-${runtimeEscape(t.tier)}" style="width:${Math.min(100, Math.max(0, Number(t.sharePct || 0)))}%"></div></div>
              <span class="ai-quality-tier-sub">${t.calls} chamada(s) · P50 ${t.p50LatencyMs} ms · $${Number(t.estimatedCostUsd || 0).toFixed(4)}</span>
            </div>
          `).join('')
        : '';
    }

    const q = String(aiEngineUiState.search || '').trim().toLowerCase();
    const rows = (Array.isArray(data?.byModel) ? data.byModel : []).filter(row => {
      if (!q) return true;
      return `${row.provider} ${row.model}`.toLowerCase().includes(q);
    });

    if (!rows.length) {
      tbody.innerHTML = totalCalls === 0
        ? '<tr><td colspan="9" class="table-empty">Ainda não há respostas reais registradas neste período. Assim que a Lia atender contatos, a telemetria aparecerá aqui.</td></tr>'
        : `<tr><td colspan="9" class="table-empty">Nenhum modelo corresponde ao filtro "${runtimeEscape(aiEngineUiState.search)}".</td></tr>`;
      return;
    }

    tbody.innerHTML = rows.map(row => {
      const healthClass = row.healthStatus === 'alerta'
        ? 'is-danger'
        : (row.healthStatus === 'atencao' ? 'is-warn' : 'is-ok');
      return `
        <tr>
          <td>
            <div class="ai-quality-model-cell">
              <strong>${runtimeEscape(row.model)}</strong>
              <span>${runtimeEscape(getProviderDisplayLabel(row.provider))} · Handoff ${Number(row.handoffRate || 0).toFixed(1)}%</span>
            </div>
          </td>
          <td class="num">${Number(row.calls || 0).toLocaleString('pt-BR')}</td>
          <td class="num">${Number(row.successRate || 0).toFixed(1)}%</td>
          <td class="num">${Number(row.cacheHitRate || 0).toFixed(1)}%</td>
          <td class="num">${Number(row.fallbackRate || 0).toFixed(1)}%</td>
          <td class="num">${Number(row.emptyReplyRate || 0).toFixed(1)}% / ${Number(row.safetyInterventionRate || 0).toFixed(1)}%</td>
          <td class="num">${Number(row.p50LatencyMs || 0).toLocaleString('pt-BR')} / ${Number(row.p95LatencyMs || 0).toLocaleString('pt-BR')} ms</td>
          <td class="num">$${Number(row.estimatedCostUsd || 0).toFixed(4)}</td>
          <td><span class="ai-quality-health ${healthClass}">${runtimeEscape(row.healthLabel || 'Nominal')}</span></td>
        </tr>
      `;
    }).join('');
  }

  async function loadAiQualitySummary() {
    if ((ROLE_LEVEL[state.role] ?? 0) < ROLE_LEVEL.operator) return;
    aiEngineUiState.qualityLoading = true;
    aiEngineUiState.qualityError = '';
    renderAiQualityView();
    try {
      const period = encodeURIComponent(aiEngineUiState.period || '7d');
      const data = await api(`/api/dashboard/ai/quality?period=${period}`);
      aiEngineUiState.qualityData = data || null;
    } catch (err) {
      aiEngineUiState.qualityError = err?.message || 'Não foi possível carregar a telemetria de qualidade.';
    } finally {
      aiEngineUiState.qualityLoading = false;
      renderAiQualityView();
    }
  }

  function renderAiHubSummary() {
    const draftAi = state.adminConfig?.draft?.ai || state.adminConfig?.active?.ai || {};
    const runtime = state.metrics?.system || {};
    const provider = String($('#admin-ai-provider')?.value || draftAi.activeProvider || runtime.activeProvider || 'gemini').trim().toLowerCase();
    const model = String($('#admin-ai-model')?.value || draftAi.activeModel || runtime.activeModel || '—').trim();
    const mode = String($('#admin-agent-mode')?.value || draftAi.agentMode || 'super_agente');
    const fallbacks = Array.isArray(draftAi.fallbackModels) ? draftAi.fallbackModels.filter(Boolean) : [];
    const usesOpenRouter = provider === 'openrouter' || fallbacks.some(f => String(f).toLowerCase().startsWith('openrouter:'));

    const kpiModel = $('#ai-hub-kpi-model');
    const kpiMode = $('#ai-hub-kpi-mode');
    if (kpiModel) kpiModel.textContent = model || '—';
    if (kpiMode) {
      const provLabel = getProviderDisplayLabel(provider);
      const modeLabel = mode === 'super_agente' ? 'Super Agente' : 'Assistente';
      kpiMode.textContent = `${provLabel} · ${modeLabel}`;
    }

    const kpiFallbacks = $('#ai-hub-kpi-fallbacks');
    const kpiFallbacksMeta = $('#ai-hub-kpi-fallbacks-meta');
    if (kpiFallbacks) kpiFallbacks.textContent = `${fallbacks.length} / 3`;
    if (kpiFallbacksMeta) {
      if (fallbacks.length) {
        const provNames = [...new Set(fallbacks.map(f => {
          const m = String(f).match(/^([a-z][a-z0-9_-]{1,31}):/i);
          return m ? getProviderDisplayLabel(m[1]) : 'Reserva';
        }))];
        kpiFallbacksMeta.textContent = provNames.join(' · ');
        kpiFallbacksMeta.classList.remove('is-warn');
      } else {
        kpiFallbacksMeta.textContent = 'Recomendado configurar ao menos 1 reserva';
        kpiFallbacksMeta.classList.add('is-warn');
      }
    }

    const kpiProviders = $('#ai-hub-kpi-providers');
    const kpiProvidersMeta = $('#ai-hub-kpi-providers-meta');
    const map = state.configuredProvidersMap || {};
    const nativeIds = Object.keys(BUILTIN_PROVIDER_LABELS);
    const nativeConfigured = nativeIds.filter(id => map[id]?.configured === true).length;
    const customCount = (aiHubState.customProviders || []).length;
    if (kpiProviders) {
      kpiProviders.textContent = Object.keys(map).length
        ? `${nativeConfigured + customCount} ativos`
        : '—';
    }
    if (kpiProvidersMeta) {
      kpiProvidersMeta.textContent = Object.keys(map).length
        ? `${nativeConfigured}/${nativeIds.length} nativos · ${customCount} customizado(s)`
        : 'Consultando provedores…';
    }

    const kpiHealth = $('#ai-hub-kpi-health');
    const breakers = aiHubState.circuitBreakers || {};
    const tripped = Object.entries(breakers).filter(([, cb]) => {
      const st = String(cb?.status || '').toLowerCase();
      return st === 'open' || st === 'degraded';
    });
    if (kpiHealth) {
      if (tripped.length) {
        kpiHealth.textContent = `${tripped.length} em alerta`;
        kpiHealth.classList.add('is-warn');
        kpiHealth.classList.remove('is-ok');
      } else {
        kpiHealth.textContent = 'Operacional';
        kpiHealth.classList.remove('is-warn');
        kpiHealth.classList.add('is-ok');
      }
    }

    // Visibilidade contextual inteligente
    const openRouterBox = $('#ai-hub-openrouter-box');
    if (openRouterBox) openRouterBox.classList.toggle('hidden', !usesOpenRouter);

    const routingHint = $('#ai-hub-routing-hint');
    if (routingHint) {
      const autoRoutingOn = $('#admin-ai-autorouting')?.checked ?? (draftAi.autoRouting !== false);
      routingHint.textContent = autoRoutingOn
        ? `Roteamento dinâmico ativo para ${getProviderDisplayLabel(provider)}: alterna entre Lite, Flash e Pro conforme a complexidade, com fallback seguro para o modelo principal.`
        : `Roteamento dinâmico desativado: o modelo principal (${model || 'configurado'}) responde todas as conversas sem trocar de faixa.`;
    }
    scheduleAiRoutingPreview(150);

    const embedToggle = $('#admin-embedding-enabled');
    const embedFields = $('#ai-hub-embedding-fields');
    if (embedFields && embedToggle) {
      embedFields.classList.toggle('hidden', !embedToggle.checked);
    }

    const protocolCard = $('#ai-hub-protocol-card');
    const protocolNote = $('#ai-hub-openrouter-protocol-note');
    if (protocolCard) protocolCard.classList.toggle('is-dimmed', !usesOpenRouter);
    if (protocolNote) {
      protocolNote.textContent = usesOpenRouter
        ? 'OpenRouter está em uso no motor atual ou reservas: estas flags controlam o formato JSON e o roteamento de parâmetros.'
        : 'OpenRouter não está selecionado no momento. Estas opções só entram em vigor se você ativar o OpenRouter.';
    }
  }

  window.syncAiHubUI = () => {
    renderAiHubSummary();
    const aiGrid = $('#api-settings-grid');
    if (aiGrid && aiHubState.aiItems.length && !aiGrid.contains(document.activeElement)) {
      const hasTyped = Array.from(aiGrid.querySelectorAll('.api-setting-input')).some(inp => inp.dataset.isSecret === '1' && inp.value.trim());
      if (!hasTyped) aiGrid.innerHTML = renderGroupedAiProviders(aiHubState.aiItems);
    }
  };

  async function loadCustomProvidersInline() {
    const listEl = $('#custom-providers-list');
    if (!listEl) return;
    try {
      const data = await api('/api/dashboard/ai-providers');
      const items = data.customProviders || [];
      const breakers = data.circuitBreakers || {};
      aiHubState.customProviders = items;
      aiHubState.circuitBreakers = breakers;
      listEl.innerHTML = items.length ? items.map(p => {
        const cb = breakers[p.id] || {};
        const cbStatus = String(cb.status || 'operacional');
        const isWarn = cbStatus === 'open' || cbStatus === 'degraded' || Boolean(cb.lastError);
        const rateInfo = (p.inputUsdPerMillion !== null && p.outputUsdPerMillion !== null)
          ? ` · $${p.inputUsdPerMillion}/$${p.outputUsdPerMillion} por 1M`
          : '';
        const errInfo = cb.lastError ? `<div class="ai-prov-error">${runtimeEscape(cb.lastError)}</div>` : '';
        return `
          <div class="ai-custom-prov-row">
            <div class="ai-custom-prov-info">
              <div class="ai-custom-prov-head">
                <strong>${runtimeEscape(p.name)}</strong>
                <span class="ai-prov-meta">
                  <code>${runtimeEscape(p.id)}</code> · <span class="ai-prov-status ${isWarn ? 'is-warn' : 'is-ok'}">${runtimeEscape(cbStatus)}</span>
                </span>
              </div>
              <div class="ai-custom-prov-sub">${runtimeEscape(p.defaultModel)} · ${runtimeEscape(p.baseUrl)}${rateInfo}</div>
              ${errInfo}
            </div>
            <button type="button" class="btn-secondary btn-sm" data-del-custom-prov="${runtimeEscape(p.id)}">Remover</button>
          </div>
        `;
      }).join('') : '<p class="ai-empty-note">Nenhum provedor customizado cadastrado. Clique em "+ Novo Provedor" quando precisar conectar DeepSeek, Ollama, Mistral ou outro endpoint OpenAI-compatible.</p>';
      renderAiHubSummary();
      const aiGrid = $('#api-settings-grid');
      if (aiGrid && aiHubState.aiItems.length && !aiGrid.contains(document.activeElement)) {
        aiGrid.innerHTML = renderGroupedAiProviders(aiHubState.aiItems);
      }
    } catch (err) {
      listEl.innerHTML = `<p class="muted">${runtimeEscape(err.message)}</p>`;
    }
  }

  window.loadAiHubExtras = async () => {
    renderAiHubSummary();
    void loadAiRoutingPreview();
    if (aiHubState.activeTab === 'quality') void loadAiQualitySummary();
    if (aiHubState.activeTab === 'advanced') void loadAiRagStatus();
    if ((ROLE_LEVEL[state.role] ?? 0) >= ROLE_LEVEL.admin) {
      await Promise.allSettled([
        loadCustomProvidersInline(),
        loadApiSettingsPanel()
      ]);
      renderAiHubSummary();
    }
  };

  $('#ai-hub-view')?.addEventListener('click', async (e) => {
    const tabBtn = e.target.closest('[data-ai-tab]');
    if (tabBtn) {
      switchAiHubTab(tabBtn.dataset.aiTab);
      return;
    }

    if (e.target.closest('#ai-hub-rag-reindex-btn')) {
      void reindexAiRagNow();
      return;
    }

    if (e.target.closest('#ai-quality-refresh')) {
      void loadAiQualitySummary();
      return;
    }

    const clearBtn = e.target.closest('[data-clear-key]');
    if (clearBtn) {
      const fieldKey = clearBtn.dataset.clearKey;
      try {
        await api('/api/dashboard/api-settings', {
          method: 'PUT',
          body: JSON.stringify({ [fieldKey]: '__CLEAR__' })
        });
        setRuntimeFeedback('#api-settings-feedback', `Campo ${fieldKey} restaurado para .env.`);
        await loadApiSettingsPanel();
        await refreshConfiguredProviders({ reloadCatalogs: true });
      } catch (err) {
        setRuntimeFeedback('#api-settings-feedback', `Erro ao restaurar: ${err.message}`, true);
      }
    }
  });

  $('#admin-embedding-enabled')?.addEventListener('change', () => renderAiHubSummary());
  $('#admin-agent-mode')?.addEventListener('change', () => renderAiHubSummary());
  $('#admin-ai-autorouting')?.addEventListener('change', () => renderAiHubSummary());
  $('#admin-ai-provider')?.addEventListener('change', () => scheduleAiRoutingPreview(120));
  $('#admin-ai-model')?.addEventListener('change', () => scheduleAiRoutingPreview(120));
  $('#admin-ai-lite-model')?.addEventListener('input', () => scheduleAiRoutingPreview(260));
  $('#admin-ai-pro-model')?.addEventListener('input', () => scheduleAiRoutingPreview(260));
  $('#ai-quality-period')?.addEventListener('change', (e) => {
    aiEngineUiState.period = e.target.value || '7d';
    void loadAiQualitySummary();
  });
  $('#ai-quality-search')?.addEventListener('input', (e) => {
    aiEngineUiState.search = e.target.value || '';
    renderAiQualityView();
  });

  const setCustomFormOpen = (open) => {
    const wrap = $('#ai-hub-custom-form-wrap');
    const btn = $('#ai-hub-toggle-custom-form');
    if (!wrap || !btn) return;
    wrap.classList.toggle('hidden', !open);
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.textContent = open ? 'Fechar Formulário' : '+ Novo Provedor';
    if (open) $('#cp-id')?.focus();
  };

  $('#ai-hub-toggle-custom-form')?.addEventListener('click', () => {
    const wrap = $('#ai-hub-custom-form-wrap');
    setCustomFormOpen(wrap?.classList.contains('hidden'));
  });
  $('#ai-hub-cancel-custom-form')?.addEventListener('click', () => setCustomFormOpen(false));

  $('#ai-hub-ping-btn')?.addEventListener('click', async () => {
    const btn = $('#ai-hub-ping-btn');
    const provider = $('#admin-ai-provider')?.value || state.adminConfig?.active?.ai?.activeProvider || '';
    const model = $('#admin-ai-model')?.value || state.adminConfig?.draft?.ai?.activeModel || state.adminConfig?.active?.ai?.activeModel || '';
    setButtonLoading(btn, true, 'Testando…');
    try {
      const res = await api('/api/dashboard/ping-ai', {
        method: 'POST',
        body: JSON.stringify({ provider, model })
      });
      if (res?.ok) {
        const latency = res.latencyMs != null ? `${Math.round(res.latencyMs)} ms` : 'ok';
        const usedProv = res.provider || provider || 'motor';
        const usedModel = res.model || model || '';
        setRuntimeFeedback('#ai-hub-feedback', `Teste concluído com sucesso em ${latency} (${usedProv}${usedModel ? ` · ${usedModel}` : ''}).`);
      } else {
        setRuntimeFeedback('#ai-hub-feedback', `Falha no teste do motor: ${res?.error || 'sem resposta válida'}.`, true);
      }
    } catch (err) {
      setRuntimeFeedback('#ai-hub-feedback', `Erro ao testar motor: ${err.message}`, true);
    } finally {
      setButtonLoading(btn, false);
    }
  });

  $('#overview-providers-toggle')?.addEventListener('click', () => {
    showView('ai-hub');
    switchAiHubTab('providers');
  });

  $('#ai-hub-save-draft')?.addEventListener('click', async () => {
    try {
      await saveAdminDraft?.();
      setRuntimeFeedback('#ai-hub-feedback', 'Rascunho do Motor de IA salvo! Clique em "Publicar Motor IA" para ativar no atendimento.');
    } catch (err) {
      setRuntimeFeedback('#ai-hub-feedback', `Erro ao salvar rascunho: ${err.message}`, true);
    }
  });

  $('#ai-hub-publish')?.addEventListener('click', () => {
    document.getElementById('admin-publish')?.click();
  });

  $('#custom-provider-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const payload = {
        id: $('#cp-id')?.value?.trim().toLowerCase(),
        name: $('#cp-name')?.value?.trim(),
        baseUrl: $('#cp-url')?.value?.trim(),
        apiKey: $('#cp-key')?.value?.trim(),
        defaultModel: $('#cp-model')?.value?.trim(),
        inputUsdPerMillion: $('#cp-rate-in')?.value === '' ? null : Number($('#cp-rate-in')?.value),
        outputUsdPerMillion: $('#cp-rate-out')?.value === '' ? null : Number($('#cp-rate-out')?.value)
      };
      await api('/api/dashboard/ai-providers', { method: 'POST', body: JSON.stringify(payload) });
      setRuntimeFeedback('#overview-providers-feedback', `Provedor "${payload.name}" (${payload.id}) cadastrado e pronto para roteamento/contingência!`);
      ['#cp-id', '#cp-name', '#cp-url', '#cp-key', '#cp-model', '#cp-rate-in', '#cp-rate-out'].forEach(sel => { if ($(sel)) $(sel).value = ''; });
      setCustomFormOpen(false);
      await loadCustomProvidersInline();
      await refreshConfiguredProviders({ reloadCatalogs: true });
      renderOverview?.();
    } catch (err) {
      setRuntimeFeedback('#overview-providers-feedback', `Erro ao salvar provedor: ${err.message}`, true);
    }
  });

  $('#custom-providers-list')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-del-custom-prov]');
    if (!btn) return;
    const id = btn.dataset.delCustomProv;
    if (!window.confirm(`Remover o provedor customizado "${id}"?`)) return;
    await api(`/api/dashboard/ai-providers/${encodeURIComponent(id)}`, { method: 'DELETE' });
    setRuntimeFeedback('#overview-providers-feedback', `Provedor "${id}" removido.`);
    await loadCustomProvidersInline();
    await refreshConfiguredProviders({ reloadCatalogs: true });
    renderOverview?.();
  });

  // ====================================================================
  // WHATSAPP NATIVO (BAILEYS EMBUTIDO - QR CODE & PAIRING CODE)
  // ====================================================================
  let baileysPollTimer = null;

  function renderBaileysState(data = {}) {
    integUiState.baileys = data;
    const status = data.status || 'disconnected';
    const badge = $('#baileys-status-badge');
    if (badge) {
      const labelMap = {
        connected: 'Conectado',
        qr_ready: 'Aguardando leitura do QR Code',
        connecting: 'Conectando ao WhatsApp…',
        logged_out: 'Sessão encerrada',
        error: 'Erro de conexão',
        disconnected: 'Desconectado'
      };
      const toneMap = {
        connected: 'ok',
        qr_ready: 'warn',
        connecting: 'warn',
        logged_out: 'err',
        error: 'err',
        disconnected: 'muted'
      };
      badge.textContent = labelMap[status] || status;
      badge.className = `integ-status-label is-${toneMap[status] || 'muted'}`;
    }
    if ($('#baileys-active-engine')) {
      $('#baileys-active-engine').textContent = data.activeEngine === 'baileys'
        ? 'Baileys Nativo (WebSocket)'
        : 'Evolution API (Externo)';
    }
    if ($('#baileys-engine-select') && data.activeEngine) {
      $('#baileys-engine-select').value = data.activeEngine;
    }
    if ($('#baileys-phone')) {
      $('#baileys-phone').textContent = data.phone ? `+${data.phone}${data.name ? ` (${data.name})` : ''}` : 'Não conectado';
    }
    if ($('#baileys-last-msg')) {
      $('#baileys-last-msg').textContent = data.lastMessageAt ? new Date(data.lastMessageAt).toLocaleString('pt-BR') : 'Nenhuma nesta sessão';
    }
    if ($('#baileys-msg-in')) $('#baileys-msg-in').textContent = String(data.stats?.messagesReceived || 0);
    if ($('#baileys-msg-out')) $('#baileys-msg-out').textContent = String(data.stats?.messagesSent || 0);
    if ($('#baileys-msg-filtered')) $('#baileys-msg-filtered').textContent = String(data.stats?.messagesFiltered || 0);
    if ($('#baileys-mem-stats')) {
      const rss = data.stats?.rssMb ? `${data.stats.rssMb} MB RSS` : '-';
      const sig = data.stats?.persistedSessions !== undefined ? ` · ${data.stats.persistedSessions} sessões / ${data.stats.ephemeralKeysInRam || 0} LRU` : '';
      $('#baileys-mem-stats').textContent = `${rss}${sig}`;
    }
    if ($('#baileys-error-box')) $('#baileys-error-box').textContent = data.lastError || '';
    if ($('#baileys-pair-code-display') && data.pairingCode) {
      $('#baileys-pair-code-display').textContent = `Código: ${data.pairingCode}`;
    }

    const qrBox = $('#baileys-qr-container');
    if (qrBox) {
      if (status === 'connected') {
        qrBox.innerHTML = `<div class="integ-qr-connected">
          <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>
          <strong>WhatsApp conectado via Baileys Nativo</strong>
          <span>+${runtimeEscape(data.phone || '')} · Eventos em tempo real ativos</span>
        </div>`;
      } else if (status === 'qr_ready' && data.qrDataUrl) {
        qrBox.innerHTML = `<img src="${runtimeEscape(data.qrDataUrl)}" alt="QR Code WhatsApp Baileys" class="integ-qr-img" />`;
      } else if (status === 'connecting') {
        qrBox.innerHTML = `<p class="muted">Negociando WebSocket com o WhatsApp… O QR Code aparecerá em instantes.</p>`;
      } else {
        qrBox.innerHTML = `<p class="muted">Clique em <strong>Conectar / QR Code</strong> para iniciar uma sessão Baileys diretamente na Lia.</p>`;
      }
    }

    updateIntegrationsKpis();

    if (state.view === 'integrations' && !baileysPollTimer) {
      baileysPollTimer = setInterval(() => {
        if (state.view !== 'integrations') {
          clearInterval(baileysPollTimer);
          baileysPollTimer = null;
          return;
        }
        window.loadBaileysPanel?.({ silent: true });
      }, 2500);
    }
  }

  window.loadBaileysPanel = async ({ silent = false } = {}) => {
    try {
      const data = await api('/api/dashboard/whatsapp/baileys');
      renderBaileysState(data);
    } catch (err) {
      if (!silent) setRuntimeFeedback('#baileys-feedback', `Erro ao consultar Baileys: ${err.message}`, true);
    }
  };

  $('#baileys-engine-select')?.addEventListener('change', async (e) => {
    try {
      const engine = e.target.value;
      const res = await api('/api/dashboard/whatsapp/baileys/engine', {
        method: 'POST',
        body: JSON.stringify({ engine })
      });
      renderBaileysState(res);
      showToast({ title: 'Motor atualizado', message: `Motor WhatsApp alterado para ${engine === 'baileys' ? 'Baileys Nativo' : 'Evolution API'}.`, type: 'success' });
    } catch (err) {
      setRuntimeFeedback('#baileys-feedback', `Erro ao alternar motor: ${err.message}`, true);
    }
  });

  $('#baileys-connect-btn')?.addEventListener('click', async () => {
    try {
      setRuntimeFeedback('#baileys-feedback', 'Iniciando socket Baileys e gerando QR Code…');
      const res = await api('/api/dashboard/whatsapp/baileys/connect', { method: 'POST', body: '{}' });
      renderBaileysState(res);
    } catch (err) {
      setRuntimeFeedback('#baileys-feedback', `Erro ao conectar Baileys: ${err.message}`, true);
    }
  });

  $('#baileys-disconnect-btn')?.addEventListener('click', async (e) => {
    if (!armInlineConfirm(e.currentTarget, 'Confirmar?')) return;
    try {
      const res = await api('/api/dashboard/whatsapp/baileys/disconnect', {
        method: 'POST',
        body: JSON.stringify({ logout: true })
      });
      renderBaileysState(res);
      showToast({ title: 'Sessão encerrada', message: 'Baileys Nativo desconectado com sucesso.', type: 'info' });
    } catch (err) {
      setRuntimeFeedback('#baileys-feedback', `Erro ao desconectar: ${err.message}`, true);
    }
  });

  $('#baileys-pair-btn')?.addEventListener('click', async () => {
    const phone = $('#baileys-pair-phone')?.value?.trim();
    if (!phone) {
      showToast({ title: 'Número obrigatório', message: 'Informe o número com DDI + DDD (ex: 5588999999999).', type: 'error' });
      return;
    }
    try {
      const res = await api('/api/dashboard/whatsapp/baileys/pair', {
        method: 'POST',
        body: JSON.stringify({ phone })
      });
      renderBaileysState(res);
      showToast({ title: 'Código gerado', message: `Digite ${res.pairingCode} em Aparelhos Conectados no WhatsApp.`, type: 'success' });
    } catch (err) {
      setRuntimeFeedback('#baileys-feedback', `Erro ao gerar código: ${err.message}`, true);
    }
  });
})();

const FUNNEL_STAGES = [
  { id: 'novo', label: 'Novo' },
  { id: 'em_atendimento', label: 'Em atendimento' },
  { id: 'agendado', label: 'Agendado' },
  { id: 'negociacao', label: 'Negociação' },
  { id: 'transferido', label: 'Transferido' },
  { id: 'fechado', label: 'Fechado' },
  { id: 'perdido', label: 'Perdido' },
];

const FUNNEL_STAGE_WEIGHTS = {
  novo: 0.1,
  em_atendimento: 0.25,
  agendado: 0.5,
  negociacao: 0.7,
  transferido: 0.4,
  fechado: 1,
  perdido: 0,
};

const LOSS_REASON_LABELS = {
  preco: 'Preço / Orçamento',
  concorrente: 'Fechou com concorrente',
  sem_retorno: 'Parou de responder',
  timing: 'Sem urgência / Adiou',
  escopo: 'Fora do escopo',
  outro: 'Outro motivo',
};

const formatBRL = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

let lastHandoffAlertCount = -1;
function playHandoffChime() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
    osc.connect(gain); gain.connect(ctx.destination);
    osc.start(); osc.stop(ctx.currentTime + 0.25);
  } catch {}
}

function syncSectorDropdowns(sectors = []) {
  state.customSectors = Array.isArray(sectors) ? sectors : [];
  const filterEls = [$('#crm-sector-filter'), $('#contacts-sector-filter'), $('#inicio-sector-filter')].filter(Boolean);
  const modalEl = $('#crm-sector');
  filterEls.forEach((filterEl) => {
    const cur = filterEl.value;
    filterEl.innerHTML = '<option value="">Todos os setores</option>' + state.customSectors.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
    filterEl.value = cur;
  });
  if (modalEl) {
    const cur = modalEl.value;
    modalEl.innerHTML = '<option value="">Sem setor</option>' + state.customSectors.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
    modalEl.value = cur;
  }
}

const funnelUiState = {
  filter: 'all',
  sort: 'recent',
  viewMode: 'board',
  draggingPhone: null,
};

const FUNNEL_STAGE_COLORS = {
  novo: '#6e7681',
  em_atendimento: '#325563',
  agendado: '#5c7c89',
  negociacao: '#e2a23b',
  transferido: '#c27834',
  fechado: '#4e8c6e',
  perdido: '#df5650',
};

async function moveLeadToStage(phone, stage) {
  if (!phone || !stage) return;
  const target = (state.sessions || []).find((s) => s.phone === phone);
  const prevStage = target?.funnelStage || 'novo';
  if (prevStage === stage) return;
  if (target) target.funnelStage = stage;
  renderFunnel();
  try {
    await api('/api/dashboard/funnel-stage', { method: 'POST', body: JSON.stringify({ phone, stage }) });
    const stLabel = FUNNEL_STAGES.find((s) => s.id === stage)?.label || stage;
    const nameLabel = target?.displayName || target?.clientName || target?.phoneFormatted || phone;
    showToast({ title: 'Etapa atualizada', message: `${nameLabel} movido para ${stLabel}.`, type: 'success' });
    renderContacts();
    try { if (typeof renderInicio === 'function') renderInicio(); } catch {}
  } catch (err) {
    if (target) target.funnelStage = prevStage;
    renderFunnel();
    showToast({ title: 'Erro ao mover lead', message: err?.message || 'Não foi possível atualizar a etapa.', type: 'error' });
  }
}

function leadScoreInfo(item) {
  if (item?.leadScore && typeof item.leadScore === 'object') {
    return item.leadScore;
  }
  const stage = item?.funnelStage || 'novo';
  if (stage === 'fechado') return { score: 100, temperature: 'quente', label: 'Ganho', signals: [] };
  if (stage === 'perdido') return { score: 0, temperature: 'frio', label: 'Perdido', signals: [] };
  const base = Number(item?.dealValue || 0) > 0 ? 55 : 25;
  return { score: base, temperature: base >= 65 ? 'quente' : (base >= 35 ? 'morno' : 'frio'), label: base >= 65 ? 'Quente' : (base >= 35 ? 'Morno' : 'Frio'), signals: [] };
}

function formatDatetimeLocalValue(isoStr) {
  if (!isoStr) return '';
  const d = new Date(isoStr);
  if (!Number.isFinite(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function renderFunnelSummary(leads) {
  const strip = $('#funnel-summary-strip');
  if (!strip) return;
  const totalLeads = leads.length;
  const closedLeads = leads.filter((s) => (s.funnelStage || 'novo') === 'fechado');
  const lostLeads = leads.filter((s) => (s.funnelStage || 'novo') === 'perdido');
  const openLeads = leads.filter((s) => !['fechado', 'perdido'].includes(s.funnelStage || 'novo'));
  const openVal = openLeads.reduce((acc, s) => acc + Number(s.dealValue || 0), 0);
  const weightedForecast = openLeads.reduce((acc, s) => acc + Number(s.dealValue || 0) * (FUNNEL_STAGE_WEIGHTS[s.funnelStage || 'novo'] ?? 0.2), 0);
  const closedVal = closedLeads.reduce((acc, s) => acc + Number(s.dealValue || 0), 0);
  const decided = closedLeads.length + lostLeads.length;
  const convRate = decided > 0 ? Math.round((closedLeads.length / decided) * 100) : (totalLeads > 0 ? Math.round((closedLeads.length / totalLeads) * 100) : 0);
  const hotLeads = openLeads.filter((s) => leadScoreInfo(s).temperature === 'quente');
  const overdueSlaCount = openLeads.filter((s) => s.sla?.overdue).length;
  const nowMs = Date.now();
  const dueFollowUps = openLeads.filter((s) => {
    const t = s.nextFollowUpAt ? Date.parse(s.nextFollowUpAt) : NaN;
    return Number.isFinite(t) && t <= nowMs + 12 * 3_600_000;
  }).length;
  const avgScore = openLeads.length
    ? Math.round(openLeads.reduce((acc, s) => acc + Number(leadScoreInfo(s).score || 0), 0) / openLeads.length)
    : 0;

  const segmentsHtml = totalLeads > 0
    ? FUNNEL_STAGES.map((st) => {
        const count = leads.filter((s) => (s.funnelStage || 'novo') === st.id).length;
        if (!count) return '';
        const pct = (count / totalLeads) * 100;
        return `<span class="funnel-bar-seg" style="width:${pct.toFixed(2)}%;background:${FUNNEL_STAGE_COLORS[st.id] || '#64748b'};" title="${esc(st.label)}: ${count} (${Math.round(pct)}%)"></span>`;
      }).join('')
    : '<span class="funnel-bar-empty"></span>';

  strip.innerHTML = `
    <div class="funnel-kpi-row funnel-kpi-row-5">
      <div class="funnel-kpi-item">
        <span class="funnel-kpi-label">Pipeline Ativo</span>
        <strong class="funnel-kpi-value mono-num">${esc(formatBRL(openVal))}</strong>
        <span class="funnel-kpi-sub">${openLeads.length} ${openLeads.length === 1 ? 'negócio aberto' : 'negócios abertos'}</span>
      </div>
      <div class="funnel-kpi-item">
        <span class="funnel-kpi-label">Previsão Ponderada</span>
        <strong class="funnel-kpi-value mono-num">${esc(formatBRL(weightedForecast))}</strong>
        <span class="funnel-kpi-sub">Ponderada por probabilidade da etapa</span>
      </div>
      <div class="funnel-kpi-item">
        <span class="funnel-kpi-label">Fechados · Conversão</span>
        <strong class="funnel-kpi-value is-accent mono-num">${esc(formatBRL(closedVal))}</strong>
        <span class="funnel-kpi-sub">${closedLeads.length} ganho(s) · ${lostLeads.length} perdido(s) · ${convRate}%</span>
      </div>
      <div class="funnel-kpi-item">
        <span class="funnel-kpi-label">Leads Quentes</span>
        <strong class="funnel-kpi-value mono-num">${hotLeads.length}</strong>
        <span class="funnel-kpi-sub">Score médio ativo: ${avgScore}/100</span>
      </div>
      <div class="funnel-kpi-item">
        <span class="funnel-kpi-label">SLA &amp; Follow-ups</span>
        <strong class="funnel-kpi-value mono-num${overdueSlaCount > 0 ? ' is-danger' : ''}">${overdueSlaCount + dueFollowUps}</strong>
        <span class="funnel-kpi-sub">${overdueSlaCount} SLA vencido · ${dueFollowUps} follow-up hoje</span>
      </div>
    </div>
    <div class="funnel-progress-bar" aria-hidden="true">${segmentsHtml}</div>
  `;
}

function renderFunnelDailyActions(leads) {
  const host = $('#funnel-actions-strip');
  if (!host) return;
  const nowMs = Date.now();
  const urgent = [];
  for (const s of leads) {
    const stage = s.funnelStage || 'novo';
    if (stage === 'fechado' || stage === 'perdido') continue;
    const score = leadScoreInfo(s);
    const fuMs = s.nextFollowUpAt ? Date.parse(s.nextFollowUpAt) : NaN;
    const fuOverdue = Number.isFinite(fuMs) && fuMs <= nowMs;
    const fuToday = Number.isFinite(fuMs) && fuMs > nowMs && fuMs <= nowMs + 12 * 3_600_000;
    if (s.human) {
      urgent.push({ s, priority: 100, tag: 'Transbordo', tone: 'danger', detail: s.handoffReason || 'Aguardando humano' });
    } else if (fuOverdue) {
      urgent.push({ s, priority: 90, tag: 'Follow-up vencido', tone: 'danger', detail: `Agendado para ${new Date(fuMs).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}` });
    } else if (s.sla?.overdue) {
      urgent.push({ s, priority: 80, tag: 'SLA vencido', tone: 'warn', detail: `${s.sla.idleHours}h sem avanço` });
    } else if (fuToday) {
      urgent.push({ s, priority: 70, tag: 'Follow-up hoje', tone: 'info', detail: `Às ${new Date(fuMs).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}` });
    } else if (score.temperature === 'quente' && Number(s.sla?.idleHours || 0) >= 2) {
      urgent.push({ s, priority: 65, tag: `Quente (${score.score})`, tone: 'hot', detail: score.signals?.[0] || 'Alta intenção de compra' });
    }
  }
  urgent.sort((a, b) => (b.priority - a.priority) || (Number(b.s.dealValue || 0) - Number(a.s.dealValue || 0)));
  if (!urgent.length) {
    host.classList.add('hidden');
    host.innerHTML = '';
    return;
  }
  host.classList.remove('hidden');
  host.innerHTML = `
    <div class="funnel-actions-head">
      <strong>Ações de Hoje (${urgent.length})</strong>
      <span>Priorizados por transbordo, SLA vencido, follow-ups programados e temperatura comercial</span>
    </div>
    <div class="funnel-actions-list">
      ${urgent.slice(0, 6).map(({ s, tag, tone, detail }) => {
        const dName = s.displayName || s.clientName || s.name || s.phoneFormatted || s.phone;
        const val = Number(s.dealValue || 0);
        return `<div class="funnel-action-row">
          <div class="funnel-action-main">
            <span class="crm-action-flag is-${esc(tone)}">${esc(tag)}</span>
            <strong>${esc(dName)}</strong>
            <span class="ops-muted">${esc(detail)}${s.assignee ? ` · Resp: ${esc(s.assignee)}` : ''}${val > 0 ? ` · ${esc(formatBRL(val))}` : ''}</span>
          </div>
          <div class="funnel-action-btns">
            <button type="button" class="btn-handoff btn-sm" data-crm-edit="${esc(s.phone)}">Ficha</button>
            <button type="button" class="btn-handoff btn-sm" data-open-chat="${esc(s.phone)}">Abrir chat</button>
          </div>
        </div>`;
      }).join('')}
    </div>`;

  host.querySelectorAll('[data-crm-edit]').forEach((btn) => {
    btn.onclick = () => openCrmModal(btn.getAttribute('data-crm-edit'), { tab: 'dados' });
  });
  host.querySelectorAll('[data-open-chat]').forEach((btn) => {
    btn.onclick = () => {
      const p = btn.getAttribute('data-open-chat');
      if (!p) return;
      state.selected = p;
      showView('inbox');
      renderList();
      renderChat();
    };
  });
}

function renderFunnel() {
  const board = $('#funnel-board');
  if (!board) return;
  const instDigits = String(state.activeInstancePhone || '').replace(/\D/g, '');
  const query = String($('#crm-search')?.value || '').trim().toLowerCase();
  const secFilter = String($('#crm-sector-filter')?.value || '').trim();
  const quickFilter = funnelUiState.filter || 'all';
  const sortMode = funnelUiState.sort || 'recent';

  const leads = (state.sessions || []).filter((s) => {
    if (s.origin === 'simulation' || s.isInternal || s.archived || s.notALead) return false;
    if (s.phoneFormatted === 'Canal Interno Copiloto') return false;
    const rawP = String(s.rawPhone || s.phone || '');
    if (/^[a-z0-9_]+_self$/i.test(rawP) || rawP === 'owner_self') return false;
    const digits = rawP.replace(/\D/g, '');
    if (instDigits && digits && digits === instDigits) return false;
    if (secFilter && (s.sectorId || '') !== secFilter) return false;
    if (quickFilter === 'hot' && leadScoreInfo(s).temperature !== 'quente') return false;
    if (quickFilter === 'sla' && !s.sla?.overdue) return false;
    if (quickFilter === 'valued' && !(Number(s.dealValue || 0) > 0)) return false;
    if (quickFilter === 'human' && !s.human) return false;
    if (quickFilter === 'bot' && s.human) return false;
    if (query) {
      const hay = [s.displayName, s.clientName, s.name, s.phoneFormatted, s.phone, s.preview, s.sectorId, s.assignee, s.lossReason, ...(s.tags || [])].join(' ').toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  const sortedLeads = [...leads].sort((a, b) => {
    if (sortMode === 'score_desc') {
      return (Number(leadScoreInfo(b).score || 0) - Number(leadScoreInfo(a).score || 0)) || (Number(b.dealValue || 0) - Number(a.dealValue || 0));
    }
    if (sortMode === 'value_desc') {
      return Number(b.dealValue || 0) - Number(a.dealValue || 0);
    }
    if (sortMode === 'name_asc') {
      const na = String(a.displayName || a.clientName || a.name || a.phone || '');
      const nb = String(b.displayName || b.clientName || b.name || b.phone || '');
      return na.localeCompare(nb, 'pt-BR');
    }
    return (Number(b.lastActivityTime || b.lastMessageAt || 0) - Number(a.lastActivityTime || a.lastMessageAt || 0));
  });

  const counter = $('#funnel-count');
  if (counter) counter.textContent = leads.length;
  const totalVal = leads.reduce((acc, s) => acc + Number(s.dealValue || 0), 0);
  const totalEl = $('#crm-total-value');
  if (totalEl) {
    const lbl = `${leads.length} ${leads.length === 1 ? 'lead' : 'leads'}`;
    totalEl.textContent = `${lbl} · ${formatBRL(totalVal)}`;
  }

  renderFunnelSummary(leads);
  renderFunnelDailyActions(leads);

  const handoffTotal = (state.sessions || []).filter(s => s.human).length;
  if (lastHandoffAlertCount >= 0 && handoffTotal > lastHandoffAlertCount) playHandoffChime();
  lastHandoffAlertCount = handoffTotal;

  // Table list mode
  if (funnelUiState.viewMode === 'table') {
    board.classList.add('is-table-mode');
    if (!sortedLeads.length) {
      board.innerHTML = `<div class="panel sectors-empty-state">
        <strong>Nenhum lead encontrado no funil</strong>
        <p>Cadastre um novo lead ou ajuste os filtros para visualizar suas oportunidades.</p>
        <button type="button" class="btn-handoff primary" id="funnel-empty-new-btn">Novo Lead</button>
      </div>`;
      $('#funnel-empty-new-btn')?.addEventListener('click', () => openCrmModal(null, { tab: 'dados' }));
      return;
    }

    board.innerHTML = `<div class="panel funnel-table-wrap">
      <table class="funnel-table">
        <thead>
          <tr>
            <th>Lead</th>
            <th>Score / SLA</th>
            <th>Etapa</th>
            <th>Responsável / Setor</th>
            <th>Atendimento</th>
            <th class="is-right">Valor</th>
            <th class="is-right">Ações</th>
          </tr>
        </thead>
        <tbody>
          ${sortedLeads.map((item) => {
            const dName = item.displayName || item.clientName || item.name || item.phoneFormatted || 'Contato';
            const fPhone = item.phoneFormatted || item.phone || '';
            const curStage = item.funnelStage || 'novo';
            const dealVal = Number(item.dealValue || 0);
            const score = leadScoreInfo(item);
            const lossLabel = item.lossReason ? (LOSS_REASON_LABELS[item.lossReason] || item.lossReason) : '';
            const opts = FUNNEL_STAGES.map((st) => `<option value="${st.id}"${st.id === curStage ? ' selected' : ''}>${st.label}</option>`).join('');
            return `<tr data-funnel-row="${esc(item.phone)}">
              <td>
                <div class="funnel-table-lead">
                  ${avatarHtml(item.phone, dName)}
                  <div class="funnel-table-lead-copy">
                    <strong>${esc(dName)}</strong>
                    <span>${esc(fPhone)}${lossLabel ? ` · Perda: ${esc(lossLabel)}` : ''}</span>
                  </div>
                </div>
              </td>
              <td>
                <div class="crm-score-cell">
                  <span class="crm-score-chip is-${esc(score.temperature)} mono-num">${esc(score.label)} ${score.score}</span>
                  ${item.sla?.overdue ? `<span class="crm-sla-flag">SLA ${item.sla.idleHours}h</span>` : ''}
                </div>
              </td>
              <td><select class="kanban-stage-select funnel-inline-stage" data-funnel-phone="${esc(item.phone)}" aria-label="Etapa de ${esc(dName)}">${opts}</select></td>
              <td><span class="funnel-table-muted">${esc(item.assignee || item.sectorId || 'Geral')}</span></td>
              <td><span class="sec-card-mode ${item.human ? 'is-human' : 'is-bot'}">${item.human ? 'Humano' : 'Lia IA'}</span></td>
              <td class="is-right"><strong class="funnel-table-value mono-num${dealVal > 0 ? '' : ' is-empty'}">${dealVal > 0 ? esc(formatBRL(dealVal)) : '—'}</strong></td>
              <td class="is-right">
                <div class="funnel-table-actions">
                  <button type="button" class="btn-handoff btn-sm" data-crm-edit="${esc(item.phone)}">Ficha</button>
                  <button type="button" class="btn-handoff btn-sm" data-open-chat="${esc(item.phone)}">Chat</button>
                </div>
              </td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>`;
  } else {
    board.classList.remove('is-table-mode');
    board.innerHTML = FUNNEL_STAGES.map((col) => {
      const items = sortedLeads.filter((s) => (s.funnelStage || 'novo') === col.id);
      const colSum = items.reduce((acc, s) => acc + Number(s.dealValue || 0), 0);
      const colAccent = FUNNEL_STAGE_COLORS[col.id] || '#64748b';
      const cardsHtml = items.length ? items.map((item) => {
        const dName = item.displayName || item.clientName || item.name || item.phoneFormatted || 'Contato';
        const fPhone = item.phoneFormatted || item.phone || '';
        const preview = item.preview || '';
        const dealVal = Number(item.dealValue || 0);
        const score = leadScoreInfo(item);
        const lossLabel = col.id === 'perdido' && item.lossReason ? (LOSS_REASON_LABELS[item.lossReason] || item.lossReason) : '';
        const tags = (item.tags || []).slice(0, 3);
        const metaItems = [
          `<span class="kanban-meta-mono">${esc(fPhone)}</span>`,
          item.assignee ? `<span>Resp: ${esc(item.assignee)}</span>` : (item.sectorId ? `<span>${esc(item.sectorId)}</span>` : ''),
          item.time ? `<span>${esc(item.time)}</span>` : '',
        ].filter(Boolean);
        const opts = FUNNEL_STAGES.map((st) => `<option value="${st.id}"${st.id === col.id ? ' selected' : ''}>${st.label}</option>`).join('');
        return `<article class="kanban-card${item.sla?.overdue ? ' is-sla-overdue' : ''}" draggable="true" data-kanban-phone="${esc(item.phone)}" data-kanban-stage="${esc(col.id)}">
          <div class="kanban-card-top">
            <div class="kanban-card-identity">
              ${avatarHtml(item.phone, dName)}
              <strong class="kanban-card-name" title="${esc(dName)}">${esc(dName)}</strong>
            </div>
            <span class="crm-score-chip is-${esc(score.temperature)} mono-num" title="${esc((score.signals || []).join(' · ') || 'Score comercial')}">${esc(score.label)} ${score.score}</span>
          </div>
          <div class="kanban-card-meta">${metaItems.join('<span class="kanban-meta-sep" aria-hidden="true">·</span>')}</div>
          ${item.sla?.overdue ? `<div class="crm-sla-flag">SLA vencido · ${item.sla.idleHours}h sem avanço</div>` : ''}
          ${lossLabel ? `<div class="crm-loss-tag">Motivo: ${esc(lossLabel)}</div>` : ''}
          ${preview ? `<div class="kanban-card-preview">${esc(preview)}</div>` : ''}
          ${(dealVal > 0 || tags.length) ? `<div class="kanban-card-signals">
            ${dealVal > 0 ? `<strong class="kanban-card-value mono-num">${esc(formatBRL(dealVal))}</strong>` : ''}
            ${tags.length ? `<span class="kanban-card-tags">${tags.map((t) => `#${esc(t)}`).join(' · ')}</span>` : ''}
          </div>` : ''}
          <div class="kanban-card-actions">
            <select class="kanban-stage-select" data-funnel-phone="${esc(item.phone)}" aria-label="Mover ${esc(dName)} de etapa">${opts}</select>
            <button type="button" class="btn-handoff btn-sm kanban-card-btn" data-crm-edit="${esc(item.phone)}">Ficha</button>
            <button type="button" class="btn-handoff btn-sm kanban-card-btn is-chat" data-open-chat="${esc(item.phone)}">Chat</button>
          </div>
        </article>`;
      }).join('') : `<div class="kanban-col-empty"><span>Arraste um lead para cá</span></div>`;

      return `<section class="kanban-col" data-kanban-col="${esc(col.id)}">
        <div class="kanban-col-bar" style="background:${colAccent};" aria-hidden="true"></div>
        <div class="kanban-col-head">
          <div class="kanban-col-title-group">
            <span class="kanban-col-title">${col.label}</span>
            <span class="kanban-col-count">${items.length}</span>
          </div>
          <div class="kanban-col-head-right">
            ${colSum > 0 ? `<span class="kanban-col-sum">${esc(formatBRL(colSum))}</span>` : ''}
            <button type="button" class="kanban-col-add" data-col-add="${esc(col.id)}" title="Adicionar lead em ${col.label}" aria-label="Adicionar lead em ${col.label}">+</button>
          </div>
        </div>
        <div class="kanban-cards" data-kanban-dropzone="${esc(col.id)}">${cardsHtml}</div>
      </section>`;
    }).join('');

    // Drag-and-drop handlers
    board.querySelectorAll('.kanban-card[draggable="true"]').forEach((card) => {
      const phone = card.getAttribute('data-kanban-phone');
      const item = sortedLeads.find((s) => s.phone === phone);

      card.addEventListener('dragstart', (e) => {
        funnelUiState.draggingPhone = phone;
        card.classList.add('is-dragging');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', phone || '');
        }
      });

      card.addEventListener('dragend', () => {
        funnelUiState.draggingPhone = null;
        card.classList.remove('is-dragging');
        board.querySelectorAll('.kanban-col.is-drop-target').forEach((c) => c.classList.remove('is-drop-target'));
      });

      card.addEventListener('dblclick', (e) => {
        if (e.target.closest('button, select')) return;
        if (phone) openCrmModal(phone, { tab: 'dados' });
      });

      card.addEventListener('contextmenu', (e) => {
        if (!item) return;
        e.preventDefault();
        openContactContextMenu(item, e.clientX, e.clientY);
      });
    });

    board.querySelectorAll('.kanban-col[data-kanban-col]').forEach((colEl) => {
      const targetStage = colEl.getAttribute('data-kanban-col');
      colEl.addEventListener('dragover', (e) => {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        colEl.classList.add('is-drop-target');
      });
      colEl.addEventListener('dragleave', (e) => {
        if (!colEl.contains(e.relatedTarget)) {
          colEl.classList.remove('is-drop-target');
        }
      });
      colEl.addEventListener('drop', (e) => {
        e.preventDefault();
        colEl.classList.remove('is-drop-target');
        const phone = e.dataTransfer?.getData('text/plain') || funnelUiState.draggingPhone;
        funnelUiState.draggingPhone = null;
        if (phone && targetStage) {
          moveLeadToStage(phone, targetStage);
        }
      });
    });

    board.querySelectorAll('[data-col-add]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openCrmModal(null, { tab: 'dados', initialStage: btn.getAttribute('data-col-add') || 'novo' });
      });
    });
  }

  board.querySelectorAll('[data-funnel-phone]').forEach((sel) => {
    sel.onchange = () => {
      const phone = sel.getAttribute('data-funnel-phone');
      moveLeadToStage(phone, sel.value);
    };
  });
  board.querySelectorAll('[data-crm-edit]').forEach((btn) => {
    btn.onclick = () => openCrmModal(btn.getAttribute('data-crm-edit'), { tab: 'dados' });
  });
  board.querySelectorAll('[data-open-chat]').forEach((btn) => {
    btn.onclick = () => {
      state.selected = btn.getAttribute('data-open-chat');
      document.querySelector('.nav-item[data-view="inbox"]')?.click();
    };
  });
}

$('#funnel-new-lead-btn')?.addEventListener('click', () => openCrmModal(null, { tab: 'dados' }));
$('#funnel-filter-tabs')?.addEventListener('click', (e) => {
  const btn = e.target.closest('.funnel-filter-btn');
  if (!btn) return;
  funnelUiState.filter = btn.dataset.funnelFilter || 'all';
  document.querySelectorAll('#funnel-filter-tabs .funnel-filter-btn').forEach((b) => {
    b.classList.toggle('active', b === btn);
  });
  renderFunnel();
});
$('#funnel-sort-select')?.addEventListener('change', (e) => {
  funnelUiState.sort = e.currentTarget.value || 'recent';
  renderFunnel();
});
$('#funnel-view-mode')?.addEventListener('click', (e) => {
  const btn = e.target.closest('.funnel-filter-btn');
  if (!btn) return;
  funnelUiState.viewMode = btn.dataset.funnelView || 'board';
  document.querySelectorAll('#funnel-view-mode .funnel-filter-btn').forEach((b) => {
    b.classList.toggle('active', b === btn);
  });
  renderFunnel();
});

async function loadKnowledgeBasesList(force = false) {
  if (!force && Array.isArray(state.knowledgeBases) && state.knowledgeBases.length) return state.knowledgeBases;
  try {
    const data = await api('/api/dashboard/knowledge-bases');
    state.knowledgeBases = Array.isArray(data?.knowledgeBases) ? data.knowledgeBases : [];
  } catch {
    state.knowledgeBases ||= [];
  }
  return state.knowledgeBases;
}

function renderCrmKbList(selectedIds = []) {
  const listEl = $('#crm-kb-list');
  if (!listEl) return;
  const selectedSet = new Set((Array.isArray(selectedIds) ? selectedIds : []).map(x => String(x || '').trim()).filter(Boolean));
  const bases = Array.isArray(state.knowledgeBases) ? state.knowledgeBases : [];
  if (!bases.length) {
    listEl.innerHTML = '<div class="ops-muted" style="font-size:12px;">Nenhuma base .md encontrada em data/knowledge-bases.</div>';
    return;
  }
  listEl.innerHTML = bases.map((kb) => `<label style="display:flex;align-items:flex-start;gap:8px;font-size:12px;padding:4px 0;cursor:pointer;">
    <input type="checkbox" class="crm-kb-cb" value="${esc(kb.id)}"${selectedSet.has(kb.id) ? ' checked' : ''} />
    <span><strong>${esc(kb.title || kb.id)}</strong> <span class="ops-muted">(${esc(kb.id)}.md · v${esc(kb.version || '1.0')})</span></span>
  </label>`).join('');
  listEl.querySelectorAll('.crm-kb-cb').forEach((cb) => {
    cb.addEventListener('change', () => {
      const anyChecked = [...listEl.querySelectorAll('.crm-kb-cb:checked')].length > 0;
      if (anyChecked && $('#crm-support-mode')) $('#crm-support-mode').checked = true;
    });
  });
}

const crmUiState = {
  activeTab: 'dados',
  tags: [],
  deleteArmed: false,
  quickFilter: 'all',
  fichaDeleteArmedPhone: null,
};

const CRM_CONTACT_PRESETS = {
  lead: {
    funnelStage: 'novo',
    notALead: false,
    supportModeEnabled: false,
    tags: ['lead'],
    aiContext: 'Qualifique a necessidade do cliente e conduza para proposta ou agendamento.',
  },
  cliente: {
    funnelStage: 'fechado',
    notALead: false,
    supportModeEnabled: false,
    tags: ['cliente'],
    aiContext: 'Cliente ativo — priorize respostas rápidas e acompanhamento consultivo.',
  },
  suporte: {
    funnelStage: 'em_atendimento',
    notALead: false,
    supportModeEnabled: true,
    tags: ['suporte'],
    aiContext: 'Consulte a base de suporte vinculada para orientar o cliente com precisão passo a passo.',
  },
  interno: {
    funnelStage: 'novo',
    notALead: true,
    supportModeEnabled: false,
    tags: ['interno'],
    aiContext: 'Contato interno ou parceiro — não aplicar fluxo comercial nem follow-ups automáticos.',
  },
};

function renderCrmTagChips() {
  const preview = $('#crm-tags-preview');
  const hidden = $('#crm-tags');
  const countEl = $('#crm-tags-count');
  const list = crmUiState.tags;
  if (hidden) hidden.value = list.join(', ');
  if (countEl) countEl.textContent = `${list.length} ${list.length === 1 ? 'tag' : 'tags'}`;
  if (!preview) return;
  if (!list.length) {
    preview.innerHTML = '<span class="sec-kw-empty">Nenhuma tag adicionada ainda</span>';
    return;
  }
  preview.innerHTML = list.map((tag, idx) => `<span class="sec-kw-chip"><span>${esc(tag)}</span><button type="button" class="sec-kw-remove" data-crm-tag-del="${idx}" aria-label="Remover tag ${esc(tag)}">×</button></span>`).join('');
  preview.querySelectorAll('[data-crm-tag-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.crmTagDel);
      if (Number.isInteger(idx) && idx >= 0) {
        crmUiState.tags.splice(idx, 1);
        renderCrmTagChips();
      }
    });
  });
}

function addCrmTagsFromInput(raw) {
  const parts = String(raw || '').split(',').map((s) => s.trim().slice(0, 40)).filter(Boolean);
  if (!parts.length) return;
  const existing = new Set(crmUiState.tags.map((t) => t.toLowerCase()));
  for (const part of parts) {
    if (crmUiState.tags.length >= 30) break;
    if (!existing.has(part.toLowerCase())) {
      crmUiState.tags.push(part);
      existing.add(part.toLowerCase());
    }
  }
  renderCrmTagChips();
}

function updateCrmAiContextCounter() {
  const el = $('#crm-ai-context');
  const counter = $('#crm-ai-context-count');
  if (el && counter) {
    counter.textContent = `${el.value.length} / 2000`;
  }
}

function setCrmModalTab(tabName) {
  crmUiState.activeTab = tabName || 'dados';
  document.querySelectorAll('#crm-modal-tabs .sector-tab-btn').forEach((btn) => {
    const isAct = btn.dataset.crmTab === crmUiState.activeTab;
    btn.classList.toggle('active', isAct);
    btn.setAttribute('aria-selected', String(isAct));
  });
  document.querySelectorAll('#crm-lead-modal .sector-tab-pane').forEach((pane) => {
    pane.classList.toggle('hidden', pane.dataset.crmPane !== crmUiState.activeTab);
  });
  const isImportTab = crmUiState.activeTab === 'importar';
  const saveBtn = $('#crm-save-btn');
  const cancelBtn = $('#crm-cancel-btn');
  if (saveBtn) saveBtn.classList.toggle('hidden', isImportTab);
  if (cancelBtn) cancelBtn.textContent = isImportTab ? 'Fechar' : 'Cancelar';
}

function closeCrmModal() {
  $('#crm-lead-modal')?.classList.add('hidden');
  crmUiState.deleteArmed = false;
  const delBtn = $('#crm-delete-btn');
  if (delBtn) delBtn.textContent = 'Excluir Contato';
}

async function openCrmModal(phone, { tab = 'dados', initialStage = '' } = {}) {
  const isCreate = !phone;
  const item = isCreate ? {} : ((state.sessions || []).find((s) => s.phone === phone) || {});
  if (!isCreate && !item.phone) return;

  crmUiState.deleteArmed = false;
  if ($('#crm-mode')) $('#crm-mode').value = isCreate ? 'create' : 'edit';
  if ($('#crm-phone')) $('#crm-phone').value = item.phone || '';
  if ($('#crm-phone-input')) {
    $('#crm-phone-input').value = item.phone || '';
    $('#crm-phone-input').readOnly = !isCreate;
  }
  if ($('#crm-phone-hint')) {
    $('#crm-phone-hint').textContent = isCreate
      ? 'Informe apenas dígitos com DDI e DDD (ex.: 5585999991111)'
      : 'Telefone fixo para manter vínculo com o histórico de conversas';
  }
  if ($('#crm-presets-wrap')) $('#crm-presets-wrap').classList.toggle('hidden', !isCreate);
  if ($('#crm-delete-btn')) {
    $('#crm-delete-btn').classList.toggle('hidden', isCreate);
    $('#crm-delete-btn').textContent = 'Excluir Contato';
  }
  if ($('#crm-save-btn')) {
    $('#crm-save-btn').textContent = isCreate ? 'Cadastrar Contato' : 'Salvar Alterações';
  }
  const titleLabel = item.displayName || item.clientName || item.phoneFormatted || item.phone;
  if ($('#crm-modal-title')) {
    $('#crm-modal-title').textContent = tab === 'importar'
      ? 'Importar Contatos'
      : (isCreate ? 'Novo Contato' : `Configurar Contato · ${titleLabel}`);
  }
  if ($('#crm-modal-subtitle')) {
    $('#crm-modal-subtitle').textContent = tab === 'importar'
      ? 'Sincronize via Google Contatos ou importe arquivos CSV, vCard (.vcf) e JSON'
      : (isCreate
        ? 'Cadastre dados principais, tags, etapa no funil e instruções personalizadas para a Lia'
        : `${item.phoneFormatted || item.phone} · Ajuste ficha, tags, suporte (.md) e contexto da IA`);
  }

  if ($('#crm-name')) $('#crm-name').value = item.clientName || item.name || '';
  if ($('#crm-email')) $('#crm-email').value = item.email || '';
  if ($('#crm-value')) $('#crm-value').value = item.dealValue || '';
  if ($('#crm-sector')) $('#crm-sector').value = item.sectorId || '';
  const initialStageVal = item.funnelStage || initialStage || 'novo';
  if ($('#crm-stage')) $('#crm-stage').value = initialStageVal;
  if ($('#crm-assignee')) $('#crm-assignee').value = item.assignee || '';
  if ($('#crm-next-followup')) $('#crm-next-followup').value = formatDatetimeLocalValue(item.nextFollowUpAt);
  if ($('#crm-loss-reason')) $('#crm-loss-reason').value = item.lossReason || '';
  if ($('#crm-loss-reason-wrap')) $('#crm-loss-reason-wrap').classList.toggle('hidden', initialStageVal !== 'perdido');
  if ($('#crm-tag-add')) $('#crm-tag-add').value = '';
  crmUiState.tags = Array.isArray(item.tags) ? [...item.tags] : [];
  renderCrmTagChips();

  const memBox = $('#crm-client-memory-box');
  if (memBox) {
    const mem = item.clientMemory && typeof item.clientMemory === 'object' ? item.clientMemory : null;
    const rows = [];
    if (mem?.company) rows.push(`<div><span>Empresa:</span> <strong>${esc(mem.company)}</strong></div>`);
    if (mem?.lastNeed) rows.push(`<div><span>Necessidade:</span> <strong>${esc(mem.lastNeed)}</strong></div>`);
    if (Array.isArray(mem?.interests) && mem.interests.length) rows.push(`<div><span>Interesses:</span> <strong>${esc(mem.interests.join(', '))}</strong></div>`);
    if (Array.isArray(mem?.preferences) && mem.preferences.length) rows.push(`<div><span>Preferências:</span> <strong>${esc(mem.preferences.join(', '))}</strong></div>`);
    if (Array.isArray(mem?.objections) && mem.objections.length) rows.push(`<div><span>Objeções:</span> <strong>${esc(mem.objections.join(', '))}</strong></div>`);
    if (rows.length) {
      memBox.classList.remove('hidden');
      memBox.innerHTML = `<div class="crm-memory-head"><strong>Memória Estruturada da Lia</strong><span>Extraída automaticamente das conversas</span></div><div class="crm-memory-grid">${rows.join('')}</div>`;
    } else {
      memBox.classList.add('hidden');
      memBox.innerHTML = '';
    }
  }

  if ($('#crm-ai-context')) $('#crm-ai-context').value = item.aiContext || '';
  updateCrmAiContextCounter();
  if ($('#crm-not-a-lead')) $('#crm-not-a-lead').checked = Boolean(item.notALead);
  const initialKbIds = [...new Set([
    ...(Array.isArray(item.knowledgeBaseIds) ? item.knowledgeBaseIds : []),
    ...(item.knowledgeBaseId ? [item.knowledgeBaseId] : [])
  ].filter(Boolean))];
  if ($('#crm-support-mode')) $('#crm-support-mode').checked = Boolean(item.supportModeEnabled || initialKbIds.length);
  if ($('#crm-notes')) $('#crm-notes').value = item.notes || '';
  if ($('#crm-custom-fields')) {
    const cf = item.customFields && typeof item.customFields === 'object' ? item.customFields : {};
    $('#crm-custom-fields').value = Object.entries(cf).map(([k, v]) => `${k}=${v}`).join('\n');
  }

  setCrmModalTab(tab);
  $('#crm-lead-modal')?.classList.remove('hidden');
  if (tab === 'dados') {
    setTimeout(() => (isCreate ? $('#crm-phone-input') : $('#crm-name'))?.focus(), 40);
  }
  await loadKnowledgeBasesList();
  renderCrmKbList(initialKbIds);
}

$('#crm-modal-tabs')?.addEventListener('click', (e) => {
  const btn = e.target.closest('.sector-tab-btn');
  if (!btn) return;
  setCrmModalTab(btn.dataset.crmTab);
});

$('#crm-presets-row')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-crm-preset]');
  if (!btn) return;
  const preset = CRM_CONTACT_PRESETS[btn.dataset.crmPreset];
  if (!preset) return;
  if ($('#crm-stage')) $('#crm-stage').value = preset.funnelStage;
  if ($('#crm-not-a-lead')) $('#crm-not-a-lead').checked = Boolean(preset.notALead);
  if ($('#crm-support-mode')) $('#crm-support-mode').checked = Boolean(preset.supportModeEnabled);
  if ($('#crm-ai-context') && !$('#crm-ai-context').value.trim()) {
    $('#crm-ai-context').value = preset.aiContext;
    updateCrmAiContextCounter();
  }
  addCrmTagsFromInput((preset.tags || []).join(','));
  showToast({ title: 'Perfil aplicado', message: 'Ajuste os campos e clique em Cadastrar Contato.', type: 'success' });
});

$('#crm-tag-add-btn')?.addEventListener('click', () => {
  const inp = $('#crm-tag-add');
  if (!inp) return;
  addCrmTagsFromInput(inp.value);
  inp.value = '';
  inp.focus();
});

$('#crm-tag-add')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ',') {
    e.preventDefault();
    const inp = e.currentTarget;
    addCrmTagsFromInput(inp.value);
    inp.value = '';
  }
});

$('#crm-tag-suggestions')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-crm-tag-quick]');
  if (!btn) return;
  addCrmTagsFromInput(btn.dataset.crmTagQuick);
});

$('#crm-ai-context')?.addEventListener('input', updateCrmAiContextCounter);

$('#crm-context-helpers')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-crm-snippet]');
  const ta = $('#crm-ai-context');
  if (!btn || !ta) return;
  const snippet = btn.dataset.crmSnippet || '';
  if (!snippet) return;
  const cur = ta.value.trim();
  ta.value = cur ? `${cur}\n${snippet}` : snippet;
  updateCrmAiContextCounter();
  ta.focus();
});

$('#crm-kb-upload-btn')?.addEventListener('click', () => $('#crm-kb-file-input')?.click());
$('#crm-kb-file-input')?.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    const content = await file.text();
    const currentChecked = [...document.querySelectorAll('#crm-kb-list .crm-kb-cb:checked')].map(el => el.value);
    const baseId = file.name.replace(/\.(md|markdown|txt)$/i, '');
    const res = await api('/api/dashboard/knowledge-bases', { method: 'POST', body: JSON.stringify({ id: baseId, content }) });
    state.knowledgeBases = Array.isArray(res?.knowledgeBases) ? res.knowledgeBases : state.knowledgeBases;
    const newId = res?.id || baseId;
    renderCrmKbList([...new Set([...currentChecked, newId])]);
    if ($('#crm-support-mode')) $('#crm-support-mode').checked = true;
    showToast({ title: 'Base .md Adicionada', message: `${newId}.md vinculada ao contato.`, type: 'success' });
  } catch (err) {
    showToast({ title: 'Erro ao enviar .md', message: err.message, type: 'error' });
  }
});
$('#crm-close-btn')?.addEventListener('click', closeCrmModal);
$('#crm-cancel-btn')?.addEventListener('click', closeCrmModal);
$('#crm-lead-modal')?.addEventListener('click', (e) => {
  if (e.target.id === 'crm-lead-modal') closeCrmModal();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('#crm-lead-modal')?.classList.contains('hidden')) {
    closeCrmModal();
  }
});
$('#crm-search')?.addEventListener('input', () => renderFunnel());
$('#crm-sector-filter')?.addEventListener('change', () => renderFunnel());
$('#crm-stage')?.addEventListener('change', (e) => {
  $('#crm-loss-reason-wrap')?.classList.toggle('hidden', e.target.value !== 'perdido');
});
$('#crm-save-btn')?.addEventListener('click', async () => {
  const btn = $('#crm-save-btn');
  const pendingTag = $('#crm-tag-add')?.value?.trim();
  if (pendingTag) {
    addCrmTagsFromInput(pendingTag);
    $('#crm-tag-add').value = '';
  }
  const isCreate = $('#crm-mode')?.value === 'create';
  const phone = (isCreate ? $('#crm-phone-input')?.value : $('#crm-phone')?.value)?.trim();
  if (!phone) {
    setCrmModalTab('dados');
    $('#crm-phone-input')?.focus();
    showToast({ title: 'Telefone obrigatório', message: 'Informe o número com DDI+DDD (ex: 5585999991111).', type: 'error' });
    return;
  }
  const selectedKbIds = [...document.querySelectorAll('#crm-kb-list .crm-kb-cb:checked')].map(el => el.value).filter(Boolean);
  const nextFollowUpRaw = String($('#crm-next-followup')?.value || '').trim();
  const nextFollowUpAt = nextFollowUpRaw ? new Date(nextFollowUpRaw).toISOString() : '';
  const payload = {
    phone,
    create: isCreate,
    clientName: $('#crm-name')?.value || '',
    email: $('#crm-email')?.value || '',
    dealValue: $('#crm-value')?.value || 0,
    sectorId: $('#crm-sector')?.value || '',
    funnelStage: $('#crm-stage')?.value || 'novo',
    assignee: $('#crm-assignee')?.value || '',
    lossReason: $('#crm-stage')?.value === 'perdido' ? ($('#crm-loss-reason')?.value || '') : '',
    nextFollowUpAt,
    tags: crmUiState.tags.join(', '),
    aiContext: $('#crm-ai-context')?.value || '',
    notALead: Boolean($('#crm-not-a-lead')?.checked),
    knowledgeBaseIds: selectedKbIds,
    knowledgeBaseId: selectedKbIds[0] || null,
    supportModeEnabled: Boolean($('#crm-support-mode')?.checked || selectedKbIds.length),
    notes: $('#crm-notes')?.value || '',
    customFields: Object.fromEntries(
      String($('#crm-custom-fields')?.value || '').split('\n')
        .map(line => line.split('='))
        .filter(([k, ...v]) => k && k.trim() && v.length)
        .map(([k, ...v]) => [k.trim(), v.join('=').trim()])
    ),
  };
  const origLabel = btn?.textContent || 'Salvar Alterações';
  if (btn) { btn.disabled = true; btn.textContent = 'Salvando…'; }
  try {
    const res = await api('/api/dashboard/crm-contact', { method: 'POST', body: JSON.stringify(payload) });
    const savedPhone = res?.phone || phone;
    const savedSession = res?.session;
    state.sessions = Array.isArray(state.sessions) ? state.sessions : [];
    const target = state.sessions.find((s) => s.phone === savedPhone);
    if (target) {
      Object.assign(target, savedSession || {
        ...payload,
        phone: savedPhone,
        displayName: payload.clientName || target.displayName,
        dealValue: Number(payload.dealValue || 0),
        tags: [...crmUiState.tags]
      });
    } else if (savedSession) {
      state.sessions.unshift(savedSession);
    } else {
      await refresh({ background: true }).catch(() => {});
    }
    selectedContactPhone = savedPhone;
    closeCrmModal();
    renderList();
    renderFunnel();
    renderContacts();
    showToast({ title: isCreate ? 'Contato Cadastrado' : 'Ficha Atualizada', message: payload.clientName || savedPhone, type: 'success' });
  } catch (err) {
    showToast({ title: 'Erro ao salvar contato', message: err?.message || 'Verifique o telefone informado (DDI+DDD).', type: 'error' });
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = origLabel; }
  }
});
async function deleteContactByPhone(phone, { skipConfirm = false } = {}) {
  if (!phone) return;
  const item = (state.sessions || []).find((s) => s.phone === phone);
  const label = item?.displayName || item?.clientName || item?.phoneFormatted || phone;
  if (!skipConfirm && !window.confirm(`Excluir o contato "${label}" do CRM?`)) return;
  await api(`/api/dashboard/crm-contact?phone=${encodeURIComponent(phone)}`, { method: 'DELETE' });
  state.sessions = (state.sessions || []).filter((s) => s.phone !== phone);
  if (selectedContactPhone === phone) selectedContactPhone = null;
  crmUiState.fichaDeleteArmedPhone = null;
  closeCrmModal();
  renderFunnel();
  renderContacts();
  showToast({ title: 'Contato Excluído', message: label, type: 'success' });
}
$('#crm-delete-btn')?.addEventListener('click', async () => {
  const btn = $('#crm-delete-btn');
  const phone = $('#crm-phone')?.value;
  if (!phone) return;
  if (!crmUiState.deleteArmed) {
    crmUiState.deleteArmed = true;
    if (btn) btn.textContent = 'Confirmar exclusão?';
    setTimeout(() => {
      if (crmUiState.deleteArmed) {
        crmUiState.deleteArmed = false;
        if (btn) btn.textContent = 'Excluir Contato';
      }
    }, 4500);
    return;
  }
  try {
    await deleteContactByPhone(phone, { skipConfirm: true });
  } catch (e) {
    showToast({ title: 'Erro ao excluir', message: e.message, type: 'error' });
  }
});
$('#refresh-funnel')?.addEventListener('click', () => refresh().catch(() => {}));

let selectedContactPhone = null;

function openContactContextMenu(item, x, y) {
  if (!item) return;
  const displayTitle = item.displayName || item.clientName || item.name || item.phoneFormatted || item.phone;
  const cleanNum = String(item.phone || '').replace(/\D/g, '');
  openAppleContextMenu({
    x,
    y,
    header: displayTitle,
    items: [
      {
        label: 'Ver / Editar Ficha Técnica',
        icon: `<svg width="15" height="15" viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>`,
        action: () => openCrmModal(item.phone)
      },
      {
        label: 'Abrir Conversa no Inbox',
        icon: `<svg width="15" height="15" viewBox="0 0 24 24"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>`,
        action: () => {
          state.selected = item.phone;
          showView('inbox');
        }
      },
      ...(cleanNum ? [{
        label: 'Abrir no WhatsApp (wa.me)',
        icon: `<svg width="15" height="15" viewBox="0 0 24 24"><path d="M7 17 17 7"/><path d="M7 7h10v10"/></svg>`,
        action: () => window.open(`https://wa.me/${cleanNum}`, '_blank', 'noopener')
      }] : []),
      {
        label: item.human ? 'Reativar Lia (Automático)' : 'Assumir Atendimento Humano',
        icon: `<svg width="15" height="15" viewBox="0 0 24 24"><path d="M16 3h5v5"/><path d="M4 20 21 3"/></svg>`,
        action: async () => {
          const mode = item.human ? 'bot' : 'human';
          await api('/api/dashboard/mode', { method: 'POST', body: JSON.stringify({ phone: item.phone, mode }) });
          item.human = mode === 'human';
          renderContacts();
          showToast({ title: mode === 'bot' ? 'Lia Reativada' : 'Atendimento Humano', message: `${displayTitle} atualizado.`, type: 'success' });
        }
      },
      {
        label: 'Copiar Telefone',
        icon: `<svg width="15" height="15" viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
        action: () => {
          navigator.clipboard?.writeText(item.phoneFormatted || item.phone);
          showToast({ title: 'Telefone Copiado', message: item.phoneFormatted || item.phone, type: 'success' });
        }
      },
      {
        label: item.notALead ? 'Marcar como Lead' : 'Marcar como Não é lead',
        icon: `<svg width="15" height="15" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/></svg>`,
        action: async () => {
          const next = !item.notALead;
          await api('/api/dashboard/crm-contact', { method: 'POST', body: JSON.stringify({ phone: item.phone, notALead: next }) });
          item.notALead = next;
          renderFunnel();
          renderContacts();
          showToast({ title: next ? 'Marcado como Não é lead' : 'Marcado como Lead', message: displayTitle, type: 'success' });
        }
      },
      {
        label: 'Exportar Transcrição (.txt)',
        icon: `<svg width="15" height="15" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
        action: () => exportConversationTranscript(item)
      },
      { divider: true },
      {
        label: 'Excluir Contato',
        danger: true,
        icon: `<svg width="15" height="15" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/></svg>`,
        action: () => deleteContactByPhone(item.phone).catch((e) => showToast({ title: 'Erro ao excluir', message: e.message, type: 'error' }))
      }
    ]
  });
}

function renderContactFicha(item) {
  const panel = $('#contact-detail-panel');
  if (!panel) return;
  if (!item) {
    panel.innerHTML = `
      <div class="cdf-empty">
        <div class="cdf-empty-icon" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <rect x="3" y="4" width="18" height="16" rx="2"/>
            <circle cx="9" cy="10" r="2"/>
            <path d="M6.5 16a3.5 3.5 0 0 1 5 0"/>
            <line x1="14" y1="9" x2="18" y2="9"/>
            <line x1="14" y1="13" x2="18" y2="13"/>
          </svg>
        </div>
        <strong class="cdf-empty-title">Nenhum contato selecionado</strong>
        <p class="cdf-empty-text">Selecione um contato na lista ao lado para visualizar a ficha técnica completa ou clique com o botão direito para abrir as ações rápidas.</p>
      </div>
    `;
    return;
  }

  const dName = item.displayName || item.clientName || item.name || 'Contato';
  const fPhone = item.phoneFormatted || item.phone || '';
  const cleanNum = String(item.phone || '').replace(/\D/g, '');
  const stageObj = FUNNEL_STAGES.find((st) => st.id === (item.funnelStage || 'novo'));
  const stageLabel = stageObj ? stageObj.label : (item.funnelStage || 'Novo');
  const dealVal = Number(item.dealValue || 0);
  const kbList = item.knowledgeBaseIds?.length
    ? item.knowledgeBaseIds
    : (item.knowledgeBaseId ? [item.knowledgeBaseId] : []);
  const supportLabel = kbList.length
    ? kbList.map((id) => `${id}.md`).join(', ')
    : (item.supportModeEnabled ? 'Ativo (sem base)' : 'Desativado');

  const tagsHtml = (item.tags || []).length
    ? (item.tags || []).map((t) => `<span class="cdf-tag-chip">${esc(t)}</span>`).join('')
    : '<span class="cdf-muted-inline">Nenhuma tag atribuída</span>';

  const hasAiContext = Boolean((item.aiContext || '').trim());
  const hasNotes = Boolean((item.notes || '').trim());

  const specRow = (label, value, extraClass = '') => {
    const isEmpty = !value || value === '—';
    return `
      <div class="cdf-spec-row">
        <span class="cdf-spec-label">${label}</span>
        <strong class="cdf-spec-value${isEmpty ? ' is-empty' : ''}${extraClass ? ` ${extraClass}` : ''}">${esc(value || '—')}</strong>
      </div>
    `;
  };

  panel.innerHTML = `
    <div class="cdf-header">
      <div class="cdf-header-top">
        <div class="cdf-identity">
          ${avatarHtml(item.phone, dName)}
          <div class="cdf-identity-copy">
            <h3 class="cdf-name" title="${esc(dName)}">${esc(dName)}</h3>
            <span class="cdf-phone">${esc(fPhone)}</span>
          </div>
        </div>
        <div class="cdf-header-actions">
          <button type="button" class="btn-handoff primary cdf-edit-btn" id="ficha-edit-btn">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>
            <span>Editar</span>
          </button>
          <button type="button" class="icon-btn cdf-ctx-btn" id="ficha-ctx-btn" title="Menu de contexto" aria-label="Menu de contexto">⋮</button>
        </div>
      </div>
      ${dealVal > 0 ? `<div class="cdf-status-strip"><span class="cdf-chip is-value">${esc(formatBRL(dealVal))}</span></div>` : ''}
    </div>

    <div class="cdf-body">
      <section class="cdf-section">
        <h4 class="cdf-section-title">Ficha Técnica</h4>
        <div class="cdf-specs-card">
          ${specRow('Nome Completo', item.clientName || item.displayName || '')}
          ${specRow('E-mail', item.email || '')}
          ${specRow('Etapa do Funil', stageLabel)}
          ${specRow('Setor', item.sectorId || 'Geral')}
          ${specRow('Valor Negociado', dealVal > 0 ? formatBRL(dealVal) : '', dealVal > 0 ? 'is-accent' : '')}
          ${specRow('Modo', item.human ? 'Atendimento Humano' : 'Lia (Automático)')}
          ${specRow('Classificação', item.notALead ? 'Não é lead' : 'Lead / Cliente')}
          ${specRow('Suporte (.md)', supportLabel)}
          ${specRow('Origem', item.origin === 'simulation' ? 'Simulador' : 'WhatsApp Real')}
          ${specRow('Última Atividade', item.time || 'agora')}
        </div>
      </section>

      <section class="cdf-section">
        <h4 class="cdf-section-title">Tags</h4>
        <div class="cdf-tags">${tagsHtml}</div>
      </section>

      <section class="cdf-section">
        <h4 class="cdf-section-title">Contexto para a Lia</h4>
        <div class="cdf-note-box${hasAiContext ? '' : ' is-placeholder'}">${esc(hasAiContext ? item.aiContext : 'Nenhum contexto específico definido. Clique em "Editar" para orientar a Lia sobre como atender este contato.')}</div>
      </section>

      <section class="cdf-section">
        <h4 class="cdf-section-title">Observações</h4>
        <div class="cdf-note-box${hasNotes ? '' : ' is-placeholder'}">${esc(hasNotes ? item.notes : 'Nenhuma observação registrada.')}</div>
      </section>
    </div>

    <div class="cdf-footer">
      <button type="button" class="btn-handoff primary cdf-btn-primary" id="ficha-open-inbox-btn">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
        <span>Abrir Conversa</span>
      </button>
      <div class="cdf-footer-secondary">
        ${cleanNum ? `<a href="https://wa.me/${cleanNum}" target="_blank" rel="noopener" class="btn-handoff cdf-btn-wa">WhatsApp ↗</a>` : ''}
        <button type="button" class="btn-handoff cdf-btn-danger" id="ficha-delete-btn" title="Excluir contato">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>
          <span>Excluir</span>
        </button>
      </div>
    </div>
  `;
  $('#ficha-edit-btn')?.addEventListener('click', () => openCrmModal(item.phone, { tab: 'dados' }));
  $('#ficha-delete-btn')?.addEventListener('click', () => {
    const delBtn = $('#ficha-delete-btn');
    if (crmUiState.fichaDeleteArmedPhone !== item.phone) {
      crmUiState.fichaDeleteArmedPhone = item.phone;
      if (delBtn) delBtn.innerHTML = '<span>Confirmar?</span>';
      setTimeout(() => {
        if (crmUiState.fichaDeleteArmedPhone === item.phone) {
          crmUiState.fichaDeleteArmedPhone = null;
          if (delBtn && document.body.contains(delBtn)) {
            delBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg><span>Excluir</span>';
          }
        }
      }, 4500);
      return;
    }
    deleteContactByPhone(item.phone, { skipConfirm: true }).catch((e) => showToast({ title: 'Erro ao excluir', message: e.message, type: 'error' }));
  });
  $('#ficha-open-inbox-btn')?.addEventListener('click', () => {
    state.selected = item.phone;
    showView('inbox');
  });
  $('#ficha-ctx-btn')?.addEventListener('click', (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    openContactContextMenu(item, r.left, r.bottom + 6);
  });
}

function renderContacts() {
  const listEl = $('#contacts-list');
  if (!listEl) return;
  const instDigits = String(state.activeInstancePhone || '').replace(/\D/g, '');
  const q = ($('#contacts-search')?.value || '').trim().toLowerCase();
  const stageFilter = $('#contacts-stage-filter')?.value || '';
  const secFilter = $('#contacts-sector-filter')?.value || '';
  const quickFilter = crmUiState.quickFilter || 'all';

  const allContacts = (state.sessions || []).filter((s) => {
    if (instDigits && String(s.phone || '').replace(/\D/g, '') === instDigits) return false;
    if (s.archived) return false;
    return true;
  });

  const counterBadge = $('#contacts-count');
  if (counterBadge) counterBadge.textContent = allContacts.length;

  const filtered = allContacts.filter((s) => {
    if (stageFilter && (s.funnelStage || 'novo') !== stageFilter) return false;
    if (secFilter && (s.sectorId || '') !== secFilter) return false;
    if (quickFilter === 'leads' && s.notALead) return false;
    if (quickFilter === 'human' && !s.human) return false;
    if (quickFilter === 'bot' && s.human) return false;
    if (quickFilter === 'support' && !(s.supportModeEnabled || s.knowledgeBaseId || s.knowledgeBaseIds?.length)) return false;
    if (q) {
      const hay = `${s.displayName || ''} ${s.clientName || ''} ${s.name || ''} ${s.phone || ''} ${s.phoneFormatted || ''} ${s.email || ''} ${(s.tags || []).join(' ')} ${s.notes || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const totalPill = $('#contacts-total-pill');
  if (totalPill) {
    const pipelineVal = filtered.reduce((acc, s) => acc + Number(s.dealValue || 0), 0);
    const countLabel = `${filtered.length} ${filtered.length === 1 ? 'contato' : 'contatos'}`;
    totalPill.textContent = `${countLabel}${pipelineVal > 0 ? ' · ' + formatBRL(pipelineVal) : ''}`;
  }

  if (!selectedContactPhone || !filtered.some((s) => s.phone === selectedContactPhone)) {
    selectedContactPhone = filtered[0]?.phone || null;
  }

  if (!filtered.length) {
    listEl.innerHTML = `<div class="panel sectors-empty-state">
      <strong>${allContacts.length ? 'Nenhum contato encontrado neste filtro' : 'Nenhum contato cadastrado'}</strong>
      <p>${allContacts.length ? 'Tente ajustar a busca ou limpar os filtros selecionados.' : 'Cadastre um novo contato ou importe sua base do Google, CSV ou vCard.'}</p>
      ${allContacts.length ? '' : '<div class="contacts-empty-actions"><button type="button" class="btn-handoff primary" id="contacts-empty-new-btn">Cadastrar Contato</button><button type="button" class="btn-handoff" id="contacts-empty-import-btn">Importar Base</button></div>'}
    </div>`;
    $('#contacts-empty-new-btn')?.addEventListener('click', () => openCrmModal(null, { tab: 'dados' }));
    $('#contacts-empty-import-btn')?.addEventListener('click', () => openCrmModal(null, { tab: 'importar' }));
    renderContactFicha(null);
    return;
  }

  listEl.innerHTML = filtered.map((item) => {
    const dName = item.displayName || item.clientName || item.name || item.phoneFormatted || 'Contato';
    const fPhone = item.phoneFormatted || item.phone || '';
    const isSelected = item.phone === selectedContactPhone;
    const hasSupport = Boolean(item.supportModeEnabled || item.knowledgeBaseId || item.knowledgeBaseIds?.length);
    const dealVal = Number(item.dealValue || 0);
    const metaParts = [
      `<span class="contact-row-phone">${esc(fPhone)}</span>`,
      item.email ? `<span>${esc(item.email)}</span>` : '',
      item.sectorId ? `<span>${esc(item.sectorId)}</span>` : '',
      hasSupport ? `<span class="contact-row-support">Suporte .md</span>` : '',
      dealVal > 0 ? `<span class="contact-row-value">${esc(formatBRL(dealVal))}</span>` : '',
    ].filter(Boolean);

    return `<article class="panel contact-row-card${isSelected ? ' active' : ''}" data-contact-phone="${esc(item.phone)}">
      <div class="contact-row-left">
        ${avatarHtml(item.phone, dName)}
        <div class="contact-row-main">
          <div class="contact-row-top">
            <strong class="contact-row-name">${esc(dName)}</strong>
            ${item.notALead ? '<span class="contact-row-muted-tag">Não-lead</span>' : ''}
          </div>
          <div class="contact-row-meta">${metaParts.join('<span class="contact-row-sep" aria-hidden="true">·</span>')}</div>
        </div>
      </div>
      <div class="contact-row-actions">
        <button type="button" class="btn-handoff btn-sm" data-contact-ficha="${esc(item.phone)}">Configurar</button>
        <button type="button" class="icon-btn" data-contact-ctx="${esc(item.phone)}" title="Menu de contexto" aria-label="Menu de contexto">⋮</button>
      </div>
    </article>`;
  }).join('');

  listEl.querySelectorAll('[data-contact-phone]').forEach((row) => {
    const phone = row.getAttribute('data-contact-phone');
    const item = filtered.find((s) => s.phone === phone);
    row.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      selectedContactPhone = phone;
      renderContacts();
    });
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      selectedContactPhone = phone;
      renderContacts();
      openContactContextMenu(item, e.clientX, e.clientY);
    });
  });

  listEl.querySelectorAll('[data-contact-ficha]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openCrmModal(btn.getAttribute('data-contact-ficha'), { tab: 'dados' });
    });
  });

  listEl.querySelectorAll('[data-contact-ctx]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const phone = btn.getAttribute('data-contact-ctx');
      const item = filtered.find((s) => s.phone === phone);
      const r = btn.getBoundingClientRect();
      openContactContextMenu(item, r.left, r.bottom + 6);
    });
  });

  renderContactFicha(filtered.find((s) => s.phone === selectedContactPhone) || filtered[0]);
}

$('#contacts-search')?.addEventListener('input', () => renderContacts());
$('#contacts-stage-filter')?.addEventListener('change', () => renderContacts());
$('#contacts-sector-filter')?.addEventListener('change', () => renderContacts());
$('#contacts-filter-tabs')?.addEventListener('click', (e) => {
  const btn = e.target.closest('.contacts-filter-btn');
  if (!btn) return;
  crmUiState.quickFilter = btn.dataset.contactFilter || 'all';
  document.querySelectorAll('#contacts-filter-tabs .contacts-filter-btn').forEach((b) => {
    b.classList.toggle('active', b === btn);
  });
  renderContacts();
});
$('#contacts-refresh-btn')?.addEventListener('click', () => refresh().catch(() => {}));
$('#inbox-stage-filter')?.addEventListener('change', () => renderList());
$('#contacts-new-btn')?.addEventListener('click', () => openCrmModal(null, { tab: 'dados' }));
$('#contacts-import-open-btn')?.addEventListener('click', () => openCrmModal(null, { tab: 'importar' }));
$('#contacts-google-import-btn')?.addEventListener('click', async () => {
  const btn = $('#contacts-google-import-btn');
  setButtonLoading(btn, true, 'Importando…');
  try {
    const res = await api('/api/dashboard/contacts/import-google', { method: 'POST', body: '{}' });
    await refresh().catch(() => {});
    closeCrmModal();
    showToast({ title: 'Google Contatos Importados', message: `${res.imported || 0} importado(s), ${res.skipped || 0} ignorado(s) sem telefone válido.`, type: 'success' });
  } catch (err) {
    showToast({ title: 'Importação Google', message: err.message || 'Use "Escolher Arquivo" com o arquivo exportado de contacts.google.com.', type: 'warn', duration: 7000 });
  } finally {
    setButtonLoading(btn, false);
  }
});
function parseContactsFileText(filename, text) {
  const lower = String(filename || '').toLowerCase();
  if (lower.endsWith('.json')) {
    const parsed = JSON.parse(text);
    const arr = Array.isArray(parsed) ? parsed : (parsed.contacts || []);
    return arr.map(c => ({ clientName: c.clientName || c.name || '', phone: c.phone || c.tel || '', email: c.email || '', notes: c.notes || '', aiContext: c.aiContext || '' }));
  }
  if (lower.endsWith('.vcf')) {
    const cards = String(text || '').split(/BEGIN:VCARD/i).slice(1);
    return cards.map((card) => {
      const fn = (card.match(/^FN[^:]*:(.*)$/mi)?.[1] || '').trim();
      const tel = (card.match(/^TEL[^:]*:(.*)$/mi)?.[1] || '').trim();
      const email = (card.match(/^EMAIL[^:]*:(.*)$/mi)?.[1] || '').trim();
      const note = (card.match(/^NOTE[^:]*:(.*)$/mi)?.[1] || '').trim();
      return { clientName: fn, phone: tel, email, notes: note };
    }).filter(c => c.phone);
  }
  // CSV (suporta exportação padrão do Google Contatos e CSV simples nome,telefone,email,contexto)
  const lines = String(text || '').split(/\r?\n/).filter(l => l.trim());
  if (lines.length < 2) return [];
  const splitCsv = (line) => {
    const out = [];
    let cur = '';
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') { inQ = !inQ; continue; }
      if (ch === ',' && !inQ) { out.push(cur.trim()); cur = ''; continue; }
      cur += ch;
    }
    out.push(cur.trim());
    return out;
  };
  const headers = splitCsv(lines[0]).map(h => h.toLowerCase());
  const idxOf = (...names) => headers.findIndex(h => names.some(n => h === n || h.includes(n)));
  const iName = idxOf('name', 'nome', 'first name', 'given name');
  const iPhone = idxOf('phone 1 - value', 'telefone', 'phone', 'celular', 'whatsapp');
  const iEmail = idxOf('e-mail 1 - value', 'email', 'e-mail');
  const iNotes = idxOf('notes', 'notas', 'observa');
  const iCtx = idxOf('contexto', 'context', 'aicontext');
  return lines.slice(1).map((line) => {
    const cols = splitCsv(line);
    return {
      clientName: iName >= 0 ? cols[iName] || '' : '',
      phone: iPhone >= 0 ? cols[iPhone] || '' : '',
      email: iEmail >= 0 ? cols[iEmail] || '' : '',
      notes: iNotes >= 0 ? cols[iNotes] || '' : '',
      aiContext: iCtx >= 0 ? cols[iCtx] || '' : ''
    };
  }).filter(c => c.phone);
}
$('#contacts-file-import-btn')?.addEventListener('click', () => $('#contacts-file-input')?.click());
$('#contacts-file-input')?.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    const text = await file.text();
    const contacts = parseContactsFileText(file.name, text);
    if (!contacts.length) {
      showToast({ title: 'Nenhum contato encontrado', message: 'Verifique se o CSV/vCard/JSON possui coluna de telefone.', type: 'warn' });
      return;
    }
    const res = await api('/api/dashboard/contacts/import', { method: 'POST', body: JSON.stringify({ contacts }) });
    await refresh().catch(() => {});
    closeCrmModal();
    showToast({ title: 'Contatos Importados', message: `${res.imported || 0} importado(s), ${res.skipped || 0} ignorado(s).`, type: 'success' });
  } catch (err) {
    showToast({ title: 'Falha ao importar', message: err.message, type: 'error' });
  }
});

/* ==========================================================================
   AUTOMAÇÕES & RÉGUAS — CENTRAL INTELIGENTE
   ========================================================================== */
const AUTO_STAGE_LABELS = {
  novo: 'Novo',
  em_atendimento: 'Em Atendimento',
  agendado: 'Agendado',
  negociacao: 'Negociação',
  fechado: 'Fechado',
  perdido: 'Perdido',
};

const AUTO_CADENCE_PRESETS = {
  commercial: [
    { delayMinutes: 120, stageFilter: 'all', message: 'Oi! Passando para saber se ficou alguma dúvida sobre o que conversamos.' },
    { delayMinutes: 1440, stageFilter: 'em_atendimento', message: 'Olá! Conseguiu avaliar as opções que te passei? Se quiser, posso montar um resumo rapidinho.' },
    { delayMinutes: 4320, stageFilter: 'negociacao', message: 'Oi! Ainda faz sentido seguirmos com a sua proposta nesta semana? Fico à disposição por aqui.' },
  ],
  fast: [
    { delayMinutes: 30, stageFilter: 'novo', message: 'Oi! Ainda está por aí? Posso te ajudar com algum detalhe agora mesmo.' },
    { delayMinutes: 240, stageFilter: 'all', message: 'Passando rapidinho para retomar nosso atendimento quando ficar melhor para você.' },
  ],
};

const AUTO_FOLLOWUP_TEMPLATES = {
  cordial: 'Oi! Passando para saber se ficou alguma dúvida sobre o que conversamos. Quando puder, me chama por aqui.',
  proposta: 'Olá! Conseguiu dar uma olhada na proposta que te enviei? Se precisar ajustar algum ponto, me avisa.',
  agenda: 'Oi! Quer que eu já deixe um horário reservado para seguirmos com o seu atendimento?',
};

const AUTO_SA_PRESETS = {
  agendado: { stage: 'agendado', addTags: ['agendado', 'confirmar'], followUpHours: 24, notifyAdmin: false },
  negociacao: { stage: 'negociacao', addTags: ['proposta', 'quente'], followUpHours: 48, notifyAdmin: true },
  fechado: { stage: 'fechado', addTags: ['cliente'], followUpHours: 0, notifyAdmin: true },
};

const AUTO_MACRO_PRESETS = {
  pix: { shortcut: 'pix', title: 'Dados para pagamento Pix', content: 'Segue nossa chave Pix para pagamento: [informe sua chave aqui]. Assim que concluir, pode me enviar o comprovante por aqui!' },
  horario: { shortcut: 'horario', title: 'Horário de atendimento', content: 'Nosso horário de atendimento é de segunda a sexta, das 08h às 18h, e aos sábados das 08h às 12h.' },
  endereco: { shortcut: 'endereco', title: 'Endereço e localização', content: 'Estamos localizados em [endereço completo]. Se preferir, posso te enviar o pin de localização!' },
  aguarde: { shortcut: 'aguarde', title: 'Aguarde um instante', content: 'Só um instante, por favor! Já estou verificando essa informação para te responder com precisão.' },
};

const autoUiState = {
  activeTab: 'followup',
  macroSearch: '',
  editingMacroShortcut: null,
  editingSaIndex: null,
  customFields: [],
  whitelist: [],
  blacklist: [],
  reputation: { enabled: false, googleReviewUrl: '', minPositiveRating: 4, surveyMessage: '' },
  missedCall: { enabled: false, delaySeconds: 60, message: '' },
  accessMode: 'open',
};

function switchAutomationsTab(tabName) {
  const next = ['followup', 'funnel', 'channels', 'macros'].includes(tabName) ? tabName : 'followup';
  autoUiState.activeTab = next;
  document.querySelectorAll('#auto-tabs [data-auto-tab]').forEach((btn) => {
    const active = btn.dataset.autoTab === next;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  document.querySelectorAll('#automations-view [data-auto-panel]').forEach((panel) => {
    panel.classList.toggle('is-active', panel.dataset.autoPanel === next);
  });
}

document.querySelectorAll('#auto-tabs [data-auto-tab]').forEach((btn) => {
  btn.addEventListener('click', () => switchAutomationsTab(btn.dataset.autoTab));
});

document.querySelectorAll('#automations-view [data-auto-jump]').forEach((btn) => {
  btn.addEventListener('click', () => switchAutomationsTab(btn.dataset.autoJump));
});

function decomposeDelayMinutes(totalMinutes) {
  const mins = Math.max(1, Math.round(Number(totalMinutes) || 60));
  if (mins % 1440 === 0 && mins >= 1440) return { amount: mins / 1440, unit: 'days' };
  if (mins % 60 === 0 && mins >= 60) return { amount: mins / 60, unit: 'hours' };
  return { amount: mins, unit: 'minutes' };
}

function composeDelayMinutes(amount, unit) {
  const num = Math.max(1, Math.round(Number(amount) || 1));
  if (unit === 'days') return num * 1440;
  if (unit === 'hours') return num * 60;
  return num;
}

function formatDelayHuman(totalMinutes) {
  const mins = Math.max(1, Math.round(Number(totalMinutes) || 60));
  if (mins >= 1440) {
    const d = Math.floor(mins / 1440);
    const remH = Math.round((mins % 1440) / 60);
    return remH > 0 ? `${d}d ${remH}h` : `${d} dia${d > 1 ? 's' : ''}`;
  }
  if (mins >= 60) {
    const h = Math.floor(mins / 60);
    const remM = mins % 60;
    return remM > 0 ? `${h}h ${remM}min` : `${h} hora${h > 1 ? 's' : ''}`;
  }
  return `${mins} min`;
}

function computeCadenceEligibility() {
  const steps = (Array.isArray(cadenceSteps) ? cadenceSteps : [])
    .filter((s) => Number(s?.delayMinutes) > 0 && String(s?.message || '').trim())
    .sort((a, b) => Number(a.delayMinutes) - Number(b.delayMinutes));
  const sessions = Array.isArray(state.sessions) ? state.sessions : [];
  if (!steps.length) return { eligible: 0, tracked: sessions.filter((s) => s && !s.notALead && !String(s.phone || '').startsWith('sim:')).length };

  const skipStages = new Set(['transferido', 'fechado']);
  const now = Date.now();
  let eligible = 0;
  let tracked = 0;

  for (const s of sessions) {
    const key = String(s?.phone || '');
    if (!s || key.startsWith('sim:') || s.origin === 'simulation' || s.notALead) continue;
    tracked++;
    if (s.human) continue;
    const stage = s.funnelStage || 'novo';
    if (skipStages.has(stage)) continue;
    const history = Array.isArray(s.history) ? s.history : [];
    const lastMsg = history.length ? history[history.length - 1] : null;
    if (lastMsg) {
      const lastRole = lastMsg.role || (lastMsg.fromMe ? 'assistant' : 'user');
      if (lastRole === 'user') continue;
    } else if (s.lastMessageRole === 'user') {
      continue;
    }
    const lastAt = Date.parse(s.updatedAt || lastMsg?.timestamp || '');
    if (!Number.isFinite(lastAt)) continue;
    const idleMinutes = (now - lastAt) / 60000;
    const stepIdx = Number(s.cadenceStep || 0);
    const nextStep = steps[stepIdx];
    if (!nextStep) continue;
    if (nextStep.stageFilter && nextStep.stageFilter !== 'all' && nextStep.stageFilter !== stage) continue;
    if (idleMinutes >= Number(nextStep.delayMinutes)) eligible++;
  }

  return { eligible, tracked };
}

function updateAutomationsKpis() {
  const validSteps = (cadenceSteps || []).filter((s) => Number(s?.delayMinutes) > 0 && String(s?.message || '').trim());
  const { eligible, tracked } = computeCadenceEligibility();

  const cadVal = $('#auto-kpi-cadence-val');
  const cadSub = $('#auto-kpi-cadence-sub');
  if (cadVal) cadVal.textContent = `${validSteps.length} etapa${validSteps.length === 1 ? '' : 's'}`;
  if (cadSub) {
    cadSub.textContent = validSteps.length
      ? `${eligible} lead${eligible === 1 ? '' : 's'} elegível${eligible === 1 ? '' : 'is'} agora`
      : 'Adicione etapas para ativar a régua';
  }

  const eligEl = $('#cadence-eligibility-info');
  if (eligEl) {
    if (!validSteps.length) {
      eligEl.textContent = 'Nenhuma etapa ativa na cadência. Use um modelo pronto ou adicione sua primeira etapa.';
    } else {
      eligEl.textContent = `${eligible} lead${eligible === 1 ? '' : 's'} pronto${eligible === 1 ? '' : 's'} para disparo agora · ${tracked} conversa${tracked === 1 ? '' : 's'} monitorada${tracked === 1 ? '' : 's'}`;
    }
  }

  const activeSa = (cachedStageAutomations || []).filter((r) => r && r.enabled !== false);
  const coveredStages = new Set(activeSa.map((r) => r.stage)).size;
  const stageVal = $('#auto-kpi-stage-val');
  const stageSub = $('#auto-kpi-stage-sub');
  if (stageVal) stageVal.textContent = `${activeSa.length} ativa${activeSa.length === 1 ? '' : 's'}`;
  if (stageSub) {
    stageSub.textContent = coveredStages
      ? `${coveredStages} estágio${coveredStages === 1 ? '' : 's'} automatizado${coveredStages === 1 ? '' : 's'}`
      : 'Nenhum estágio automatizado';
  }

  const proactiveOn = Boolean(document.querySelector('#proactive-followup-panel [data-config="automation.enableProactiveFollowUp"]')?.checked);
  const repOn = Boolean($('#rep-enabled')?.checked);
  const mcOn = Boolean($('#mc-enabled')?.checked);
  const activeChannels = [proactiveOn, repOn, mcOn].filter(Boolean).length;

  const chVal = $('#auto-kpi-channels-val');
  const chSub = $('#auto-kpi-channels-sub');
  if (chVal) chVal.textContent = `${activeChannels} de 3 ativos`;
  if (chSub) {
    const activeNames = [
      proactiveOn ? 'Proativo' : null,
      repOn ? 'Reputação' : null,
      mcOn ? 'Lig. Perdida' : null,
    ].filter(Boolean);
    chSub.textContent = activeNames.length ? activeNames.join(' · ') : 'Nenhum gatilho de canal ativo';
  }

  const slaHours = Math.max(1, Number($('#crm-sla-hours')?.value) || 24);
  const macroCount = (cannedCache || []).length;
  const fieldCount = autoUiState.customFields.length;
  const opsVal = $('#auto-kpi-ops-val');
  const opsSub = $('#auto-kpi-ops-sub');
  if (opsVal) opsVal.textContent = `SLA ${slaHours}h`;
  if (opsSub) opsSub.textContent = `${macroCount} macro${macroCount === 1 ? '' : 's'} · ${fieldCount} campo${fieldCount === 1 ? '' : 's'} extra${fieldCount === 1 ? '' : 's'}`;

  const totalEngines = (validSteps.length > 0 ? 1 : 0) + (activeSa.length > 0 ? 1 : 0) + activeChannels;
  const summaryEl = $('#auto-active-summary');
  if (summaryEl) {
    summaryEl.textContent = `${totalEngines} ${totalEngines === 1 ? 'motor ativo' : 'motores ativos'}`;
  }

  // Sync template char count
  const tpl = $('#auto-followup-template');
  const tplCount = $('#followup-template-count');
  if (tpl && tplCount) tplCount.textContent = `${tpl.value.length}/2000`;
}

// Refresh all automations
$('#auto-refresh-btn')?.addEventListener('click', async () => {
  const btn = $('#auto-refresh-btn');
  if (btn) btn.disabled = true;
  try {
    renderAdminData();
    await Promise.allSettled([
      loadCadence(),
      loadReputation(),
      loadAccessAndStageAutomations(),
      loadMissedCall(),
      loadCannedResponses(),
    ]);
    updateAutomationsKpis();
    showToast({ title: 'Automações atualizadas', message: 'Todas as regras e réguas foram sincronizadas.', type: 'success' });
  } finally {
    if (btn) btn.disabled = false;
  }
});

/* --- 1. RESPOSTAS RÁPIDAS (MACROS /) --- */
let cannedCache = [];

function updateMacroComposerUi() {
  const content = $('#macro-content');
  const countEl = $('#macro-char-count');
  if (content && countEl) countEl.textContent = `${content.value.length}/2000`;
  const saveBtn = $('#macro-save-btn');
  const cancelBtn = $('#macro-cancel-btn');
  const hint = $('#macro-edit-hint');
  if (autoUiState.editingMacroShortcut) {
    if (saveBtn) saveBtn.textContent = 'Atualizar Macro';
    if (cancelBtn) cancelBtn.hidden = false;
    if (hint) hint.textContent = `Editando o atalho /${autoUiState.editingMacroShortcut}.`;
  } else {
    if (saveBtn) saveBtn.textContent = 'Salvar Macro';
    if (cancelBtn) cancelBtn.hidden = true;
    if (hint) hint.textContent = 'Use atalhos curtos e fáceis de lembrar pela equipe.';
  }
}

function resetMacroComposer() {
  autoUiState.editingMacroShortcut = null;
  if ($('#macro-shortcut')) $('#macro-shortcut').value = '';
  if ($('#macro-title')) $('#macro-title').value = '';
  if ($('#macro-content')) $('#macro-content').value = '';
  updateMacroComposerUi();
}

function renderCannedResponses() {
  const listEl = $('#canned-list');
  const countMeta = $('#macro-count-meta');
  if (countMeta) countMeta.textContent = `${cannedCache.length} macro${cannedCache.length === 1 ? '' : 's'}`;
  if (!listEl) return;

  const q = autoUiState.macroSearch.trim().toLowerCase();
  const filtered = q
    ? cannedCache.filter((m) =>
        String(m.shortcut || '').toLowerCase().includes(q)
        || String(m.title || '').toLowerCase().includes(q)
        || String(m.content || '').toLowerCase().includes(q)
      )
    : cannedCache;

  if (!filtered.length) {
    listEl.innerHTML = `<div class="auto-empty">${
      cannedCache.length
        ? 'Nenhuma macro encontrada para o filtro informado.'
        : 'Nenhuma resposta rápida cadastrada. Use um dos modelos acima (/pix, /horario) ou crie sua primeira macro.'
    }</div>`;
    return;
  }

  listEl.innerHTML = filtered.map((m) => `<div class="auto-list-row">
    <div class="auto-list-main">
      <div class="auto-list-head">
        <code class="auto-shortcut-code">/${esc(m.shortcut)}</code>
        <strong class="auto-list-title">${esc(m.title || m.shortcut)}</strong>
      </div>
      <div class="auto-list-desc">${esc(m.content)}</div>
    </div>
    <div class="auto-row-actions">
      <button type="button" class="btn-handoff auto-row-btn" data-macro-copy="${esc(m.shortcut)}">Copiar</button>
      <button type="button" class="btn-handoff auto-row-btn" data-macro-edit="${esc(m.shortcut)}">Editar</button>
      <button type="button" class="btn-handoff auto-row-btn is-danger" data-macro-del="${esc(m.shortcut)}">Remover</button>
    </div>
  </div>`).join('');

  listEl.querySelectorAll('[data-macro-copy]').forEach((btn) => {
    btn.onclick = async () => {
      const item = cannedCache.find((x) => x.shortcut === btn.dataset.macroCopy);
      if (!item) return;
      try {
        await navigator.clipboard.writeText(item.content || '');
        showToast({ title: 'Texto copiado', message: `Conteúdo da macro /${item.shortcut} copiado.`, type: 'success' });
      } catch {
        showToast({ title: 'Não foi possível copiar', message: 'Copie manualmente o texto da macro.', type: 'error' });
      }
    };
  });

  listEl.querySelectorAll('[data-macro-edit]').forEach((btn) => {
    btn.onclick = () => {
      const item = cannedCache.find((x) => x.shortcut === btn.dataset.macroEdit);
      if (!item) return;
      autoUiState.editingMacroShortcut = item.shortcut;
      if ($('#macro-shortcut')) $('#macro-shortcut').value = item.shortcut;
      if ($('#macro-title')) $('#macro-title').value = item.title || '';
      if ($('#macro-content')) $('#macro-content').value = item.content || '';
      updateMacroComposerUi();
      $('#macro-content')?.focus();
    };
  });

  listEl.querySelectorAll('[data-macro-del]').forEach((btn) => {
    btn.onclick = async () => {
      const shortcut = btn.dataset.macroDel;
      try {
        await api(`/api/dashboard/canned-responses?shortcut=${encodeURIComponent(shortcut)}`, { method: 'DELETE' });
        if (autoUiState.editingMacroShortcut === shortcut) resetMacroComposer();
        await loadCannedResponses();
        showToast({ title: 'Macro removida', message: `Atalho /${shortcut} excluído.`, type: 'info' });
      } catch (err) {
        showToast({ title: 'Erro ao remover macro', message: err.message, type: 'error' });
      }
    };
  });
}

async function loadCannedResponses() {
  const data = await api('/api/dashboard/canned-responses');
  cannedCache = Array.isArray(data?.items) ? data.items : [];
  renderCannedResponses();
  updateAutomationsKpis();
}

$('#macro-search')?.addEventListener('input', (e) => {
  autoUiState.macroSearch = e.target.value || '';
  renderCannedResponses();
});

$('#macro-content')?.addEventListener('input', updateMacroComposerUi);
$('#macro-cancel-btn')?.addEventListener('click', resetMacroComposer);

document.querySelectorAll('#canned-panel [data-macro-preset]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const preset = AUTO_MACRO_PRESETS[btn.dataset.macroPreset];
    if (!preset) return;
    autoUiState.editingMacroShortcut = null;
    if ($('#macro-shortcut')) $('#macro-shortcut').value = preset.shortcut;
    if ($('#macro-title')) $('#macro-title').value = preset.title;
    if ($('#macro-content')) $('#macro-content').value = preset.content;
    updateMacroComposerUi();
    $('#macro-content')?.focus();
  });
});

$('#macro-save-btn')?.addEventListener('click', async () => {
  const rawShortcut = $('#macro-shortcut')?.value?.trim() || '';
  const shortcut = rawShortcut.replace(/^\/+/, '').toLowerCase();
  const title = $('#macro-title')?.value?.trim() || '';
  const content = $('#macro-content')?.value?.trim() || '';
  if (!shortcut || !content) {
    showToast({ title: 'Campos obrigatórios', message: 'Preencha o atalho e o texto da resposta rápida.', type: 'error' });
    return;
  }
  const btn = $('#macro-save-btn');
  setButtonLoading(btn, true, 'Salvando…');
  try {
    if (autoUiState.editingMacroShortcut && autoUiState.editingMacroShortcut !== shortcut) {
      await api(`/api/dashboard/canned-responses?shortcut=${encodeURIComponent(autoUiState.editingMacroShortcut)}`, { method: 'DELETE' });
    }
    await api('/api/dashboard/canned-responses', { method: 'POST', body: JSON.stringify({ shortcut, title, content }) });
    resetMacroComposer();
    await loadCannedResponses();
    showToast({ title: 'Macro salva', message: `Atalho /${shortcut} pronto para uso no atendimento.`, type: 'success' });
  } catch (err) {
    showToast({ title: 'Falha ao salvar macro', message: err.message, type: 'error' });
  } finally {
    setButtonLoading(btn, false);
    updateMacroComposerUi();
  }
});

/* --- 2. CADÊNCIAS DE FOLLOW-UP --- */
let cadenceSteps = [];

async function loadCadence() {
  const data = await api('/api/dashboard/cadence');
  cadenceSteps = Array.isArray(data?.cadence) ? data.cadence : [];
  renderCadence();
}

function renderCadence() {
  const list = $('#cadence-steps-list');
  if (!list) return;
  if (!cadenceSteps.length) {
    list.innerHTML = '<div class="auto-empty">Nenhuma etapa configurada. Clique em <strong>+ Etapa</strong> ou escolha um modelo pronto acima para montar sua régua de follow-up.</div>';
    updateAutomationsKpis();
    return;
  }
  list.innerHTML = cadenceSteps.map((st, idx) => {
    const { amount, unit } = decomposeDelayMinutes(st.delayMinutes || 120);
    const stepNum = String(idx + 1).padStart(2, '0');
    const msgVal = String(st.message || '');
    return `<div class="auto-step-card" data-step-index="${idx}">
      <div class="auto-step-rail">
        <span class="auto-step-num">${stepNum}</span>
        ${idx < cadenceSteps.length - 1 ? '<span class="auto-step-line" aria-hidden="true"></span>' : ''}
      </div>
      <div class="auto-step-body">
        <div class="auto-step-top">
          <div class="auto-step-controls">
            <span class="auto-step-label">Aguardar</span>
            <input type="number" min="1" max="10080" class="auto-step-amount" data-cad-amount="${idx}" value="${amount}" aria-label="Tempo de espera da etapa ${idx + 1}" />
            <select class="auto-step-unit" data-cad-unit="${idx}" aria-label="Unidade de tempo da etapa ${idx + 1}">
              <option value="minutes"${unit === 'minutes' ? ' selected' : ''}>min</option>
              <option value="hours"${unit === 'hours' ? ' selected' : ''}>horas</option>
              <option value="days"${unit === 'days' ? ' selected' : ''}>dias</option>
            </select>
            <span class="auto-step-sep" aria-hidden="true">·</span>
            <select class="auto-step-stage" data-cad-stage="${idx}" aria-label="Filtro de estágio da etapa ${idx + 1}">
              <option value="all"${st.stageFilter === 'all' || !st.stageFilter ? ' selected' : ''}>Todas as etapas</option>
              <option value="novo"${st.stageFilter === 'novo' ? ' selected' : ''}>Estágio: Novo</option>
              <option value="em_atendimento"${st.stageFilter === 'em_atendimento' ? ' selected' : ''}>Estágio: Em atendimento</option>
              <option value="agendado"${st.stageFilter === 'agendado' ? ' selected' : ''}>Estágio: Agendado</option>
              <option value="negociacao"${st.stageFilter === 'negociacao' ? ' selected' : ''}>Estágio: Negociação</option>
            </select>
            <span class="auto-step-delay-summary" data-cad-summary="${idx}">Após ${formatDelayHuman(st.delayMinutes || 120)} sem resposta</span>
          </div>
          <div class="auto-step-actions">
            <span class="auto-char-count" data-cad-count="${idx}">${msgVal.length}/2000</span>
            <button type="button" class="btn-handoff auto-row-btn is-danger" data-cad-del="${idx}">Remover</button>
          </div>
        </div>
        <textarea rows="2" maxlength="2000" class="auto-step-msg" data-cad-msg="${idx}" placeholder="Mensagem automática desta etapa de follow-up…">${esc(msgVal)}</textarea>
      </div>
    </div>`;
  }).join('');

  list.querySelectorAll('[data-cad-amount]').forEach((el) => {
    el.onchange = el.oninput = () => {
      const idx = Number(el.dataset.cadAmount);
      const unitEl = list.querySelector(`[data-cad-unit="${idx}"]`);
      const nextMins = composeDelayMinutes(el.value, unitEl?.value || 'minutes');
      cadenceSteps[idx].delayMinutes = nextMins;
      const sumEl = list.querySelector(`[data-cad-summary="${idx}"]`);
      if (sumEl) sumEl.textContent = `Após ${formatDelayHuman(nextMins)} sem resposta`;
      updateAutomationsKpis();
    };
  });
  list.querySelectorAll('[data-cad-unit]').forEach((el) => {
    el.onchange = () => {
      const idx = Number(el.dataset.cadUnit);
      const amtEl = list.querySelector(`[data-cad-amount="${idx}"]`);
      const nextMins = composeDelayMinutes(amtEl?.value || 1, el.value);
      cadenceSteps[idx].delayMinutes = nextMins;
      const sumEl = list.querySelector(`[data-cad-summary="${idx}"]`);
      if (sumEl) sumEl.textContent = `Após ${formatDelayHuman(nextMins)} sem resposta`;
      updateAutomationsKpis();
    };
  });
  list.querySelectorAll('[data-cad-stage]').forEach((el) => {
    el.onchange = () => {
      cadenceSteps[Number(el.dataset.cadStage)].stageFilter = el.value;
      updateAutomationsKpis();
    };
  });
  list.querySelectorAll('[data-cad-msg]').forEach((el) => {
    el.oninput = () => {
      const idx = Number(el.dataset.cadMsg);
      cadenceSteps[idx].message = el.value;
      const cnt = list.querySelector(`[data-cad-count="${idx}"]`);
      if (cnt) cnt.textContent = `${el.value.length}/2000`;
      updateAutomationsKpis();
    };
  });
  list.querySelectorAll('[data-cad-del]').forEach((el) => {
    el.onclick = () => {
      cadenceSteps.splice(Number(el.dataset.cadDel), 1);
      renderCadence();
    };
  });
  updateAutomationsKpis();
}

$('#cadence-add-btn')?.addEventListener('click', () => {
  const lastDelay = cadenceSteps.length ? Number(cadenceSteps[cadenceSteps.length - 1].delayMinutes || 120) : 0;
  const nextDelay = lastDelay === 0 ? 120 : (lastDelay < 1440 ? 1440 : lastDelay + 1440);
  cadenceSteps.push({ delayMinutes: nextDelay, stageFilter: 'all', message: 'Oi! Ficou alguma dúvida sobre o que conversamos?' });
  renderCadence();
});

document.querySelectorAll('#cadence-panel [data-cadence-preset]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const preset = AUTO_CADENCE_PRESETS[btn.dataset.cadencePreset];
    if (!preset) return;
    cadenceSteps = preset.map((st, idx) => ({ id: `step_${idx + 1}`, ...st }));
    renderCadence();
    showToast({ title: 'Modelo aplicado', message: 'Revise as mensagens e clique em "Salvar Cadência" para ativar.', type: 'info' });
  });
});

$('#cadence-save-btn')?.addEventListener('click', async () => {
  const btn = $('#cadence-save-btn');
  setButtonLoading(btn, true, 'Salvando…');
  try {
    const sorted = [...cadenceSteps].sort((a, b) => Number(a.delayMinutes || 0) - Number(b.delayMinutes || 0));
    const res = await api('/api/dashboard/cadence', { method: 'PUT', body: JSON.stringify({ cadence: sorted }) });
    cadenceSteps = res?.cadence || sorted;
    renderCadence();
    showToast({ title: 'Cadência salva', message: `${cadenceSteps.length} etapa(s) ordenada(s) e ativa(s).`, type: 'success' });
  } catch (err) {
    showToast({ title: 'Erro ao salvar cadência', message: err.message, type: 'error' });
  } finally {
    setButtonLoading(btn, false);
  }
});

$('#cadence-run-btn')?.addEventListener('click', async () => {
  const btn = $('#cadence-run-btn');
  setButtonLoading(btn, true, 'Executando…');
  try {
    const res = await api('/api/dashboard/cadence/run', { method: 'POST', body: '{}' });
    const sent = Number(res?.sent || 0);
    const skipped = Number(res?.skipped || 0);
    showToast({
      title: 'Cadência executada',
      message: `${sent} mensagem(ns) enviada(s), ${skipped} conversa(s) ignorada(s).`,
      type: sent > 0 ? 'success' : 'info',
    });
    updateAutomationsKpis();
  } catch (err) {
    showToast({ title: 'Falha ao executar cadência', message: err.message, type: 'error' });
  } finally {
    setButtonLoading(btn, false);
  }
});

$('#followup-publish-btn')?.addEventListener('click', () => {
  publishAdminChanges();
});

$('#auto-followup-template')?.addEventListener('input', () => {
  const tpl = $('#auto-followup-template');
  const cnt = $('#followup-template-count');
  if (tpl && cnt) cnt.textContent = `${tpl.value.length}/2000`;
});

document.querySelectorAll('#proactive-followup-panel [data-followup-tpl]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const text = AUTO_FOLLOWUP_TEMPLATES[btn.dataset.followupTpl];
    const tpl = $('#auto-followup-template');
    if (!text || !tpl) return;
    tpl.value = text;
    tpl.dispatchEvent(new Event('input', { bubbles: true }));
    tpl.dispatchEvent(new Event('change', { bubbles: true }));
    tpl.focus();
  });
});

document.querySelectorAll('#proactive-followup-panel input[type="checkbox"]').forEach((el) => {
  el.addEventListener('change', updateAutomationsKpis);
});

/* --- 3. PÓS-ATENDIMENTO & REPUTAÇÃO --- */
function updateReputationPreview() {
  const enabled = Boolean($('#rep-enabled')?.checked);
  const url = ($('#rep-google-url')?.value || '').trim();
  const minRating = Number($('#rep-min-rating')?.value || 4);
  const msg = ($('#rep-survey-msg')?.value || '').trim()
    || 'Obrigado pelo contato! De 1 a 5, como você avalia nosso atendimento hoje?';

  const statusLabel = $('#rep-status-label');
  if (statusLabel) statusLabel.textContent = enabled ? 'Ativo' : 'Inativo';

  const bubble = $('#rep-preview-bubble');
  if (bubble) bubble.textContent = msg;

  const routeEl = $('#rep-preview-route');
  if (routeEl) {
    routeEl.textContent = url
      ? `Notas ≥ ${minRating} recebem o link ${url.slice(0, 48)}${url.length > 48 ? '…' : ''}`
      : `Notas ≥ ${minRating} serão direcionadas ao Google assim que o link for preenchido.`;
  }
  updateAutomationsKpis();
}

async function loadReputation() {
  const data = await api('/api/dashboard/reputation');
  const rep = data?.reputation || {};
  autoUiState.reputation = rep;
  const en = $('#rep-enabled'); if (en) en.checked = Boolean(rep.enabled);
  const url = $('#rep-google-url'); if (url) url.value = rep.googleReviewUrl || '';
  const rating = $('#rep-min-rating'); if (rating) rating.value = String(rep.minPositiveRating || 4);
  const msg = $('#rep-survey-msg'); if (msg) msg.value = rep.surveyMessage || '';
  updateReputationPreview();
}

['#rep-enabled', '#rep-google-url', '#rep-min-rating', '#rep-survey-msg'].forEach((sel) => {
  $(sel)?.addEventListener('input', updateReputationPreview);
  $(sel)?.addEventListener('change', updateReputationPreview);
});

$('#rep-save-btn')?.addEventListener('click', async () => {
  const btn = $('#rep-save-btn');
  setButtonLoading(btn, true, 'Salvando…');
  try {
    await api('/api/dashboard/reputation', {
      method: 'PUT',
      body: JSON.stringify({
        enabled: Boolean($('#rep-enabled')?.checked),
        googleReviewUrl: $('#rep-google-url')?.value || '',
        minPositiveRating: Number($('#rep-min-rating')?.value || 4),
        surveyMessage: $('#rep-survey-msg')?.value || '',
      }),
    });
    updateReputationPreview();
    showToast({ title: 'Reputação salva', message: 'Pesquisa de pós-atendimento atualizada.', type: 'success' });
  } catch (err) {
    showToast({ title: 'Erro ao salvar reputação', message: err.message, type: 'error' });
  } finally {
    setButtonLoading(btn, false);
  }
});

/* --- 4. AUTOMAÇÕES POR ESTÁGIO, SLA, CAMPOS EXTRAS & CONTROLE DE ACESSO --- */
let cachedStageAutomations = [];

function resetStageRuleBuilder() {
  autoUiState.editingSaIndex = null;
  if ($('#sa-stage')) $('#sa-stage').value = 'agendado';
  if ($('#sa-tags')) $('#sa-tags').value = '';
  if ($('#sa-followup-hours')) $('#sa-followup-hours').value = '';
  if ($('#sa-notify-admin')) $('#sa-notify-admin').checked = false;
  if ($('#sa-add-btn')) $('#sa-add-btn').textContent = 'Adicionar Regra';
  if ($('#sa-cancel-edit-btn')) $('#sa-cancel-edit-btn').hidden = true;
}

function renderStageAutomationsList() {
  const listEl = $('#sa-rules-list');
  if (!listEl) return;
  if (!cachedStageAutomations.length) {
    listEl.innerHTML = '<div class="auto-empty">Nenhuma regra por estágio configurada. Use os atalhos acima ou adicione uma regra para automatizar tags e follow-ups.</div>';
    updateAutomationsKpis();
    return;
  }
  listEl.innerHTML = cachedStageAutomations.map((r, idx) => {
    const active = r.enabled !== false;
    const stageName = AUTO_STAGE_LABELS[r.stage] || r.stage;
    const actions = [];
    if (Array.isArray(r.addTags) && r.addTags.length) actions.push(`Tags: ${r.addTags.join(', ')}`);
    if (Number(r.followUpHours) > 0) actions.push(`Follow-up em ${Number(r.followUpHours)}h`);
    if (r.notifyAdmin) actions.push('Notifica admin');
    const summaryText = actions.length ? actions.join(' · ') : 'Sem ações definidas';
    return `<div class="auto-list-row${active ? '' : ' is-paused'}">
      <div class="auto-list-main">
        <div class="auto-list-head">
          <strong class="auto-list-title">Quando entrar em ${esc(stageName)}</strong>
          <span class="auto-inline-state${active ? ' is-on' : ''}">${active ? 'Ativa' : 'Pausada'}</span>
        </div>
        <div class="auto-list-desc">${esc(summaryText)}</div>
      </div>
      <div class="auto-row-actions">
        <label class="auto-switch" title="${active ? 'Pausar regra' : 'Ativar regra'}">
          <input type="checkbox" data-sa-toggle="${idx}"${active ? ' checked' : ''} />
          <span class="auto-switch-track"></span>
        </label>
        <button type="button" class="btn-handoff auto-row-btn" data-sa-edit="${idx}">Editar</button>
        <button type="button" class="btn-handoff auto-row-btn is-danger" data-sa-del="${idx}">Remover</button>
      </div>
    </div>`;
  }).join('');

  listEl.querySelectorAll('[data-sa-toggle]').forEach((input) => {
    input.onchange = async () => {
      const idx = Number(input.dataset.saToggle);
      if (!cachedStageAutomations[idx]) return;
      cachedStageAutomations[idx] = { ...cachedStageAutomations[idx], enabled: Boolean(input.checked) };
      try {
        await saveCrmDraftAndPublish({ crm: { stageAutomations: cachedStageAutomations } });
        renderStageAutomationsList();
      } catch (err) {
        showToast({ title: 'Falha ao atualizar regra', message: err.message, type: 'error' });
      }
    };
  });

  listEl.querySelectorAll('[data-sa-edit]').forEach((btn) => {
    btn.onclick = () => {
      const idx = Number(btn.dataset.saEdit);
      const r = cachedStageAutomations[idx];
      if (!r) return;
      autoUiState.editingSaIndex = idx;
      if ($('#sa-stage')) $('#sa-stage').value = r.stage || 'agendado';
      if ($('#sa-tags')) $('#sa-tags').value = Array.isArray(r.addTags) ? r.addTags.join(', ') : '';
      if ($('#sa-followup-hours')) $('#sa-followup-hours').value = Number(r.followUpHours) || '';
      if ($('#sa-notify-admin')) $('#sa-notify-admin').checked = Boolean(r.notifyAdmin);
      if ($('#sa-add-btn')) $('#sa-add-btn').textContent = 'Atualizar Regra';
      if ($('#sa-cancel-edit-btn')) $('#sa-cancel-edit-btn').hidden = false;
      $('#sa-tags')?.focus();
    };
  });

  listEl.querySelectorAll('[data-sa-del]').forEach((btn) => {
    btn.onclick = async () => {
      const idx = Number(btn.dataset.saDel);
      cachedStageAutomations = cachedStageAutomations.filter((_, i) => i !== idx);
      if (autoUiState.editingSaIndex === idx) resetStageRuleBuilder();
      try {
        await saveCrmDraftAndPublish({ crm: { stageAutomations: cachedStageAutomations } });
        renderStageAutomationsList();
        showToast({ title: 'Regra removida', message: 'Automação de estágio excluída.', type: 'info' });
      } catch (err) {
        showToast({ title: 'Falha ao remover regra', message: err.message, type: 'error' });
      }
    };
  });

  updateAutomationsKpis();
}

$('#sa-cancel-edit-btn')?.addEventListener('click', resetStageRuleBuilder);

document.querySelectorAll('#stage-automations-panel [data-sa-preset]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const preset = AUTO_SA_PRESETS[btn.dataset.saPreset];
    if (!preset) return;
    autoUiState.editingSaIndex = null;
    if ($('#sa-stage')) $('#sa-stage').value = preset.stage;
    if ($('#sa-tags')) $('#sa-tags').value = preset.addTags.join(', ');
    if ($('#sa-followup-hours')) $('#sa-followup-hours').value = preset.followUpHours || '';
    if ($('#sa-notify-admin')) $('#sa-notify-admin').checked = Boolean(preset.notifyAdmin);
    if ($('#sa-add-btn')) $('#sa-add-btn').textContent = 'Adicionar Regra';
    if ($('#sa-cancel-edit-btn')) $('#sa-cancel-edit-btn').hidden = true;
  });
});

// Interactive chip lists for Custom Fields, Whitelist, Blacklist
function renderChipEditor({ list, containerSel, hiddenSel, countSel, isPhone = false, onChange }) {
  const box = $(containerSel);
  const hidden = $(hiddenSel);
  if (hidden) hidden.value = list.join(', ');
  if (countSel && $(countSel)) {
    $(countSel).textContent = `${list.length} ${isPhone ? (list.length === 1 ? 'número' : 'números') : (list.length === 1 ? 'campo' : 'campos')}`;
  }
  if (!box) return;
  box.innerHTML = list.map((item, idx) => `<span class="auto-chip">
    <span>${esc(item)}</span>
    <button type="button" class="auto-chip-remove" data-chip-idx="${idx}" aria-label="Remover ${esc(item)}">×</button>
  </span>`).join('');
  box.querySelectorAll('[data-chip-idx]').forEach((btn) => {
    btn.onclick = () => {
      list.splice(Number(btn.dataset.chipIdx), 1);
      renderChipEditor({ list, containerSel, hiddenSel, countSel, isPhone, onChange });
      onChange?.();
    };
  });
}

function bindChipInput({ inputSel, getList, setList, containerSel, hiddenSel, countSel, isPhone = false, onChange }) {
  const input = $(inputSel);
  if (!input) return;
  const commit = (raw) => {
    const parts = String(raw || '').split(/[,\n;]+/).map((s) => s.trim()).filter(Boolean);
    if (!parts.length) return;
    const next = [...getList()];
    for (const p of parts) {
      const cleaned = isPhone ? p.replace(/[^\d+@a-zA-Z._-]/g, '').slice(0, 40) : p.slice(0, 40);
      if (cleaned && !next.includes(cleaned)) next.push(cleaned);
    }
    setList(next);
    renderChipEditor({ list: getList(), containerSel, hiddenSel, countSel, isPhone, onChange });
    onChange?.();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      if (input.value.trim()) {
        commit(input.value);
        input.value = '';
      }
    } else if (e.key === 'Backspace' && !input.value) {
      const list = getList();
      if (list.length) {
        list.pop();
        renderChipEditor({ list, containerSel, hiddenSel, countSel, isPhone, onChange });
        onChange?.();
      }
    }
  });
  input.addEventListener('blur', () => {
    if (input.value.trim()) {
      commit(input.value);
      input.value = '';
    }
  });
}

function renderCustomFieldsChips() {
  renderChipEditor({
    list: autoUiState.customFields,
    containerSel: '#crm-custom-chips',
    hiddenSel: '#crm-custom-schema',
    isPhone: false,
    onChange: updateAutomationsKpis,
  });
}

function renderAccessChips() {
  renderChipEditor({
    list: autoUiState.whitelist,
    containerSel: '#ac-whitelist-chips',
    hiddenSel: '#ac-whitelist',
    countSel: '#ac-whitelist-count',
    isPhone: true,
  });
  renderChipEditor({
    list: autoUiState.blacklist,
    containerSel: '#ac-blacklist-chips',
    hiddenSel: '#ac-blacklist',
    countSel: '#ac-blacklist-count',
    isPhone: true,
  });
}

bindChipInput({
  inputSel: '#crm-custom-chip-input',
  getList: () => autoUiState.customFields,
  setList: (v) => { autoUiState.customFields = v; },
  containerSel: '#crm-custom-chips',
  hiddenSel: '#crm-custom-schema',
  onChange: updateAutomationsKpis,
});

bindChipInput({
  inputSel: '#ac-whitelist-input',
  getList: () => autoUiState.whitelist,
  setList: (v) => { autoUiState.whitelist = v; },
  containerSel: '#ac-whitelist-chips',
  hiddenSel: '#ac-whitelist',
  countSel: '#ac-whitelist-count',
  isPhone: true,
});

bindChipInput({
  inputSel: '#ac-blacklist-input',
  getList: () => autoUiState.blacklist,
  setList: (v) => { autoUiState.blacklist = v; },
  containerSel: '#ac-blacklist-chips',
  hiddenSel: '#ac-blacklist',
  countSel: '#ac-blacklist-count',
  isPhone: true,
});

document.querySelectorAll('#crm-sla-fields-panel [data-field-suggest]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const field = btn.dataset.fieldSuggest;
    if (field && !autoUiState.customFields.includes(field)) {
      autoUiState.customFields.push(field);
      renderCustomFieldsChips();
      updateAutomationsKpis();
    }
  });
});

function syncSlaPresetButtons() {
  const val = String(Number($('#crm-sla-hours')?.value) || 24);
  document.querySelectorAll('#crm-sla-fields-panel [data-sla-preset]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.slaPreset === val);
  });
}

document.querySelectorAll('#crm-sla-fields-panel [data-sla-preset]').forEach((btn) => {
  btn.addEventListener('click', () => {
    if ($('#crm-sla-hours')) $('#crm-sla-hours').value = btn.dataset.slaPreset;
    syncSlaPresetButtons();
    updateAutomationsKpis();
  });
});
$('#crm-sla-hours')?.addEventListener('input', () => { syncSlaPresetButtons(); updateAutomationsKpis(); });

function syncAccessModeUi(mode) {
  const m = ['open', 'whitelist', 'blacklist'].includes(mode) ? mode : 'open';
  autoUiState.accessMode = m;
  if ($('#ac-mode')) $('#ac-mode').value = m;
  document.querySelectorAll('#ac-mode-tabs [data-ac-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.acMode === m);
  });
  const hint = $('#ac-mode-hint');
  if (hint) {
    if (m === 'whitelist') hint.textContent = 'Somente os números listados na Whitelist (além do dono) recebem resposta da Lia.';
    else if (m === 'blacklist') hint.textContent = 'A Lia atende todos os contatos, exceto os números incluídos na Blacklist.';
    else hint.textContent = 'A Lia atende qualquer número privado que enviar mensagem.';
  }
}

document.querySelectorAll('#ac-mode-tabs [data-ac-mode]').forEach((btn) => {
  btn.addEventListener('click', () => syncAccessModeUi(btn.dataset.acMode));
});

async function saveCrmDraftAndPublish(patch) {
  const cfgData = await api('/api/admin/config');
  const baseRevision = cfgData?.revision;
  await api('/api/admin/config/draft', {
    method: 'PATCH',
    body: JSON.stringify({ ...patch, ...(Number.isInteger(baseRevision) ? { baseRevision } : {}) })
  });
  const pubRes = await api('/api/admin/config/publish', { method: 'POST', body: JSON.stringify({}) });
  if (pubRes?.snapshot) state.adminConfig = pubRes.snapshot;
}

async function loadAccessAndStageAutomations() {
  const data = await api('/api/admin/config');
  if (data?.active) state.adminConfig = data;
  const active = data?.active || {};
  const ac = active.accessControl || {};
  syncAccessModeUi(ac.mode || 'open');
  if ($('#ac-ignore-groups')) $('#ac-ignore-groups').checked = ac.ignoreGroups !== false;
  autoUiState.whitelist = Array.isArray(ac.whitelist) ? [...ac.whitelist] : [];
  autoUiState.blacklist = Array.isArray(ac.blacklist) ? [...ac.blacklist] : [];
  renderAccessChips();

  if ($('#crm-sla-hours')) $('#crm-sla-hours').value = Number(active.crm?.slaHours) || 24;
  syncSlaPresetButtons();
  autoUiState.customFields = Array.isArray(active.crm?.customFields) ? [...active.crm.customFields] : [];
  renderCustomFieldsChips();

  cachedStageAutomations = Array.isArray(active.crm?.stageAutomations) ? [...active.crm.stageAutomations] : [];
  renderStageAutomationsList();
  updateAutomationsKpis();
}

$('#crm-sla-save-btn')?.addEventListener('click', async () => {
  const btn = $('#crm-sla-save-btn');
  const pendingInput = $('#crm-custom-chip-input');
  if (pendingInput?.value?.trim()) {
    pendingInput.dispatchEvent(new Event('blur'));
  }
  setButtonLoading(btn, true, 'Salvando…');
  try {
    const slaHours = Math.max(1, Math.min(720, Number($('#crm-sla-hours')?.value) || 24));
    const customFields = [...autoUiState.customFields];
    await saveCrmDraftAndPublish({ crm: { stageAutomations: cachedStageAutomations, slaHours, customFields } });
    updateAutomationsKpis();
    showToast({ title: 'SLA e campos salvos', message: `Alerta SLA em ${slaHours}h e ${customFields.length} campo(s) extra(s) publicados.`, type: 'success' });
  } catch (err) {
    showToast({ title: 'Falha ao salvar SLA', message: err.message, type: 'error' });
  } finally {
    setButtonLoading(btn, false);
  }
});

document.addEventListener('click', async (ev) => {
  if (ev.target?.id !== 'detail-note-btn') return;
  const input = $('#detail-note-input');
  const text = String(input?.value || '').trim();
  const phone = state.selected;
  if (!text || !phone) return;
  const res = await api('/api/dashboard/crm-note', { method: 'POST', body: JSON.stringify({ phone, text }) });
  const target = (state.sessions || []).find(s => s.phone === phone);
  if (target && res?.internalNotes) {
    target.internalNotes = res.internalNotes;
    target.activities = res.activities || target.activities;
  }
  if (input) input.value = '';
  renderChat({ forceRender: true });
});

$('#ac-save-btn')?.addEventListener('click', async () => {
  const btn = $('#ac-save-btn');
  ['#ac-whitelist-input', '#ac-blacklist-input'].forEach((sel) => {
    const el = $(sel);
    if (el?.value?.trim()) el.dispatchEvent(new Event('blur'));
  });
  setButtonLoading(btn, true, 'Salvando…');
  try {
    await saveCrmDraftAndPublish({
      accessControl: {
        mode: $('#ac-mode')?.value || autoUiState.accessMode || 'open',
        ignoreGroups: Boolean($('#ac-ignore-groups')?.checked),
        whitelist: [...autoUiState.whitelist],
        blacklist: [...autoUiState.blacklist],
      }
    });
    showToast({ title: 'Controle de acesso salvo', message: 'Política de atendimento publicada em tempo real.', type: 'success' });
  } catch (err) {
    showToast({ title: 'Falha ao salvar acesso', message: err.message, type: 'error' });
  } finally {
    setButtonLoading(btn, false);
  }
});

$('#sa-add-btn')?.addEventListener('click', async () => {
  const stage = $('#sa-stage')?.value || 'agendado';
  const addTags = String($('#sa-tags')?.value || '').split(',').map(s => s.trim()).filter(Boolean);
  const followUpHours = Math.max(0, Number($('#sa-followup-hours')?.value) || 0);
  const notifyAdmin = Boolean($('#sa-notify-admin')?.checked);
  if (!addTags.length && followUpHours <= 0 && !notifyAdmin) {
    showToast({ title: 'Defina ao menos uma ação', message: 'Adicione tags, um follow-up em horas ou ative a notificação ao admin.', type: 'error' });
    return;
  }
  const btn = $('#sa-add-btn');
  setButtonLoading(btn, true, 'Salvando…');
  try {
    const rule = { stage, addTags, followUpHours, notifyAdmin, enabled: true };
    if (autoUiState.editingSaIndex !== null && cachedStageAutomations[autoUiState.editingSaIndex]) {
      const prev = cachedStageAutomations[autoUiState.editingSaIndex];
      cachedStageAutomations[autoUiState.editingSaIndex] = { ...prev, ...rule, enabled: prev.enabled !== false };
    } else {
      cachedStageAutomations = [...cachedStageAutomations, rule];
    }
    await saveCrmDraftAndPublish({ crm: { stageAutomations: cachedStageAutomations } });
    const wasEdit = autoUiState.editingSaIndex !== null;
    resetStageRuleBuilder();
    renderStageAutomationsList();
    showToast({ title: wasEdit ? 'Regra atualizada' : 'Regra adicionada', message: `Gatilho para ${AUTO_STAGE_LABELS[stage] || stage} publicado.`, type: 'success' });
  } catch (err) {
    showToast({ title: 'Falha ao salvar regra', message: err.message, type: 'error' });
  } finally {
    setButtonLoading(btn, false);
  }
});

/* --- TENANTS (Subcontas Multi-tenant em Integrações) --- */
async function loadTenants() {
  const data = await api('/api/dashboard/tenants');
  const listEl = $('#tenants-list');
  const tenants = Array.isArray(data?.tenants) ? data.tenants : [];
  integUiState.tenants = tenants;
  const countEl = $('#tenants-count-meta');
  if (countEl) countEl.textContent = `${tenants.length} subconta${tenants.length === 1 ? '' : 's'}`;
  updateIntegrationsKpis();
  if (!listEl) return;

  if (!tenants.length) {
    listEl.innerHTML = '<div class="integ-empty">Nenhuma subconta configurada.</div>';
    return;
  }
  const origin = (window.location?.origin || '').replace(/\/+$/, '');
  const providerLabels = { manychat: 'ManyChat', ghl: 'GoHighLevel', baileys: 'Baileys' };
  listEl.innerHTML = tenants.map((t) => {
    const provider = t.whatsappProvider || 'baileys';
    const webhookPath = `/webhook/${provider === 'ghl' ? 'ghl' : 'manychat'}/${t.id}`;
    const fullUrl = `${origin}${webhookPath}`;
    return `<div class="integ-list-row">
      <div class="integ-list-main">
        <div class="integ-list-head">
          <strong class="integ-list-title">${esc(t.name)}</strong>
          <span class="integ-meta-inline">id: <code>${esc(t.id)}</code> · ${esc(providerLabels[provider] || provider)}</span>
        </div>
        <code class="integ-url-code">${esc(fullUrl)}</code>
      </div>
      <div class="integ-row-actions">
        <button type="button" class="btn-handoff integ-row-btn" data-tenant-copy="${esc(fullUrl)}">Copiar URL</button>
        ${t.id !== 'default' ? `<button type="button" class="btn-handoff integ-row-btn is-danger" data-tenant-del="${esc(t.id)}">Remover</button>` : '<span class="integ-meta-inline">Principal</span>'}
      </div>
    </div>`;
  }).join('');

  listEl.querySelectorAll('[data-tenant-copy]').forEach((btn) => {
    btn.onclick = () => copyTextWithFeedback(btn.dataset.tenantCopy, btn);
  });
  listEl.querySelectorAll('[data-tenant-del]').forEach((btn) => {
    btn.onclick = async () => {
      if (!armInlineConfirm(btn, 'Confirmar?')) return;
      try {
        await api(`/api/dashboard/tenants?id=${encodeURIComponent(btn.dataset.tenantDel)}`, { method: 'DELETE' });
        showToast({ title: 'Subconta removida', message: `Subconta ${btn.dataset.tenantDel} excluída.`, type: 'info' });
        await loadTenants();
      } catch (err) {
        showToast({ title: 'Erro ao remover subconta', message: err.message, type: 'error' });
      }
    };
  });
}

$('#tenant-add-btn')?.addEventListener('click', async () => {
  const id = $('#tenant-id-input')?.value?.trim();
  const name = $('#tenant-name-input')?.value?.trim();
  const whatsappProvider = $('#tenant-provider-input')?.value || 'manychat';
  if (!id && !name) {
    showToast({ title: 'Campos obrigatórios', message: 'Informe o ID ou o nome da subconta.', type: 'error' });
    return;
  }
  const btn = $('#tenant-add-btn');
  setButtonLoading(btn, true, 'Salvando…');
  try {
    await api('/api/dashboard/tenants', { method: 'POST', body: JSON.stringify({ id, name, whatsappProvider }) });
    if ($('#tenant-id-input')) $('#tenant-id-input').value = '';
    if ($('#tenant-name-input')) $('#tenant-name-input').value = '';
    await loadTenants();
    showToast({ title: 'Subconta salva', message: 'Webhook dedicado disponível para uso.', type: 'success' });
  } catch (err) {
    showToast({ title: 'Falha ao salvar subconta', message: err.message, type: 'error' });
  } finally {
    setButtonLoading(btn, false);
  }
});

/* --- 5. LIGAÇÃO PERDIDA (MISSED CALL TEXT-BACK) --- */
function syncMissedCallUi() {
  const enabled = Boolean($('#mc-enabled')?.checked);
  const statusLabel = $('#mc-status-label');
  if (statusLabel) statusLabel.textContent = enabled ? 'Ativo' : 'Inativo';
  const delayVal = String(Number($('#mc-delay')?.value) || 60);
  document.querySelectorAll('#missed-call-panel [data-mc-preset]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mcPreset === delayVal);
  });
  const webhookEl = $('#mc-webhook-url');
  if (webhookEl) {
    const origin = window.location?.origin || '';
    webhookEl.textContent = `POST ${origin}/webhook/missed-call`;
  }
  updateAutomationsKpis();
}

async function loadMissedCall() {
  const data = await api('/api/dashboard/missed-call');
  const mc = data?.missedCall || {};
  autoUiState.missedCall = mc;
  const en = $('#mc-enabled'); if (en) en.checked = Boolean(mc.enabled);
  const d = $('#mc-delay'); if (d) d.value = Number(mc.delaySeconds || 60);
  const m = $('#mc-msg'); if (m) m.value = mc.message || '';
  syncMissedCallUi();
}

$('#mc-enabled')?.addEventListener('change', syncMissedCallUi);
$('#mc-delay')?.addEventListener('input', syncMissedCallUi);

document.querySelectorAll('#missed-call-panel [data-mc-preset]').forEach((btn) => {
  btn.addEventListener('click', () => {
    if ($('#mc-delay')) $('#mc-delay').value = btn.dataset.mcPreset;
    syncMissedCallUi();
  });
});

$('#mc-copy-webhook-btn')?.addEventListener('click', async () => {
  const url = `${window.location?.origin || ''}/webhook/missed-call`;
  try {
    await navigator.clipboard.writeText(url);
    showToast({ title: 'URL copiada', message: url, type: 'success' });
  } catch {
    showToast({ title: 'Falha ao copiar', message: 'Copie o endereço manualmente.', type: 'error' });
  }
});

$('#mc-save-btn')?.addEventListener('click', async () => {
  const btn = $('#mc-save-btn');
  setButtonLoading(btn, true, 'Salvando…');
  try {
    await api('/api/dashboard/missed-call', {
      method: 'PUT',
      body: JSON.stringify({
        enabled: Boolean($('#mc-enabled')?.checked),
        delaySeconds: Number($('#mc-delay')?.value || 60),
        message: $('#mc-msg')?.value || '',
      }),
    });
    syncMissedCallUi();
    showToast({ title: 'Ligação perdida salva', message: 'Retorno automático no WhatsApp atualizado.', type: 'success' });
  } catch (err) {
    showToast({ title: 'Erro ao salvar ligação perdida', message: err.message, type: 'error' });
  } finally {
    setButtonLoading(btn, false);
  }
});
let customSectorsCache = [];
const sectorUiState = {
  search: '',
  filter: 'all',
  activeTab: 'geral',
  editingId: null,
  idTouched: false,
  keywords: [],
  deleteArmed: false,
};

const SECTOR_PRESETS = {
  vendas: {
    name: 'Comercial / Vendas',
    id: 'vendas',
    description: 'Orçamentos, planos, preços, propostas comerciais e contratação.',
    keywords: ['preço', 'valor', 'orçamento', 'plano', 'proposta', 'contratar', 'comprar'],
    handoffEnabled: false,
    promptInstructions: 'Seja consultiva, entenda a necessidade do cliente e conduza para agendamento ou fechamento sem prometer descontos fora da tabela.',
  },
  suporte: {
    name: 'Suporte Técnico',
    id: 'suporte',
    description: 'Dúvidas de uso, erros técnicos, acesso, senha e orientações passo a passo.',
    keywords: ['suporte', 'erro', 'bug', 'acesso', 'login', 'senha', 'não funciona', 'ajuda técnica'],
    handoffEnabled: false,
    promptInstructions: 'Peça detalhes objetivos do problema e consulte a base de conhecimento antes de escalar para um especialista humano.',
  },
  financeiro: {
    name: 'Financeiro / Cobrança',
    id: 'financeiro',
    description: 'Boletos, Pix, faturas, notas fiscais, 2ª via e reembolsos.',
    keywords: ['boleto', 'fatura', 'pix', 'nota fiscal', 'pagamento', '2a via', 'estorno', 'reembolso'],
    handoffEnabled: true,
    promptInstructions: 'Valide os dados básicos do pagamento com clareza e transfira para o financeiro humano em casos de estorno ou negociação.',
  },
  agendamento: {
    name: 'Recepção & Agendamento',
    id: 'agendamento',
    description: 'Marcação, confirmação e reagendamento de reuniões ou consultas.',
    keywords: ['agendar', 'agenda', 'horário', 'marcar', 'consulta', 'reunião', 'reagendar'],
    handoffEnabled: false,
    promptInstructions: 'Verifique a disponibilidade na agenda e confirme data, horário e nome completo do cliente antes de finalizar.',
  },
  posvenda: {
    name: 'Pós-venda & Retenção',
    id: 'pos-venda',
    description: 'Acompanhamento de clientes ativos, feedbacks, renovações e retenção.',
    keywords: ['renovação', 'feedback', 'avaliação', 'pós-venda', 'acompanhamento', 'melhoria'],
    handoffEnabled: false,
    promptInstructions: 'Acolha o feedback com atenção, registre sugestões relevantes e sinalize riscos de cancelamento com prioridade.',
  },
};

function slugifySectorId(raw) {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[\s/&]+/g, '-')
    .replace(/[^a-z0-9_-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 64);
}

function syncSectorModeUI(isHandoff) {
  const cb = $('#sec-handoff');
  if (cb) cb.checked = Boolean(isHandoff);
  const botBtn = $('#sec-mode-bot');
  const humanBtn = $('#sec-mode-human');
  if (botBtn) {
    botBtn.classList.toggle('active', !isHandoff);
    botBtn.setAttribute('aria-checked', String(!isHandoff));
  }
  if (humanBtn) {
    humanBtn.classList.toggle('active', Boolean(isHandoff));
    humanBtn.setAttribute('aria-checked', String(Boolean(isHandoff)));
  }
}

function renderSectorKeywordChips() {
  const preview = $('#sec-keywords-preview');
  const hidden = $('#sec-keywords');
  const countEl = $('#sec-kw-count');
  const list = sectorUiState.keywords;
  if (hidden) hidden.value = list.join(', ');
  if (countEl) countEl.textContent = `${list.length} ${list.length === 1 ? 'termo' : 'termos'}`;
  if (!preview) return;
  if (!list.length) {
    preview.innerHTML = '<span class="sec-kw-empty">Nenhuma palavra-chave adicionada ainda</span>';
    return;
  }
  preview.innerHTML = list.map((kw, idx) => `<span class="sec-kw-chip"><span>${esc(kw)}</span><button type="button" class="sec-kw-remove" data-sec-kw-del="${idx}" aria-label="Remover ${esc(kw)}">×</button></span>`).join('');
  preview.querySelectorAll('[data-sec-kw-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.secKwDel);
      if (Number.isInteger(idx) && idx >= 0) {
        sectorUiState.keywords.splice(idx, 1);
        renderSectorKeywordChips();
        runSectorTriageSimulation();
      }
    });
  });
}

function addSectorKeywordsFromInput(raw) {
  const parts = String(raw || '').split(',').map((s) => s.trim().slice(0, 60)).filter(Boolean);
  if (!parts.length) return;
  const existingLower = new Set(sectorUiState.keywords.map((k) => k.toLowerCase()));
  for (const part of parts) {
    if (sectorUiState.keywords.length >= 50) break;
    if (!existingLower.has(part.toLowerCase())) {
      sectorUiState.keywords.push(part);
      existingLower.add(part.toLowerCase());
    }
  }
  renderSectorKeywordChips();
  runSectorTriageSimulation();
}

function updateSectorPromptCounter() {
  const promptEl = $('#sec-prompt');
  const countEl = $('#sec-prompt-count');
  if (promptEl && countEl) {
    countEl.textContent = `${promptEl.value.length} / 2000`;
  }
}

function setSectorModalTab(tabName) {
  sectorUiState.activeTab = tabName || 'geral';
  document.querySelectorAll('#sector-modal-tabs .sector-tab-btn').forEach((btn) => {
    const isAct = btn.dataset.secTab === sectorUiState.activeTab;
    btn.classList.toggle('active', isAct);
    btn.setAttribute('aria-selected', String(isAct));
  });
  document.querySelectorAll('#sector-modal .sector-tab-pane').forEach((pane) => {
    pane.classList.toggle('hidden', pane.dataset.secPane !== sectorUiState.activeTab);
  });
  if (sectorUiState.activeTab === 'simular') {
    runSectorTriageSimulation();
    setTimeout(() => $('#sec-sim-input')?.focus(), 40);
  }
}

function runSectorTriageSimulation() {
  const resultEl = $('#sec-sim-result');
  const inputEl = $('#sec-sim-input');
  if (!resultEl) return;
  const sample = String(inputEl?.value || '').trim();
  if (!sample) {
    resultEl.innerHTML = '<div class="sec-sim-empty">Digite uma frase de teste acima ou escolha um exemplo para visualizar qual setor seria acionado.</div>';
    return;
  }

  const normalize = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const normSample = normalize(sample);

  // Combine saved sectors with current modal draft (if name or id present)
  const draftName = $('#sec-name')?.value?.trim() || '';
  const draftId = slugifySectorId($('#sec-id')?.value?.trim() || draftName);
  const poolMap = new Map(customSectorsCache.map((s) => [s.id, { ...s, _isDraft: false }]));
  if (draftId || draftName) {
    poolMap.set(draftId || '__draft__', {
      id: draftId || 'rascunho',
      name: draftName || draftId || 'Setor em edição',
      keywords: [...sectorUiState.keywords],
      handoffEnabled: Boolean($('#sec-handoff')?.checked),
      isActive: Boolean($('#sec-active')?.checked ?? true),
      responsiblePhone: $('#sec-phone')?.value?.trim() || '',
      _isDraft: true,
    });
  }

  const scored = [];
  for (const sec of poolMap.values()) {
    if (sec.isActive === false) continue;
    const matched = (sec.keywords || []).filter((kw) => {
      const nkw = normalize(kw);
      return nkw && normSample.includes(nkw);
    });
    if (matched.length > 0) {
      scored.push({ sector: sec, matched, score: matched.length * 10 + matched.reduce((a, k) => a + k.length, 0) });
    }
  }
  scored.sort((a, b) => b.score - a.score);

  if (!scored.length) {
    resultEl.innerHTML = `<div class="sec-sim-empty">Nenhuma palavra-chave direta encontrada para esta frase. A Lia usará o entendimento semântico da IA para classificar a intenção.</div>`;
    return;
  }

  const top = scored[0];
  const others = scored.slice(1, 3);
  resultEl.innerHTML = `
    <div class="sec-sim-winner">
      <div class="sec-sim-winner-head">
        <div>
          <span class="sec-sim-kicker">Destino previsto${top.sector._isDraft ? ' · Rascunho atual' : ''}</span>
          <strong>${esc(top.sector.name)} <code>${esc(top.sector.id)}</code></strong>
        </div>
        <span class="sec-card-mode ${top.sector.handoffEnabled ? 'is-human' : 'is-bot'}">${top.sector.handoffEnabled ? 'Handoff humano' : 'IA atende'}</span>
      </div>
      <div class="sec-sim-matches">Termos reconhecidos: ${top.matched.map((m) => `<strong>${esc(m)}</strong>`).join(', ')}</div>
    </div>
    ${others.length ? `<div class="sec-sim-others">Outras correspondências: ${others.map((o) => `${esc(o.sector.name)} (${o.matched.length})`).join(' · ')}</div>` : ''}
  `;
}

function openSectorModal(sector = null, { tab = 'geral', isClone = false } = {}) {
  const modal = $('#sector-modal');
  if (!modal) return;
  const isEdit = Boolean(sector && !isClone);
  sectorUiState.editingId = isEdit ? sector.id : null;
  sectorUiState.idTouched = isEdit;
  sectorUiState.deleteArmed = false;

  const titleEl = $('#sector-modal-title');
  const subEl = $('#sector-modal-subtitle');
  const presetsWrap = $('#sec-presets-wrap');
  const idInput = $('#sec-id');
  const idHint = $('#sec-id-hint');
  const delBtn = $('#sec-delete-btn');
  const saveBtn = $('#sec-save-btn');
  const modeInput = $('#sec-edit-mode');

  if (modeInput) modeInput.value = isEdit ? 'edit' : 'create';
  if (titleEl) {
    titleEl.textContent = isEdit
      ? `Configurar Setor · ${sector.name}`
      : (isClone ? `Duplicar Setor` : 'Novo Setor');
  }
  if (subEl) {
    subEl.textContent = isEdit
      ? `ID: ${sector.id} · Ajuste triagem, palavras-chave e instruções da IA`
      : 'Configure identidade, palavras-chave de triagem e comportamento da IA';
  }
  if (presetsWrap) presetsWrap.classList.toggle('hidden', isEdit);
  if (delBtn) {
    delBtn.classList.toggle('hidden', !isEdit);
    delBtn.textContent = 'Remover Setor';
  }
  if (saveBtn) saveBtn.textContent = isEdit ? 'Salvar Alterações' : 'Criar Setor';

  const baseName = isClone && sector ? `${sector.name} (Cópia)` : (sector?.name || '');
  const baseId = isClone && sector ? slugifySectorId(`${sector.id}-copia`) : (sector?.id || '');

  if ($('#sec-name')) $('#sec-name').value = baseName;
  if (idInput) {
    idInput.value = baseId;
    idInput.readOnly = isEdit;
  }
  if (idHint) {
    idHint.textContent = isEdit
      ? 'Identificador fixo para manter vínculo com leads e histórico'
      : 'Gerado automaticamente a partir do nome';
  }
  if ($('#sec-description')) $('#sec-description').value = sector?.description || '';
  if ($('#sec-phone')) $('#sec-phone').value = sector?.responsiblePhone || '';
  if ($('#sec-active')) $('#sec-active').checked = sector ? sector.isActive !== false : true;
  if ($('#sec-prompt')) $('#sec-prompt').value = sector?.promptInstructions || '';
  if ($('#sec-keyword-add')) $('#sec-keyword-add').value = '';

  sectorUiState.keywords = Array.isArray(sector?.keywords) ? [...sector.keywords] : [];
  syncSectorModeUI(Boolean(sector?.handoffEnabled));
  renderSectorKeywordChips();
  updateSectorPromptCounter();
  setSectorModalTab(tab);

  modal.classList.remove('hidden');
  if (tab === 'geral') {
    setTimeout(() => $('#sec-name')?.focus(), 40);
  }
}

function closeSectorModal() {
  const modal = $('#sector-modal');
  if (modal) modal.classList.add('hidden');
  sectorUiState.deleteArmed = false;
}

function renderCustomSectorsList() {
  const listEl = $('#sectors-list');
  const totalEl = $('#sectors-total-meta');
  if (!listEl) return;

  const activeCount = customSectorsCache.filter((s) => s.isActive !== false).length;
  if (totalEl) {
    totalEl.textContent = `${customSectorsCache.length} ${customSectorsCache.length === 1 ? 'setor' : 'setores'} · ${activeCount} ${activeCount === 1 ? 'ativo' : 'ativos'}`;
  }

  const q = sectorUiState.search.trim().toLowerCase();
  const filtered = customSectorsCache.filter((s) => {
    const isActive = s.isActive !== false;
    if (sectorUiState.filter === 'ai' && (s.handoffEnabled || !isActive)) return false;
    if (sectorUiState.filter === 'handoff' && (!s.handoffEnabled || !isActive)) return false;
    if (sectorUiState.filter === 'inactive' && isActive) return false;
    if (!q) return true;
    const hay = [s.name, s.id, s.description, s.promptInstructions, ...(s.keywords || []), s.responsiblePhone]
      .filter(Boolean).join(' ').toLowerCase();
    return hay.includes(q);
  });

  if (!filtered.length) {
    listEl.innerHTML = `<div class="panel sectors-empty-state">
      <strong>${customSectorsCache.length ? 'Nenhum setor encontrado neste filtro' : 'Nenhum setor cadastrado'}</strong>
      <p>${customSectorsCache.length ? 'Tente ajustar a busca ou limpar o filtro selecionado.' : 'Crie seu primeiro setor para organizar a triagem automática da Lia.'}</p>
      ${customSectorsCache.length ? '' : '<button type="button" class="btn-handoff primary" id="sec-empty-create-btn">Criar Primeiro Setor</button>'}
    </div>`;
    $('#sec-empty-create-btn')?.addEventListener('click', () => openSectorModal(null));
    return;
  }

  listEl.innerHTML = filtered.map((s) => {
    const isActive = s.isActive !== false;
    const keywords = Array.isArray(s.keywords) ? s.keywords : [];
    const shownKws = keywords.slice(0, 6);
    const extraKws = keywords.length - shownKws.length;
    const phoneText = s.responsiblePhone ? `Resp.: ${esc(s.responsiblePhone)}` : '';
    return `<article class="panel sector-card ${isActive ? '' : 'is-paused'}" data-sector-card="${esc(s.id)}">
      <div class="sector-card-head">
        <div class="sector-card-identity">
          <div class="sector-card-title-row">
            <strong>${esc(s.name)}</strong>
            <code class="sector-card-id">${esc(s.id)}</code>
          </div>
          <div class="sector-card-meta-line">
            <span class="sec-card-mode ${s.handoffEnabled ? 'is-human' : 'is-bot'}">${s.handoffEnabled ? 'Handoff humano' : 'IA atende'}</span>
            ${!isActive ? '<span class="sector-card-sep">·</span><span class="sec-card-paused-label">Pausado</span>' : ''}
            ${phoneText ? `<span class="sector-card-sep">·</span><span class="sector-card-phone">${phoneText}</span>` : ''}
          </div>
        </div>
        <label class="sector-card-switch" title="${isActive ? 'Pausar setor na triagem' : 'Reativar setor na triagem'}">
          <input type="checkbox" data-sec-toggle="${esc(s.id)}" ${isActive ? 'checked' : ''} aria-label="Alternar status do setor ${esc(s.name)}" />
        </label>
      </div>

      ${s.description ? `<p class="sector-card-desc">${esc(s.description)}</p>` : ''}
      ${s.promptInstructions ? `<p class="sector-card-prompt">${esc(s.promptInstructions)}</p>` : ''}

      <div class="sector-card-keywords">
        ${shownKws.length
          ? `${shownKws.map((k) => `<span class="sector-kw-tag">${esc(k)}</span>`).join('')}${extraKws > 0 ? `<span class="sector-kw-more">+${extraKws}</span>` : ''}`
          : '<span class="sector-kw-none">Sem palavras-chave configuradas</span>'}
      </div>

      <div class="sector-card-foot">
        <button type="button" class="btn-handoff btn-sm" data-sec-edit="${esc(s.id)}">Configurar</button>
        <button type="button" class="btn-handoff btn-sm" data-sec-clone="${esc(s.id)}" title="Criar novo setor a partir deste">Duplicar</button>
      </div>
    </article>`;
  }).join('');

  listEl.querySelectorAll('[data-sec-edit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const s = customSectorsCache.find((x) => x.id === btn.dataset.secEdit);
      if (s) openSectorModal(s, { tab: 'geral' });
    });
  });

  listEl.querySelectorAll('[data-sec-clone]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const s = customSectorsCache.find((x) => x.id === btn.dataset.secClone);
      if (s) openSectorModal(s, { tab: 'geral', isClone: true });
    });
  });

  listEl.querySelectorAll('[data-sec-toggle]').forEach((chk) => {
    chk.addEventListener('change', async () => {
      const id = chk.dataset.secToggle;
      const s = customSectorsCache.find((x) => x.id === id);
      if (!s) return;
      const nextActive = chk.checked;
      chk.disabled = true;
      try {
        await api('/api/dashboard/sectors-custom', {
          method: 'POST',
          body: JSON.stringify({ ...s, isActive: nextActive }),
        });
        s.isActive = nextActive;
        syncSectorDropdowns(customSectorsCache);
        renderCustomSectorsList();
        showToast({
          title: nextActive ? 'Setor ativado' : 'Setor pausado',
          message: `${s.name} foi ${nextActive ? 'reativado na triagem' : 'pausado na triagem'}.`,
          type: 'success',
        });
      } catch (err) {
        chk.checked = !nextActive;
        showToast({ title: 'Erro ao atualizar setor', message: err?.message || 'Não foi possível alterar o status.', type: 'error' });
      } finally {
        chk.disabled = false;
      }
    });
  });
}

async function loadCustomSectors() {
  const data = await api('/api/dashboard/sectors-custom');
  customSectorsCache = Array.isArray(data?.sectors) ? data.sectors : [];
  syncSectorDropdowns(customSectorsCache);
  renderCustomSectorsList();
}

// Toolbar & Header Triggers
$('#sec-new-btn')?.addEventListener('click', () => openSectorModal(null, { tab: 'geral' }));
$('#sec-triage-test-btn')?.addEventListener('click', () => openSectorModal(null, { tab: 'simular' }));

$('#sectors-search')?.addEventListener('input', (e) => {
  sectorUiState.search = e.target.value || '';
  renderCustomSectorsList();
});

$('#sectors-filter-tabs')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-sec-filter]');
  if (!btn) return;
  sectorUiState.filter = btn.dataset.secFilter || 'all';
  document.querySelectorAll('#sectors-filter-tabs .sectors-filter-btn').forEach((b) => {
    b.classList.toggle('active', b === btn);
  });
  renderCustomSectorsList();
});

// Modal Tabs, Close, Presets, Auto-Slug, Keywords, Mode & Prompt Helpers
$('#sector-modal-tabs')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-sec-tab]');
  if (btn) setSectorModalTab(btn.dataset.secTab);
});

$('#sector-modal-close')?.addEventListener('click', closeSectorModal);
$('#sec-cancel-btn')?.addEventListener('click', closeSectorModal);
$('#sector-modal')?.addEventListener('click', (e) => {
  if (e.target === $('#sector-modal')) closeSectorModal();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('#sector-modal') && !$('#sector-modal').classList.contains('hidden')) {
    closeSectorModal();
  }
});

$('#sec-name')?.addEventListener('input', (e) => {
  if (sectorUiState.editingId || sectorUiState.idTouched) return;
  const idEl = $('#sec-id');
  if (idEl) idEl.value = slugifySectorId(e.target.value);
});

$('#sec-id')?.addEventListener('input', (e) => {
  if (sectorUiState.editingId) return;
  sectorUiState.idTouched = Boolean(e.target.value.trim());
});

$('#sec-presets-row')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-sec-preset]');
  if (!btn) return;
  const preset = SECTOR_PRESETS[btn.dataset.secPreset];
  if (!preset) return;
  if ($('#sec-name')) $('#sec-name').value = preset.name;
  if ($('#sec-id') && !$('#sec-id').readOnly) {
    $('#sec-id').value = preset.id;
    sectorUiState.idTouched = false;
  }
  if ($('#sec-description')) $('#sec-description').value = preset.description;
  if ($('#sec-prompt')) $('#sec-prompt').value = preset.promptInstructions;
  sectorUiState.keywords = [...preset.keywords];
  syncSectorModeUI(Boolean(preset.handoffEnabled));
  renderSectorKeywordChips();
  updateSectorPromptCounter();
  showToast({ title: 'Modelo aplicado', message: `Campos preenchidos com o modelo "${preset.name}".`, type: 'info', duration: 2600 });
});

$('#sec-keyword-add-btn')?.addEventListener('click', () => {
  const inp = $('#sec-keyword-add');
  if (!inp) return;
  addSectorKeywordsFromInput(inp.value);
  inp.value = '';
  inp.focus();
});

$('#sec-keyword-add')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ',') {
    e.preventDefault();
    const inp = e.currentTarget;
    addSectorKeywordsFromInput(inp.value);
    inp.value = '';
  }
});

$('#sec-mode-bot')?.addEventListener('click', () => syncSectorModeUI(false));
$('#sec-mode-human')?.addEventListener('click', () => syncSectorModeUI(true));
$('#sec-prompt')?.addEventListener('input', updateSectorPromptCounter);

$('#sec-prompt-helpers')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-sec-snippet]');
  const promptEl = $('#sec-prompt');
  if (!btn || !promptEl) return;
  const snippet = btn.dataset.secSnippet || '';
  const cur = promptEl.value.trim();
  if (!cur.includes(snippet)) {
    promptEl.value = cur ? `${cur}\n${snippet}` : snippet;
    updateSectorPromptCounter();
  }
  promptEl.focus();
});

$('#sec-sim-input')?.addEventListener('input', runSectorTriageSimulation);
$('#sector-modal')?.addEventListener('click', (e) => {
  const sampleBtn = e.target.closest('[data-sec-sample]');
  if (!sampleBtn) return;
  const inp = $('#sec-sim-input');
  if (inp) {
    inp.value = sampleBtn.dataset.secSample || '';
    runSectorTriageSimulation();
  }
});

$('#sec-delete-btn')?.addEventListener('click', async () => {
  const id = sectorUiState.editingId;
  const btn = $('#sec-delete-btn');
  if (!id || !btn) return;
  if (!sectorUiState.deleteArmed) {
    sectorUiState.deleteArmed = true;
    btn.textContent = 'Confirmar Exclusão';
    setTimeout(() => {
      if (sectorUiState.deleteArmed && btn) {
        sectorUiState.deleteArmed = false;
        btn.textContent = 'Remover Setor';
      }
    }, 4500);
    return;
  }
  btn.disabled = true;
  try {
    await api(`/api/dashboard/sectors-custom?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    closeSectorModal();
    await loadCustomSectors();
    showToast({ title: 'Setor removido', message: `O setor "${id}" foi excluído com sucesso.`, type: 'success' });
  } catch (err) {
    showToast({ title: 'Erro ao remover setor', message: err?.message || 'Não foi possível remover o setor.', type: 'error' });
  } finally {
    btn.disabled = false;
  }
});

$('#sec-save-btn')?.addEventListener('click', async () => {
  const pendingKw = $('#sec-keyword-add')?.value?.trim();
  if (pendingKw) {
    addSectorKeywordsFromInput(pendingKw);
    if ($('#sec-keyword-add')) $('#sec-keyword-add').value = '';
  }

  const name = $('#sec-name')?.value?.trim() || '';
  const id = slugifySectorId($('#sec-id')?.value?.trim() || name);
  if (!name && !id) {
    setSectorModalTab('geral');
    $('#sec-name')?.focus();
    showToast({ title: 'Informe o nome do setor', message: 'Preencha pelo menos o nome para cadastrar o setor.', type: 'warning' });
    return;
  }

  const saveBtn = $('#sec-save-btn');
  const wasEdit = Boolean(sectorUiState.editingId);
  if (saveBtn) saveBtn.disabled = true;
  try {
    await api('/api/dashboard/sectors-custom', {
      method: 'POST',
      body: JSON.stringify({
        id,
        name: name || id,
        description: $('#sec-description')?.value?.trim() || '',
        responsiblePhone: $('#sec-phone')?.value?.trim() || '',
        handoffEnabled: Boolean($('#sec-handoff')?.checked),
        isActive: Boolean($('#sec-active')?.checked ?? true),
        keywords: sectorUiState.keywords,
        promptInstructions: $('#sec-prompt')?.value?.trim() || '',
      }),
    });
    closeSectorModal();
    await loadCustomSectors();
    showToast({
      title: wasEdit ? 'Setor atualizado' : 'Setor cadastrado',
      message: `${name || id} salvo e sincronizado com a triagem.`,
      type: 'success',
    });
  } catch (err) {
    showToast({ title: 'Erro ao salvar setor', message: err?.message || 'Verifique os campos e tente novamente.', type: 'error' });
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
});

// ============================================================================
// AGENDA INTELIGENTE (CALENDÁRIO MÊS / SEMANA / DIA / LISTA + SLOTS + CRM)
// ============================================================================
const AGENDA_CAT_META = {
  reuniao: { label: 'Reunião', color: '#3b82f6' },
  followup: { label: 'Follow-up', color: '#4e8c6e' },
  demonstracao: { label: 'Demonstração', color: '#8b5cf6' },
  suporte: { label: 'Suporte', color: '#f59e0b' },
  pessoal: { label: 'Pessoal', color: '#64748b' },
  bloqueio: { label: 'Bloqueio', color: '#ef4444' }
};

const AGENDA_STATUS_LABELS = {
  scheduled: 'Agendado',
  confirmed: 'Confirmado',
  pending: 'Pendente',
  completed: 'Concluído',
  sent: 'Enviado',
  fulfilled: 'Concluído',
  cancelled: 'Cancelado',
  no_show: 'Não compareceu',
  overdue: 'Atrasado',
  in_progress: 'Em andamento'
};

const AGENDA_TYPE_LABELS = {
  meeting: 'Reunião',
  reminder: 'Retorno WhatsApp',
  commitment: 'Rotina Lia',
  google: 'Google Calendar'
};

function agendaLocalDateKey(dateObj) {
  const d = dateObj instanceof Date ? dateObj : new Date(dateObj);
  if (Number.isNaN(d.getTime())) return '';
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function agendaParseLocalKey(key) {
  const m = String(key || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return new Date();
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0, 0);
}

function agendaToDatetimeLocal(dateOrIso) {
  const d = dateOrIso instanceof Date ? dateOrIso : new Date(dateOrIso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function agendaFormatCountdown(mins) {
  const m = Math.max(0, Number(mins) || 0);
  if (m < 1) return 'agora';
  if (m < 60) return `em ${m} min`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  if (h < 24) return rem ? `em ${h}h ${rem}m` : `em ${h}h`;
  const days = Math.floor(h / 24);
  return days === 1 ? 'amanhã' : `em ${days} dias`;
}

function agendaSafeUrl(raw = '') {
  const s = String(raw || '').trim();
  if (/^https?:\/\//i.test(s)) return s;
  return '';
}

const agendaState = {
  items: [],
  suggestedSlots: [],
  businessHours: { start: '09:00', end: '18:00', weekdays: [1, 2, 3, 4, 5] },
  viewMode: (typeof window !== 'undefined' && window.innerWidth < 860) ? 'list' : 'week',
  anchorDate: new Date(),
  selectedDateKey: agendaLocalDateKey(new Date()),
  typeFilter: 'all',
  categoryFilter: 'all',
  statusFilter: 'active',
  googleConnected: false,
  summary: {},
  editingId: null,
  lastConflictPayload: null
};

function getFilteredAgendaItems() {
  const q = ($('#agenda-search')?.value || '').trim().toLowerCase();
  const statusFilter = $('#agenda-status-filter')?.value || agendaState.statusFilter || 'active';
  const typeFilter = $('#agenda-type-filter')?.value || agendaState.typeFilter || 'all';
  const categoryFilter = $('#agenda-category-filter')?.value || agendaState.categoryFilter || 'all';

  return (agendaState.items || []).filter(item => {
    if (typeFilter !== 'all' && item.type !== typeFilter) return false;
    const cat = item.category || 'reuniao';
    if (categoryFilter !== 'all' && cat !== categoryFilter) return false;
    const st = String(item.status || 'scheduled').toLowerCase();
    const isDone = ['completed', 'sent', 'fulfilled'].includes(st);
    const isCancel = ['cancelled', 'missed', 'no_show'].includes(st);
    if (statusFilter === 'active' && (isDone || isCancel)) return false;
    if (statusFilter === 'completed' && !isDone) return false;
    if (statusFilter === 'cancelled' && !isCancel) return false;
    if (q) {
      const hay = `${item.title || ''} ${item.clientName || ''} ${item.phone || ''} ${item.location || ''} ${item.assignee || ''} ${item.notes || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

async function loadAgendaView() {
  const data = await api('/api/dashboard/agenda');
  agendaState.items = Array.isArray(data?.items) ? data.items : [];
  agendaState.googleConnected = Boolean(data?.googleConnected);
  agendaState.summary = data?.summary || {};
  agendaState.suggestedSlots = Array.isArray(data?.suggestedSlots) ? data.suggestedSlots : [];
  if (data?.businessHours) agendaState.businessHours = data.businessHours;

  const gBadge = $('#agenda-google-badge');
  if (gBadge) {
    gBadge.className = agendaState.googleConnected ? 'agenda-provider-meta is-connected' : 'agenda-provider-meta';
    gBadge.innerHTML = `<span class="agenda-provider-dot"></span><span>${agendaState.googleConnected ? 'Google Calendar conectado' : 'Agenda Nativa ativa'}</span>`;
  }
  const activeTotal = (agendaState.summary.meetings || 0) + (agendaState.summary.reminders || 0) + (agendaState.summary.commitments || 0);
  const badge = $('#agenda-count');
  if (badge) badge.textContent = String(activeTotal);

  renderAgenda();
}

async function reloadSmartSlots() {
  const dur = Number($('#agenda-slot-duration')?.value || 30);
  const container = $('#agenda-smart-slots');
  if (container) container.innerHTML = '<div class="agenda-empty-inline">Calculando janelas livres…</div>';
  try {
    const res = await api(`/api/dashboard/agenda/slots?duration=${encodeURIComponent(dur)}&days=7&limit=6`);
    agendaState.suggestedSlots = Array.isArray(res?.slots) ? res.slots : [];
    renderAgendaSidebar(getFilteredAgendaItems());
  } catch {
    renderAgendaSidebar(getFilteredAgendaItems());
  }
}

function updateAgendaPeriodLabel() {
  const el = $('#agenda-period-label');
  if (!el) return;
  const anchor = agendaState.anchorDate instanceof Date ? agendaState.anchorDate : new Date();
  if (agendaState.viewMode === 'month') {
    const txt = anchor.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
    el.textContent = txt.charAt(0).toUpperCase() + txt.slice(1);
    return;
  }
  if (agendaState.viewMode === 'week') {
    const start = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - anchor.getDay());
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
    const sFmt = start.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' }).replace('.', '');
    const eFmt = end.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' }).replace('.', '');
    el.textContent = `${sFmt} – ${eFmt}`;
    return;
  }
  if (agendaState.viewMode === 'day') {
    const focus = agendaParseLocalKey(agendaState.selectedDateKey);
    const txt = focus.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });
    el.textContent = txt.charAt(0).toUpperCase() + txt.slice(1);
    return;
  }
  el.textContent = 'Todos os compromissos';
}

function renderAgendaKpis() {
  const kpiEl = $('#agenda-kpi-grid');
  if (!kpiEl) return;
  const sum = agendaState.summary || {};
  const next = sum.nextEvent || null;
  const nextLabel = next
    ? `${next.title.length > 26 ? `${next.title.slice(0, 25)}…` : next.title}`
    : 'Agenda livre';
  const nextSub = next
    ? `${new Date(next.startAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })} · ${agendaFormatCountdown(next.minutesUntil)}`
    : 'Nenhum próximo compromisso';

  kpiEl.innerHTML = `
    <div class="agenda-kpi-row">
      <div class="agenda-kpi-item">
        <span class="agenda-kpi-label">Hoje</span>
        <strong class="agenda-kpi-value">${esc(sum.today ?? 0)}</strong>
        <span class="agenda-kpi-sub">${esc(sum.meetings ?? 0)} reuniões ativas</span>
      </div>
      <div class="agenda-kpi-item">
        <span class="agenda-kpi-label">Próximos 7 dias</span>
        <strong class="agenda-kpi-value">${esc(sum.week ?? 0)}</strong>
        <span class="agenda-kpi-sub">${esc(sum.reminders ?? 0)} retornos · ${esc(sum.commitments ?? 0)} rotinas</span>
      </div>
      <div class="agenda-kpi-item">
        <span class="agenda-kpi-label">Concluídos</span>
        <strong class="agenda-kpi-value is-accent">${esc(sum.completed ?? 0)}</strong>
        <span class="agenda-kpi-sub">${esc(sum.completionRate ?? 0)}% taxa de execução</span>
      </div>
      <div class="agenda-kpi-item">
        <span class="agenda-kpi-label">Conflitos</span>
        <strong class="agenda-kpi-value ${(sum.conflicts || 0) > 0 ? 'is-warn' : ''}">${esc(sum.conflicts ?? 0)}</strong>
        <span class="agenda-kpi-sub">${(sum.conflicts || 0) > 0 ? 'Sobreposição detectada' : 'Nenhum horário sobreposto'}</span>
      </div>
      <button type="button" class="agenda-kpi-item agenda-kpi-next" id="agenda-kpi-next-btn" ${next ? `data-next-id="${esc(next.id)}"` : 'disabled'}>
        <span class="agenda-kpi-label">Próximo Compromisso</span>
        <strong class="agenda-kpi-next-title">${esc(nextLabel)}</strong>
        <span class="agenda-kpi-sub">${esc(nextSub)}</span>
      </button>
    </div>
  `;

  $('#agenda-kpi-next-btn')?.addEventListener('click', () => {
    if (!next?.id) return;
    const item = agendaState.items.find(i => i.id === next.id);
    if (!item) return;
    agendaState.selectedDateKey = agendaLocalDateKey(item.startAt);
    agendaState.anchorDate = agendaParseLocalKey(agendaState.selectedDateKey);
    if (item.type === 'meeting') openAgendaModal({ editItem: item });
    else {
      agendaState.viewMode = 'day';
      syncAgendaViewSwitcher();
      renderAgenda();
    }
  });
}

function renderAgendaMonth(filtered) {
  const anchor = agendaState.anchorDate instanceof Date ? agendaState.anchorDate : new Date();
  const year = anchor.getFullYear();
  const month = anchor.getMonth();
  const firstDay = new Date(year, month, 1);
  const startGrid = new Date(year, month, 1 - firstDay.getDay());
  const todayKey = agendaLocalDateKey(new Date());

  const byDay = new Map();
  for (const item of filtered) {
    const k = agendaLocalDateKey(item.startAt);
    if (!k) continue;
    if (!byDay.has(k)) byDay.set(k, []);
    byDay.get(k).push(item);
  }

  const weekdays = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
  const cells = [];
  for (let i = 0; i < 42; i += 1) {
    const cellDate = new Date(startGrid.getFullYear(), startGrid.getMonth(), startGrid.getDate() + i);
    const key = agendaLocalDateKey(cellDate);
    const isOtherMonth = cellDate.getMonth() !== month;
    const isToday = key === todayKey;
    const isSelected = key === agendaState.selectedDateKey;
    const dayItems = byDay.get(key) || [];
    const visible = dayItems.slice(0, 3);
    const overflow = dayItems.length - visible.length;

    const eventsHtml = visible.map(item => {
      const cat = AGENDA_CAT_META[item.category] || AGENDA_CAT_META.reuniao;
      const d = new Date(item.startAt);
      const tStr = Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
      const st = String(item.status || 'scheduled').toLowerCase();
      const doneCls = ['completed', 'sent', 'fulfilled'].includes(st) ? ' is-done' : '';
      const confCls = item.hasConflict ? ' is-conflict' : '';
      return `<button type="button" class="ag-month-ev${doneCls}${confCls}" data-ag-open="${esc(item.id)}" title="${esc(`${tStr} ${item.title}${item.clientName ? ` · ${item.clientName}` : ''}`)}">
        <span class="ag-cat-dot" style="background:${esc(cat.color)};"></span>
        <span class="ag-ev-time">${esc(tStr)}</span>
        <span class="ag-ev-title">${esc(item.title)}</span>
      </button>`;
    }).join('');

    cells.push(`
      <div class="ag-month-cell${isOtherMonth ? ' is-outside' : ''}${isToday ? ' is-today' : ''}${isSelected ? ' is-selected' : ''}" data-day-key="${esc(key)}">
        <div class="ag-month-cell-head">
          <span class="ag-month-day-num">${esc(cellDate.getDate())}</span>
          <button type="button" class="ag-cell-add" data-ag-quick-day="${esc(key)}" title="Novo agendamento neste dia" aria-label="Agendar em ${esc(key)}">+</button>
        </div>
        <div class="ag-month-events">
          ${eventsHtml}
          ${overflow > 0 ? `<button type="button" class="ag-month-more" data-ag-jump-day="${esc(key)}">+${overflow} mais</button>` : ''}
        </div>
      </div>
    `);
  }

  return `
    <div class="ag-month-grid-wrap">
      <div class="ag-month-weekdays">${weekdays.map(w => `<div>${w}</div>`).join('')}</div>
      <div class="ag-month-grid">${cells.join('')}</div>
    </div>
  `;
}

function renderAgendaWeek(filtered) {
  const anchor = agendaState.anchorDate instanceof Date ? agendaState.anchorDate : new Date();
  const weekStart = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - anchor.getDay());
  const todayKey = agendaLocalDateKey(new Date());
  const START_HOUR = 7;
  const END_HOUR = 21;
  const HOUR_HEIGHT = 54;
  const totalHeight = (END_HOUR - START_HOUR) * HOUR_HEIGHT;

  const days = [];
  for (let i = 0; i < 7; i += 1) {
    const d = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + i);
    days.push({
      date: d,
      key: agendaLocalDateKey(d),
      weekday: d.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', ''),
      dayNum: d.getDate()
    });
  }

  const byDay = new Map();
  for (const item of filtered) {
    const k = agendaLocalDateKey(item.startAt);
    if (!k) continue;
    if (!byDay.has(k)) byDay.set(k, []);
    byDay.get(k).push(item);
  }

  const now = new Date();
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const showNowLine = nowMinutes >= START_HOUR * 60 && nowMinutes <= END_HOUR * 60;
  const nowTopPx = ((nowMinutes - START_HOUR * 60) / 60) * HOUR_HEIGHT;

  const hourLabels = [];
  for (let h = START_HOUR; h < END_HOUR; h += 1) {
    hourLabels.push(`<div class="ag-week-hour-label" style="height:${HOUR_HEIGHT}px;">${String(h).padStart(2, '0')}:00</div>`);
  }

  const headHtml = days.map(d => {
    const isToday = d.key === todayKey;
    const isSelected = d.key === agendaState.selectedDateKey;
    const count = (byDay.get(d.key) || []).length;
    return `
      <button type="button" class="ag-week-day-head${isToday ? ' is-today' : ''}${isSelected ? ' is-selected' : ''}" data-day-key="${esc(d.key)}">
        <span class="ag-week-wd">${esc(d.weekday)}</span>
        <strong class="ag-week-dn">${esc(d.dayNum)}</strong>
        ${count > 0 ? `<span class="ag-week-dc">${count}</span>` : ''}
      </button>
    `;
  }).join('');

  const colsHtml = days.map(d => {
    const isToday = d.key === todayKey;
    const dayItems = byDay.get(d.key) || [];
    const slotCells = [];
    for (let h = START_HOUR; h < END_HOUR; h += 1) {
      slotCells.push(`<div class="ag-week-slot" style="height:${HOUR_HEIGHT}px;" data-ag-slot-day="${esc(d.key)}" data-ag-slot-hour="${h}" title="Clique para agendar às ${String(h).padStart(2, '0')}:00"></div>`);
    }

    const placed = dayItems.map(item => {
      const startDate = new Date(item.startAt);
      if (Number.isNaN(startDate.getTime())) return null;
      const startMin = startDate.getHours() * 60 + startDate.getMinutes();
      const clampedStart = Math.max(START_HOUR * 60, Math.min((END_HOUR - 0.5) * 60, startMin));
      const dur = Math.max(20, Math.min(240, Number(item.durationMinutes) || 30));
      return { item, startDate, startMin: clampedStart, endMin: clampedStart + dur, dur, lane: 0, totalLanes: 1 };
    }).filter(Boolean).sort((a, b) => a.startMin - b.startMin || b.dur - a.dur);

    const active = [];
    for (const ev of placed) {
      for (let i = active.length - 1; i >= 0; i -= 1) {
        if (active[i].endMin <= ev.startMin) active.splice(i, 1);
      }
      const usedLanes = new Set(active.map(a => a.lane));
      let lane = 0;
      while (usedLanes.has(lane)) lane += 1;
      ev.lane = lane;
      active.push(ev);
      const maxLane = Math.max(...active.map(a => a.lane)) + 1;
      for (const a of active) a.totalLanes = Math.max(a.totalLanes, maxLane);
    }

    const blocks = placed.map(({ item, startDate, startMin, dur, lane, totalLanes }) => {
      const top = ((startMin - START_HOUR * 60) / 60) * HOUR_HEIGHT;
      const height = Math.max(26, Math.min(totalHeight - top, (dur / 60) * HOUR_HEIGHT - 2));
      const widthPct = 100 / Math.max(1, totalLanes);
      const leftPct = lane * widthPct;
      const cat = AGENDA_CAT_META[item.category] || AGENDA_CAT_META.reuniao;
      const tStr = startDate.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
      const st = String(item.status || 'scheduled').toLowerCase();
      const doneCls = ['completed', 'sent', 'fulfilled'].includes(st) ? ' is-done' : '';
      const confCls = item.hasConflict ? ' is-conflict' : '';
      return `
        <button type="button" class="ag-week-ev${doneCls}${confCls}" style="top:${top}px;height:${height}px;left:calc(${leftPct}% + 2px);width:calc(${widthPct}% - 4px);" data-ag-open="${esc(item.id)}" title="${esc(`${tStr} · ${item.title}${item.clientName ? ` · ${item.clientName}` : ''}`)}">
          <div class="ag-week-ev-top">
            <span class="ag-cat-dot" style="background:${esc(cat.color)};"></span>
            <span class="ag-week-ev-time">${esc(tStr)}</span>
            ${item.hasConflict ? '<span class="ag-conflict-mark">Conflito</span>' : ''}
          </div>
          <div class="ag-week-ev-title">${esc(item.title)}</div>
          ${height >= 44 && item.clientName ? `<div class="ag-week-ev-sub">${esc(item.clientName)}</div>` : ''}
        </button>
      `;
    }).join('');

    return `
      <div class="ag-week-col${isToday ? ' is-today' : ''}" style="height:${totalHeight}px;">
        ${slotCells.join('')}
        ${isToday && showNowLine ? `<div class="ag-now-line" style="top:${nowTopPx}px;"></div>` : ''}
        <div class="ag-week-ev-layer">${blocks}</div>
      </div>
    `;
  }).join('');

  return `
    <div class="ag-week-wrap">
      <div class="ag-week-scroll">
        <div class="ag-week-header">
          <div class="ag-week-gutter-head">Hora</div>
          <div class="ag-week-days-head">${headHtml}</div>
        </div>
        <div class="ag-week-body">
          <div class="ag-week-gutter">${hourLabels.join('')}</div>
          <div class="ag-week-cols">${colsHtml}</div>
        </div>
      </div>
    </div>
  `;
}

function renderAgendaEventCard(item) {
  const d = new Date(item.startAt || '');
  const timeStr = Number.isNaN(d.getTime()) ? '--:--' : d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const endD = item.endAt ? new Date(item.endAt) : null;
  const endStr = endD && !Number.isNaN(endD.getTime()) && endD.getTime() > d.getTime()
    ? endD.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
    : '';
  const st = String(item.status || 'scheduled').toLowerCase();
  const isFinal = ['completed', 'sent', 'fulfilled', 'cancelled', 'no_show'].includes(st);
  const cat = AGENDA_CAT_META[item.category] || AGENDA_CAT_META.reuniao;
  const locUrl = agendaSafeUrl(item.location);
  const canRemindWa = item.type === 'meeting' && !isFinal && item.phone && !String(item.phone).startsWith('sim:');

  const metaParts = [];
  metaParts.push(`<span class="ag-meta-cat"><span class="ag-cat-dot" style="background:${esc(cat.color)};"></span>${esc(cat.label)}</span>`);
  if (item.type !== 'meeting') metaParts.push(`<span>${esc(AGENDA_TYPE_LABELS[item.type] || item.type)}</span>`);
  metaParts.push(`<span class="ag-status-text is-${esc(st)}">${esc(AGENDA_STATUS_LABELS[st] || st)}</span>`);
  if (item.clientName) metaParts.push(`<span>${esc(item.clientName)}</span>`);
  if (item.phone) metaParts.push(`<span class="ag-mono">${esc(item.phone)}</span>`);
  if (item.assignee) metaParts.push(`<span>Resp.: ${esc(item.assignee)}</span>`);
  if (item.location) {
    metaParts.push(locUrl
      ? `<a href="${esc(locUrl)}" target="_blank" rel="noopener" class="ag-link-inline">Abrir link</a>`
      : `<span>${esc(item.location)}</span>`);
  }
  if (item.seriesId) metaParts.push('<span>Recorrente</span>');
  if (item.remindedViaWhatsAppAt) metaParts.push('<span class="ag-reminded-text">WhatsApp enviado</span>');

  return `
    <div class="ag-event-row${item.hasConflict ? ' is-conflict' : ''}${isFinal ? ' is-final' : ''}" data-agenda-id="${esc(item.id)}" data-agenda-type="${esc(item.type)}">
      <div class="ag-event-time">
        <strong>${esc(timeStr)}</strong>
        <span>${endStr ? esc(endStr) : (item.durationMinutes ? `${esc(item.durationMinutes)}m` : '')}</span>
      </div>
      <div class="ag-event-main">
        <div class="ag-event-title-row">
          <button type="button" class="ag-event-title-btn" data-ag-open="${esc(item.id)}">${esc(item.title)}</button>
          ${item.hasConflict ? '<span class="ag-conflict-inline">Conflito de horário</span>' : ''}
        </div>
        <div class="ag-event-meta">${metaParts.join('<span class="ag-sep">·</span>')}</div>
        ${item.notes ? `<div class="ag-event-notes">${esc(item.notes)}</div>` : ''}
      </div>
      <div class="ag-event-actions">
        ${item.type === 'meeting' ? `<button type="button" class="btn-handoff" data-ag-open="${esc(item.id)}">Editar</button>` : ''}
        ${item.type === 'meeting' && st === 'scheduled' ? '<button type="button" class="btn-handoff" data-ag-act="confirm">Confirmar</button>' : ''}
        ${!isFinal && item.type !== 'google' ? '<button type="button" class="btn-handoff" data-ag-act="complete">Concluir</button>' : ''}
        ${canRemindWa ? '<button type="button" class="btn-handoff" data-ag-act="remind-wa">Avisar WA</button>' : ''}
        ${item.googleHtmlLink ? `<a href="${esc(item.googleHtmlLink)}" target="_blank" rel="noopener" class="btn-handoff">Google</a>` : ''}
        ${!isFinal ? '<button type="button" class="btn-handoff danger" data-ag-act="cancel">Cancelar</button>' : ''}
      </div>
    </div>
  `;
}

function renderAgendaDay(filtered) {
  const dayKey = agendaState.selectedDateKey || agendaLocalDateKey(new Date());
  const dayItems = filtered.filter(i => agendaLocalDateKey(i.startAt) === dayKey);
  const focusDate = agendaParseLocalKey(dayKey);
  const dayLabel = focusDate.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' });
  const daySlots = (agendaState.suggestedSlots || []).filter(s => s.isoDate === dayKey);

  return `
    <div class="ag-day-view">
      <div class="ag-day-head">
        <div>
          <strong>${esc(dayLabel.charAt(0).toUpperCase() + dayLabel.slice(1))}</strong>
          <span>${dayItems.length} compromisso(s) filtrado(s)</span>
        </div>
        <button type="button" class="btn-handoff primary" data-ag-quick-day="${esc(dayKey)}">+ Novo neste dia</button>
      </div>
      ${dayItems.length
        ? `<div class="ag-list-stack">${dayItems.map(renderAgendaEventCard).join('')}</div>`
        : '<div class="ag-empty-panel">Nenhum compromisso encontrado para este dia. Clique em "+ Novo neste dia" ou escolha um horário livre sugerido ao lado.</div>'}
      ${daySlots.length ? `
        <div class="ag-day-free-strip">
          <span class="ag-day-free-label">Janelas livres neste dia:</span>
          <div class="ag-day-free-chips">
            ${daySlots.map(s => `<button type="button" class="ag-slot-chip" data-ag-use-slot="${esc(s.startAt)}" data-ag-slot-dur="${esc(s.durationMinutes)}">${esc(s.startTime)}–${esc(s.endTime)}</button>`).join('')}
          </div>
        </div>
      ` : ''}
    </div>
  `;
}

function renderAgendaList(filtered) {
  if (!filtered.length) {
    return '<div class="ag-empty-panel">Nenhum agendamento encontrado para os filtros atuais.</div>';
  }
  const groups = new Map();
  for (const item of filtered) {
    const d = new Date(item.startAt || Date.now());
    const dayKey = Number.isNaN(d.getTime()) ? 'Sem data' : d.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' });
    if (!groups.has(dayKey)) groups.set(dayKey, []);
    groups.get(dayKey).push(item);
  }
  return Array.from(groups.entries()).map(([day, items]) => `
    <div class="ag-list-group">
      <div class="ag-list-group-head">
        <span>${esc(day.charAt(0).toUpperCase() + day.slice(1))}</span>
        <span class="ag-mono">${items.length}</span>
      </div>
      <div class="ag-list-stack">${items.map(renderAgendaEventCard).join('')}</div>
    </div>
  `).join('');
}

function renderAgendaSidebar(filtered) {
  // 1. Horários Livres Sugeridos
  const slotsEl = $('#agenda-smart-slots');
  if (slotsEl) {
    const slots = agendaState.suggestedSlots || [];
    if (!slots.length) {
      slotsEl.innerHTML = '<div class="agenda-empty-inline">Nenhuma janela livre encontrada no expediente atual.</div>';
    } else {
      slotsEl.innerHTML = slots.map(s => `
        <button type="button" class="ag-slot-row" data-ag-use-slot="${esc(s.startAt)}" data-ag-slot-dur="${esc(s.durationMinutes)}">
          <div class="ag-slot-row-left">
            <strong>${esc(s.date)}</strong>
            <span>${esc(s.weekdayName)}</span>
          </div>
          <div class="ag-slot-row-right">
            <span class="ag-mono">${esc(s.startTime)} – ${esc(s.endTime)}</span>
            <span class="ag-slot-cta">Agendar</span>
          </div>
        </button>
      `).join('');
    }
  }

  // 2. Foco do Dia Selecionado
  const dayKey = agendaState.selectedDateKey || agendaLocalDateKey(new Date());
  const focusDate = agendaParseLocalKey(dayKey);
  const titleEl = $('#agenda-day-focus-title');
  const subEl = $('#agenda-day-focus-sub');
  const focusEl = $('#agenda-day-focus');
  const dayItems = (agendaState.items || [])
    .filter(i => agendaLocalDateKey(i.startAt) === dayKey && !['cancelled', 'no_show'].includes(String(i.status || '').toLowerCase()))
    .sort((a, b) => Date.parse(a.startAt || 0) - Date.parse(b.startAt || 0));

  if (titleEl) {
    const label = focusDate.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' }).replace('.', '');
    titleEl.textContent = dayKey === agendaLocalDateKey(new Date()) ? `Hoje · ${label}` : label;
  }
  if (subEl) {
    const wd = focusDate.toLocaleDateString('pt-BR', { weekday: 'long' });
    subEl.textContent = `${wd.charAt(0).toUpperCase() + wd.slice(1)} · ${dayItems.length} ativo(s)`;
  }
  if (focusEl) {
    if (!dayItems.length) {
      focusEl.innerHTML = '<div class="agenda-empty-inline">Dia livre. Nenhum compromisso ativo.</div>';
    } else {
      focusEl.innerHTML = dayItems.map(item => {
        const d = new Date(item.startAt);
        const tStr = Number.isNaN(d.getTime()) ? '--:--' : d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
        const cat = AGENDA_CAT_META[item.category] || AGENDA_CAT_META.reuniao;
        return `
          <button type="button" class="ag-focus-item${item.hasConflict ? ' is-conflict' : ''}" data-ag-open="${esc(item.id)}">
            <span class="ag-cat-dot" style="background:${esc(cat.color)};"></span>
            <span class="ag-mono ag-focus-time">${esc(tStr)}</span>
            <span class="ag-focus-title">${esc(item.title)}</span>
          </button>
        `;
      }).join('');
    }
  }

  // 3. Resumo por Categoria (filtro rápido)
  const catEl = $('#agenda-category-summary');
  if (catEl) {
    const activeCat = $('#agenda-category-filter')?.value || agendaState.categoryFilter || 'all';
    const counts = { all: 0 };
    for (const key of Object.keys(AGENDA_CAT_META)) counts[key] = 0;
    for (const item of (agendaState.items || [])) {
      const st = String(item.status || 'scheduled').toLowerCase();
      if (['cancelled', 'no_show'].includes(st)) continue;
      counts.all += 1;
      const c = item.category || 'reuniao';
      if (counts[c] !== undefined) counts[c] += 1;
    }
    const rows = [
      { id: 'all', label: 'Todas as categorias', color: 'var(--text-muted)', count: counts.all },
      ...Object.entries(AGENDA_CAT_META).map(([id, meta]) => ({ id, label: meta.label, color: meta.color, count: counts[id] || 0 }))
    ];
    catEl.innerHTML = rows.map(r => `
      <button type="button" class="ag-cat-row${activeCat === r.id ? ' active' : ''}" data-ag-cat-pick="${esc(r.id)}">
        <span class="ag-cat-row-left">
          <span class="ag-cat-dot" style="background:${esc(r.color)};"></span>
          <span>${esc(r.label)}</span>
        </span>
        <span class="ag-mono">${r.count}</span>
      </button>
    `).join('');
  }

  bindAgendaDynamicEvents();
}

function syncAgendaViewSwitcher() {
  document.querySelectorAll('#agenda-view-switcher [data-agenda-view]').forEach(btn => {
    const mode = btn.getAttribute('data-agenda-view');
    const isActive = mode === agendaState.viewMode;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
  });
}

function bindAgendaDynamicEvents() {
  const root = $('#agenda-view');
  if (!root) return;

  root.querySelectorAll('[data-ag-open]').forEach(el => {
    if (el.dataset.bound) return;
    el.dataset.bound = '1';
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = el.getAttribute('data-ag-open');
      const item = agendaState.items.find(i => i.id === id);
      if (!item) return;
      if (item.type === 'meeting') {
        openAgendaModal({ editItem: item });
      } else {
        agendaState.selectedDateKey = agendaLocalDateKey(item.startAt);
        agendaState.anchorDate = agendaParseLocalKey(agendaState.selectedDateKey);
        agendaState.viewMode = 'day';
        syncAgendaViewSwitcher();
        renderAgenda();
      }
    });
  });

  root.querySelectorAll('[data-ag-quick-day]').forEach(el => {
    if (el.dataset.bound) return;
    el.dataset.bound = '1';
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const dayKey = el.getAttribute('data-ag-quick-day');
      agendaState.selectedDateKey = dayKey;
      openAgendaModal({ prefillStart: `${dayKey}T09:00` });
    });
  });

  root.querySelectorAll('[data-ag-jump-day]').forEach(el => {
    if (el.dataset.bound) return;
    el.dataset.bound = '1';
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const dayKey = el.getAttribute('data-ag-jump-day');
      agendaState.selectedDateKey = dayKey;
      agendaState.anchorDate = agendaParseLocalKey(dayKey);
      agendaState.viewMode = 'day';
      syncAgendaViewSwitcher();
      renderAgenda();
    });
  });

  root.querySelectorAll('[data-day-key]').forEach(el => {
    if (el.dataset.bound) return;
    el.dataset.bound = '1';
    el.addEventListener('click', () => {
      const dayKey = el.getAttribute('data-day-key');
      if (!dayKey) return;
      agendaState.selectedDateKey = dayKey;
      agendaState.anchorDate = agendaParseLocalKey(dayKey);
      renderAgenda();
    });
  });

  root.querySelectorAll('[data-ag-slot-day]').forEach(el => {
    if (el.dataset.bound) return;
    el.dataset.bound = '1';
    el.addEventListener('click', () => {
      const dayKey = el.getAttribute('data-ag-slot-day');
      const hour = String(Number(el.getAttribute('data-ag-slot-hour')) || 9).padStart(2, '0');
      agendaState.selectedDateKey = dayKey;
      openAgendaModal({ prefillStart: `${dayKey}T${hour}:00` });
    });
  });

  root.querySelectorAll('[data-ag-use-slot]').forEach(el => {
    if (el.dataset.bound) return;
    el.dataset.bound = '1';
    el.addEventListener('click', () => {
      const iso = el.getAttribute('data-ag-use-slot');
      const dur = Number(el.getAttribute('data-ag-slot-dur') || 30);
      openAgendaModal({ prefillStart: agendaToDatetimeLocal(iso), prefillDuration: dur });
    });
  });

  root.querySelectorAll('[data-ag-cat-pick]').forEach(el => {
    if (el.dataset.bound) return;
    el.dataset.bound = '1';
    el.addEventListener('click', () => {
      const cat = el.getAttribute('data-ag-cat-pick') || 'all';
      agendaState.categoryFilter = cat;
      const sel = $('#agenda-category-filter');
      if (sel) sel.value = cat;
      renderAgenda();
    });
  });

  root.querySelectorAll('[data-ag-act]').forEach(btn => {
    if (btn.dataset.bound) return;
    btn.dataset.bound = '1';
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const row = btn.closest('[data-agenda-id]');
      const id = row?.getAttribute('data-agenda-id');
      const type = row?.getAttribute('data-agenda-type');
      const act = btn.getAttribute('data-ag-act');
      if (!id) return;
      try {
        if (act === 'remind-wa') {
          btn.disabled = true;
          await api(`/api/dashboard/agenda/${encodeURIComponent(id)}/remind`, { method: 'POST', body: JSON.stringify({}) });
          await loadAgendaView();
          showToast({ title: 'Lembrete enviado', message: 'Confirmação enviada no WhatsApp do contato.', type: 'success' });
          return;
        }
        if (type === 'google' && act === 'cancel') {
          await api(`/api/dashboard/agenda/${encodeURIComponent(id)}`, { method: 'DELETE' });
        } else {
          const status = act === 'confirm' ? 'confirmed' : (act === 'complete' ? 'completed' : 'cancelled');
          await api(`/api/dashboard/agenda/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ type, status }) });
        }
        await loadAgendaView();
        showToast({ title: 'Agenda atualizada', message: 'Alteração salva com sucesso.', type: 'success' });
      } catch (err) {
        btn.disabled = false;
        showToast({ title: 'Erro na Agenda', message: err.message, type: 'error' });
      }
    });
  });
}

function renderAgenda() {
  syncAgendaViewSwitcher();
  updateAgendaPeriodLabel();
  renderAgendaKpis();

  const filtered = getFilteredAgendaItems();
  const canvas = $('#agenda-canvas');
  if (canvas) {
    if (agendaState.viewMode === 'month') canvas.innerHTML = renderAgendaMonth(filtered);
    else if (agendaState.viewMode === 'week') canvas.innerHTML = renderAgendaWeek(filtered);
    else if (agendaState.viewMode === 'day') canvas.innerHTML = renderAgendaDay(filtered);
    else canvas.innerHTML = renderAgendaList(filtered);
  }
  renderAgendaSidebar(filtered);
}

function populateAgendaLeadPicker(selectedPhone = '') {
  const picker = $('#agenda-form-lead-picker');
  if (!picker) return;
  const sessions = Object.values(state?.sessions || {}).filter(s => {
    if (!s || !s.phone) return false;
    const p = String(s.phone).toLowerCase();
    if (p.startsWith('sim:') || s.origin === 'simulation' || s.isInternal) return false;
    return true;
  }).sort((a, b) => String(a.clientName || a.contactName || a.phone).localeCompare(String(b.clientName || b.contactName || b.phone), 'pt-BR'));

  const cleanSel = String(selectedPhone || '').replace(/\D/g, '');
  picker.innerHTML = '<option value="">Selecionar contato existente no CRM...</option>' + sessions.slice(0, 150).map(s => {
    const pDigits = String(s.phone || '').replace(/\D/g, '');
    const name = s.clientName || s.contactName || 'Sem nome';
    const selected = cleanSel && pDigits === cleanSel ? ' selected' : '';
    return `<option value="${esc(pDigits)}" data-name="${esc(name)}"${selected}>${esc(name)} · ${esc(pDigits)}</option>`;
  }).join('');
}

function hideAgendaConflictBanner() {
  agendaState.lastConflictPayload = null;
  $('#agenda-conflict-banner')?.classList.add('hidden');
}

function showAgendaConflictBanner(payload) {
  agendaState.lastConflictPayload = payload;
  const banner = $('#agenda-conflict-banner');
  const msgEl = $('#agenda-conflict-msg');
  const slotsEl = $('#agenda-conflict-slots');
  if (!banner) return;
  if (msgEl) msgEl.textContent = payload?.message || 'Já existe outro compromisso nesse intervalo.';
  if (slotsEl) {
    const slots = Array.isArray(payload?.suggestedSlots) ? payload.suggestedSlots : [];
    slotsEl.innerHTML = slots.length
      ? slots.map(s => `<button type="button" class="ag-slot-chip" data-conflict-pick="${esc(s.startAt)}">${esc(s.date)} às ${esc(s.startTime)}</button>`).join('')
      : '<span class="agenda-empty-inline">Escolha outro horário ou salve com sobreposição.</span>';
    slotsEl.querySelectorAll('[data-conflict-pick]').forEach(btn => {
      btn.addEventListener('click', () => {
        const startInput = $('#agenda-form-start');
        if (startInput) startInput.value = agendaToDatetimeLocal(btn.getAttribute('data-conflict-pick'));
        hideAgendaConflictBanner();
      });
    });
  }
  banner.classList.remove('hidden');
}

function syncAgendaDurationChips(val) {
  const num = Number(val) || 30;
  document.querySelectorAll('#agenda-dur-presets .agenda-dur-chip').forEach(btn => {
    btn.classList.toggle('active', Number(btn.getAttribute('data-dur')) === num);
  });
}

function syncAgendaModalFieldVisibility() {
  const isMeeting = ($('#agenda-form-type')?.value || 'meeting') === 'meeting';
  const isEditing = Boolean($('#agenda-form-id')?.value);
  const recVal = $('#agenda-form-recurrence')?.value || 'none';
  if ($('#agenda-category-wrap')) $('#agenda-category-wrap').style.display = isMeeting ? '' : 'none';
  if ($('#agenda-recurrence-row')) $('#agenda-recurrence-row').style.display = isMeeting ? '' : 'none';
  if ($('#agenda-location-row')) $('#agenda-location-row').style.display = isMeeting ? '' : 'none';
  if ($('#agenda-sync-google-wrap')) $('#agenda-sync-google-wrap').style.display = isMeeting && !isEditing ? 'flex' : 'none';
  if ($('#agenda-recurrence-count-wrap')) {
    $('#agenda-recurrence-count-wrap').style.display = (isMeeting && !isEditing && recVal !== 'none') ? '' : 'none';
  }
  const recSelect = $('#agenda-form-recurrence');
  if (recSelect) recSelect.disabled = isEditing;
}

function openAgendaModal(arg = '') {
  const opts = typeof arg === 'string' ? { prefillPhone: arg } : (arg || {});
  const editItem = opts.editItem || null;
  hideAgendaConflictBanner();

  const defaultDate = new Date(Date.now() + 3600000);
  defaultDate.setMinutes(0, 0, 0);
  const startValue = editItem?.startAt
    ? agendaToDatetimeLocal(editItem.startAt)
    : (opts.prefillStart || agendaToDatetimeLocal(defaultDate));

  agendaState.editingId = editItem?.id || null;
  if ($('#agenda-form-id')) $('#agenda-form-id').value = editItem?.id || '';
  if ($('#agenda-modal-title')) $('#agenda-modal-title').textContent = editItem ? 'Editar / Remarcar Compromisso' : 'Novo Agendamento';
  if ($('#agenda-modal-subtitle')) {
    $('#agenda-modal-subtitle').textContent = editItem
      ? 'Atualize horário, categoria, local ou envie lembrete no WhatsApp'
      : 'Agende compromissos com detecção de conflitos, recorrência e sincronização automática no CRM';
  }
  if ($('#agenda-form-type')) {
    $('#agenda-form-type').value = editItem?.type || 'meeting';
    $('#agenda-form-type').disabled = Boolean(editItem);
  }
  if ($('#agenda-form-category')) $('#agenda-form-category').value = editItem?.category || 'reuniao';
  if ($('#agenda-form-title')) $('#agenda-form-title').value = editItem?.title || '';
  if ($('#agenda-form-start')) $('#agenda-form-start').value = startValue;
  const durVal = editItem?.durationMinutes || opts.prefillDuration || 30;
  if ($('#agenda-form-duration')) $('#agenda-form-duration').value = String(durVal);
  syncAgendaDurationChips(durVal);
  if ($('#agenda-form-recurrence')) $('#agenda-form-recurrence').value = editItem?.recurrence || 'none';
  if ($('#agenda-form-recurrence-count')) $('#agenda-form-recurrence-count').value = '4';
  if ($('#agenda-form-reminder')) $('#agenda-form-reminder').value = String(editItem?.reminderMinutes ?? 15);
  if ($('#agenda-form-location')) $('#agenda-form-location').value = editItem?.location || '';
  if ($('#agenda-form-assignee')) $('#agenda-form-assignee').value = editItem?.assignee || '';
  const phoneVal = editItem?.phone || opts.prefillPhone || '';
  if ($('#agenda-form-phone')) $('#agenda-form-phone').value = phoneVal;
  if ($('#agenda-form-client')) $('#agenda-form-client').value = editItem?.clientName || opts.prefillClient || '';
  if ($('#agenda-form-notes')) $('#agenda-form-notes').value = editItem?.notes || '';
  if ($('#agenda-form-save')) $('#agenda-form-save').textContent = editItem ? 'Salvar Alterações' : 'Salvar Agendamento';

  const delBtn = $('#agenda-form-delete');
  if (delBtn) delBtn.classList.toggle('hidden', !editItem);
  const waBtn = $('#agenda-form-remind-wa');
  if (waBtn) {
    const canWa = Boolean(editItem && editItem.type === 'meeting' && editItem.phone && !String(editItem.phone).startsWith('sim:') && !['cancelled', 'completed'].includes(String(editItem.status || '').toLowerCase()));
    waBtn.classList.toggle('hidden', !canWa);
  }

  populateAgendaLeadPicker(phoneVal);
  syncAgendaModalFieldVisibility();
  $('#agenda-modal')?.classList.remove('hidden');
}

async function submitAgendaForm({ allowConflict = false } = {}) {
  const btn = $('#agenda-form-save');
  const editingId = ($('#agenda-form-id')?.value || '').trim();
  const type = $('#agenda-form-type')?.value || 'meeting';
  const title = ($('#agenda-form-title')?.value || '').trim();
  const startRaw = $('#agenda-form-start')?.value || '';
  if (!title || !startRaw) {
    showToast({ title: 'Campos obrigatórios', message: 'Informe o título e a data/hora.', type: 'error' });
    return;
  }
  const startAt = new Date(startRaw).toISOString();
  const payload = {
    type,
    title,
    startAt,
    durationMinutes: Number($('#agenda-form-duration')?.value || 30),
    category: $('#agenda-form-category')?.value || 'reuniao',
    location: ($('#agenda-form-location')?.value || '').trim(),
    assignee: ($('#agenda-form-assignee')?.value || '').trim(),
    reminderMinutes: Number($('#agenda-form-reminder')?.value ?? 15),
    phone: ($('#agenda-form-phone')?.value || '').trim(),
    clientName: ($('#agenda-form-client')?.value || '').trim(),
    notes: ($('#agenda-form-notes')?.value || '').trim(),
    allowConflict
  };
  if (!editingId && type === 'meeting') {
    payload.recurrence = $('#agenda-form-recurrence')?.value || 'none';
    payload.recurrenceCount = Number($('#agenda-form-recurrence-count')?.value || 1);
    payload.syncGoogle = Boolean($('#agenda-form-sync-google')?.checked);
  }

  const orig = btn?.textContent || 'Salvar Agendamento';
  if (btn) { btn.disabled = true; btn.textContent = 'Salvando…'; }
  try {
    const res = editingId
      ? await api(`/api/dashboard/agenda/${encodeURIComponent(editingId)}`, { method: 'PATCH', body: JSON.stringify(payload) })
      : await api('/api/dashboard/agenda', { method: 'POST', body: JSON.stringify(payload) });

    hideAgendaConflictBanner();
    $('#agenda-modal')?.classList.add('hidden');
    agendaState.selectedDateKey = agendaLocalDateKey(startAt);
    agendaState.anchorDate = agendaParseLocalKey(agendaState.selectedDateKey);
    await loadAgendaView();
    const extraCount = res?.createdCount > 1 ? ` (${res.createdCount} ocorrências)` : '';
    showToast({
      title: editingId ? 'Compromisso atualizado' : 'Agendamento salvo',
      message: res?.googleSyncError ? `Salvo na Agenda Nativa (Google: ${res.googleSyncError})` : `${title}${extraCount}`,
      type: 'success'
    });
    if (state.view === 'inicio') renderInicio();
  } catch (err) {
    if (err?.status === 409 && err?.payload?.error === 'schedule_conflict') {
      showAgendaConflictBanner(err.payload);
    } else {
      showToast({ title: 'Erro ao salvar', message: err.message, type: 'error' });
    }
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = orig; }
  }
}

async function downloadAgendaIcs() {
  const btn = $('#agenda-export-ics-btn');
  const orig = btn?.textContent || 'Exportar .ics';
  if (btn) { btn.disabled = true; btn.textContent = 'Exportando…'; }
  try {
    await syncSession();
    const headers = {};
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    const resp = await fetch(`${API_BASE}/api/dashboard/agenda/export.ics`, { headers });
    if (!resp.ok) throw new Error(`Falha ao exportar (${resp.status})`);
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'agenda-lia.ics';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast({ title: 'Agenda exportada', message: 'Arquivo agenda-lia.ics pronto para importar.', type: 'success' });
  } catch (err) {
    showToast({ title: 'Erro na exportação', message: err.message, type: 'error' });
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = orig; }
  }
}

$('#agenda-new-btn')?.addEventListener('click', () => openAgendaModal());
$('#agenda-refresh-btn')?.addEventListener('click', () => loadAgendaView().catch(() => {}));
$('#agenda-export-ics-btn')?.addEventListener('click', () => downloadAgendaIcs());
$('#agenda-day-quick-add')?.addEventListener('click', () => {
  const key = agendaState.selectedDateKey || agendaLocalDateKey(new Date());
  openAgendaModal({ prefillStart: `${key}T09:00` });
});
$('#agenda-slot-duration')?.addEventListener('change', () => reloadSmartSlots());

document.querySelectorAll('#agenda-view-switcher [data-agenda-view]').forEach(btn => {
  btn.addEventListener('click', () => {
    agendaState.viewMode = btn.getAttribute('data-agenda-view') || 'week';
    syncAgendaViewSwitcher();
    renderAgenda();
  });
});

$('#agenda-today-btn')?.addEventListener('click', () => {
  const now = new Date();
  agendaState.anchorDate = now;
  agendaState.selectedDateKey = agendaLocalDateKey(now);
  renderAgenda();
});

$('#agenda-prev-btn')?.addEventListener('click', () => {
  const d = new Date(agendaState.anchorDate.getTime());
  if (agendaState.viewMode === 'month') d.setMonth(d.getMonth() - 1);
  else if (agendaState.viewMode === 'week') d.setDate(d.getDate() - 7);
  else d.setDate(d.getDate() - 1);
  agendaState.anchorDate = d;
  agendaState.selectedDateKey = agendaLocalDateKey(d);
  renderAgenda();
});

$('#agenda-next-btn')?.addEventListener('click', () => {
  const d = new Date(agendaState.anchorDate.getTime());
  if (agendaState.viewMode === 'month') d.setMonth(d.getMonth() + 1);
  else if (agendaState.viewMode === 'week') d.setDate(d.getDate() + 7);
  else d.setDate(d.getDate() + 1);
  agendaState.anchorDate = d;
  agendaState.selectedDateKey = agendaLocalDateKey(d);
  renderAgenda();
});

$('#agenda-search')?.addEventListener('input', () => renderAgenda());
$('#agenda-status-filter')?.addEventListener('change', (e) => {
  agendaState.statusFilter = e.target.value;
  renderAgenda();
});
$('#agenda-type-filter')?.addEventListener('change', (e) => {
  agendaState.typeFilter = e.target.value;
  renderAgenda();
});
$('#agenda-category-filter')?.addEventListener('change', (e) => {
  agendaState.categoryFilter = e.target.value;
  renderAgenda();
});

$('#agenda-modal-close')?.addEventListener('click', () => $('#agenda-modal')?.classList.add('hidden'));
$('#agenda-form-cancel-btn')?.addEventListener('click', () => $('#agenda-modal')?.classList.add('hidden'));
$('#agenda-form-type')?.addEventListener('change', () => syncAgendaModalFieldVisibility());
$('#agenda-form-recurrence')?.addEventListener('change', () => syncAgendaModalFieldVisibility());
$('#agenda-form-start')?.addEventListener('change', () => hideAgendaConflictBanner());
$('#agenda-form-duration')?.addEventListener('input', (e) => {
  syncAgendaDurationChips(e.target.value);
  hideAgendaConflictBanner();
});
document.querySelectorAll('#agenda-dur-presets .agenda-dur-chip').forEach(btn => {
  btn.addEventListener('click', () => {
    const dur = btn.getAttribute('data-dur') || '30';
    if ($('#agenda-form-duration')) $('#agenda-form-duration').value = dur;
    syncAgendaDurationChips(dur);
    hideAgendaConflictBanner();
  });
});
$('#agenda-form-lead-picker')?.addEventListener('change', (e) => {
  const opt = e.target.selectedOptions?.[0];
  if (!opt || !opt.value) return;
  if ($('#agenda-form-phone')) $('#agenda-form-phone').value = opt.value;
  const name = opt.getAttribute('data-name') || '';
  if ($('#agenda-form-client') && name && name !== 'Sem nome') $('#agenda-form-client').value = name;
});
$('#agenda-form-save')?.addEventListener('click', () => submitAgendaForm({ allowConflict: false }));
$('#agenda-conflict-force-btn')?.addEventListener('click', () => submitAgendaForm({ allowConflict: true }));
$('#agenda-form-delete')?.addEventListener('click', async () => {
  const id = ($('#agenda-form-id')?.value || '').trim();
  if (!id) return;
  try {
    await api(`/api/dashboard/agenda/${encodeURIComponent(id)}`, { method: 'DELETE' });
    $('#agenda-modal')?.classList.add('hidden');
    await loadAgendaView();
    showToast({ title: 'Compromisso removido', message: 'Item excluído da agenda.', type: 'success' });
  } catch (err) {
    showToast({ title: 'Erro ao excluir', message: err.message, type: 'error' });
  }
});
$('#agenda-form-remind-wa')?.addEventListener('click', async () => {
  const id = ($('#agenda-form-id')?.value || '').trim();
  const btn = $('#agenda-form-remind-wa');
  if (!id) return;
  const orig = btn?.textContent || 'Avisar WhatsApp';
  if (btn) { btn.disabled = true; btn.textContent = 'Enviando…'; }
  try {
    await api(`/api/dashboard/agenda/${encodeURIComponent(id)}/remind`, { method: 'POST', body: JSON.stringify({}) });
    await loadAgendaView();
    showToast({ title: 'Lembrete enviado', message: 'Mensagem de confirmação enviada no WhatsApp.', type: 'success' });
  } catch (err) {
    showToast({ title: 'Falha ao enviar', message: err.message, type: 'error' });
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = orig; }
  }
});

// ============================================================================
// INÍCIO — CENTRAL EXECUTIVA DO CRM (ESTILO APPLE · INTERATIVA)
// ============================================================================
const inicioState = {
  range: '30d',
  sector: '',
  funnelMetric: 'count',
  chartMetric: 'messages',
  ringMode: 'mode',
  leadSort: 'priority',
  stageFilter: ''
};

function getSectorDisplayName(sectorId) {
  if (!sectorId) return 'Geral';
  const match = (state.customSectors || []).find((s) => s.id === sectorId);
  return match?.name || sectorId;
}

let inicioMetricsInFlight = null;

async function refreshInicioMetrics() {
  if ((ROLE_LEVEL[state.role] ?? 0) < ROLE_LEVEL.operator) return null;
  if (inicioMetricsInFlight) return inicioMetricsInFlight;
  inicioMetricsInFlight = api('/api/dashboard/metrics')
    .then((data) => {
      if (data && typeof data === 'object') {
        state.metrics = data;
        if (state.view === 'inicio') renderInicio();
      }
      return data;
    })
    .catch(() => null)
    .finally(() => {
      inicioMetricsInFlight = null;
    });
  return inicioMetricsInFlight;
}

function getInicioCanonicalPool() {
  const instDigits = String(state.activeInstancePhone || '').replace(/\D/g, '');
  return (state.sessions || []).filter((s) => {
    if (s.origin === 'simulation' || s.isInternal || s.archived || s.notALead) return false;
    if (s.phoneFormatted === 'Canal Interno Copiloto') return false;
    const rawP = String(s.rawPhone || s.phone || '');
    if (/^[a-z0-9_]+_self$/i.test(rawP) || rawP === 'owner_self') return false;
    const digits = rawP.replace(/\D/g, '');
    if (instDigits && digits && digits === instDigits) return false;
    if (inicioState.sector && (s.sectorId || '') !== inicioState.sector) return false;
    return true;
  });
}

function getInicioCanonicalLeads() {
  const now = Date.now();
  const rangeMs = inicioState.range === '7d'
    ? 7 * 86400000
    : inicioState.range === '30d'
      ? 30 * 86400000
      : 0;
  const cutoff = rangeMs ? now - rangeMs : 0;

  return getInicioCanonicalPool().filter((s) => {
    if (cutoff > 0) {
      const ts = Number(s.lastActivityTime || 0) || Date.parse(s.updatedAt || '') || 0;
      if (ts > 0 && ts < cutoff) return false;
    }
    return true;
  });
}

function formatInicioDuration(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n < 1000) return `${Math.round(n)} ms`;
  if (n < 60000) return `${(n / 1000).toFixed(1).replace('.', ',')}s`;
  const mins = Math.floor(n / 60000);
  const secs = Math.round((n % 60000) / 1000);
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

function getInicioConversationVolumeStats() {
  const pool = getInicioCanonicalPool();
  const now = Date.now();
  const isAll = inicioState.range === 'all';
  const windowMs = inicioState.range === '7d' ? 7 * 86400000 : 30 * 86400000;
  const prevLabel = inicioState.range === '7d' ? '7d ant.' : '30d ant.';
  const currentStart = now - windowMs;
  const prevStart = now - windowMs * 2;
  const live24hStart = now - 86400000;

  const currentPhones = new Set();
  const prevPhones = new Set();
  const live24hPhones = new Set();
  let currentMessages = 0;
  let prevMessages = 0;

  for (const s of pool) {
    const phoneKey = s.phone || s.rawPhone || Math.random();
    const history = Array.isArray(s.history) ? s.history : [];
    let sawCurrent = false;
    let sawPrev = false;
    let saw24h = false;

    for (const msg of history) {
      const rawTs = msg?.createdAt || msg?.at || msg?.timestamp || msg?.ts;
      const ms = typeof rawTs === 'number' ? rawTs : Date.parse(rawTs || '');
      if (!Number.isFinite(ms) || ms <= 0) continue;
      if (ms >= live24hStart && ms <= now) saw24h = true;
      if (ms >= currentStart && ms <= now) {
        sawCurrent = true;
        currentMessages += 1;
      } else if (ms >= prevStart && ms < currentStart) {
        sawPrev = true;
        prevMessages += 1;
      }
    }

    const lastTs = Number(s.lastActivityTime || 0) || Date.parse(s.updatedAt || '') || 0;
    if (lastTs > 0) {
      if (lastTs >= live24hStart && lastTs <= now) saw24h = true;
      if (!sawCurrent && lastTs >= currentStart && lastTs <= now) {
        sawCurrent = true;
        if (history.length > 0 && currentMessages === 0) currentMessages += 1;
      } else if (!sawPrev && lastTs >= prevStart && lastTs < currentStart) {
        sawPrev = true;
      }
    }

    if (sawCurrent) currentPhones.add(phoneKey);
    if (sawPrev) prevPhones.add(phoneKey);
    if (saw24h) live24hPhones.add(phoneKey);
  }

  const metricsRealSessions = Number(state.metrics?.system?.realSessions);
  const currentWindowCount = currentPhones.size;
  const prevWindowCount = prevPhones.size;
  const displayCount = isAll
    ? (pool.length > 0 || inicioState.sector || !Number.isFinite(metricsRealSessions) ? pool.length : metricsRealSessions)
    : currentWindowCount;

  let deltaText = 'Sem histórico ant.';
  let deltaClass = '';
  if (prevWindowCount > 0) {
    const pct = Math.round(((currentWindowCount - prevWindowCount) / prevWindowCount) * 100);
    if (pct > 0) {
      deltaText = `↑ +${pct}% vs. ${prevLabel}`;
      deltaClass = 'is-positive';
    } else if (pct < 0) {
      deltaText = `↓ ${Math.abs(pct)}% vs. ${prevLabel}`;
      deltaClass = 'is-warm';
    } else {
      deltaText = `→ 0% vs. ${prevLabel}`;
    }
  } else if (currentWindowCount > 0) {
    deltaText = `↑ +${currentWindowCount} vs. ${prevLabel}`;
    deltaClass = 'is-positive';
  }

  const totalCompare = currentWindowCount + prevWindowCount;
  const currentSharePct = totalCompare > 0
    ? Math.max(8, Math.min(92, Math.round((currentWindowCount / totalCompare) * 100)))
    : (displayCount > 0 ? 100 : 0);
  const prevSharePct = totalCompare > 0 ? 100 - currentSharePct : 0;

  const metaParts = [`${live24hPhones.size} em 24h`];
  if (currentMessages > 0) metaParts.push(`${currentMessages} msgs`);
  metaParts.push(`${prevWindowCount} em ${prevLabel}`);

  return {
    displayCount,
    live24hCount: live24hPhones.size,
    currentWindowCount,
    prevWindowCount,
    currentMessages,
    prevMessages,
    deltaText,
    deltaClass,
    currentSharePct,
    prevSharePct,
    metaText: metaParts.join(' · ')
  };
}

function getInicioResponseTimeStats() {
  const metrics = state.metrics;
  const overview = metrics?.overview || {};
  const periods = metrics?.responseTimePeriods || null;
  const recentCalls = Array.isArray(metrics?.recentCalls) ? metrics.recentCalls : [];
  const totalRequests = Number(overview.totalRequests || 0);
  const overallAvgMs = Number(overview.avgLatencyMs || 0);
  const p95Ms = Number(overview.p95LatencyMs || 0);
  const successRate = overview.successRate != null ? Number(overview.successRate) : 100;

  const periodKey = inicioState.range === '7d' ? '7d' : '30d';
  const prevLabel = inicioState.range === '7d' ? '7d ant.' : '30d ant.';

  let currentAvgMs = null;
  let previousAvgMs = null;
  let sampleCount = 0;
  let compareLabel = prevLabel;

  if (periods && periods[periodKey]) {
    const p = periods[periodKey];
    if (p.currentCount > 0 && Number.isFinite(p.currentAvgMs)) {
      currentAvgMs = p.currentAvgMs;
      sampleCount = p.currentCount;
    }
    if (p.previousCount > 0 && Number.isFinite(p.previousAvgMs)) {
      previousAvgMs = p.previousAvgMs;
    }
  }

  // Fallback to recentCalls windowing if server period breakdown is unavailable or empty
  if (currentAvgMs === null && recentCalls.length > 0) {
    const now = Date.now();
    const windowMs = inicioState.range === '7d' ? 7 * 86400000 : 30 * 86400000;
    const curStart = now - windowMs;
    const prevStart = now - windowMs * 2;
    const curVals = [];
    const prevVals = [];
    for (const c of recentCalls) {
      const ts = Date.parse(c?.timestamp || '');
      const lat = Number(c?.latencyMs);
      if (!Number.isFinite(lat) || lat < 0) continue;
      if (Number.isFinite(ts) && ts >= curStart && ts <= now) curVals.push(lat);
      else if (Number.isFinite(ts) && ts >= prevStart && ts < curStart) prevVals.push(lat);
    }
    if (curVals.length > 0) {
      currentAvgMs = Math.round(curVals.reduce((a, b) => a + b, 0) / curVals.length);
      sampleCount = curVals.length;
    }
    if (previousAvgMs === null && prevVals.length > 0) {
      previousAvgMs = Math.round(prevVals.reduce((a, b) => a + b, 0) / prevVals.length);
    }
  }

  // If comparing 'all' or no prior calendar window exists yet, compare recent vs earlier calls in memory
  if (inicioState.range === 'all' && overallAvgMs > 0) {
    currentAvgMs = overallAvgMs;
    sampleCount = totalRequests || sampleCount;
  } else if (currentAvgMs === null && overallAvgMs > 0) {
    currentAvgMs = overallAvgMs;
    sampleCount = totalRequests;
  }

  if (previousAvgMs === null && recentCalls.length >= 4) {
    const validCalls = recentCalls.filter((c) => Number.isFinite(Number(c?.latencyMs)) && Number(c.latencyMs) >= 0);
    if (validCalls.length >= 4) {
      const half = Math.floor(validCalls.length / 2);
      const newer = validCalls.slice(0, half);
      const older = validCalls.slice(half, half * 2);
      if (newer.length > 0 && older.length > 0) {
        const newerAvg = Math.round(newer.reduce((s, c) => s + Number(c.latencyMs), 0) / newer.length);
        const olderAvg = Math.round(older.reduce((s, c) => s + Number(c.latencyMs), 0) / older.length);
        if (currentAvgMs === null) currentAvgMs = newerAvg;
        previousAvgMs = olderAvg;
        compareLabel = 'lote ant.';
      }
    }
  }

  let deltaText = metrics ? 'Sem histórico ant.' : 'Carregando métricas';
  let deltaClass = '';
  if (currentAvgMs !== null && previousAvgMs !== null && previousAvgMs > 0) {
    const deltaPct = Math.round(((currentAvgMs - previousAvgMs) / previousAvgMs) * 100);
    if (deltaPct < 0) {
      deltaText = `↓ ${Math.abs(deltaPct)}% mais rápido`;
      deltaClass = 'is-positive';
    } else if (deltaPct > 0) {
      deltaText = `↑ +${deltaPct}% vs. ${compareLabel}`;
      deltaClass = deltaPct > 25 ? 'is-danger' : 'is-warm';
    } else {
      deltaText = `→ Estável vs. ${compareLabel}`;
      deltaClass = 'is-positive';
    }
  } else if (currentAvgMs !== null && p95Ms > 0) {
    deltaText = `P95 ${formatInicioDuration(p95Ms)}`;
    deltaClass = currentAvgMs <= 2000 ? 'is-positive' : currentAvgMs <= 4000 ? 'is-warm' : 'is-danger';
  }

  // Health gauge: lower latency = fuller green bar, high latency = amber/red bar
  let meterClass = 'is-emerald';
  let meterPct = 0;
  if (currentAvgMs !== null && currentAvgMs > 0) {
    if (currentAvgMs <= 1800) {
      meterClass = 'is-emerald';
      meterPct = Math.max(70, Math.round(100 - (currentAvgMs / 6000) * 100));
    } else if (currentAvgMs <= 3500) {
      meterClass = 'is-orange';
      meterPct = Math.max(40, Math.round(85 - ((currentAvgMs - 1800) / 3500) * 45));
    } else {
      meterClass = 'is-danger';
      meterPct = Math.max(18, Math.min(40, Math.round((3500 / currentAvgMs) * 40)));
    }
  }

  const metaParts = [];
  if (previousAvgMs !== null) metaParts.push(`Anterior ${formatInicioDuration(previousAvgMs)}`);
  if (p95Ms > 0) metaParts.push(`P95 ${formatInicioDuration(p95Ms)}`);
  else if (metrics) metaParts.push(`${successRate}% sucesso`);
  metaParts.push(`${sampleCount || totalRequests} req`);

  return {
    displayValue: formatInicioDuration(currentAvgMs),
    deltaText,
    deltaClass,
    meterClass,
    meterPct,
    metaText: metrics ? metaParts.join(' · ') : 'Sincronizando telemetria da IA…'
  };
}

function buildInicioDailySeries(leads) {
  const daysCount = inicioState.range === '7d' ? 7 : 14;
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const buckets = [];
  const bucketMap = new Map();
  for (let i = daysCount - 1; i >= 0; i--) {
    const d = new Date(today.getTime() - i * 86400000);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const shortLabel = daysCount <= 7
      ? d.toLocaleDateString('pt-BR', { weekday: 'short' }).replace(/\.$/, '')
      : d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
    const fullLabel = d.toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: 'short' }).replace(/\.$/, '');
    const entry = { key, shortLabel, fullLabel, messages: 0, leadPhones: new Set() };
    buckets.push(entry);
    bucketMap.set(key, entry);
  }

  for (const s of leads) {
    const history = Array.isArray(s.history) ? s.history : [];
    let matchedMsg = false;
    for (const msg of history) {
      const rawTs = msg?.createdAt || msg?.at || msg?.timestamp || msg?.ts;
      const ms = typeof rawTs === 'number' ? rawTs : Date.parse(rawTs || '');
      if (!Number.isFinite(ms) || ms <= 0) continue;
      const d = new Date(ms);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const b = bucketMap.get(key);
      if (b) {
        b.messages += 1;
        b.leadPhones.add(s.phone);
        matchedMsg = true;
      }
    }
    if (!matchedMsg) {
      const ts = Number(s.lastActivityTime || 0) || Date.parse(s.updatedAt || '') || 0;
      if (ts > 0) {
        const d = new Date(ts);
        const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        const b = bucketMap.get(key);
        if (b) {
          b.leadPhones.add(s.phone);
          b.messages += Math.max(1, Math.min(history.length || 1, 3));
        }
      }
    }
  }

  return buckets.map((b) => ({
    key: b.key,
    shortLabel: b.shortLabel,
    fullLabel: b.fullLabel,
    messages: b.messages,
    leads: b.leadPhones.size
  }));
}

function buildSmoothPath(points) {
  if (!points.length) return '';
  if (points.length === 1) return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

function renderInicio() {
  const root = $('#inicio-view');
  if (!root) return;

  const leads = getInicioCanonicalLeads();
  const totalLeads = leads.length;
  const openLeads = leads.filter((s) => (s.funnelStage || 'novo') !== 'fechado');
  const closedLeads = leads.filter((s) => (s.funnelStage || 'novo') === 'fechado');
  const scheduledLeads = leads.filter((s) => (s.funnelStage || 'novo') === 'agendado');
  const humanLeads = leads.filter((s) => s.human);
  const botLeads = leads.filter((s) => !s.human);

  const openPipelineVal = openLeads.reduce((sum, s) => sum + Number(s.dealValue || 0), 0);
  const closedVal = closedLeads.reduce((sum, s) => sum + Number(s.dealValue || 0), 0);
  const totalPipelineVal = openPipelineVal + closedVal;
  const valuedLeads = leads.filter((s) => Number(s.dealValue || 0) > 0);
  const avgTicket = valuedLeads.length ? totalPipelineVal / valuedLeads.length : 0;

  const convRate = totalLeads ? Math.round((closedLeads.length / totalLeads) * 100) : 0;
  const schedRate = totalLeads ? Math.round(((scheduledLeads.length + closedLeads.length) / totalLeads) * 100) : 0;
  const liaPct = totalLeads ? Math.round((botLeads.length / totalLeads) * 100) : 100;
  const closedSharePct = totalPipelineVal > 0 ? Math.round((closedVal / totalPipelineVal) * 100) : 0;

  const slaAlertLeads = leads.filter((s) => {
    const st = String(s.sla?.status || '').toLowerCase();
    return st === 'breached' || st === 'overdue' || st === 'warning';
  });

  const activeAgendaItems = (agendaState.items || []).filter((item) => {
    const st = String(item.status || 'scheduled').toLowerCase();
    return !['completed', 'sent', 'fulfilled', 'cancelled', 'missed', 'no_show'].includes(st);
  }).sort((a, b) => (Date.parse(a.startAt || '') || 0) - (Date.parse(b.startAt || '') || 0));

  const agendaMeetings = activeAgendaItems.filter((i) => i.type === 'meeting' || i.type === 'google').length;
  const agendaReminders = activeAgendaItems.filter((i) => i.type === 'reminder' || i.type === 'commitment').length;

  // Subtitle summary (unboxed Apple-style metadata)
  const rangeLabel = inicioState.range === '7d' ? 'Últimos 7 dias' : inicioState.range === '30d' ? 'Últimos 30 dias' : 'Todo o histórico';
  const sectorSuffix = inicioState.sector ? ` · Setor ${getSectorDisplayName(inicioState.sector)}` : '';
  const subEl = $('#inicio-subtitle');
  if (subEl) {
    subEl.textContent = `${rangeLabel}${sectorSuffix} · ${totalLeads} ${totalLeads === 1 ? 'lead ativo' : 'leads ativos'} · ${humanLeads.length} em atendimento humano`;
  }

  // 1) KPI Strip (6 balanced KPI widgets: 4 CRM + 2 real-time operational metrics)
  const volumeKpi = getInicioConversationVolumeStats();
  const responseKpi = getInicioResponseTimeStats();
  const kpiEl = $('#inicio-kpi-grid');
  if (kpiEl) {
    kpiEl.innerHTML = `
      <button type="button" class="crmh-kpi" data-kpi-nav="funnel">
        <div class="crmh-kpi-top">
          <span class="crmh-kpi-label">Pipeline em aberto</span>
          <span class="crmh-kpi-delta ${closedVal > 0 ? 'is-positive' : ''}">${closedVal > 0 ? `${formatBRL(closedVal)} fechados` : `${openLeads.length} em curso`}</span>
        </div>
        <strong class="crmh-kpi-value">${esc(formatBRL(openPipelineVal))}</strong>
        <div class="crmh-kpi-meter" aria-hidden="true">
          <span class="crmh-kpi-meter-fill is-emerald" style="width:${Math.max(closedSharePct, totalPipelineVal > 0 ? 6 : 0)}%"></span>
        </div>
        <span class="crmh-kpi-meta">${openLeads.length} em negociação · Ticket médio ${avgTicket > 0 ? esc(formatBRL(avgTicket)) : '—'}</span>
      </button>

      <button type="button" class="crmh-kpi" data-kpi-nav="contacts">
        <div class="crmh-kpi-top">
          <span class="crmh-kpi-label">Leads no funil</span>
          <span class="crmh-kpi-delta ${convRate > 0 ? 'is-positive' : ''}">${convRate}% conversão</span>
        </div>
        <strong class="crmh-kpi-value">${totalLeads}</strong>
        <div class="crmh-kpi-meter" aria-hidden="true">
          <span class="crmh-kpi-meter-fill is-teal" style="width:${Math.min(100, Math.max(convRate, totalLeads > 0 ? 6 : 0))}%"></span>
        </div>
        <span class="crmh-kpi-meta">${scheduledLeads.length} agendados · ${closedLeads.length} fechados</span>
      </button>

      <button type="button" class="crmh-kpi" data-kpi-nav="${humanLeads.length > 0 ? 'handoff' : 'inbox'}">
        <div class="crmh-kpi-top">
          <span class="crmh-kpi-label">Autonomia Lia IA</span>
          <span class="crmh-kpi-delta ${humanLeads.length > 0 ? 'is-warm' : 'is-positive'}">${humanLeads.length > 0 ? `${humanLeads.length} humano` : '100% automático'}</span>
        </div>
        <strong class="crmh-kpi-value">${liaPct}%</strong>
        <div class="crmh-kpi-meter is-dual" aria-hidden="true">
          <span class="crmh-kpi-meter-fill is-emerald" style="width:${liaPct}%"></span>
          <span class="crmh-kpi-meter-fill is-orange" style="width:${100 - liaPct}%"></span>
        </div>
        <span class="crmh-kpi-meta">${botLeads.length} com a Lia · ${humanLeads.length} na fila humana</span>
      </button>

      <button type="button" class="crmh-kpi" data-kpi-nav="agenda">
        <div class="crmh-kpi-top">
          <span class="crmh-kpi-label">Agenda e SLA</span>
          <span class="crmh-kpi-delta ${slaAlertLeads.length > 0 ? 'is-danger' : 'is-positive'}">${slaAlertLeads.length > 0 ? `${slaAlertLeads.length} SLA em atenção` : 'SLA em dia'}</span>
        </div>
        <strong class="crmh-kpi-value">${activeAgendaItems.length}</strong>
        <div class="crmh-kpi-meter" aria-hidden="true">
          <span class="crmh-kpi-meter-fill ${slaAlertLeads.length > 0 ? 'is-danger' : 'is-emerald'}" style="width:${totalLeads ? Math.round(((totalLeads - slaAlertLeads.length) / totalLeads) * 100) : 100}%"></span>
        </div>
        <span class="crmh-kpi-meta">${agendaMeetings} reuniões · ${agendaReminders} retornos ativos</span>
      </button>

      <button type="button" class="crmh-kpi" data-kpi-nav="inbox" id="inicio-kpi-volume">
        <div class="crmh-kpi-top">
          <span class="crmh-kpi-label">Volume de conversas</span>
          <span class="crmh-kpi-delta ${volumeKpi.deltaClass}">${esc(volumeKpi.deltaText)}</span>
        </div>
        <strong class="crmh-kpi-value">${volumeKpi.displayCount}</strong>
        <div class="crmh-kpi-meter is-dual" aria-hidden="true">
          <span class="crmh-kpi-meter-fill is-teal" style="width:${volumeKpi.currentSharePct}%"></span>
          <span class="crmh-kpi-meter-fill is-muted" style="width:${volumeKpi.prevSharePct}%"></span>
        </div>
        <span class="crmh-kpi-meta">${esc(volumeKpi.metaText)}</span>
      </button>

      <button type="button" class="crmh-kpi" data-kpi-nav="metrics" id="inicio-kpi-response-time">
        <div class="crmh-kpi-top">
          <span class="crmh-kpi-label">Tempo médio de resposta</span>
          <span class="crmh-kpi-delta ${responseKpi.deltaClass}">${esc(responseKpi.deltaText)}</span>
        </div>
        <strong class="crmh-kpi-value">${esc(responseKpi.displayValue)}</strong>
        <div class="crmh-kpi-meter" aria-hidden="true">
          <span class="crmh-kpi-meter-fill ${responseKpi.meterClass}" style="width:${responseKpi.meterPct}%"></span>
        </div>
        <span class="crmh-kpi-meta">${esc(responseKpi.metaText)}</span>
      </button>
    `;
    kpiEl.querySelectorAll('[data-kpi-nav]').forEach((btn) => {
      btn.addEventListener('click', () => showView(btn.getAttribute('data-kpi-nav')));
    });
  }

  // 2) Interactive Funnel Flow
  const funnelBarsEl = $('#inicio-funnel-bars');
  const funnelFootEl = $('#inicio-funnel-foot');
  if (funnelBarsEl) {
    const stageData = FUNNEL_STAGES.map((st, idx) => {
      const items = leads.filter((s) => (s.funnelStage || 'novo') === st.id);
      const val = items.reduce((sum, s) => sum + Number(s.dealValue || 0), 0);
      return { id: st.id, label: st.label, idx, count: items.length, value: val };
    });
    const isValMode = inicioState.funnelMetric === 'value';
    const maxMetric = Math.max(1, ...stageData.map((d) => (isValMode ? d.value : d.count)));
    const totalMetric = stageData.reduce((sum, d) => sum + (isValMode ? d.value : d.count), 0);

    funnelBarsEl.innerHTML = stageData.map((st) => {
      const raw = isValMode ? st.value : st.count;
      const barPct = raw > 0 ? Math.max(4, Math.round((raw / maxMetric) * 100)) : 0;
      const sharePct = totalMetric > 0 ? Math.round((raw / totalMetric) * 100) : 0;
      const isActive = inicioState.stageFilter === st.id;
      const primaryVal = isValMode ? formatBRL(st.value) : `${st.count}`;
      const secondaryVal = isValMode
        ? `${st.count} ${st.count === 1 ? 'lead' : 'leads'}`
        : (st.value > 0 ? formatBRL(st.value) : `${sharePct}%`);

      return `
        <button type="button" class="crmh-funnel-row${isActive ? ' is-active' : ''}${st.id === 'fechado' ? ' is-closed' : ''}" data-inicio-stage="${esc(st.id)}" aria-pressed="${isActive ? 'true' : 'false'}">
          <div class="crmh-funnel-row-head">
            <span class="crmh-funnel-stage-name">${esc(st.label)}</span>
            <div class="crmh-funnel-nums">
              <strong class="crmh-funnel-primary">${esc(primaryVal)}</strong>
              <span class="crmh-funnel-secondary">${esc(secondaryVal)}</span>
            </div>
          </div>
          <div class="crmh-funnel-track" aria-hidden="true">
            <span class="crmh-funnel-fill stage-${st.idx}" style="width:${barPct}%"></span>
          </div>
        </button>
      `;
    }).join('');

    funnelBarsEl.querySelectorAll('[data-inicio-stage]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const stage = btn.getAttribute('data-inicio-stage');
        inicioState.stageFilter = inicioState.stageFilter === stage ? '' : stage;
        renderInicio();
      });
    });
  }
  if (funnelFootEl) {
    funnelFootEl.innerHTML = `
      <span>Avanço para agenda <strong>${schedRate}%</strong></span>
      <span class="crmh-sep" aria-hidden="true">·</span>
      <span>Fechamento <strong>${convRate}%</strong></span>
      <span class="crmh-sep" aria-hidden="true">·</span>
      <span>Total negociado <strong>${esc(formatBRL(totalPipelineVal))}</strong></span>
    `;
  }

  // 3) Interactive SVG Activity Chart
  const chartEl = $('#inicio-activity-chart');
  const readoutEl = $('#inicio-chart-readout');
  if (chartEl) {
    const series = buildInicioDailySeries(leads);
    const metricKey = inicioState.chartMetric === 'leads' ? 'leads' : 'messages';
    const values = series.map((d) => d[metricKey]);
    const totalInChart = values.reduce((a, b) => a + b, 0);
    const maxVal = Math.max(1, ...values);

    const setDefaultReadout = () => {
      if (!readoutEl) return;
      const label = metricKey === 'leads' ? 'leads ativos' : 'mensagens registradas';
      readoutEl.textContent = `${totalInChart} ${label} nos últimos ${series.length} dias`;
    };
    setDefaultReadout();

    if (totalInChart === 0) {
      chartEl.innerHTML = `
        <div class="crmh-chart-empty">
          <p>Sem interações registradas neste intervalo.</p>
          <button type="button" class="crmh-text-link" id="inicio-empty-inbox-btn">Abrir conversas →</button>
        </div>
      `;
      $('#inicio-empty-inbox-btn')?.addEventListener('click', () => showView('inbox'));
    } else {
      const W = 520;
      const H = 204;
      const padL = 32;
      const padR = 14;
      const padT = 16;
      const padB = 28;
      const innerW = W - padL - padR;
      const innerH = H - padT - padB;
      const stepX = series.length > 1 ? innerW / (series.length - 1) : 0;

      const pts = series.map((d, idx) => {
        const x = padL + idx * stepX;
        const y = padT + innerH - (d[metricKey] / maxVal) * innerH;
        return { x, y, ...d };
      });
      const linePath = buildSmoothPath(pts);
      const areaPath = `${linePath} L ${pts[pts.length - 1].x.toFixed(1)} ${(padT + innerH).toFixed(1)} L ${pts[0].x.toFixed(1)} ${(padT + innerH).toFixed(1)} Z`;

      const yTicks = [maxVal, Math.round(maxVal / 2), 0];
      const gridSvg = yTicks.map((val, idx) => {
        const y = padT + (idx * innerH) / 2;
        return `
          <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" class="crmh-svg-grid" />
          <text x="${padL - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" class="crmh-svg-axis">${val}</text>
        `;
      }).join('');

      const xStepLabel = series.length > 9 ? 2 : 1;
      const xLabelsSvg = pts.map((p, idx) => {
        if (idx % xStepLabel !== 0 && idx !== pts.length - 1) return '';
        return `<text x="${p.x.toFixed(1)}" y="${H - 6}" text-anchor="middle" class="crmh-svg-axis">${esc(p.shortLabel)}</text>`;
      }).join('');

      const colW = series.length > 1 ? innerW / series.length : innerW;
      const hitColsSvg = pts.map((p, idx) => {
        const rx = Math.max(padL, p.x - colW / 2);
        return `<rect x="${rx.toFixed(1)}" y="${padT}" width="${colW.toFixed(1)}" height="${innerH}" class="crmh-svg-hit" data-day-idx="${idx}" tabindex="0" role="button" aria-label="${esc(p.fullLabel)}: ${p.messages} mensagens, ${p.leads} leads" />`;
      }).join('');

      const lastPt = pts[pts.length - 1];
      chartEl.innerHTML = `
        <svg class="crmh-area-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Gráfico de atividade diária do CRM">
          <defs>
            <linearGradient id="crmhAreaGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" class="crmh-grad-top" />
              <stop offset="100%" class="crmh-grad-bottom" />
            </linearGradient>
          </defs>
          ${gridSvg}
          <path d="${areaPath}" fill="url(#crmhAreaGrad)" />
          <path d="${linePath}" fill="none" class="crmh-svg-line" />
          <line id="crmh-hover-guide" x1="${lastPt.x.toFixed(1)}" y1="${padT}" x2="${lastPt.x.toFixed(1)}" y2="${(padT + innerH).toFixed(1)}" class="crmh-svg-guide" opacity="0" />
          <circle id="crmh-hover-ring" cx="${lastPt.x.toFixed(1)}" cy="${lastPt.y.toFixed(1)}" r="7" class="crmh-svg-dot-halo" opacity="0" />
          <circle id="crmh-hover-dot" cx="${lastPt.x.toFixed(1)}" cy="${lastPt.y.toFixed(1)}" r="3.6" class="crmh-svg-dot" opacity="0" />
          ${xLabelsSvg}
          ${hitColsSvg}
        </svg>
      `;

      const guide = chartEl.querySelector('#crmh-hover-guide');
      const halo = chartEl.querySelector('#crmh-hover-ring');
      const dot = chartEl.querySelector('#crmh-hover-dot');

      const focusDay = (idx) => {
        const p = pts[idx];
        if (!p || !guide || !halo || !dot) return;
        guide.setAttribute('x1', p.x.toFixed(1));
        guide.setAttribute('x2', p.x.toFixed(1));
        guide.setAttribute('opacity', '1');
        halo.setAttribute('cx', p.x.toFixed(1));
        halo.setAttribute('cy', p.y.toFixed(1));
        halo.setAttribute('opacity', '1');
        dot.setAttribute('cx', p.x.toFixed(1));
        dot.setAttribute('cy', p.y.toFixed(1));
        dot.setAttribute('opacity', '1');
        if (readoutEl) {
          readoutEl.textContent = `${p.fullLabel} · ${p.messages} ${p.messages === 1 ? 'mensagem' : 'mensagens'} · ${p.leads} ${p.leads === 1 ? 'lead' : 'leads'}`;
        }
      };

      const clearDayFocus = () => {
        guide?.setAttribute('opacity', '0');
        halo?.setAttribute('opacity', '0');
        dot?.setAttribute('opacity', '0');
        setDefaultReadout();
      };

      chartEl.querySelectorAll('.crmh-svg-hit').forEach((rect) => {
        const idx = Number(rect.getAttribute('data-day-idx'));
        rect.addEventListener('mouseenter', () => focusDay(idx));
        rect.addEventListener('focus', () => focusDay(idx));
        rect.addEventListener('click', () => focusDay(idx));
      });
      chartEl.querySelector('svg')?.addEventListener('mouseleave', clearDayFocus);
    }
  }

  // 4) Priority Leads Queue
  const leadsListEl = $('#inicio-leads-list');
  const stageActiveWrap = $('#inicio-stage-active-wrap');
  const stageActiveLabel = $('#inicio-stage-active-label');
  const leadsFootMeta = $('#inicio-leads-foot-meta');

  const stageObjActive = FUNNEL_STAGES.find((st) => st.id === inicioState.stageFilter);
  if (stageActiveWrap && stageActiveLabel) {
    stageActiveWrap.classList.toggle('hidden', !stageObjActive);
    if (stageObjActive) stageActiveLabel.textContent = `Etapa: ${stageObjActive.label}`;
  }

  let visibleLeads = inicioState.stageFilter
    ? leads.filter((s) => (s.funnelStage || 'novo') === inicioState.stageFilter)
    : [...leads];

  const slaScore = (s) => {
    const st = String(s.sla?.status || '').toLowerCase();
    if (st === 'breached' || st === 'overdue') return 3;
    if (st === 'warning') return 2;
    return 0;
  };

  if (inicioState.leadSort === 'value') {
    visibleLeads.sort((a, b) => (Number(b.dealValue || 0) - Number(a.dealValue || 0)) || (Number(b.lastActivityTime || 0) - Number(a.lastActivityTime || 0)));
  } else if (inicioState.leadSort === 'recent') {
    visibleLeads.sort((a, b) => Number(b.lastActivityTime || 0) - Number(a.lastActivityTime || 0));
  } else {
    visibleLeads.sort((a, b) => {
      const scoreA = (a.human ? 100 : 0) + slaScore(a) * 20 + (Number(a.dealValue || 0) > 0 ? 10 : 0);
      const scoreB = (b.human ? 100 : 0) + slaScore(b) * 20 + (Number(b.dealValue || 0) > 0 ? 10 : 0);
      return (scoreB - scoreA) || (Number(b.dealValue || 0) - Number(a.dealValue || 0)) || (Number(b.lastActivityTime || 0) - Number(a.lastActivityTime || 0));
    });
  }

  const topLeads = visibleLeads.slice(0, 6);
  if (leadsFootMeta) {
    leadsFootMeta.textContent = visibleLeads.length
      ? `Exibindo ${topLeads.length} de ${visibleLeads.length} ${visibleLeads.length === 1 ? 'negócio' : 'negócios'}`
      : 'Nenhum negócio para o filtro selecionado';
  }

  if (leadsListEl) {
    if (!topLeads.length) {
      leadsListEl.innerHTML = `
        <div class="crmh-empty-row">
          <p>Nenhum lead encontrado${stageObjActive ? ` na etapa ${esc(stageObjActive.label)}` : ''}.</p>
          <button type="button" class="crmh-text-link" id="inicio-empty-new-lead">+ Cadastrar primeiro contato</button>
        </div>
      `;
      $('#inicio-empty-new-lead')?.addEventListener('click', () => openCrmModal(null));
    } else {
      leadsListEl.innerHTML = topLeads.map((item) => {
        const dName = item.displayName || item.clientName || item.name || item.phoneFormatted || 'Contato';
        const fPhone = item.phoneFormatted || item.phone || '';
        const stObj = FUNNEL_STAGES.find((st) => st.id === (item.funnelStage || 'novo'));
        const stLabel = stObj ? stObj.label : 'Novo';
        const val = Number(item.dealValue || 0);
        const slaSt = String(item.sla?.status || '').toLowerCase();
        const slaText = (slaSt === 'breached' || slaSt === 'overdue') ? 'SLA vencido' : (slaSt === 'warning' ? 'SLA próximo' : '');
        const modeIcon = item.human
          ? `<span class="mode-mini human" title="Atendimento humano" aria-label="Atendimento humano"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M5 20a7 7 0 0 1 14 0"/></svg></span>`
          : `<span class="mode-mini bot" title="Lia ativa" aria-label="Lia ativa"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="8" width="16" height="12" rx="3"/><path d="M12 4v4"/><circle cx="9.5" cy="14" r="1" fill="currentColor" stroke="none"/><circle cx="14.5" cy="14" r="1" fill="currentColor" stroke="none"/></svg></span>`;

        const metaParts = [fPhone, stLabel];
        if (item.sectorId) metaParts.push(getSectorDisplayName(item.sectorId));
        if (item.time) metaParts.push(item.time);

        return `
          <div class="crmh-lead-row" data-inicio-lead="${esc(item.phone)}">
            <div class="crmh-lead-main">
              ${avatarHtml(item.phone, dName)}
              <div class="crmh-lead-copy">
                <div class="crmh-lead-title-line">
                  <strong class="crmh-lead-name">${esc(dName)}</strong>
                  ${modeIcon}
                  ${slaText ? `<span class="crmh-sla-flag">${esc(slaText)}</span>` : ''}
                </div>
                <div class="crmh-lead-meta">${esc(metaParts.join(' · '))}</div>
              </div>
            </div>
            <div class="crmh-lead-right">
              ${val > 0 ? `<strong class="crmh-lead-value">${esc(formatBRL(val))}</strong>` : ''}
              <div class="crmh-lead-actions">
                <button type="button" class="crmh-row-btn" data-inicio-ficha="${esc(item.phone)}">Ficha</button>
                <button type="button" class="crmh-row-btn is-primary" data-inicio-chat="${esc(item.phone)}">Chat</button>
              </div>
            </div>
          </div>
        `;
      }).join('');

      leadsListEl.querySelectorAll('[data-inicio-chat]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          state.selected = btn.getAttribute('data-inicio-chat');
          showView('inbox');
        });
      });
      leadsListEl.querySelectorAll('[data-inicio-ficha]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          openCrmModal(btn.getAttribute('data-inicio-ficha'));
        });
      });
      leadsListEl.querySelectorAll('[data-inicio-lead]').forEach((row) => {
        row.addEventListener('click', () => {
          state.selected = row.getAttribute('data-inicio-lead');
          showView('inbox');
        });
      });
    }
  }

  // 5) Interactive SVG Donut Ring (Mode vs Sectors)
  const ringEl = $('#inicio-ring-content');
  const ringSubEl = $('#inicio-ring-sub');
  if (ringEl) {
    const palette = ['#4e8c6e', '#325563', '#70b393', '#d98a2b', '#6d4496', '#4e4e53'];
    let slices = [];
    if (inicioState.ringMode === 'sector') {
      if (ringSubEl) ringSubEl.textContent = 'Volume de leads por setor';
      const bySector = new Map();
      for (const s of leads) {
        const key = s.sectorId || '__geral__';
        bySector.set(key, (bySector.get(key) || 0) + 1);
      }
      slices = Array.from(bySector.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([key, count], idx) => ({
          label: key === '__geral__' ? 'Geral' : getSectorDisplayName(key),
          count,
          color: palette[idx % palette.length]
        }));
    } else {
      if (ringSubEl) ringSubEl.textContent = 'Operação automática e humana';
      slices = [
        { label: 'Lia Ativa', count: botLeads.length, color: '#4e8c6e' },
        { label: 'Atendimento Humano', count: humanLeads.length, color: '#325563' }
      ];
    }

    const ringTotal = slices.reduce((sum, sl) => sum + sl.count, 0);
    const radius = 50;
    const circumference = 2 * Math.PI * radius;
    let offsetAcc = 0;

    const arcsSvg = ringTotal > 0
      ? slices.filter((sl) => sl.count > 0).map((sl, idx) => {
          const frac = sl.count / ringTotal;
          const segLen = Math.max(2, frac * circumference - (slices.filter((x) => x.count > 0).length > 1 ? 4 : 0));
          const dashOffset = -offsetAcc;
          offsetAcc += frac * circumference;
          return `<circle cx="64" cy="64" r="${radius}" fill="none" stroke="${sl.color}" stroke-width="11" stroke-linecap="round" stroke-dasharray="${segLen.toFixed(2)} ${circumference.toFixed(2)}" stroke-dashoffset="${dashOffset.toFixed(2)}" class="crmh-ring-arc" data-ring-idx="${idx}" />`;
        }).join('')
      : `<circle cx="64" cy="64" r="${radius}" fill="none" class="crmh-ring-track" stroke-width="11" />`;

    const visibleSlices = ringTotal > 0 ? slices.filter((sl) => sl.count > 0) : slices;
    const defaultCenterVal = inicioState.ringMode === 'mode' ? `${liaPct}%` : `${ringTotal}`;
    const defaultCenterLabel = inicioState.ringMode === 'mode' ? 'Lia ativa' : (ringTotal === 1 ? 'lead' : 'leads');

    ringEl.innerHTML = `
      <div class="crmh-ring-visual">
        <svg viewBox="0 0 128 128" class="crmh-ring-svg" aria-hidden="true">
          <circle cx="64" cy="64" r="${radius}" fill="none" class="crmh-ring-track" stroke-width="11" />
          <g transform="rotate(-90 64 64)">${arcsSvg}</g>
        </svg>
        <div class="crmh-ring-center">
          <strong id="inicio-ring-val">${esc(defaultCenterVal)}</strong>
          <span id="inicio-ring-lbl">${esc(defaultCenterLabel)}</span>
        </div>
      </div>
      <div class="crmh-ring-legend">
        ${visibleSlices.map((sl, idx) => {
          const pct = ringTotal > 0 ? Math.round((sl.count / ringTotal) * 100) : 0;
          return `
            <div class="crmh-legend-row" data-ring-idx="${idx}" tabindex="0">
              <span class="crmh-legend-swatch" style="background:${sl.color}"></span>
              <span class="crmh-legend-name">${esc(sl.label)}</span>
              <strong class="crmh-legend-val">${sl.count}</strong>
              <span class="crmh-legend-pct">${pct}%</span>
            </div>
          `;
        }).join('')}
      </div>
    `;

    const centerValEl = ringEl.querySelector('#inicio-ring-val');
    const centerLblEl = ringEl.querySelector('#inicio-ring-lbl');
    const highlightSlice = (idx) => {
      const sl = visibleSlices[idx];
      if (!sl) return;
      const pct = ringTotal > 0 ? Math.round((sl.count / ringTotal) * 100) : 0;
      if (centerValEl) centerValEl.textContent = `${pct}%`;
      if (centerLblEl) centerLblEl.textContent = sl.label;
      ringEl.querySelectorAll('.crmh-ring-arc').forEach((a) => {
        a.style.opacity = Number(a.getAttribute('data-ring-idx')) === idx ? '1' : '0.35';
      });
      ringEl.querySelectorAll('.crmh-legend-row').forEach((r) => {
        r.classList.toggle('is-active', Number(r.getAttribute('data-ring-idx')) === idx);
      });
    };
    const resetSlice = () => {
      if (centerValEl) centerValEl.textContent = defaultCenterVal;
      if (centerLblEl) centerLblEl.textContent = defaultCenterLabel;
      ringEl.querySelectorAll('.crmh-ring-arc').forEach((a) => { a.style.opacity = '1'; });
      ringEl.querySelectorAll('.crmh-legend-row').forEach((r) => r.classList.remove('is-active'));
    };

    ringEl.querySelectorAll('[data-ring-idx]').forEach((node) => {
      const idx = Number(node.getAttribute('data-ring-idx'));
      node.addEventListener('mouseenter', () => highlightSlice(idx));
      node.addEventListener('focus', () => highlightSlice(idx));
      node.addEventListener('mouseleave', resetSlice);
      node.addEventListener('blur', resetSlice);
    });
  }

  // 6) Upcoming Agenda Items
  const agendaListEl = $('#inicio-agenda-list');
  const agendaSubEl = $('#inicio-agenda-sub');
  if (agendaSubEl) {
    agendaSubEl.textContent = activeAgendaItems.length
      ? `${activeAgendaItems.length} ${activeAgendaItems.length === 1 ? 'compromisso ativo' : 'compromissos ativos'}`
      : 'Sem compromissos pendentes';
  }
  if (agendaListEl) {
    const nextItems = activeAgendaItems.slice(0, 4);
    if (!nextItems.length) {
      agendaListEl.innerHTML = `
        <div class="crmh-empty-row compact">
          <p>Nenhum agendamento ativo no momento.</p>
          <button type="button" class="crmh-text-link" id="inicio-empty-agenda-btn">+ Novo agendamento</button>
        </div>
      `;
      $('#inicio-empty-agenda-btn')?.addEventListener('click', () => openAgendaModal());
    } else {
      const typeNames = { meeting: 'Reunião', reminder: 'Retorno', commitment: 'Rotina Lia', google: 'Google Calendar' };
      agendaListEl.innerHTML = nextItems.map((item) => {
        const d = new Date(item.startAt || '');
        const validDate = !Number.isNaN(d.getTime());
        const dayStr = validDate ? d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' }).replace(/\.$/, '') : '—';
        const timeStr = validDate ? d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '--:--';
        const typeStr = typeNames[item.type] || 'Compromisso';
        const subLine = [typeStr, item.clientName || item.phone || ''].filter(Boolean).join(' · ');
        return `
          <button type="button" class="crmh-agenda-row">
            <div class="crmh-agenda-when">
              <strong>${esc(timeStr)}</strong>
              <span>${esc(dayStr)}</span>
            </div>
            <div class="crmh-agenda-info">
              <strong class="crmh-agenda-title">${esc(item.title || 'Agendamento')}</strong>
              <span class="crmh-agenda-meta">${esc(subLine)}</span>
            </div>
          </button>
        `;
      }).join('');
      agendaListEl.querySelectorAll('.crmh-agenda-row').forEach((btn) => {
        btn.addEventListener('click', () => showView('agenda'));
      });
    }
  }
}

// Event delegation for Início interactive controls
$('#inicio-range-tabs')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-range]');
  if (!btn) return;
  inicioState.range = btn.getAttribute('data-range') || '30d';
  $('#inicio-range-tabs').querySelectorAll('.crmh-seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
  renderInicio();
});
$('#inicio-sector-filter')?.addEventListener('change', (e) => {
  inicioState.sector = e.target.value || '';
  renderInicio();
});
$('#inicio-funnel-metric-tabs')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-funnel-metric]');
  if (!btn) return;
  inicioState.funnelMetric = btn.getAttribute('data-funnel-metric') || 'count';
  $('#inicio-funnel-metric-tabs').querySelectorAll('.crmh-seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
  renderInicio();
});
$('#inicio-chart-metric-tabs')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-chart-metric]');
  if (!btn) return;
  inicioState.chartMetric = btn.getAttribute('data-chart-metric') || 'messages';
  $('#inicio-chart-metric-tabs').querySelectorAll('.crmh-seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
  renderInicio();
});
$('#inicio-lead-sort-tabs')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-lead-sort]');
  if (!btn) return;
  inicioState.leadSort = btn.getAttribute('data-lead-sort') || 'priority';
  $('#inicio-lead-sort-tabs').querySelectorAll('.crmh-seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
  renderInicio();
});
$('#inicio-ring-mode-tabs')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-ring-mode]');
  if (!btn) return;
  inicioState.ringMode = btn.getAttribute('data-ring-mode') || 'mode';
  $('#inicio-ring-mode-tabs').querySelectorAll('.crmh-seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
  renderInicio();
});
$('#inicio-clear-stage-btn')?.addEventListener('click', () => {
  inicioState.stageFilter = '';
  renderInicio();
});
$('#inicio-new-contact-btn')?.addEventListener('click', () => openCrmModal(null));
$('#inicio-go-contacts-btn')?.addEventListener('click', () => showView('contacts'));
$('#inicio-go-agenda-btn')?.addEventListener('click', () => showView('agenda'));
$('#inicio-refresh-btn')?.addEventListener('click', async () => {
  const btn = $('#inicio-refresh-btn');
  btn?.classList.add('is-spinning');
  try {
    await Promise.all([
      refresh({ background: false }).catch(() => {}),
      loadAgendaView().catch(() => {}),
      refreshInicioMetrics().catch(() => {})
    ]);
    renderInicio();
  } finally {
    setTimeout(() => btn?.classList.remove('is-spinning'), 260);
  }
});

// ============================================================================
// MOTOR NATIVO DE NOTIFICAÇÕES (SSE + SERVICE WORKER + NOTIFICATION API + MULTI-TAB)
// ============================================================================
function getNotificationEngine() {
  if (getNotificationEngine._instance) return getNotificationEngine._instance;
  const PREFS_KEY = 'lia_notif_prefs_v1';
  const READ_SEQ_KEY = 'lia_notif_read_seq_v1';
  const CLAIM_PREFIX = 'lia_ntf_claim_';
  const BASE_TITLE = 'Lia Sync — Console Operacional';
  const DEFAULT_PREFS = Object.freeze({
    desktop: true,
    handoff: true,
    message: true,
    system: true,
    sound: true,
    hiddenOnly: false
  });

  const tabId = `tab_${Math.random().toString(36).slice(2, 10)}`;
  let running = false;
  let uiBound = false;
  let swRegistration = null;
  let abortController = null;
  let reconnectTimer = null;
  let refreshDebounceTimer = null;
  let retryDelayMs = 1500;
  let lastSeq = 0;
  let readSeq = Number(localStorage.getItem(READ_SEQ_KEY) || 0) || 0;
  let popoverOpen = false;
  let prefsOpen = false;
  let items = [];
  const seenIds = new Set();
  const claimedIds = new Set();
  let channel = null;

  function loadPrefs() {
    try {
      const parsed = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
      return {
        desktop: parsed.desktop !== false,
        handoff: parsed.handoff !== false,
        message: parsed.message !== false,
        system: parsed.system !== false,
        sound: parsed.sound !== false,
        hiddenOnly: Boolean(parsed.hiddenOnly)
      };
    } catch {
      return { ...DEFAULT_PREFS };
    }
  }

  let prefs = loadPrefs();

  function savePrefs(next) {
    prefs = { ...prefs, ...next };
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* ignore */ }
    broadcast({ type: 'prefs_updated', prefs });
    syncPrefsUi();
    renderPermissionState();
  }

  function initBroadcastChannel() {
    if (channel || typeof BroadcastChannel === 'undefined') return;
    try {
      channel = new BroadcastChannel('lia_notify_v1');
      channel.onmessage = (ev) => {
        const msg = ev?.data;
        if (!msg || msg.from === tabId) return;
        if (msg.type === 'claimed' && msg.id) {
          claimedIds.add(msg.id);
        } else if (msg.type === 'mark_read' && Number.isFinite(Number(msg.readSeq))) {
          readSeq = Math.max(readSeq, Number(msg.readSeq));
          try { localStorage.setItem(READ_SEQ_KEY, String(readSeq)); } catch { /* ignore */ }
          renderListUi();
        } else if (msg.type === 'clear') {
          items = [];
          renderListUi();
        } else if (msg.type === 'prefs_updated' && msg.prefs) {
          prefs = { ...DEFAULT_PREFS, ...msg.prefs };
          syncPrefsUi();
          renderPermissionState();
        }
      };
    } catch {
      channel = null;
    }
  }

  function broadcast(payload) {
    try { channel?.postMessage({ ...payload, from: tabId }); } catch { /* ignore */ }
  }

  function claimEventForDesktop(eventId) {
    if (!eventId) return true;
    if (claimedIds.has(eventId)) return false;
    claimedIds.add(eventId);

    // Coordenação entre múltiplas abas abertas para disparar exatamente 1 alerta do PC por evento.
    const lockKey = `${CLAIM_PREFIX}${eventId}`;
    const now = Date.now();
    try {
      const existing = localStorage.getItem(lockKey);
      if (existing) return false;
      localStorage.setItem(lockKey, `${tabId}:${now}`);
      const verify = localStorage.getItem(lockKey);
      if (!verify || !verify.startsWith(`${tabId}:`)) return false;
      // Limpeza leve de chaves antigas (> 5 min)
      const keys = Object.keys(localStorage).filter((k) => k.startsWith(CLAIM_PREFIX));
      if (keys.length > 40) {
        for (const k of keys) {
          const ts = Number(String(localStorage.getItem(k) || '').split(':')[1] || 0);
          if (!ts || now - ts > 300000) localStorage.removeItem(k);
        }
      }
    } catch {
      // storage indisponível; prossegue localmente
    }
    broadcast({ type: 'claimed', id: eventId });
    return true;
  }

  function isEmbeddedIframe() {
    try { return window.self !== window.top; } catch { return true; }
  }

  function getOsPermissionState() {
    if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
    if (!window.isSecureContext) return 'insecure';
    return Notification.permission || 'default';
  }

  async function registerServiceWorker() {
    if (swRegistration) return swRegistration;
    if (!('serviceWorker' in navigator) || !window.isSecureContext) return null;
    try {
      const reg = await navigator.serviceWorker.register('/dashboard/sw.js', { scope: '/dashboard/' });
      swRegistration = reg;
      return reg;
    } catch {
      return null;
    }
  }

  function playNotificationChime(severity = 'info') {
    if (!prefs.sound) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      if (!_audioCtx) _audioCtx = new AudioCtx();
      if (_audioCtx.state === 'suspended') _audioCtx.resume().catch(() => {});
      const now = _audioCtx.currentTime;
      const playTone = (freq, start, dur, vol = 0.06, type = 'sine') => {
        const osc = _audioCtx.createOscillator();
        const gain = _audioCtx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, now + start);
        gain.gain.setValueAtTime(0.0001, now + start);
        gain.gain.exponentialRampToValueAtTime(vol, now + start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + start + dur);
        osc.connect(gain);
        gain.connect(_audioCtx.destination);
        osc.start(now + start);
        osc.stop(now + start + dur + 0.02);
      };
      if (severity === 'urgent') {
        playTone(880, 0, 0.11, 0.075, 'triangle');
        playTone(1174.66, 0.12, 0.11, 0.075, 'triangle');
        playTone(880, 0.25, 0.14, 0.075, 'triangle');
      } else if (severity === 'warning') {
        playTone(659.25, 0, 0.1, 0.065, 'sine');
        playTone(880, 0.11, 0.14, 0.065, 'sine');
      } else {
        playTone(587.33, 0, 0.09, 0.055, 'sine');
        playTone(880, 0.095, 0.13, 0.055, 'sine');
      }
    } catch { /* ignore autoplay restrictions */ }
  }

  function isCategoryEnabled(event) {
    if (!event) return false;
    if (event.type === 'test') return true;
    if (event.category === 'handoff') return prefs.handoff;
    if (event.category === 'message') return prefs.message;
    return prefs.system;
  }

  function navigateFromNotification(event) {
    if (!event) return;
    closePopover();
    const isOperatorOrAdmin = (ROLE_LEVEL[state.role] ?? 0) >= ROLE_LEVEL.operator;
    if (event.sessionId && isOperatorOrAdmin) {
      state.selected = event.sessionId;
      showView('inbox');
      if (typeof renderList === 'function') renderList();
      if (typeof renderChat === 'function') renderChat({ forceRender: true });
      if (typeof refresh === 'function') refresh({ background: true }).catch(() => {});
      return;
    }
    const targetView = event.view || 'overview';
    if (!isOperatorOrAdmin && (targetView === 'inbox' || targetView === 'handoff')) {
      showView('overview');
      return;
    }
    showView(targetView);
  }

  async function dispatchOsNotification(event) {
    if (!prefs.desktop) return false;
    if (getOsPermissionState() !== 'granted') return false;

    const options = {
      body: event.body || '',
      icon: '/dashboard/logo.png',
      badge: '/dashboard/logo.png',
      tag: event.tag || `lia-${event.type || 'alert'}`,
      renotify: true,
      requireInteraction: Boolean(event.requireInteraction),
      silent: !prefs.sound,
      timestamp: Date.parse(event.createdAt) || Date.now(),
      data: {
        id: event.id,
        sessionId: event.sessionId || null,
        view: event.view || 'overview',
        url: '/dashboard'
      }
    };

    // Caminho principal mais estável: ServiceWorkerRegistration.showNotification()
    try {
      const reg = swRegistration || (await registerServiceWorker());
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(event.title || 'Lia Sync', options);
        return true;
      }
    } catch {
      // fallback para Notification API direta
    }

    // Fallback direto via Notification API
    try {
      const nativeNotif = new Notification(event.title || 'Lia Sync', {
        body: options.body,
        icon: options.icon,
        tag: options.tag,
        renotify: options.renotify,
        requireInteraction: options.requireInteraction,
        silent: options.silent
      });
      nativeNotif.onclick = () => {
        try { window.focus(); } catch { /* ignore */ }
        navigateFromNotification(event);
        try { nativeNotif.close(); } catch { /* ignore */ }
      };
      return true;
    } catch {
      return false;
    }
  }

  function formatRelativeTime(iso) {
    const ms = Date.parse(iso || '');
    if (!Number.isFinite(ms)) return 'agora';
    const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (diffSec < 15) return 'agora';
    if (diffSec < 60) return `${diffSec}s`;
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m`;
    const diffHour = Math.floor(diffMin / 60);
    if (diffHour < 24) return `${diffHour}h`;
    return `${Math.floor(diffHour / 24)}d`;
  }

  function getUnreadCount() {
    return items.filter((item) => Number(item.seq || 0) > readSeq).length;
  }

  function updateDocumentTitle() {
    const unread = getUnreadCount();
    if (unread > 0 && document.hidden) {
      document.title = `(${unread > 99 ? '99+' : unread}) ${BASE_TITLE}`;
    } else if (document.title !== BASE_TITLE && document.title.endsWith(BASE_TITLE)) {
      document.title = BASE_TITLE;
    }
  }

  function renderPermissionState() {
    const perm = getOsPermissionState();
    const bellBtn = $('#notif-center-btn');
    const pill = $('#notif-channel-status');
    const banner = $('#notif-perm-banner');
    const titleEl = $('#notif-perm-title');
    const descEl = $('#notif-perm-desc');
    const enableBtn = $('#notif-enable-os-btn');
    const inIframe = isEmbeddedIframe();

    bellBtn?.classList.toggle('is-os-granted', perm === 'granted' && prefs.desktop);

    if (pill) {
      pill.classList.remove('is-granted', 'is-denied');
      if (perm === 'granted' && prefs.desktop) {
        pill.textContent = 'PC Ativo';
        pill.classList.add('is-granted');
      } else if (perm === 'denied') {
        pill.textContent = 'Bloqueado no navegador';
        pill.classList.add('is-denied');
      } else {
        pill.textContent = 'No navegador';
      }
    }

    if (!banner || !titleEl || !descEl || !enableBtn) return;
    banner.classList.remove('hidden', 'is-granted', 'is-denied');

    if (perm === 'granted') {
      if (!prefsOpen) {
        banner.classList.add('hidden');
      } else {
        banner.classList.add('is-granted');
        titleEl.textContent = 'Notificações do PC ativas';
        descEl.textContent = swRegistration
          ? 'Motor nativo via Service Worker ativo para alertas em segundo plano.'
          : 'Alertas nativos do navegador autorizados para este dispositivo.';
        enableBtn.classList.add('hidden');
      }
      return;
    }

    if (perm === 'denied') {
      banner.classList.add('is-denied');
      titleEl.textContent = 'Permissão bloqueada no navegador';
      descEl.textContent = 'Libere "Notificações" no ícone de cadeado da barra de endereço para receber alertas do PC. Alertas internos continuam ativos.';
      enableBtn.classList.add('hidden');
      return;
    }

    if (perm === 'unsupported' || perm === 'insecure') {
      banner.classList.add('is-denied');
      titleEl.textContent = perm === 'insecure' ? 'Requer conexão HTTPS segura' : 'Navegador sem suporte a alertas do PC';
      descEl.textContent = 'Alertas em tempo real continuam funcionando dentro do painel.';
      enableBtn.classList.add('hidden');
      return;
    }

    titleEl.textContent = inIframe ? 'Ativar alertas nativos' : 'Alertas no PC desativados';
    descEl.textContent = inIframe
      ? 'Clique para autorizar alertas do PC. Se o preview embutido restringir popups do sistema, abra o console em uma aba dedicada.'
      : 'Receba transferências e novas mensagens na área de trabalho, mesmo com o painel em segundo plano.';
    enableBtn.classList.remove('hidden');
    enableBtn.textContent = 'Ativar no PC';
  }

  function syncPrefsUi() {
    const map = [
      ['#notif-pref-desktop', 'desktop'],
      ['#notif-pref-handoff', 'handoff'],
      ['#notif-pref-message', 'message'],
      ['#notif-pref-system', 'system'],
      ['#notif-pref-sound', 'sound'],
      ['#notif-pref-hidden-only', 'hiddenOnly']
    ];
    for (const [selector, key] of map) {
      const el = $(selector);
      if (el) el.checked = Boolean(prefs[key]);
    }
  }

  function renderListUi() {
    const unread = getUnreadCount();
    const badge = $('#notif-unread-badge');
    const bellBtn = $('#notif-center-btn');
    if (badge) {
      badge.textContent = unread > 99 ? '99+' : String(unread);
      badge.classList.toggle('hidden', unread === 0);
    }
    bellBtn?.classList.toggle('has-unread', unread > 0);
    updateDocumentTitle();

    const listEl = $('#notif-list');
    if (!listEl) return;
    if (!items.length) {
      listEl.innerHTML = '<div class="notif-empty">Nenhuma notificação recente.</div>';
      return;
    }

    listEl.innerHTML = items.map((item) => {
      const isUnread = Number(item.seq || 0) > readSeq;
      const sev = ['urgent', 'warning', 'success', 'info'].includes(item.severity) ? item.severity : 'info';
      return `
        <button type="button" class="notif-item sev-${sev}${isUnread ? ' is-unread' : ''}" data-notif-id="${esc(item.id)}" role="listitem">
          <span class="notif-item-dot" aria-hidden="true"></span>
          <span class="notif-item-main">
            <span class="notif-item-top">
              <span class="notif-item-title">${esc(item.title || 'Notificação')}</span>
              <span class="notif-item-time">${esc(formatRelativeTime(item.createdAt))}</span>
            </span>
            ${item.body ? `<span class="notif-item-body">${esc(item.body)}</span>` : ''}
          </span>
        </button>
      `;
    }).join('');
  }

  function ingestEvent(event, { live = false } = {}) {
    if (!event || !event.id) return;
    if (Number.isFinite(Number(event.seq))) {
      lastSeq = Math.max(lastSeq, Number(event.seq));
    }
    if (seenIds.has(event.id)) return;
    seenIds.add(event.id);
    if (seenIds.size > 250) {
      const first = seenIds.values().next().value;
      if (first) seenIds.delete(first);
    }

    items = [event, ...items.filter((x) => x.id !== event.id)].slice(0, 40);
    renderListUi();

    if (!live) return;

    // Atualiza o inbox em segundo plano imediatamente ao receber mensagem/transferência real (somente operator/admin)
    const isOperatorOrAdmin = (ROLE_LEVEL[state.role] ?? 0) >= ROLE_LEVEL.operator;
    if (isOperatorOrAdmin && (event.type === 'inbound_message' || event.type === 'handoff')) {
      clearTimeout(refreshDebounceTimer);
      refreshDebounceTimer = setTimeout(() => {
        if (typeof refresh === 'function') refresh({ background: true }).catch(() => {});
      }, 450);
    }

    if (!isCategoryEnabled(event)) return;

    const viewingSameChat = !document.hidden
      && document.hasFocus()
      && state.view === 'inbox'
      && Boolean(event.sessionId)
      && state.selected === event.sessionId;

    const forceAlert = event.type === 'test' || event.severity === 'urgent' || event.type === 'handoff';
    if (viewingSameChat && !forceAlert) return;

    const wonDesktopClaim = claimEventForDesktop(event.id);
    if (!wonDesktopClaim) return;

    playNotificationChime(event.severity);

    const shouldSendOs = prefs.desktop
      && getOsPermissionState() === 'granted'
      && (forceAlert || !prefs.hiddenOnly || document.hidden || !document.hasFocus());

    const toastType = event.severity === 'urgent'
      ? 'error'
      : event.severity === 'warning'
        ? 'warn'
        : event.severity === 'success'
          ? 'success'
          : 'info';

    const showInAppMirror = () => {
      showToast({
        title: event.title,
        message: event.body,
        type: toastType,
        duration: event.severity === 'urgent' ? 7500 : 4800,
        onClick: () => navigateFromNotification(event)
      });
    };

    if (shouldSendOs) {
      void dispatchOsNotification(event).then((sentOs) => {
        if (!sentOs || !document.hidden) {
          showInAppMirror();
        }
      });
    } else {
      showInAppMirror();
    }
  }

  async function requestOsPermission() {
    const current = getOsPermissionState();
    if (current === 'unsupported' || current === 'insecure') {
      renderPermissionState();
      showToast({ title: 'Notificações do PC indisponíveis', message: 'Este ambiente não suporta alertas do sistema operacional. Os alertas no navegador continuam ativos.', type: 'warn' });
      return current;
    }
    if (current === 'denied') {
      renderPermissionState();
      showToast({ title: 'Permissão bloqueada', message: 'Libere notificações no ícone de cadeado da barra de endereço do navegador.', type: 'warn' });
      return 'denied';
    }

    let result = current;
    try {
      const maybePromise = Notification.requestPermission((cbResult) => {
        if (cbResult) result = cbResult;
      });
      if (maybePromise && typeof maybePromise.then === 'function') {
        result = await maybePromise;
      }
    } catch {
      result = getOsPermissionState();
    }

    if (result === 'granted') {
      await registerServiceWorker();
      savePrefs({ desktop: true });
      showToast({ title: 'Notificações no PC ativadas', message: 'Você receberá alertas em tempo real mesmo em segundo plano.', type: 'success' });
      await dispatchOsNotification({
        id: `ntf_welcome_${Date.now()}`,
        type: 'test',
        severity: 'success',
        title: 'Lia Sync — Alertas do PC ativos',
        body: 'Notificações nativas configuradas com sucesso neste dispositivo.',
        view: 'overview',
        tag: 'lia-welcome',
        requireInteraction: false,
        createdAt: new Date().toISOString()
      });
    } else if (result === 'denied') {
      showToast({ title: 'Permissão negada', message: 'Você pode reativar depois nas permissões do site no navegador.', type: 'warn' });
    } else if (isEmbeddedIframe()) {
      showToast({ title: 'Ambiente embutido detectado', message: 'Para alertas nativos do Windows/macOS, abra o painel em uma aba própria. Alertas internos já estão ativos.', type: 'info' });
    }
    renderPermissionState();
    return result;
  }

  async function loadRecent() {
    try {
      const data = await api(`/api/dashboard/notifications/recent?since=${encodeURIComponent(String(lastSeq))}&limit=30`);
      if (Number.isFinite(Number(data?.lastSeq))) {
        lastSeq = Math.max(lastSeq, Number(data.lastSeq));
      }
      const incoming = Array.isArray(data?.items) ? data.items : [];
      for (const item of incoming) {
        ingestEvent(item, { live: false });
      }
      // Na primeira carga sem histórico lido anterior, evita marcar backlog antigo como não-lido ruidoso
      if (readSeq === 0 && lastSeq > 0) {
        readSeq = lastSeq;
        try { localStorage.setItem(READ_SEQ_KEY, String(readSeq)); } catch { /* ignore */ }
        renderListUi();
      }
    } catch {
      // ignora silenciosamente se rede oscilar; SSE reconecta automaticamente
    }
  }

  function parseSseBuffer(buffer, onFrame) {
    const normalized = buffer.replace(/\r\n/g, '\n');
    const parts = normalized.split('\n\n');
    const remainder = parts.pop() || '';

    for (const block of parts) {
      if (!block || block.startsWith(':')) continue;
      let eventName = 'message';
      let id = null;
      const dataLines = [];
      for (const line of block.split('\n')) {
        if (!line || line.startsWith(':')) continue;
        if (line.startsWith('event:')) eventName = line.slice(6).trim();
        else if (line.startsWith('id:')) id = line.slice(3).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
      }
      if (!dataLines.length) continue;
      try {
        onFrame({ event: eventName, id, data: JSON.parse(dataLines.join('\n')) });
      } catch {
        // ignora frame malformado
      }
    }
    return remainder;
  }

  async function connectStream() {
    if (!running) return;
    if (abortController) {
      try { abortController.abort(); } catch { /* ignore */ }
    }
    const controller = new AbortController();
    abortController = controller;

    try {
      await syncSession({ forceRefresh: false });
      const headers = { Accept: 'text/event-stream' };
      if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
      if (lastSeq > 0) headers['Last-Event-ID'] = String(lastSeq);

      const response = await fetch(`${API_BASE}/api/dashboard/notifications/stream`, {
        method: 'GET',
        headers,
        cache: 'no-store',
        signal: controller.signal
      });

      if (response.status === 401) {
        const refreshed = await syncSession({ forceRefresh: true });
        if (!refreshed) {
          scheduleReconnect(5000);
          return;
        }
        scheduleReconnect(1000);
        return;
      }

      if (response.status === 403 || !response.ok || !response.body) {
        scheduleReconnect();
        return;
      }

      retryDelayMs = 1500;
      const reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      while (running) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        buffer = parseSseBuffer(buffer, ({ event, data }) => {
          if (event === 'ready' && Number.isFinite(Number(data?.lastSeq))) {
            lastSeq = Math.max(lastSeq, Number(data.lastSeq));
          } else if (event === 'notification' && data) {
            ingestEvent(data, { live: true });
          }
        });
      }
    } catch (err) {
      if (err?.name === 'AbortError' || !running) return;
    }

    if (running) scheduleReconnect();
  }

  function scheduleReconnect(explicitDelay = null) {
    if (!running) return;
    clearTimeout(reconnectTimer);
    const base = explicitDelay ?? retryDelayMs;
    const jitter = Math.floor(Math.random() * 600);
    reconnectTimer = setTimeout(() => {
      void connectStream();
    }, base + jitter);
    if (explicitDelay === null) {
      retryDelayMs = Math.min(30000, Math.round(retryDelayMs * 1.8));
    }
  }

  function markAllRead() {
    const maxItemSeq = items.reduce((acc, item) => Math.max(acc, Number(item.seq || 0)), lastSeq);
    readSeq = Math.max(readSeq, maxItemSeq);
    try { localStorage.setItem(READ_SEQ_KEY, String(readSeq)); } catch { /* ignore */ }
    broadcast({ type: 'mark_read', readSeq });
    renderListUi();
  }

  function clearAll() {
    markAllRead();
    items = [];
    broadcast({ type: 'clear' });
    renderListUi();
  }

  function openPopover() {
    popoverOpen = true;
    $('#notif-popover')?.classList.remove('hidden');
    $('#notif-center-btn')?.setAttribute('aria-expanded', 'true');
    renderPermissionState();
    renderListUi();
  }

  function closePopover() {
    popoverOpen = false;
    $('#notif-popover')?.classList.add('hidden');
    $('#notif-center-btn')?.setAttribute('aria-expanded', 'false');
  }

  async function sendTestNotification() {
    const btn = $('#notif-test-btn');
    if (btn) btn.disabled = true;
    try {
      const res = await api('/api/dashboard/notifications/test', {
        method: 'POST',
        body: JSON.stringify({
          title: 'Teste de notificação — Lia Sync',
          body: 'Motor em tempo real funcionando corretamente no navegador e no PC.',
          severity: 'success'
        })
      });
      // Fallback imediato caso o SSE ainda esteja reconectando (dedupado por event.id)
      if (res?.event) {
        setTimeout(() => ingestEvent(res.event, { live: true }), 250);
      }
    } catch (err) {
      showToast({ title: 'Falha no teste', message: err?.message || 'Não foi possível enviar a notificação de teste.', type: 'error' });
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function bindUiOnce() {
    if (uiBound) return;
    uiBound = true;

    $('#notif-center-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (popoverOpen) closePopover();
      else openPopover();
    });

    $('#notif-prefs-toggle-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      prefsOpen = !prefsOpen;
      $('#notif-prefs-panel')?.classList.toggle('hidden', !prefsOpen);
      $('#notif-prefs-toggle-btn')?.classList.toggle('active', prefsOpen);
      $('#notif-prefs-toggle-btn')?.setAttribute('aria-expanded', String(prefsOpen));
      renderPermissionState();
    });

    $('#notif-enable-os-btn')?.addEventListener('click', () => {
      void requestOsPermission();
    });

    $('#notif-mark-all-btn')?.addEventListener('click', () => markAllRead());
    $('#notif-clear-btn')?.addEventListener('click', () => clearAll());
    $('#notif-test-btn')?.addEventListener('click', () => { void sendTestNotification(); });

    $('#notif-list')?.addEventListener('click', (e) => {
      const itemBtn = e.target?.closest?.('.notif-item[data-notif-id]');
      if (!itemBtn) return;
      const id = itemBtn.getAttribute('data-notif-id');
      const target = items.find((item) => item.id === id);
      if (target) {
        if (Number(target.seq || 0) > readSeq) {
          readSeq = Number(target.seq || 0);
          try { localStorage.setItem(READ_SEQ_KEY, String(readSeq)); } catch { /* ignore */ }
          broadcast({ type: 'mark_read', readSeq });
          renderListUi();
        }
        navigateFromNotification(target);
      }
    });

    const prefBindings = [
      ['#notif-pref-desktop', 'desktop'],
      ['#notif-pref-handoff', 'handoff'],
      ['#notif-pref-message', 'message'],
      ['#notif-pref-system', 'system'],
      ['#notif-pref-sound', 'sound'],
      ['#notif-pref-hidden-only', 'hiddenOnly']
    ];
    for (const [selector, key] of prefBindings) {
      $(selector)?.addEventListener('change', (e) => {
        const checked = Boolean(e.target.checked);
        savePrefs({ [key]: checked });
        if (key === 'desktop' && checked && getOsPermissionState() === 'default') {
          void requestOsPermission();
        }
      });
    }

    document.addEventListener('click', (e) => {
      if (!popoverOpen) return;
      if (!e.target?.closest?.('#notif-anchor')) closePopover();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && popoverOpen) closePopover();
    });

    document.addEventListener('visibilitychange', () => {
      updateDocumentTitle();
      if (!document.hidden && running) {
        renderPermissionState();
      }
    });

    window.addEventListener('online', () => {
      if (running) {
        retryDelayMs = 1500;
        void loadRecent().then(() => connectStream());
      }
    });

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', (ev) => {
        if (ev?.data?.type === 'lia:notification-click' && ev.data.data) {
          navigateFromNotification(ev.data.data);
        }
      });
    }
  }

  const apiObj = {
    start() {
      bindUiOnce();
      initBroadcastChannel();
      syncPrefsUi();
      renderPermissionState();
      renderListUi();
      if (running) return;
      running = true;
      void registerServiceWorker().then(() => renderPermissionState());
      void loadRecent().finally(() => {
        if (running) void connectStream();
      });
    },
    stop() {
      running = false;
      clearTimeout(reconnectTimer);
      clearTimeout(refreshDebounceTimer);
      if (abortController) {
        try { abortController.abort(); } catch { /* ignore */ }
        abortController = null;
      }
      closePopover();
      items = [];
      seenIds.clear();
      document.title = BASE_TITLE;
    },
    requestPermission: requestOsPermission
  };
  return (getNotificationEngine._instance = apiObj);
}

// ============================================================================
// MÓDULO FINANCEIRO COMERCIAL & ROI COM IA
// ============================================================================
const financeState = {
  tab: 'overview',
  month: new Date().toISOString().slice(0, 7),
  search: '',
  status: 'all',
  paymentMethod: 'all',
  entries: [],
  summary: null,
  settings: null,
  categories: {
    receivable: [
      { id: 'venda', label: 'Venda / Projeto' },
      { id: 'mensalidade', label: 'Mensalidade / Assinatura' },
      { id: 'servico', label: 'Serviço / Consultoria' },
      { id: 'setup', label: 'Implantação / Setup' },
      { id: 'outros_recebiveis', label: 'Outros Recebimentos' }
    ],
    expense: [
      { id: 'marketing', label: 'Tráfego & Marketing' },
      { id: 'infraestrutura', label: 'Infraestrutura & Servidores' },
      { id: 'ferramentas', label: 'Softwares & Ferramentas' },
      { id: 'equipe', label: 'Equipe & Comissões' },
      { id: 'impostos', label: 'Taxas & Impostos' },
      { id: 'operacional', label: 'Despesa Operacional' }
    ]
  },
  paymentMethods: [],
  gateways: { pixConfigured: false, infinitePayConfigured: false, toolEnabled: false },
  persistenceMode: 'local',
  loading: false,
  deleteConfirmId: ''
};

function fmtFinBrl(cents) {
  const val = Number(cents || 0) / 100;
  return `R$ ${val.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtFinDateBr(isoDate) {
  const raw = String(isoDate || '').slice(0, 10);
  const parts = raw.split('-');
  return parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : raw || '—';
}

function fmtFinMonthLabel(monthKey) {
  const m = String(monthKey || '').match(/^(\d{4})-(\d{2})$/);
  if (!m) return monthKey || 'Mês atual';
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1));
  return dt.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

function shiftFinMonth(monthKey, delta) {
  const m = String(monthKey || '').match(/^(\d{4})-(\d{2})$/);
  const base = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1 + delta, 1)) : new Date();
  return base.toISOString().slice(0, 7);
}

function finStatusLabel(status) {
  if (status === 'paid') return 'Pago';
  if (status === 'overdue') return 'Em atraso';
  if (status === 'cancelled') return 'Cancelado';
  return 'Pendente';
}

function finMethodLabel(method) {
  const found = (financeState.paymentMethods || []).find((m) => m.id === method);
  if (found) return found.label;
  const map = {
    pix_copy_paste: 'Pix Copia e Cola',
    pix_key: 'Chave Pix',
    checkout: 'InfinitePay',
    bank_transfer: 'TED / Banco',
    credit_card: 'Cartão',
    boleto: 'Boleto',
    cash: 'Dinheiro',
    manual: 'Manual'
  };
  return map[method] || method || 'Manual';
}

function finCategoryLabel(entryType, catId) {
  const list = entryType === 'expense' ? financeState.categories.expense : financeState.categories.receivable;
  return (list || []).find((c) => c.id === catId)?.label || catId || 'Geral';
}

function safeFinanceHttpUrl(url) {
  const raw = String(url || '').trim();
  return /^https?:\/\//i.test(raw) ? raw : '';
}

function isFinanceAdmin() {
  return (ROLE_LEVEL[state.role] ?? 0) >= ROLE_LEVEL.admin;
}

async function loadFinanceView() {
  const root = $('#finance-view');
  if (!root || financeState.loading) return;
  financeState.loading = true;
  const refreshBtn = $('#finance-refresh-btn');
  refreshBtn?.classList.add('is-spinning');
  try {
    const params = new URLSearchParams();
    if (financeState.month) params.set('month', financeState.month);
    if (financeState.status && financeState.status !== 'all') params.set('status', financeState.status);
    if (financeState.paymentMethod && financeState.paymentMethod !== 'all') params.set('paymentMethod', financeState.paymentMethod);
    if (financeState.search.trim()) params.set('q', financeState.search.trim());
    const data = await api(`/api/dashboard/finance?${params.toString()}`);
    financeState.entries = Array.isArray(data?.entries) ? data.entries : [];
    financeState.summary = data?.summary || null;
    financeState.modelRoi = Array.isArray(data?.modelRoi) ? data.modelRoi : [];
    financeState.settings = data?.settings || null;
    if (data?.categories) financeState.categories = data.categories;
    if (Array.isArray(data?.paymentMethods)) financeState.paymentMethods = data.paymentMethods;
    if (data?.gateways) financeState.gateways = data.gateways;
    financeState.persistenceMode = data?.persistenceMode || 'local';
    renderFinanceView();
  } catch (err) {
    showToast({ title: 'Financeiro', message: err?.message || 'Não foi possível carregar os dados financeiros.', type: 'error' });
  } finally {
    financeState.loading = false;
    setTimeout(() => refreshBtn?.classList.remove('is-spinning'), 220);
  }
}

function renderFinancePersistenceBadge() {
  const el = $('#finance-persistence-badge');
  if (!el) return;
  const mode = financeState.persistenceMode;
  el.classList.remove('is-supabase', 'is-projection', 'is-local');
  if (mode === 'supabase_tables') {
    el.classList.add('is-supabase');
    el.innerHTML = '<span class="finance-db-dot"></span><span>Supabase ativo</span>';
  } else if (mode === 'runtime_projection') {
    el.classList.add('is-projection');
    el.innerHTML = '<span class="finance-db-dot"></span><span>Supabase (projeção)</span>';
  } else {
    el.classList.add('is-local');
    el.innerHTML = '<span class="finance-db-dot"></span><span>Armazenamento local</span>';
  }
}

function renderFinanceKpis() {
  const grid = $('#finance-kpi-grid');
  const s = financeState.summary;
  if (!grid || !s) return;

  const badge = $('#finance-overdue-count');
  if (badge) {
    const overdueCount = Number(s.totalOverdueAllCount || 0);
    badge.textContent = String(overdueCount);
    badge.classList.toggle('hidden', overdueCount <= 0);
  }

  const netClass = s.netBalanceCents > 0 ? 'is-positive' : (s.netBalanceCents < 0 ? 'is-danger' : '');
  const overdueClass = s.overdueCents > 0 ? 'is-danger' : '';
  const roiLabel = s.aiRoiMultiple !== null && s.aiRoiMultiple !== undefined
    ? `ROI IA: ${Number(s.aiRoiMultiple).toLocaleString('pt-BR')}x`
    : (s.marginPct ? `Margem: ${s.marginPct}%` : 'Sem custo de IA no mês');

  grid.innerHTML = `
    <div class="finance-kpi-item">
      <span class="finance-kpi-label">Recebido no Mês</span>
      <strong class="finance-kpi-val is-positive">${esc(fmtFinBrl(s.receivedCents))}</strong>
      <span class="finance-kpi-sub">${esc(String(s.receivedCount || 0))} pagamento(s) confirmado(s)</span>
    </div>
    <div class="finance-kpi-item">
      <span class="finance-kpi-label">A Receber</span>
      <strong class="finance-kpi-val">${esc(fmtFinBrl(s.pendingCents))}</strong>
      <span class="finance-kpi-sub">${esc(String(s.pendingCount || 0))} cobrança(s) em aberto</span>
    </div>
    <div class="finance-kpi-item">
      <span class="finance-kpi-label">Em Atraso</span>
      <strong class="finance-kpi-val ${overdueClass}">${esc(fmtFinBrl(s.overdueCents))}</strong>
      <span class="finance-kpi-sub">${esc(String(s.overdueCount || 0))} no mês · ${esc(String(s.totalOverdueAllCount || 0))} total</span>
    </div>
    <div class="finance-kpi-item">
      <span class="finance-kpi-label">Despesas + Custo IA</span>
      <strong class="finance-kpi-val">${esc(fmtFinBrl(s.totalOutflowCents))}</strong>
      <span class="finance-kpi-sub">Operacional ${esc(fmtFinBrl(s.expensesTotalCents))} · IA ${esc(fmtFinBrl(s.aiCostBrlCents))}</span>
    </div>
    <div class="finance-kpi-item">
      <span class="finance-kpi-label">Lucro Líquido</span>
      <strong class="finance-kpi-val ${netClass}">${esc(fmtFinBrl(s.netBalanceCents))}</strong>
      <span class="finance-kpi-sub">${esc(roiLabel)}</span>
    </div>
  `;
}

function renderFinanceSidebar() {
  const s = financeState.summary;
  const upEl = $('#finance-upcoming-list');
  const roiEl = $('#finance-ai-roi-panel');
  const rateSub = $('#finance-ai-rate-sub');
  if (!s) return;

  if (rateSub) {
    rateSub.textContent = `Cotação USD → BRL: R$ ${Number(s.usdToBrlRate || 5.8).toFixed(2).replace('.', ',')}`;
  }

  if (upEl) {
    const items = Array.isArray(s.upcoming) ? s.upcoming : [];
    if (!items.length) {
      upEl.innerHTML = '<div class="finance-empty-state">Nenhuma cobrança vencendo nos próximos 14 dias.</div>';
    } else {
      upEl.innerHTML = items.map((item) => {
        const isOver = item.effectiveStatus === 'overdue';
        const diffLabel = item.daysDiff < 0
          ? `${Math.abs(item.daysDiff)}d em atraso`
          : (item.daysDiff === 0 ? 'Vence hoje' : `Vence em ${item.daysDiff}d`);
        return `
          <div class="finance-up-item ${isOver ? 'is-overdue' : ''}">
            <div class="finance-up-info">
              <div class="finance-up-title">${esc(item.title)}</div>
              <div class="finance-up-meta ${isOver ? 'is-overdue' : ''}">${esc(diffLabel)} · ${esc(fmtFinBrl(item.amountCents))}</div>
            </div>
            <div class="finance-row-actions">
              <button type="button" class="finance-row-btn is-pay" data-fin-action="pay" data-fin-id="${esc(item.id)}" title="Dar baixa como pago">Baixar</button>
              ${item.phone ? `<button type="button" class="finance-row-btn is-wa" data-fin-action="remind" data-fin-id="${esc(item.id)}" title="Enviar lembrete via WhatsApp">WA</button>` : ''}
            </div>
          </div>
        `;
      }).join('');
    }
  }

  if (roiEl) {
    const multText = s.aiRoiMultiple !== null && s.aiRoiMultiple !== undefined
      ? `${Number(s.aiRoiMultiple).toLocaleString('pt-BR')}x`
      : '—';
    const modelsCount = Array.isArray(s.aiModelsBreakdown) ? s.aiModelsBreakdown.length : 0;

    roiEl.innerHTML = `
      <div class="finance-roi-headline">
        <div>
          <span style="font-size:11.5px;color:var(--text-muted);display:block;">Retorno sobre Custo de IA</span>
          <strong class="finance-roi-mult">${esc(multText)}</strong>
        </div>
        <div style="text-align:right;">
          <span style="font-size:11px;color:var(--text-muted);display:block;">Custo IA (mês)</span>
          <strong style="font-family:var(--font-mono);font-size:13px;">$${Number(s.aiCostUsd || 0).toFixed(4)} (${esc(fmtFinBrl(s.aiCostBrlCents))})</strong>
        </div>
      </div>
      <div class="finance-roi-row">
        <span>Receita confirmada</span>
        <strong>${esc(fmtFinBrl(s.receivedCents))}</strong>
      </div>
      <div class="finance-roi-row">
        <span>Saldo projetado (c/ a receber)</span>
        <strong>${esc(fmtFinBrl(s.projectedBalanceCents))}</strong>
      </div>
      <div class="finance-roi-row">
        <span>Modelos ativos no mês</span>
        <strong>${modelsCount > 0 ? `${modelsCount} modelo(s) · ver Visão Geral` : 'Nenhuma chamada tarifada'}</strong>
      </div>
    `;
  }
}

function renderFinanceOverviewTab() {
  const s = financeState.summary;
  if (!s) return '<div class="finance-card"><div class="finance-empty-state">Carregando indicadores financeiros…</div></div>';
  const series = Array.isArray(s.monthlySeries) ? s.monthlySeries : [];
  const maxVal = Math.max(100, ...series.map((b) => Math.max(b.receivedCents, b.pendingCents, b.expenseCents)));

  const barsHtml = series.map((b) => {
    const recH = Math.max(3, Math.round((b.receivedCents / maxVal) * 124));
    const pendH = Math.max(3, Math.round((b.pendingCents / maxVal) * 124));
    const expH = Math.max(3, Math.round((b.expenseCents / maxVal) * 124));
    return `
      <div class="finance-bar-col" title="${esc(b.label)} · Recebido ${esc(fmtFinBrl(b.receivedCents))} · A receber ${esc(fmtFinBrl(b.pendingCents))} · Despesas ${esc(fmtFinBrl(b.expenseCents))}">
        <div class="finance-bar-group">
          <div class="finance-bar is-rec" style="height:${recH}px;"></div>
          <div class="finance-bar is-pend" style="height:${pendH}px;"></div>
          <div class="finance-bar is-exp" style="height:${expH}px;"></div>
        </div>
        <span class="finance-bar-label">${esc(b.label)}</span>
        <span class="finance-bar-val">${esc(fmtFinBrl(b.receivedCents))}</span>
      </div>
    `;
  }).join('');

  const buildCatRows = (map, entryType) => {
    const pairs = Object.entries(map || {}).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
    if (!pairs.length) return '<div class="finance-empty-state">Sem movimentações registradas neste mês.</div>';
    const total = pairs.reduce((acc, [, v]) => acc + v, 0) || 1;
    return pairs.map(([catId, cents]) => {
      const pct = Math.max(4, Math.round((cents / total) * 100));
      return `
        <div class="finance-cat-row">
          <div class="finance-cat-meta">
            <span>${esc(finCategoryLabel(entryType, catId))}</span>
            <strong>${esc(fmtFinBrl(cents))} (${pct}%)</strong>
          </div>
          <div class="finance-cat-track">
            <div class="finance-cat-fill ${entryType === 'expense' ? 'is-expense' : ''}" style="width:${pct}%"></div>
          </div>
        </div>
      `;
    }).join('');
  };

  const recentEntries = (financeState.entries || []).slice(0, 8);
  return `
    <div class="finance-card">
      <div class="finance-card-head">
        <div>
          <strong>Fluxo de Caixa (Últimos 6 Meses)</strong>
          <span>Comparativo mensal entre receita confirmada, valores em aberto e despesas</span>
        </div>
        <div class="finance-chart-legend">
          <span><i class="finance-legend-dot" style="background:#10b981;"></i>Recebido</span>
          <span><i class="finance-legend-dot" style="background:rgba(59,130,246,0.65);"></i>A receber</span>
          <span><i class="finance-legend-dot" style="background:rgba(239,68,68,0.8);"></i>Despesas</span>
        </div>
      </div>
      <div class="finance-bars-grid">${barsHtml}</div>
    </div>

    <div class="finance-split-grid">
      <div class="finance-card">
        <div class="finance-card-head">
          <div>
            <strong>Receitas por Categoria</strong>
            <span>Distribuição dos recebimentos confirmados no mês</span>
          </div>
        </div>
        <div class="finance-cat-list">${buildCatRows(s.categoryTotals?.receivable, 'receivable')}</div>
      </div>

      <div class="finance-card">
        <div class="finance-card-head">
          <div>
            <strong>Despesas por Categoria</strong>
            <span>Custos operacionais lançados no período</span>
          </div>
        </div>
        <div class="finance-cat-list">${buildCatRows(s.categoryTotals?.expense, 'expense')}</div>
      </div>
    </div>

    <div class="finance-card">
      <div class="finance-card-head">
        <div>
          <strong>ROI por Modelo de IA</strong>
          <span>Cruza vendas reais pagas com o último modelo de IA que atendeu o lead e o custo acumulado no período</span>
        </div>
      </div>
      ${renderFinanceModelRoiMarkup(financeState.modelRoi || [])}
    </div>

    <div class="finance-card">
      <div class="finance-card-head">
        <div>
          <strong>Últimos Lançamentos do Período</strong>
          <span>Visão rápida com ações diretas de baixa, verificação e envio</span>
        </div>
      </div>
      ${renderFinanceTableMarkup(recentEntries, 'all')}
    </div>
  `;
}

function renderFinanceModelRoiMarkup(rows = []) {
  if (!Array.isArray(rows) || !rows.length) {
    return '<div class="finance-empty-state">Sem cruzamento de ROI por modelo neste período. Assim que leads reais atendidos pela Lia tiverem cobranças pagas, o comparativo aparecerá aqui.</div>';
  }
  const body = rows.map((row) => {
    const roiText = row.roiPercent !== null && row.roiPercent !== undefined
      ? `${Number(row.roiPercent).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`
      : '—';
    const roiCls = row.roiPercent !== null && row.roiPercent > 0 ? 'is-positive' : (row.roiPercent !== null && row.roiPercent < 0 ? 'is-danger' : '');
    return `
      <tr>
        <td>
          <div class="finance-model-roi-name">
            <strong>${esc(row.model || '—')}</strong>
            <span>${esc(getProviderDisplayLabel(row.provider || ''))} · ${esc(String(row.calls || 0))} chamada(s)</span>
          </div>
        </td>
        <td class="num">${esc(String(row.paidDealsCount || 0))}</td>
        <td class="num">${esc(fmtFinBrl(row.revenueCents || 0))}</td>
        <td class="num">${esc(fmtFinBrl(row.aiCostBrlCents || 0))}</td>
        <td class="num ${roiCls}"><strong>${esc(roiText)}</strong></td>
      </tr>
    `;
  }).join('');
  return `
    <div class="metrics-table-wrapper">
      <table class="metrics-table finance-model-roi-table">
        <thead>
          <tr>
            <th>Modelo / Provedor</th>
            <th class="num">Vendas Assistidas</th>
            <th class="num">Receita Confirmada</th>
            <th class="num">Custo IA (BRL)</th>
            <th class="num">ROI</th>
          </tr>
        </thead>
        <tbody>${body}</tbody>
      </table>
    </div>
  `;
}

function renderFinanceTableMarkup(entries, mode = 'receivable') {
  if (!entries.length) {
    const msg = mode === 'expense'
      ? 'Nenhuma despesa encontrada para os filtros selecionados.'
      : 'Nenhuma cobrança encontrada para este período ou filtro.';
    return `<div class="finance-empty-state">${esc(msg)}</div>`;
  }
  const admin = isFinanceAdmin();
  const rows = entries.map((e) => {
    const st = e.effectiveStatus || e.status || 'pending';
    const isExp = e.entryType === 'expense';
    const safeLink = safeFinanceHttpUrl(e.checkoutUrl || e.paymentUrl);
    const canVerify = !isExp && st !== 'paid' && Boolean(e.orderNsu) && e.paymentMethod === 'checkout';
    const canCopyPix = !isExp && Boolean(e.pixPayload || safeLink);
    const canRemind = !isExp && st !== 'paid' && st !== 'cancelled' && Boolean(e.phone);
    const canPay = st !== 'paid' && st !== 'cancelled' && (!isExp || admin);
    const canEdit = !isExp || admin;

    return `
      <tr>
        <td>
          <div class="finance-entry-title">${esc(e.title)}</div>
          <div class="finance-entry-sub">
            ${esc(finCategoryLabel(e.entryType, e.category))}
            ${e.clientName ? ` · ${esc(e.clientName)}` : (e.phone ? ` · +${esc(e.phone)}` : '')}
            ${e.orderNsu ? ` · NSU ${esc(e.orderNsu)}` : ''}
          </div>
        </td>
        <td>
          <span class="finance-status-text is-${esc(st)}">
            <span class="finance-status-dot"></span>
            <span>${esc(finStatusLabel(st))}</span>
          </span>
        </td>
        <td style="white-space:nowrap;font-variant-numeric:tabular-nums;">${esc(fmtFinDateBr(e.dueDate))}</td>
        <td style="white-space:nowrap;">${esc(finMethodLabel(e.paymentMethod))}</td>
        <td class="finance-money-cell ${isExp ? 'is-expense' : (st === 'paid' ? 'is-paid' : '')}">
          ${isExp ? '− ' : ''}${esc(fmtFinBrl(e.amountCents))}
        </td>
        <td>
          <div class="finance-row-actions">
            ${canPay ? `<button type="button" class="finance-row-btn is-pay" data-fin-action="pay" data-fin-id="${esc(e.id)}">Baixar</button>` : ''}
            ${canVerify ? `<button type="button" class="finance-row-btn" data-fin-action="verify" data-fin-id="${esc(e.id)}">Verificar</button>` : ''}
            ${canCopyPix ? `<button type="button" class="finance-row-btn" data-fin-action="copy" data-fin-id="${esc(e.id)}">${e.pixPayload ? 'Copiar Pix' : 'Copiar Link'}</button>` : ''}
            ${canRemind ? `<button type="button" class="finance-row-btn is-wa" data-fin-action="remind" data-fin-id="${esc(e.id)}">Cobrar WA</button>` : ''}
            ${canEdit ? `<button type="button" class="finance-row-btn" data-fin-action="edit" data-fin-id="${esc(e.id)}">Editar</button>` : ''}
          </div>
        </td>
      </tr>
    `;
  }).join('');

  return `
    <div class="finance-table-wrap">
      <table class="finance-table">
        <thead>
          <tr>
            <th>Descrição / Cliente</th>
            <th>Status</th>
            <th>Vencimento</th>
            <th>Método</th>
            <th>Valor</th>
            <th>Ações</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

function renderFinanceSettingsTab() {
  const cfg = financeState.settings || {};
  const gw = financeState.gateways || {};
  return `
    <div class="finance-settings-grid">
      <div class="finance-card finance-settings-card">
        <div class="finance-card-head">
          <div>
            <strong>Integração CRM &amp; Conversão</strong>
            <span>Automação de cobranças ao fechar vendas e cotação do dólar para ROI de IA</span>
          </div>
        </div>
        <label class="toggle-field">
          <input type="checkbox" id="fin-cfg-auto-won" ${cfg.autoChargeOnWon !== false ? 'checked' : ''} />
          <span>Gerar cobrança automaticamente quando lead for marcado como Ganho no CRM</span>
        </label>
        <div class="crm-modal-grid">
          <label class="modal-field">
            <span>Prazo padrão de vencimento (dias)</span>
            <input type="number" id="fin-cfg-due-days" min="0" max="90" value="${esc(String(cfg.defaultDueDays ?? 3))}" class="kanban-stage-select" />
          </label>
          <label class="modal-field">
            <span>Cotação USD → BRL (Custo IA)</span>
            <input type="text" id="fin-cfg-usd-rate" value="${esc(String(cfg.usdToBrlRate ?? 5.8).replace('.', ','))}" class="kanban-stage-select" />
          </label>
        </div>
        <label class="modal-field">
          <span>Método padrão ao gerar cobrança automática</span>
          <select id="fin-cfg-default-method" class="kanban-stage-select">
            <option value="manual" ${cfg.defaultPaymentMethod === 'manual' ? 'selected' : ''}>Manual / Registro interno</option>
            <option value="pix_copy_paste" ${cfg.defaultPaymentMethod === 'pix_copy_paste' ? 'selected' : ''}>Pix Copia e Cola</option>
            <option value="checkout" ${cfg.defaultPaymentMethod === 'checkout' ? 'selected' : ''}>Checkout InfinitePay</option>
          </select>
        </label>
        <div style="font-size:12px;color:var(--text-muted);line-height:1.5;">
          Status dos gateways configurados em <strong>Ferramentas → gerenciar_cobranca_pagamento</strong>:
          Pix ${gw.pixConfigured ? 'configurado' : 'não configurado'} · InfinitePay ${gw.infinitePayConfigured ? 'configurado' : 'não configurado'}.
        </div>
      </div>

      <div class="finance-card finance-settings-card">
        <div class="finance-card-head">
          <div>
            <strong>Lembretes Automáticos via WhatsApp</strong>
            <span>Respeita expediente comercial, lista de supressão e filtro de segurança da Lia</span>
          </div>
        </div>
        <label class="toggle-field">
          <input type="checkbox" id="fin-cfg-wa-enabled" ${cfg.whatsappReminderEnabled ? 'checked' : ''} />
          <span>Ativar envio automático de lembretes de vencimento pelo WhatsApp</span>
        </label>
        <div class="crm-modal-grid">
          <label class="modal-field">
            <span>Avisar antes do vencimento (dias)</span>
            <input type="number" id="fin-cfg-days-before" min="0" max="30" value="${esc(String(cfg.reminderDaysBefore ?? 2))}" class="kanban-stage-select" />
          </label>
          <label class="modal-field">
            <span>Avisar após atraso (dias)</span>
            <input type="number" id="fin-cfg-days-overdue" min="0" max="60" value="${esc(String(cfg.reminderDaysOverdue ?? 3))}" class="kanban-stage-select" />
          </label>
        </div>
        <label class="toggle-field">
          <input type="checkbox" id="fin-cfg-on-due" ${cfg.reminderOnDueDate !== false ? 'checked' : ''} />
          <span>Enviar aviso também no dia do vencimento</span>
        </label>
        <label class="modal-field">
          <span>Modelo personalizado (opcional: {nome}, {titulo}, {valor}, {vencimento}, {link})</span>
          <textarea id="fin-cfg-template" class="kanban-stage-select" style="min-height:74px;" placeholder="Deixe vazio para usar o modelo padrão seguro da Lia...">${esc(cfg.reminderTemplate || '')}</textarea>
        </label>
      </div>
    </div>

    <div class="finance-card">
      <div class="finance-settings-actions">
        <button type="button" class="btn-handoff" id="fin-cfg-run-reminders">Executar verificação de lembretes agora</button>
        <button type="button" class="btn-handoff primary" id="fin-cfg-save-btn">Salvar Configurações Financeiras</button>
      </div>
    </div>
  `;
}

function renderFinanceView() {
  renderFinancePersistenceBadge();
  renderFinanceKpis();
  renderFinanceSidebar();

  const periodEl = $('#finance-period-label');
  if (periodEl) periodEl.textContent = fmtFinMonthLabel(financeState.month);

  document.querySelectorAll('#finance-tab-switcher [data-finance-tab]').forEach((btn) => {
    const active = btn.getAttribute('data-finance-tab') === financeState.tab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });

  const filtersBar = $('#finance-filters-bar');
  if (filtersBar) filtersBar.classList.toggle('hidden', financeState.tab === 'settings');

  const workspace = $('#finance-workspace');
  const sidebar = $('#finance-sidebar');
  if (workspace && sidebar) {
    const hideSide = financeState.tab === 'settings';
    sidebar.classList.toggle('hidden', hideSide);
    workspace.classList.toggle('is-full-width', hideSide);
  }

  const canvas = $('#finance-canvas');
  if (!canvas) return;

  if (financeState.tab === 'overview') {
    canvas.innerHTML = renderFinanceOverviewTab();
  } else if (financeState.tab === 'receivables') {
    const list = (financeState.entries || []).filter((e) => e.entryType === 'receivable');
    canvas.innerHTML = `
      <div class="finance-card">
        <div class="finance-card-head">
          <div>
            <strong>Contas a Receber &amp; Cobranças (${list.length})</strong>
            <span>Pedidos Pix, InfinitePay, vendas ganhas no CRM e lançamentos manuais</span>
          </div>
        </div>
        ${renderFinanceTableMarkup(list, 'receivable')}
      </div>
    `;
  } else if (financeState.tab === 'expenses') {
    const list = (financeState.entries || []).filter((e) => e.entryType === 'expense');
    canvas.innerHTML = `
      <div class="finance-card">
        <div class="finance-card-head">
          <div>
            <strong>Despesas Operacionais (${list.length})</strong>
            <span>Tráfego, infraestrutura, ferramentas, equipe e taxas da operação</span>
          </div>
        </div>
        ${renderFinanceTableMarkup(list, 'expense')}
      </div>
    `;
  } else if (financeState.tab === 'settings') {
    canvas.innerHTML = renderFinanceSettingsTab();
    $('#fin-cfg-save-btn')?.addEventListener('click', saveFinanceSettings);
    $('#fin-cfg-run-reminders')?.addEventListener('click', runFinanceRemindersNow);
  }
}

function populateFinanceCategorySelect(entryType, selectedCat = '') {
  const sel = $('#finance-form-category');
  if (!sel) return;
  const list = entryType === 'expense' ? financeState.categories.expense : financeState.categories.receivable;
  sel.innerHTML = (list || []).map((c) => `<option value="${esc(c.id)}">${esc(c.label)}</option>`).join('');
  if (selectedCat && (list || []).some((c) => c.id === selectedCat)) {
    sel.value = selectedCat;
  }
}

function populateFinanceLeadPicker() {
  const sel = $('#finance-form-lead-picker');
  if (!sel) return;
  const sessions = Array.isArray(state.sessions) ? state.sessions : [];
  const realLeads = sessions
    .filter((s) => s?.phone && !String(s.phone).startsWith('sim:') && s.origin !== 'simulation')
    .slice(0, 150);
  sel.innerHTML = '<option value="">Selecionar contato do CRM...</option>' + realLeads.map((s) => {
    const label = `${s.clientName || s.name || s.phone} (${s.phone})${Number(s.dealValue || 0) > 0 ? ` · R$ ${Number(s.dealValue).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}` : ''}`;
    return `<option value="${esc(s.phone)}">${esc(label)}</option>`;
  }).join('');
}

function setFinanceModalType(entryType, selectedCategory = '') {
  const safeType = entryType === 'expense' && isFinanceAdmin() ? 'expense' : 'receivable';
  const hidden = $('#finance-form-entry-type');
  if (hidden) hidden.value = safeType;
  document.querySelectorAll('#finance-form-type-toggle [data-fin-type]').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-fin-type') === safeType);
  });
  const recFields = $('#finance-receivable-fields');
  if (recFields) recFields.classList.toggle('hidden', safeType === 'expense');
  populateFinanceCategorySelect(safeType, selectedCategory);
}

function openFinanceModal(entry = null, defaultType = 'receivable') {
  const modal = $('#finance-modal');
  if (!modal) return;
  financeState.deleteConfirmId = '';
  populateFinanceLeadPicker();

  const isEdit = Boolean(entry?.id);
  const type = isEdit ? entry.entryType : (defaultType === 'expense' && isFinanceAdmin() ? 'expense' : 'receivable');
  $('#finance-form-id').value = isEdit ? entry.id : '';
  $('#finance-modal-title').textContent = isEdit
    ? (type === 'expense' ? 'Editar Despesa' : 'Editar Cobrança')
    : (type === 'expense' ? 'Nova Despesa Operacional' : 'Nova Cobrança');

  const toggleWrap = $('#finance-form-type-toggle');
  if (toggleWrap) toggleWrap.classList.toggle('hidden', isEdit || !isFinanceAdmin());

  const gwRow = $('#finance-gateway-row');
  if (gwRow) gwRow.classList.toggle('hidden', isEdit);

  setFinanceModalType(type, entry?.category || '');

  $('#finance-form-title').value = entry?.title || '';
  $('#finance-form-amount').value = entry?.amountCents
    ? (Number(entry.amountCents) / 100).toFixed(2).replace('.', ',')
    : '';
  const defaultDue = new Date(Date.now() + Number(financeState.settings?.defaultDueDays ?? 3) * 86400000).toISOString().slice(0, 10);
  $('#finance-form-due').value = entry?.dueDate || (type === 'expense' ? new Date().toISOString().slice(0, 10) : defaultDue);
  $('#finance-form-status').value = entry?.status === 'paid' || entry?.status === 'cancelled' ? entry.status : 'pending';
  $('#finance-form-client').value = entry?.clientName || '';
  $('#finance-form-phone').value = entry?.phone || '';
  $('#finance-form-lead-picker').value = '';
  $('#finance-form-gateway').value = 'none';
  $('#finance-form-method').value = entry?.paymentMethod || 'manual';
  $('#finance-form-recurring').value = entry?.recurringMode || 'none';
  $('#finance-form-notes').value = entry?.notes || '';

  const delBtn = $('#finance-form-delete');
  if (delBtn) {
    delBtn.classList.toggle('hidden', !isEdit || !isFinanceAdmin());
    delBtn.textContent = 'Excluir';
  }

  modal.classList.remove('hidden');
  setTimeout(() => $('#finance-form-title')?.focus(), 40);
}

function closeFinanceModal() {
  $('#finance-modal')?.classList.add('hidden');
  financeState.deleteConfirmId = '';
}

async function saveFinanceModal() {
  const id = String($('#finance-form-id')?.value || '').trim();
  const entryType = String($('#finance-form-entry-type')?.value || 'receivable');
  const title = String($('#finance-form-title')?.value || '').trim();
  const amount = String($('#finance-form-amount')?.value || '').trim();
  const dueDate = String($('#finance-form-due')?.value || '').trim();
  const category = String($('#finance-form-category')?.value || '').trim();
  const status = String($('#finance-form-status')?.value || 'pending').trim();
  const clientName = String($('#finance-form-client')?.value || '').trim();
  const phone = String($('#finance-form-phone')?.value || '').trim();
  const generateGateway = String($('#finance-form-gateway')?.value || 'none').trim();
  const paymentMethod = String($('#finance-form-method')?.value || 'manual').trim();
  const recurringMode = String($('#finance-form-recurring')?.value || 'none').trim();
  const notes = String($('#finance-form-notes')?.value || '').trim();

  if (!title || !amount) {
    showToast({ title: 'Campos obrigatórios', message: 'Informe título e valor do lançamento.', type: 'warning' });
    return;
  }

  const saveBtn = $('#finance-form-save');
  const orig = saveBtn?.textContent || 'Salvar Lançamento';
  if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = 'Salvando…'; }

  try {
    if (id) {
      await api(`/api/dashboard/finance/entries/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ title, amount, dueDate, category, status, clientName, phone, paymentMethod, recurringMode, notes })
      });
      showToast({ title: 'Lançamento atualizado', message: title, type: 'success' });
    } else {
      const res = await api('/api/dashboard/finance/entries', {
        method: 'POST',
        body: JSON.stringify({
          entryType,
          title,
          amount,
          dueDate,
          category,
          status,
          clientName,
          phone,
          paymentMethod,
          generateGateway: generateGateway !== 'none' ? generateGateway : '',
          recurringMode,
          notes
        })
      });
      if (res?.gatewayWarning) {
        showToast({ title: 'Cobrança salva (aviso gateway)', message: res.gatewayWarning, type: 'warning' });
      } else if (res?.gatewayResult?.paymentUrl || res?.gatewayResult?.pixCopiaECola) {
        showToast({ title: 'Cobrança e pagamento gerados', message: 'Link/Pix salvo e pronto para envio.', type: 'success' });
      } else {
        showToast({ title: 'Lançamento criado', message: title, type: 'success' });
      }
    }
    closeFinanceModal();
    await loadFinanceView();
  } catch (err) {
    showToast({ title: 'Erro ao salvar', message: err?.message || 'Não foi possível salvar o lançamento.', type: 'error' });
  } finally {
    if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = orig; }
  }
}

async function deleteFinanceModalEntry() {
  const id = String($('#finance-form-id')?.value || '').trim();
  const delBtn = $('#finance-form-delete');
  if (!id || !delBtn) return;
  if (financeState.deleteConfirmId !== id) {
    financeState.deleteConfirmId = id;
    delBtn.textContent = 'Confirmar exclusão?';
    return;
  }
  delBtn.disabled = true;
  try {
    await api(`/api/dashboard/finance/entries/${encodeURIComponent(id)}`, { method: 'DELETE' });
    showToast({ title: 'Lançamento excluído', message: 'Registro removido do financeiro.', type: 'success' });
    closeFinanceModal();
    await loadFinanceView();
  } catch (err) {
    showToast({ title: 'Erro ao excluir', message: err?.message || 'Não foi possível excluir.', type: 'error' });
  } finally {
    delBtn.disabled = false;
    delBtn.textContent = 'Excluir';
    financeState.deleteConfirmId = '';
  }
}

async function saveFinanceSettings() {
  const btn = $('#fin-cfg-save-btn');
  if (btn) { btn.disabled = true; btn.textContent = 'Salvando…'; }
  try {
    await api('/api/dashboard/finance/settings', {
      method: 'PUT',
      body: JSON.stringify({
        autoChargeOnWon: Boolean($('#fin-cfg-auto-won')?.checked),
        defaultDueDays: Number($('#fin-cfg-due-days')?.value || 3),
        usdToBrlRate: Number(String($('#fin-cfg-usd-rate')?.value || '5.8').replace(',', '.')),
        defaultPaymentMethod: String($('#fin-cfg-default-method')?.value || 'manual'),
        whatsappReminderEnabled: Boolean($('#fin-cfg-wa-enabled')?.checked),
        reminderDaysBefore: Number($('#fin-cfg-days-before')?.value || 2),
        reminderOnDueDate: Boolean($('#fin-cfg-on-due')?.checked),
        reminderDaysOverdue: Number($('#fin-cfg-days-overdue')?.value || 3),
        reminderTemplate: String($('#fin-cfg-template')?.value || '').trim()
      })
    });
    showToast({ title: 'Configurações salvas', message: 'Regras financeiras atualizadas no banco.', type: 'success' });
    await loadFinanceView();
  } catch (err) {
    showToast({ title: 'Erro ao salvar', message: err?.message || 'Verifique sua permissão de administrador.', type: 'error' });
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Salvar Configurações Financeiras'; }
  }
}

async function runFinanceRemindersNow() {
  const btn = $('#fin-cfg-run-reminders');
  if (btn) { btn.disabled = true; btn.textContent = 'Verificando…'; }
  try {
    const res = await api('/api/dashboard/finance/reminders/run', { method: 'POST', body: '{}' });
    const msg = res?.skipped === 'disabled'
      ? 'Ative e salve os lembretes automáticos antes de executar.'
      : (res?.skipped === 'outside_business_hours'
        ? 'Fora do horário comercial configurado.'
        : `${Number(res?.sent || 0)} lembrete(s) enviado(s).`);
    showToast({ title: 'Verificação de lembretes', message: msg, type: 'info' });
    await loadFinanceView();
  } catch (err) {
    showToast({ title: 'Erro', message: err?.message || 'Falha ao executar lembretes.', type: 'error' });
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Executar verificação de lembretes agora'; }
  }
}

async function downloadFinanceCsv() {
  const btn = $('#finance-export-csv-btn');
  const orig = btn?.textContent || 'Exportar CSV';
  if (btn) { btn.disabled = true; btn.textContent = 'Exportando…'; }
  try {
    await syncSession();
    const headers = {};
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    const params = new URLSearchParams();
    if (financeState.month) params.set('month', financeState.month);
    if (financeState.status !== 'all') params.set('status', financeState.status);
    if (financeState.paymentMethod !== 'all') params.set('paymentMethod', financeState.paymentMethod);
    if (financeState.search.trim()) params.set('q', financeState.search.trim());
    const resp = await fetch(`${API_BASE}/api/dashboard/finance/export.csv?${params.toString()}`, { headers });
    if (!resp.ok) throw new Error(`Falha ao exportar (${resp.status})`);
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `financeiro-${financeState.month || 'lia'}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast({ title: 'CSV exportado', message: 'Planilha financeira baixada com sucesso.', type: 'success' });
  } catch (err) {
    showToast({ title: 'Erro na exportação', message: err?.message || 'Falha ao exportar CSV.', type: 'error' });
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = orig; }
  }
}

async function handleFinanceRowAction(action, id) {
  const entry = (financeState.entries || []).find((e) => e.id === id)
    || (financeState.summary?.upcoming || []).find((e) => e.id === id);
  if (!entry) return;

  if (action === 'edit') {
    openFinanceModal(entry, entry.entryType);
    return;
  }
  if (action === 'copy') {
    const text = entry.pixPayload || entry.checkoutUrl || entry.paymentUrl || '';
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      showToast({ title: 'Copiado', message: entry.pixPayload ? 'Código Pix Copia e Cola copiado.' : 'Link de pagamento copiado.', type: 'success' });
    } catch {
      showToast({ title: 'Link disponível', message: text.slice(0, 120), type: 'info' });
    }
    return;
  }
  if (action === 'pay') {
    try {
      await api(`/api/dashboard/finance/entries/${encodeURIComponent(id)}/mark-paid`, { method: 'POST', body: '{}' });
      showToast({ title: 'Baixa registrada', message: `${entry.title} marcado como pago.`, type: 'success' });
      await loadFinanceView();
    } catch (err) {
      showToast({ title: 'Erro ao dar baixa', message: err?.message || 'Tente novamente.', type: 'error' });
    }
    return;
  }
  if (action === 'verify') {
    try {
      const res = await api(`/api/dashboard/finance/entries/${encodeURIComponent(id)}/check-payment`, { method: 'POST', body: '{}' });
      showToast({
        title: res?.paid ? 'Pagamento confirmado!' : 'Ainda pendente',
        message: res?.paid ? 'Baixa conciliada automaticamente com a InfinitePay.' : 'O pagamento ainda não consta como aprovado na InfinitePay.',
        type: res?.paid ? 'success' : 'info'
      });
      if (res?.paid) await loadFinanceView();
    } catch (err) {
      showToast({ title: 'Erro na consulta', message: err?.message || 'Falha ao consultar InfinitePay.', type: 'error' });
    }
    return;
  }
  if (action === 'remind') {
    try {
      await api(`/api/dashboard/finance/entries/${encodeURIComponent(id)}/remind-wa`, { method: 'POST', body: '{}' });
      showToast({ title: 'Cobrança enviada', message: 'Lembrete entregue no WhatsApp do cliente.', type: 'success' });
      await loadFinanceView();
    } catch (err) {
      showToast({ title: 'Envio bloqueado', message: err?.message || 'Não foi possível enviar o lembrete.', type: 'error' });
    }
  }
}

// Event bindings do módulo Financeiro
$('#finance-refresh-btn')?.addEventListener('click', () => loadFinanceView().catch(() => {}));
$('#finance-export-csv-btn')?.addEventListener('click', () => downloadFinanceCsv());
$('#finance-new-receivable-btn')?.addEventListener('click', () => openFinanceModal(null, 'receivable'));
$('#finance-new-expense-btn')?.addEventListener('click', () => openFinanceModal(null, 'expense'));
$('#finance-month-prev')?.addEventListener('click', () => {
  financeState.month = shiftFinMonth(financeState.month, -1);
  loadFinanceView().catch(() => {});
});
$('#finance-month-next')?.addEventListener('click', () => {
  financeState.month = shiftFinMonth(financeState.month, 1);
  loadFinanceView().catch(() => {});
});
$('#finance-month-current')?.addEventListener('click', () => {
  financeState.month = new Date().toISOString().slice(0, 7);
  loadFinanceView().catch(() => {});
});
$('#finance-tab-switcher')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-finance-tab]');
  if (!btn) return;
  financeState.tab = btn.getAttribute('data-finance-tab') || 'overview';
  renderFinanceView();
});

let financeSearchTimer = null;
$('#finance-search')?.addEventListener('input', (e) => {
  financeState.search = e.target.value || '';
  clearTimeout(financeSearchTimer);
  financeSearchTimer = setTimeout(() => loadFinanceView().catch(() => {}), 260);
});
$('#finance-status-filter')?.addEventListener('change', (e) => {
  financeState.status = e.target.value || 'all';
  loadFinanceView().catch(() => {});
});
$('#finance-method-filter')?.addEventListener('change', (e) => {
  financeState.paymentMethod = e.target.value || 'all';
  loadFinanceView().catch(() => {});
});

$('#finance-view')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-fin-action]');
  if (!btn) return;
  const action = btn.getAttribute('data-fin-action');
  const id = btn.getAttribute('data-fin-id');
  if (action && id) void handleFinanceRowAction(action, id);
});

$('#finance-form-type-toggle')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-fin-type]');
  if (!btn) return;
  setFinanceModalType(btn.getAttribute('data-fin-type') || 'receivable');
});
$('#finance-form-lead-picker')?.addEventListener('change', (e) => {
  const phone = e.target.value;
  if (!phone) return;
  const s = (state.sessions || []).find((item) => item.phone === phone);
  if (!s) return;
  $('#finance-form-phone').value = s.phone || '';
  if (!$('#finance-form-client').value) $('#finance-form-client').value = s.clientName || s.name || '';
  if (!$('#finance-form-amount').value && Number(s.dealValue || 0) > 0) {
    $('#finance-form-amount').value = Number(s.dealValue).toFixed(2).replace('.', ',');
  }
  if (!$('#finance-form-title').value) {
    $('#finance-form-title').value = `Cobrança · ${s.clientName || s.name || s.phone}`;
  }
});
$('#finance-modal-close')?.addEventListener('click', closeFinanceModal);
$('#finance-form-cancel-btn')?.addEventListener('click', closeFinanceModal);
$('#finance-form-save')?.addEventListener('click', () => void saveFinanceModal());
$('#finance-form-delete')?.addEventListener('click', () => void deleteFinanceModalEntry());
$('#finance-modal')?.addEventListener('click', (e) => {
  if (e.target === $('#finance-modal')) closeFinanceModal();
});

// ============================================================================
// MÓDULO CATÁLOGO DE PRODUTOS E SERVIÇOS (Comercial · Fonte Única no Banco)
// ============================================================================

const catalogState = {
  loading: false,
  configured: false,
  persistence: 'unconfigured',
  items: [],
  fields: [],
  categories: [],
  stats: { total: 0, active: 0, inactive: 0, products: 0, services: 0, customFields: 0 },
  typeFilter: 'all',
  categoryFilter: 'all',
  statusFilter: 'all',
  search: '',
  editingItemId: null,
  editingItemType: 'service',
  editingFieldId: null,
  keyTouched: false,
  confirmDeleteItemId: null,
  confirmDeleteFieldId: null
};

const CATALOG_FIELD_TYPE_LABELS = {
  text: 'Texto curto',
  textarea: 'Texto longo',
  number: 'Número',
  currency: 'Moeda (R$)',
  select: 'Lista de opções',
  boolean: 'Sim / Não'
};

const CATALOG_SCOPE_LABELS = {
  all: 'Todos',
  product: 'Produtos',
  service: 'Serviços'
};

const CATALOG_BILLING_LABELS = {
  none: '',
  monthly: '/mês',
  quarterly: '/trimestre',
  yearly: '/ano',
  hourly: '/hora',
  per_session: '/sessão'
};

function isCatalogAdmin() {
  return (ROLE_LEVEL[state.role] ?? 0) >= ROLE_LEVEL.admin;
}

function slugifyCatalogKey(raw = '') {
  const ascii = String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  if (!ascii) return '';
  return /^[a-z]/.test(ascii) ? ascii : `c_${ascii}`.slice(0, 48);
}

function formatCatalogPreviewPrice(pricingMode, priceStr, billingPeriod) {
  if (pricingMode === 'on_request') return 'Sob consulta';
  const cleaned = String(priceStr || '').trim().replace(/^r\$\s*/i, '').replace(/\s+/g, '');
  if (!cleaned) return 'Informe o preço oficial';
  let norm = cleaned;
  if (cleaned.includes(',') && cleaned.includes('.')) {
    norm = cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')
      ? cleaned.replace(/\./g, '').replace(',', '.')
      : cleaned.replace(/,/g, '');
  } else if (cleaned.includes(',')) {
    norm = cleaned.replace(',', '.');
  }
  const num = Number(norm);
  if (!Number.isFinite(num) || num < 0) return 'Formato de preço inválido';
  const brl = `R$ ${num.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const suffix = CATALOG_BILLING_LABELS[billingPeriod] || '';
  return pricingMode === 'starting_at' ? `A partir de ${brl}${suffix}` : `${brl}${suffix}`;
}

function formatCatalogCustomValue(def, value) {
  if (value === undefined || value === null || value === '') return '';
  if (def.fieldType === 'boolean') return value === true || value === 'true' ? 'Sim' : 'Não';
  if (def.fieldType === 'currency') {
    const num = Number(String(value).replace(',', '.'));
    if (!Number.isFinite(num)) return String(value);
    return `R$ ${num.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  return String(value);
}

function renderCatalogPersistenceState() {
  const meta = $('#catalog-persistence-meta');
  const notice = $('#catalog-db-notice');
  const newBtn = $('#catalog-new-item-btn');
  const fieldsBtn = $('#catalog-manage-fields-btn');
  const canWrite = isCatalogAdmin() && catalogState.configured;

  if (meta) {
    meta.classList.remove('is-online', 'is-offline');
    if (catalogState.configured) {
      meta.classList.add('is-online');
      meta.innerHTML = '<span class="catalog-db-dot"></span><span>Supabase ativo</span>';
    } else {
      meta.classList.add('is-offline');
      meta.innerHTML = '<span class="catalog-db-dot"></span><span>Banco não configurado</span>';
    }
  }
  if (newBtn) newBtn.disabled = !canWrite;
  if (fieldsBtn) fieldsBtn.disabled = !canWrite;
  if (notice) {
    if (!catalogState.configured) {
      notice.classList.remove('hidden');
      notice.innerHTML = `
        <strong>Catálogo requer banco de dados Supabase configurado</strong>
        <span>Toda a fonte do catálogo vive exclusivamente no banco de dados (sem arquivo local). Configure <code>SUPABASE_URL</code> e <code>SUPABASE_SERVICE_ROLE_KEY</code> e aplique a migration <code>20261201120000_catalog_module.sql</code> para cadastrar produtos, serviços e campos personalizados.</span>
      `;
    } else {
      notice.classList.add('hidden');
      notice.innerHTML = '';
    }
  }
}

function renderCatalogKpis() {
  const s = catalogState.stats || {};
  const setTxt = (sel, val) => { const el = $(sel); if (el) el.textContent = String(val ?? 0); };
  setTxt('#catalog-kpi-total', s.total || 0);
  setTxt('#catalog-kpi-active', s.active || 0);
  setTxt('#catalog-kpi-products', s.products || 0);
  setTxt('#catalog-kpi-services', s.services || 0);
  const fieldsSub = $('#catalog-kpi-fields-sub');
  if (fieldsSub) {
    const c = Number(s.customFields || 0);
    fieldsSub.textContent = c === 1 ? '1 campo personalizado' : `${c} campos personalizados`;
  }
  const inactiveSub = $('#catalog-kpi-inactive-sub');
  if (inactiveSub) {
    const inc = Number(s.inactive || 0);
    inactiveSub.textContent = inc === 1 ? '1 inativo' : `${inc} inativos`;
  }
  const navCount = $('#catalog-active-count');
  if (navCount) {
    const activeCount = Number(s.active || 0);
    navCount.textContent = String(activeCount);
    navCount.classList.toggle('hidden', activeCount <= 0);
  }
}

function renderCatalogCategorySelect() {
  const sel = $('#catalog-category-filter');
  const dl = $('#catalog-category-suggestions');
  const categories = Array.isArray(catalogState.categories) ? catalogState.categories : [];
  if (sel) {
    const current = catalogState.categoryFilter || 'all';
    sel.innerHTML = `<option value="all">Todas as categorias</option>${categories.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}`;
    sel.value = categories.includes(current) ? current : 'all';
  }
  if (dl) {
    dl.innerHTML = categories.map(c => `<option value="${esc(c)}"></option>`).join('');
  }
}

function renderCatalogTable() {
  const host = $('#catalog-table-host');
  if (!host) return;
  if (catalogState.loading && !catalogState.items.length) {
    host.innerHTML = `
      <div class="catalog-skeleton-list" aria-busy="true">
        <div class="catalog-skeleton-row"></div>
        <div class="catalog-skeleton-row"></div>
        <div class="catalog-skeleton-row"></div>
      </div>
    `;
    return;
  }

  const admin = isCatalogAdmin() && catalogState.configured;
  const hasFilters = catalogState.typeFilter !== 'all'
    || catalogState.categoryFilter !== 'all'
    || catalogState.statusFilter !== 'all'
    || Boolean(catalogState.search.trim());

  if (!catalogState.items.length) {
    if (!catalogState.configured) {
      host.innerHTML = `
        <div class="catalog-empty-state">
          <h3>Aguardando conexão com o banco</h3>
          <p>Assim que o Supabase estiver ativo neste ambiente, você poderá criar campos personalizados e cadastrar seus produtos e serviços oficiais aqui.</p>
        </div>
      `;
      return;
    }
    if (hasFilters && (catalogState.stats?.total || 0) > 0) {
      host.innerHTML = `
        <div class="catalog-empty-state">
          <h3>Nenhum item corresponde aos filtros</h3>
          <p>Ajuste a busca, o tipo ou a categoria selecionada para visualizar os itens do catálogo.</p>
          <div class="catalog-empty-actions">
            <button type="button" class="btn-handoff" data-catalog-clear-filters="1">Limpar filtros</button>
          </div>
        </div>
      `;
      return;
    }
    host.innerHTML = `
      <div class="catalog-empty-state">
        <h3>Seu catálogo ainda está vazio</h3>
        <p>Cadastre produtos e serviços oficiais ou personalize os campos do seu segmento para que a Lia responda dúvidas e informe valores reais sem improvisar.</p>
        ${admin ? `
          <div class="catalog-empty-actions">
            <button type="button" class="btn-handoff" data-catalog-open-fields="1">Personalizar campos</button>
            <button type="button" class="btn-handoff primary" data-catalog-open-new="1">+ Cadastrar primeiro item</button>
          </div>
        ` : ''}
      </div>
    `;
    return;
  }

  const fieldsByKey = new Map((catalogState.fields || []).map(f => [f.fieldKey, f]));
  const rowsHtml = catalogState.items.map(item => {
    const typeLabel = item.itemType === 'product' ? 'Produto' : 'Serviço';
    const metaParts = [typeLabel, item.category, item.sku ? `SKU ${item.sku}` : '', item.unitLabel].filter(Boolean);
    const customPairs = Object.entries(item.customFields || {})
      .map(([k, v]) => {
        const def = fieldsByKey.get(k);
        if (!def) return '';
        const formatted = formatCatalogCustomValue(def, v);
        return formatted ? `${def.label}: ${formatted}` : '';
      })
      .filter(Boolean)
      .slice(0, 3);
    const confirmingDelete = catalogState.confirmDeleteItemId === item.id;
    const isOnRequest = item.pricingMode === 'on_request' || item.formattedPrice === 'Sob consulta';

    return `
      <tr class="${item.active ? '' : 'is-inactive'}">
        <td>
          <div class="catalog-item-title">${esc(item.name)}</div>
          <div class="catalog-item-meta">${esc(metaParts.join(' · '))}</div>
          ${item.summary ? `<div class="catalog-item-summary">${esc(item.summary)}</div>` : ''}
          ${customPairs.length ? `<div class="catalog-item-attrs">${esc(customPairs.join(' · '))}</div>` : ''}
        </td>
        <td class="is-right catalog-price-cell ${isOnRequest ? 'is-on-request' : ''}">${esc(item.formattedPrice || 'Sob consulta')}</td>
        <td>
          <button type="button" class="catalog-status-btn ${item.active ? 'is-active' : ''}" data-catalog-action="toggle" data-catalog-id="${esc(item.id)}" ${admin ? '' : 'disabled'} title="${admin ? 'Alternar visibilidade na Lia' : 'Somente leitura'}">
            <span class="catalog-status-dot"></span>
            <span>${item.active ? 'Ativo na Lia' : 'Inativo'}</span>
          </button>
        </td>
        <td class="is-right">
          ${admin ? `
            <div class="catalog-row-actions">
              <button type="button" class="catalog-action-link" data-catalog-action="edit" data-catalog-id="${esc(item.id)}">Editar</button>
              <button type="button" class="catalog-action-link" data-catalog-action="duplicate" data-catalog-id="${esc(item.id)}">Duplicar</button>
              <button type="button" class="catalog-action-link ${confirmingDelete ? 'is-danger-confirm' : ''}" data-catalog-action="delete" data-catalog-id="${esc(item.id)}">${confirmingDelete ? 'Confirmar exclusão' : 'Excluir'}</button>
            </div>
          ` : '<span class="catalog-item-meta">Somente leitura</span>'}
        </td>
      </tr>
    `;
  }).join('');

  host.innerHTML = `
    <div class="catalog-table-scroll">
      <table class="catalog-table">
        <thead>
          <tr>
            <th>Produto / Serviço</th>
            <th class="is-right">Preço oficial</th>
            <th>Status na Lia</th>
            <th class="is-right">Ações</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>
  `;
}

function renderCatalogView() {
  renderCatalogPersistenceState();
  renderCatalogKpis();
  renderCatalogCategorySelect();
  renderCatalogTable();
}

async function loadCatalogView({ fresh = false } = {}) {
  const root = $('#catalog-view');
  if (!root || catalogState.loading) return;
  catalogState.loading = true;
  const refreshBtn = $('#catalog-refresh-btn');
  refreshBtn?.classList.add('is-spinning');
  if (!catalogState.items.length) renderCatalogTable();
  try {
    const params = new URLSearchParams();
    if (fresh) params.set('fresh', '1');
    if (catalogState.typeFilter !== 'all') params.set('type', catalogState.typeFilter);
    if (catalogState.categoryFilter !== 'all') params.set('category', catalogState.categoryFilter);
    if (catalogState.statusFilter !== 'all') params.set('status', catalogState.statusFilter);
    if (catalogState.search.trim()) params.set('search', catalogState.search.trim());
    const data = await api(`/api/dashboard/catalog?${params.toString()}`);
    catalogState.configured = data?.configured === true;
    catalogState.persistence = data?.persistence || 'unconfigured';
    catalogState.items = Array.isArray(data?.items) ? data.items : [];
    catalogState.fields = Array.isArray(data?.fields) ? data.fields : [];
    catalogState.categories = Array.isArray(data?.categories) ? data.categories : [];
    catalogState.stats = data?.stats || catalogState.stats;
    catalogState.confirmDeleteItemId = null;
    renderCatalogView();
  } catch (err) {
    showToast({ title: 'Catálogo', message: err?.message || 'Não foi possível carregar o catálogo.', type: 'error' });
  } finally {
    catalogState.loading = false;
    setTimeout(() => refreshBtn?.classList.remove('is-spinning'), 220);
  }
}

function getApplicableCatalogFields(itemType) {
  return (catalogState.fields || []).filter(f => f.appliesTo === 'all' || f.appliesTo === itemType);
}

function renderCatalogItemCustomFields(itemType, values = {}) {
  const wrap = $('#catalog-form-custom-fields-wrap');
  if (!wrap) return;
  const applicable = getApplicableCatalogFields(itemType);
  if (!applicable.length) {
    wrap.innerHTML = '';
    return;
  }
  const fieldsHtml = applicable.map(def => {
    const val = values[def.fieldKey];
    const reqMark = def.required ? ' *' : '';
    const aiHint = def.visibleToAi ? '' : ' (oculto para a Lia)';
    const id = `catalog-cf-${esc(def.fieldKey)}`;
    if (def.fieldType === 'boolean') {
      return `
        <label class="catalog-check-label">
          <input type="checkbox" id="${id}" data-catalog-cf-key="${esc(def.fieldKey)}" data-catalog-cf-type="boolean" ${val === true ? 'checked' : ''} />
          <span>${esc(def.label)}${reqMark}${esc(aiHint)}</span>
        </label>
      `;
    }
    if (def.fieldType === 'select') {
      const opts = (def.options || []).map(opt => `<option value="${esc(opt)}" ${String(val ?? '') === opt ? 'selected' : ''}>${esc(opt)}</option>`).join('');
      return `
        <label class="catalog-field-group">
          <span class="catalog-field-label">${esc(def.label)}${reqMark}${esc(aiHint)}</span>
          <select id="${id}" data-catalog-cf-key="${esc(def.fieldKey)}" data-catalog-cf-type="select">
            <option value="">Selecione…</option>
            ${opts}
          </select>
        </label>
      `;
    }
    if (def.fieldType === 'textarea') {
      return `
        <label class="catalog-field-group">
          <span class="catalog-field-label">${esc(def.label)}${reqMark}${esc(aiHint)}</span>
          <textarea id="${id}" rows="2" data-catalog-cf-key="${esc(def.fieldKey)}" data-catalog-cf-type="textarea" placeholder="${esc(def.placeholder || '')}">${esc(val ?? '')}</textarea>
        </label>
      `;
    }
    const inputType = def.fieldType === 'number' ? 'number' : 'text';
    const displayVal = def.fieldType === 'currency' && val !== undefined && val !== null && val !== ''
      ? Number(val).toFixed(2).replace('.', ',')
      : (val ?? '');
    return `
      <label class="catalog-field-group">
        <span class="catalog-field-label">${esc(def.label)}${reqMark}${esc(aiHint)}</span>
        <input type="${inputType}" id="${id}" data-catalog-cf-key="${esc(def.fieldKey)}" data-catalog-cf-type="${esc(def.fieldType)}" value="${esc(displayVal)}" placeholder="${esc(def.placeholder || '')}" ${def.fieldType === 'number' ? 'step="any"' : ''} />
      </label>
    `;
  }).join('');

  wrap.innerHTML = `<div class="catalog-custom-fields-heading">Campos personalizados</div>${fieldsHtml}`;
}

function collectCatalogFormCustomValues() {
  const out = {};
  document.querySelectorAll('#catalog-form-custom-fields-wrap [data-catalog-cf-key]').forEach(el => {
    const key = el.getAttribute('data-catalog-cf-key');
    const type = el.getAttribute('data-catalog-cf-type');
    if (!key) return;
    if (type === 'boolean') {
      out[key] = el.checked;
    } else if (String(el.value || '').trim() !== '') {
      out[key] = el.value.trim();
    }
  });
  return out;
}

function syncCatalogPricingControls() {
  const mode = $('#catalog-form-pricing-mode')?.value || 'fixed';
  const priceInput = $('#catalog-form-price');
  const periodSelect = $('#catalog-form-billing-period');
  const onRequest = mode === 'on_request';
  if (priceInput) {
    priceInput.disabled = onRequest;
    if (onRequest) priceInput.value = '';
  }
  if (periodSelect) {
    periodSelect.disabled = onRequest;
    if (onRequest) periodSelect.value = 'none';
  }
}

function updateCatalogLiaPreview() {
  const box = $('#catalog-lia-preview');
  if (!box) return;
  const name = ($('#catalog-form-name')?.value || '').trim() || 'Nome do item';
  const category = ($('#catalog-form-category')?.value || '').trim();
  const unit = ($('#catalog-form-unit')?.value || '').trim();
  const summary = ($('#catalog-form-summary')?.value || '').trim();
  const aiNotes = ($('#catalog-form-ai-notes')?.value || '').trim();
  const pricingMode = $('#catalog-form-pricing-mode')?.value || 'fixed';
  const priceStr = $('#catalog-form-price')?.value || '';
  const billingPeriod = $('#catalog-form-billing-period')?.value || 'none';
  const active = $('#catalog-form-active')?.checked !== false;
  const typeLabel = catalogState.editingItemType === 'product' ? 'Produto' : 'Serviço';
  const formattedPrice = formatCatalogPreviewPrice(pricingMode, priceStr, billingPeriod);
  const customVals = collectCatalogFormCustomValues();
  const visibleAttrs = getApplicableCatalogFields(catalogState.editingItemType)
    .filter(def => def.visibleToAi && customVals[def.fieldKey] !== undefined && customVals[def.fieldKey] !== '')
    .map(def => ({ label: def.label, value: formatCatalogCustomValue(def, customVals[def.fieldKey]) }));

  box.innerHTML = `
    <div class="catalog-preview-title">${esc(name)}</div>
    <div>${esc([typeLabel, category, unit].filter(Boolean).join(' · '))}</div>
    <div class="catalog-preview-price">${esc(formattedPrice)}</div>
    ${!active ? '<div style="color:#f59e0b;">Inativo — a Lia não exibirá este item nem seus valores.</div>' : ''}
    ${summary ? `<div>${esc(summary)}</div>` : '<div>Sem resumo preenchido.</div>'}
    ${visibleAttrs.length ? `
      <div class="catalog-preview-kv">
        ${visibleAttrs.map(a => `<div class="catalog-preview-kv-row"><span>${esc(a.label)}</span><strong>${esc(a.value)}</strong></div>`).join('')}
      </div>
    ` : ''}
    ${aiNotes ? `<div class="catalog-preview-kv"><span>Orientação para a Lia: ${esc(aiNotes)}</span></div>` : ''}
  `;
}

function setCatalogModalType(itemType, preserveCustomValues = true) {
  const currentVals = preserveCustomValues ? collectCatalogFormCustomValues() : {};
  catalogState.editingItemType = itemType === 'product' ? 'product' : 'service';
  document.querySelectorAll('#catalog-form-type-toggle [data-cat-form-type]').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-cat-form-type') === catalogState.editingItemType);
  });
  renderCatalogItemCustomFields(catalogState.editingItemType, currentVals);
  updateCatalogLiaPreview();
}

function openCatalogItemModal(item = null) {
  const modal = $('#catalog-item-modal');
  if (!modal) return;
  catalogState.editingItemId = item?.id || null;
  catalogState.editingItemType = item?.itemType === 'product' ? 'product' : 'service';
  const titleEl = $('#catalog-item-modal-title');
  if (titleEl) titleEl.textContent = item ? `Editar · ${item.name}` : 'Novo item do catálogo';
  const errEl = $('#catalog-item-form-error');
  if (errEl) errEl.textContent = '';

  $('#catalog-form-name').value = item?.name || '';
  $('#catalog-form-category').value = item?.category || '';
  $('#catalog-form-sku').value = item?.sku || '';
  $('#catalog-form-pricing-mode').value = item?.pricingMode || 'fixed';
  $('#catalog-form-price').value = Number.isInteger(item?.priceCents) ? (item.priceCents / 100).toFixed(2).replace('.', ',') : '';
  $('#catalog-form-billing-period').value = item?.billingPeriod || 'none';
  $('#catalog-form-unit').value = item?.unitLabel || '';
  $('#catalog-form-tags').value = Array.isArray(item?.tags) ? item.tags.join(', ') : '';
  $('#catalog-form-summary').value = item?.summary || '';
  $('#catalog-form-description').value = item?.description || '';
  $('#catalog-form-ai-notes').value = item?.aiNotes || '';
  $('#catalog-form-active').checked = item ? item.active !== false : true;
  $('#catalog-form-sort').value = String(item?.sortOrder ?? 0);

  document.querySelectorAll('#catalog-form-type-toggle [data-cat-form-type]').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-cat-form-type') === catalogState.editingItemType);
  });
  renderCatalogItemCustomFields(catalogState.editingItemType, item?.customFields || {});
  syncCatalogPricingControls();
  updateCatalogLiaPreview();
  modal.classList.remove('hidden');
  $('#catalog-form-name')?.focus();
}

function closeCatalogItemModal() {
  $('#catalog-item-modal')?.classList.add('hidden');
  catalogState.editingItemId = null;
}

async function saveCatalogItemModal() {
  const errEl = $('#catalog-item-form-error');
  if (errEl) errEl.textContent = '';
  const saveBtn = $('#catalog-item-save-btn');
  const pricingMode = $('#catalog-form-pricing-mode')?.value || 'fixed';
  const payload = {
    itemType: catalogState.editingItemType,
    name: ($('#catalog-form-name')?.value || '').trim(),
    category: ($('#catalog-form-category')?.value || '').trim(),
    sku: ($('#catalog-form-sku')?.value || '').trim(),
    pricingMode,
    price: pricingMode === 'on_request' ? null : ($('#catalog-form-price')?.value || '').trim(),
    billingPeriod: pricingMode === 'on_request' ? 'none' : ($('#catalog-form-billing-period')?.value || 'none'),
    unitLabel: ($('#catalog-form-unit')?.value || '').trim(),
    tags: ($('#catalog-form-tags')?.value || '').trim(),
    summary: ($('#catalog-form-summary')?.value || '').trim(),
    description: ($('#catalog-form-description')?.value || '').trim(),
    aiNotes: ($('#catalog-form-ai-notes')?.value || '').trim(),
    active: $('#catalog-form-active')?.checked !== false,
    sortOrder: Number($('#catalog-form-sort')?.value || 0),
    customFields: collectCatalogFormCustomValues()
  };

  if (saveBtn) saveBtn.disabled = true;
  try {
    if (catalogState.editingItemId) {
      await api(`/api/dashboard/catalog/items/${encodeURIComponent(catalogState.editingItemId)}`, {
        method: 'PATCH',
        body: JSON.stringify(payload)
      });
      showToast({ title: 'Catálogo', message: 'Item atualizado no banco com sucesso.', type: 'success' });
    } else {
      await api('/api/dashboard/catalog/items', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      showToast({ title: 'Catálogo', message: 'Item criado e disponível para a Lia.', type: 'success' });
    }
    closeCatalogItemModal();
    await loadCatalogView({ fresh: true });
  } catch (err) {
    if (errEl) errEl.textContent = err?.message || 'Não foi possível salvar o item.';
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
}

async function handleCatalogRowAction(action, id) {
  const item = (catalogState.items || []).find(entry => entry.id === id);
  if (!item) return;
  if (action === 'edit') {
    openCatalogItemModal(item);
    return;
  }
  if (action === 'toggle') {
    try {
      await api(`/api/dashboard/catalog/items/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ active: !item.active })
      });
      await loadCatalogView({ fresh: true });
    } catch (err) {
      showToast({ title: 'Catálogo', message: err?.message || 'Não foi possível alterar o status.', type: 'error' });
    }
    return;
  }
  if (action === 'duplicate') {
    try {
      await api(`/api/dashboard/catalog/items/${encodeURIComponent(id)}/duplicate`, { method: 'POST' });
      showToast({ title: 'Catálogo', message: 'Item duplicado como inativo para edição.', type: 'success' });
      await loadCatalogView({ fresh: true });
    } catch (err) {
      showToast({ title: 'Catálogo', message: err?.message || 'Não foi possível duplicar o item.', type: 'error' });
    }
    return;
  }
  if (action === 'delete') {
    if (catalogState.confirmDeleteItemId !== id) {
      catalogState.confirmDeleteItemId = id;
      renderCatalogTable();
      return;
    }
    try {
      await api(`/api/dashboard/catalog/items/${encodeURIComponent(id)}`, { method: 'DELETE' });
      catalogState.confirmDeleteItemId = null;
      showToast({ title: 'Catálogo', message: 'Item removido do banco.', type: 'success' });
      await loadCatalogView({ fresh: true });
    } catch (err) {
      showToast({ title: 'Catálogo', message: err?.message || 'Não foi possível excluir o item.', type: 'error' });
    }
  }
}

// --- Modal de Campos Personalizados ---

function syncCatalogFieldOptionsVisibility() {
  const type = $('#catalog-field-type')?.value || 'text';
  $('#catalog-field-options-wrap')?.classList.toggle('hidden', type !== 'select');
}

function resetCatalogFieldEditor(field = null) {
  catalogState.editingFieldId = field?.id || null;
  catalogState.keyTouched = Boolean(field);
  const title = $('#catalog-field-editor-title');
  if (title) title.textContent = field ? `Editar · ${field.label}` : 'Novo campo personalizado';
  const errEl = $('#catalog-field-form-error');
  if (errEl) errEl.textContent = '';

  $('#catalog-field-label').value = field?.label || '';
  const keyInput = $('#catalog-field-key');
  keyInput.value = field?.fieldKey || '';
  keyInput.disabled = Boolean(field);
  $('#catalog-field-type').value = field?.fieldType || 'text';
  $('#catalog-field-scope').value = field?.appliesTo || 'all';
  $('#catalog-field-options').value = Array.isArray(field?.options) ? field.options.join('\n') : '';
  $('#catalog-field-placeholder').value = field?.placeholder || '';
  $('#catalog-field-sort').value = String(field?.sortOrder ?? 0);
  $('#catalog-field-visible-ai').checked = field ? field.visibleToAi !== false : true;
  $('#catalog-field-required').checked = field?.required === true;
  syncCatalogFieldOptionsVisibility();
}

function renderCatalogFieldsList() {
  const host = $('#catalog-fields-list');
  if (!host) return;
  const fields = catalogState.fields || [];
  if (!fields.length) {
    host.innerHTML = '<div style="padding:18px 14px;font-size:12.5px;color:var(--text-secondary);">Nenhum campo personalizado criado ainda. Use o formulário ao lado para adaptar o catálogo ao seu negócio.</div>';
    return;
  }
  host.innerHTML = fields.map(field => {
    const meta = [
      CATALOG_FIELD_TYPE_LABELS[field.fieldType] || field.fieldType,
      CATALOG_SCOPE_LABELS[field.appliesTo] || field.appliesTo,
      field.visibleToAi ? 'Visível na Lia' : 'Oculto na Lia',
      field.required ? 'Obrigatório' : 'Opcional'
    ].join(' · ');
    const confirming = catalogState.confirmDeleteFieldId === field.id;
    return `
      <div class="catalog-field-list-row">
        <div class="catalog-field-list-info">
          <strong>${esc(field.label)} <code>${esc(field.fieldKey)}</code></strong>
          <span>${esc(meta)}</span>
        </div>
        <div class="catalog-row-actions">
          <button type="button" class="catalog-action-link" data-cat-field-action="edit" data-cat-field-id="${esc(field.id)}">Editar</button>
          <button type="button" class="catalog-action-link ${confirming ? 'is-danger-confirm' : ''}" data-cat-field-action="delete" data-cat-field-id="${esc(field.id)}">${confirming ? 'Confirmar' : 'Excluir'}</button>
        </div>
      </div>
    `;
  }).join('');
}

function openCatalogFieldsModal() {
  const modal = $('#catalog-fields-modal');
  if (!modal) return;
  catalogState.confirmDeleteFieldId = null;
  renderCatalogFieldsList();
  resetCatalogFieldEditor(null);
  modal.classList.remove('hidden');
}

function closeCatalogFieldsModal() {
  $('#catalog-fields-modal')?.classList.add('hidden');
  catalogState.editingFieldId = null;
  catalogState.confirmDeleteFieldId = null;
}

async function saveCatalogFieldDefinition() {
  const errEl = $('#catalog-field-form-error');
  if (errEl) errEl.textContent = '';
  const saveBtn = $('#catalog-field-save-btn');
  const fieldType = $('#catalog-field-type')?.value || 'text';
  const payload = {
    label: ($('#catalog-field-label')?.value || '').trim(),
    fieldKey: ($('#catalog-field-key')?.value || '').trim(),
    fieldType,
    appliesTo: $('#catalog-field-scope')?.value || 'all',
    options: fieldType === 'select' ? ($('#catalog-field-options')?.value || '') : [],
    placeholder: ($('#catalog-field-placeholder')?.value || '').trim(),
    sortOrder: Number($('#catalog-field-sort')?.value || 0),
    visibleToAi: $('#catalog-field-visible-ai')?.checked !== false,
    required: $('#catalog-field-required')?.checked === true
  };

  if (saveBtn) saveBtn.disabled = true;
  try {
    if (catalogState.editingFieldId) {
      await api(`/api/dashboard/catalog/fields/${encodeURIComponent(catalogState.editingFieldId)}`, {
        method: 'PATCH',
        body: JSON.stringify(payload)
      });
      showToast({ title: 'Campos do catálogo', message: 'Campo atualizado.', type: 'success' });
    } else {
      await api('/api/dashboard/catalog/fields', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      showToast({ title: 'Campos do catálogo', message: 'Campo personalizado criado.', type: 'success' });
    }
    await loadCatalogView({ fresh: true });
    renderCatalogFieldsList();
    resetCatalogFieldEditor(null);
  } catch (err) {
    if (errEl) errEl.textContent = err?.message || 'Não foi possível salvar o campo.';
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
}

async function handleCatalogFieldAction(action, id) {
  const field = (catalogState.fields || []).find(f => f.id === id);
  if (!field) return;
  if (action === 'edit') {
    catalogState.confirmDeleteFieldId = null;
    resetCatalogFieldEditor(field);
    renderCatalogFieldsList();
    return;
  }
  if (action === 'delete') {
    if (catalogState.confirmDeleteFieldId !== id) {
      catalogState.confirmDeleteFieldId = id;
      renderCatalogFieldsList();
      return;
    }
    try {
      await api(`/api/dashboard/catalog/fields/${encodeURIComponent(id)}`, { method: 'DELETE' });
      catalogState.confirmDeleteFieldId = null;
      showToast({ title: 'Campos do catálogo', message: 'Campo removido.', type: 'success' });
      await loadCatalogView({ fresh: true });
      renderCatalogFieldsList();
      resetCatalogFieldEditor(null);
    } catch (err) {
      showToast({ title: 'Campos do catálogo', message: err?.message || 'Não foi possível remover o campo.', type: 'error' });
    }
  }
}

// Event listeners do módulo Catálogo
let catalogSearchTimer = null;
$('#catalog-refresh-btn')?.addEventListener('click', () => loadCatalogView({ fresh: true }).catch(() => {}));
$('#catalog-new-item-btn')?.addEventListener('click', () => openCatalogItemModal(null));
$('#catalog-manage-fields-btn')?.addEventListener('click', () => openCatalogFieldsModal());

$('#catalog-type-segment')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-catalog-type]');
  if (!btn) return;
  catalogState.typeFilter = btn.getAttribute('data-catalog-type') || 'all';
  document.querySelectorAll('#catalog-type-segment [data-catalog-type]').forEach(el => {
    const active = el === btn;
    el.classList.toggle('active', active);
    el.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  loadCatalogView().catch(() => {});
});

$('#catalog-category-filter')?.addEventListener('change', (e) => {
  catalogState.categoryFilter = e.target.value || 'all';
  loadCatalogView().catch(() => {});
});

$('#catalog-status-filter')?.addEventListener('change', (e) => {
  catalogState.statusFilter = e.target.value || 'all';
  loadCatalogView().catch(() => {});
});

$('#catalog-search')?.addEventListener('input', (e) => {
  catalogState.search = e.target.value || '';
  clearTimeout(catalogSearchTimer);
  catalogSearchTimer = setTimeout(() => loadCatalogView().catch(() => {}), 220);
});

$('#catalog-view')?.addEventListener('click', (e) => {
  if (e.target.closest('[data-catalog-clear-filters]')) {
    catalogState.typeFilter = 'all';
    catalogState.categoryFilter = 'all';
    catalogState.statusFilter = 'all';
    catalogState.search = '';
    const s = $('#catalog-search'); if (s) s.value = '';
    const c = $('#catalog-category-filter'); if (c) c.value = 'all';
    const st = $('#catalog-status-filter'); if (st) st.value = 'all';
    document.querySelectorAll('#catalog-type-segment [data-catalog-type]').forEach(el => {
      const active = el.getAttribute('data-catalog-type') === 'all';
      el.classList.toggle('active', active);
      el.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    loadCatalogView().catch(() => {});
    return;
  }
  if (e.target.closest('[data-catalog-open-new]')) { openCatalogItemModal(null); return; }
  if (e.target.closest('[data-catalog-open-fields]')) { openCatalogFieldsModal(); return; }
  const btn = e.target.closest('[data-catalog-action]');
  if (!btn) return;
  const action = btn.getAttribute('data-catalog-action');
  const id = btn.getAttribute('data-catalog-id');
  if (action && id) void handleCatalogRowAction(action, id);
});

$('#catalog-form-type-toggle')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-cat-form-type]');
  if (!btn) return;
  setCatalogModalType(btn.getAttribute('data-cat-form-type') || 'service', true);
});
$('#catalog-form-pricing-mode')?.addEventListener('change', () => {
  syncCatalogPricingControls();
  updateCatalogLiaPreview();
});
$('#catalog-item-modal')?.addEventListener('input', updateCatalogLiaPreview);
$('#catalog-item-modal')?.addEventListener('change', updateCatalogLiaPreview);
$('#catalog-item-modal-close')?.addEventListener('click', closeCatalogItemModal);
$('#catalog-item-cancel-btn')?.addEventListener('click', closeCatalogItemModal);
$('#catalog-item-save-btn')?.addEventListener('click', () => void saveCatalogItemModal());
$('#catalog-item-modal')?.addEventListener('click', (e) => {
  if (e.target === $('#catalog-item-modal')) closeCatalogItemModal();
});

$('#catalog-fields-modal-close')?.addEventListener('click', closeCatalogFieldsModal);
$('#catalog-fields-modal')?.addEventListener('click', (e) => {
  if (e.target === $('#catalog-fields-modal')) closeCatalogFieldsModal();
});
$('#catalog-field-new-btn')?.addEventListener('click', () => resetCatalogFieldEditor(null));
$('#catalog-field-reset-btn')?.addEventListener('click', () => resetCatalogFieldEditor(null));
$('#catalog-field-type')?.addEventListener('change', syncCatalogFieldOptionsVisibility);
$('#catalog-field-label')?.addEventListener('input', (e) => {
  if (!catalogState.editingFieldId && !catalogState.keyTouched) {
    const keyInput = $('#catalog-field-key');
    if (keyInput) keyInput.value = slugifyCatalogKey(e.target.value);
  }
});
$('#catalog-field-key')?.addEventListener('input', () => {
  catalogState.keyTouched = true;
});
$('#catalog-field-save-btn')?.addEventListener('click', () => void saveCatalogFieldDefinition());
$('#catalog-fields-list')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-cat-field-action]');
  if (!btn) return;
  const action = btn.getAttribute('data-cat-field-action');
  const id = btn.getAttribute('data-cat-field-id');
  if (action && id) void handleCatalogFieldAction(action, id);
});




