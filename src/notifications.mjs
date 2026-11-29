import { EventEmitter } from 'node:events';

const VALID_TYPES = new Set([
  'handoff',
  'inbound_message',
  'autonomy_approval',
  'whatsapp_status',
  'system_alert',
  'test'
]);

const VALID_SEVERITIES = new Set(['urgent', 'warning', 'info', 'success']);

const TYPE_TO_CATEGORY = Object.freeze({
  handoff: 'handoff',
  inbound_message: 'message',
  autonomy_approval: 'autonomy',
  whatsapp_status: 'system',
  system_alert: 'system',
  test: 'test'
});

const VIEWER_ALLOWED_TYPES = new Set(['whatsapp_status', 'system_alert', 'test']);
const CUSTOMER_CONVERSATION_TYPES = new Set(['handoff', 'inbound_message']);
const VALID_VIEWS = new Set([
  'inicio', 'overview', 'inbox', 'handoff', 'funnel', 'contacts', 'agenda',
  'sectors', 'automations', 'prospecting', 'admin', 'integrations', 'ai-hub',
  'metrics', 'vps', 'runtime', 'users', 'tools'
]);

export function isSimulationKey(value = '') {
  return String(value || '').trim().toLowerCase().startsWith('sim:');
}

export function sanitizeNotificationText(value = '', maxLen = 140) {
  // eslint-disable-next-line no-control-regex -- remoção intencional de caracteres de controle
  const cleaned = String(value || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

export function maskPhoneLabel(phone = '') {
  const raw = String(phone || '').replace(/^sim:/i, '').replace(/@.*$/, '');
  const digits = raw.replace(/\D/g, '');
  if (digits.length >= 4) return `Contato ••••${digits.slice(-4)}`;
  return 'Contato';
}

export function resolveContactLabel(name = '', phone = '') {
  const cleanName = sanitizeNotificationText(name, 60);
  if (cleanName && !/^\+?\d[\d\s()-]{6,}$/.test(cleanName)) return cleanName;
  return maskPhoneLabel(phone);
}

export function filterNotificationForRole(event, role = 'viewer', userId = null) {
  if (!event || typeof event !== 'object') return null;
  if (event.targetUserId && userId && event.targetUserId !== userId) return null;
  if (event.targetUserId && !userId) return null;

  const normalizedRole = String(role || 'viewer').toLowerCase();
  const isOperatorOrAdmin = normalizedRole === 'operator' || normalizedRole === 'admin';

  if (!isOperatorOrAdmin) {
    if (!VIEWER_ALLOWED_TYPES.has(event.type)) return null;
    return {
      id: event.id,
      seq: event.seq,
      type: event.type,
      category: event.category,
      severity: event.severity,
      title: event.title,
      body: event.body,
      sessionId: null,
      contactLabel: null,
      view: event.view === 'inbox' || event.view === 'handoff' ? 'overview' : event.view,
      tag: event.tag,
      requireInteraction: event.requireInteraction,
      createdAt: event.createdAt
    };
  }

  return {
    id: event.id,
    seq: event.seq,
    type: event.type,
    category: event.category,
    severity: event.severity,
    title: event.title,
    body: event.body,
    sessionId: event.sessionId,
    contactLabel: event.contactLabel,
    view: event.view,
    tag: event.tag,
    requireInteraction: event.requireInteraction,
    createdAt: event.createdAt
  };
}

export function createNotificationHub({
  maxHistory = 100,
  maxSubscribers = 50,
  maxPerUser = 6,
  heartbeatMs = 25000,
  defaultDedupeMs = 3000
} = {}) {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(maxSubscribers + 10);

  let seq = 0;
  const history = [];
  const dedupeCache = new Map();
  const subscribers = new Set();

  function pruneDedupe(now) {
    if (dedupeCache.size < 128) return;
    for (const [key, expiresAt] of dedupeCache.entries()) {
      if (expiresAt <= now) dedupeCache.delete(key);
    }
  }

  function emit(input = {}) {
    const type = VALID_TYPES.has(input.type) ? input.type : 'system_alert';
    const rawSessionId = input.sessionId ? String(input.sessionId).trim() : null;

    // Nunca misturar sessões simuladas (sim:<telefone>) com alertas operacionais reais.
    if (rawSessionId && isSimulationKey(rawSessionId) && CUSTOMER_CONVERSATION_TYPES.has(type) && input.allowSimulation !== true) {
      return null;
    }

    const now = Date.now();
    const dedupeKey = input.dedupeKey ? String(input.dedupeKey).slice(0, 160) : '';
    const dedupeWindowMs = Number.isFinite(Number(input.dedupeWindowMs))
      ? Math.max(0, Number(input.dedupeWindowMs))
      : defaultDedupeMs;

    if (dedupeKey && dedupeWindowMs > 0) {
      const expiresAt = dedupeCache.get(dedupeKey) || 0;
      if (expiresAt > now) return null;
      dedupeCache.set(dedupeKey, now + dedupeWindowMs);
      pruneDedupe(now);
    }

    seq += 1;
    const severity = VALID_SEVERITIES.has(input.severity) ? input.severity : 'info';
    const category = TYPE_TO_CATEGORY[type] || 'system';
    const view = VALID_VIEWS.has(input.view) ? input.view : (CUSTOMER_CONVERSATION_TYPES.has(type) ? 'inbox' : 'overview');
    const title = sanitizeNotificationText(input.title || 'Notificação da Lia Sync', 80);
    const body = sanitizeNotificationText(input.body || '', 140);
    const contactLabel = input.contactLabel
      ? sanitizeNotificationText(input.contactLabel, 60)
      : (rawSessionId ? resolveContactLabel(input.contactName || '', rawSessionId) : null);
    const tag = sanitizeNotificationText(
      input.tag || (rawSessionId ? `lia-${category}-${rawSessionId.slice(-10)}` : `lia-${type}`),
      64
    );

    const record = Object.freeze({
      id: `ntf_${now}_${seq}`,
      seq,
      type,
      category,
      severity,
      title,
      body,
      sessionId: rawSessionId,
      contactLabel,
      view,
      tag,
      requireInteraction: Boolean(input.requireInteraction ?? (severity === 'urgent' || type === 'handoff')),
      targetUserId: input.targetUserId ? String(input.targetUserId).trim() : null,
      createdAt: new Date(now).toISOString()
    });

    history.push(record);
    if (history.length > maxHistory) {
      history.splice(0, history.length - maxHistory);
    }

    emitter.emit('notification', record);
    return record;
  }

  function getRecent({ role = 'viewer', userId = null, sinceSeq = 0, limit = 30 } = {}) {
    const parsedSince = Number.isFinite(Number(sinceSeq)) ? Math.max(0, Math.floor(Number(sinceSeq))) : 0;
    const cappedLimit = Math.min(Math.max(1, Number(limit) || 30), maxHistory);
    const items = [];
    for (const record of history) {
      if (record.seq <= parsedSince) continue;
      const visible = filterNotificationForRole(record, role, userId);
      if (visible) items.push(visible);
    }
    return items.slice(-cappedLimit);
  }

  function subscribe({ role = 'viewer', userId = null, onEvent, onClose } = {}) {
    const normalizedUser = userId ? String(userId) : 'anonymous';
    if (subscribers.size >= maxSubscribers) {
      return { ok: false, reason: 'max_subscribers_reached' };
    }
    let userCount = 0;
    for (const sub of subscribers) {
      if (sub.userId === normalizedUser) userCount += 1;
    }
    if (userCount >= maxPerUser) {
      // Encerra a conexão mais antiga do mesmo usuário para evitar vazamento ao recarregar abas.
      for (const sub of subscribers) {
        if (sub.userId === normalizedUser) {
          sub.unsubscribe();
          try { sub.onClose?.('replaced_by_newer_connection'); } catch { /* noop */ }
          break;
        }
      }
    }

    const listener = (record) => {
      const visible = filterNotificationForRole(record, role, userId);
      if (!visible) return;
      try {
        onEvent?.(visible);
      } catch {
        entry.unsubscribe();
      }
    };

    const entry = {
      userId: normalizedUser,
      role,
      onClose,
      unsubscribe() {
        if (!subscribers.has(entry)) return;
        subscribers.delete(entry);
        emitter.off('notification', listener);
      }
    };

    subscribers.add(entry);
    emitter.on('notification', listener);
    return { ok: true, unsubscribe: entry.unsubscribe };
  }

  function stats() {
    return {
      lastSeq: seq,
      historySize: history.length,
      activeSubscribers: subscribers.size,
      heartbeatMs
    };
  }

  function clear() {
    history.length = 0;
    dedupeCache.clear();
  }

  return {
    emit,
    getRecent,
    subscribe,
    stats,
    clear,
    heartbeatMs
  };
}

export const notificationHub = createNotificationHub();

export function emitNotification(input) {
  return notificationHub.emit(input);
}
