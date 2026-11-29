import { json, readBody, NOT_HANDLED } from './utils.mjs';
import { notificationHub } from '../notifications.mjs';

function writeSseFrame(res, { id = null, event = 'message', data = {} }) {
  if (res.writableEnded || res.destroyed) return false;
  try {
    let frame = '';
    if (id !== null && id !== undefined) frame += `id: ${id}\n`;
    if (event) frame += `event: ${event}\n`;
    frame += `data: ${JSON.stringify(data)}\n\n`;
    res.write(frame);
    return true;
  } catch {
    return false;
  }
}

export async function handleNotificationRoutes({ req, res, u, authContext = {}, hub = notificationHub }) {
  if (req.method === 'GET' && u.pathname === '/api/dashboard/notifications/recent') {
    const role = authContext?.role || 'viewer';
    const userId = authContext?.userId || authContext?.user?.id || null;
    const sinceSeq = Number(u.searchParams.get('since') || 0);
    const limit = Number(u.searchParams.get('limit') || 30);
    const items = hub.getRecent({ role, userId, sinceSeq, limit });
    return json(res, 200, {
      ok: true,
      items,
      lastSeq: hub.stats().lastSeq
    });
  }

  if (req.method === 'POST' && u.pathname === '/api/dashboard/notifications/test') {
    const role = authContext?.role || 'viewer';
    const userId = authContext?.userId || authContext?.user?.id || null;
    let body;
    try {
      body = await readBody(req);
    } catch (error) {
      return json(res, error.statusCode || 400, { error: error.message });
    }
    const severity = ['info', 'success', 'warning', 'urgent'].includes(body?.severity) ? body.severity : 'info';
    const record = hub.emit({
      type: 'test',
      severity,
      title: body?.title || 'Notificação de teste — Lia Sync',
      body: body?.body || 'Conexão em tempo real ativa. Alertas do PC e navegador estão operando corretamente.',
      view: 'overview',
      tag: `lia-test-${Date.now()}`,
      requireInteraction: false,
      targetUserId: userId,
      dedupeWindowMs: 0
    });
    return json(res, 200, {
      ok: true,
      role,
      event: record
        ? {
            id: record.id,
            seq: record.seq,
            type: record.type,
            category: record.category,
            severity: record.severity,
            title: record.title,
            body: record.body,
            view: record.view,
            tag: record.tag,
            createdAt: record.createdAt
          }
        : null
    });
  }

  if (req.method === 'GET' && u.pathname === '/api/dashboard/notifications/stream') {
    const role = authContext?.role || 'viewer';
    const userId = authContext?.userId || authContext?.user?.id || null;
    const lastEventIdHeader = req.headers['last-event-id'] || u.searchParams.get('lastEventId') || '0';
    const sinceSeq = Number.isFinite(Number(lastEventIdHeader)) ? Math.max(0, Math.floor(Number(lastEventIdHeader))) : 0;

    let heartbeatTimer = null;
    let subscription = null;

    const cleanup = () => {
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      subscription?.unsubscribe?.();
      subscription = null;
    };

    subscription = hub.subscribe({
      role,
      userId,
      onEvent: (event) => {
        const ok = writeSseFrame(res, { id: event.seq, event: 'notification', data: event });
        if (!ok) cleanup();
      },
      onClose: () => {
        cleanup();
        if (!res.writableEnded) {
          try { res.end(); } catch { /* noop */ }
        }
      }
    });

    if (!subscription.ok) {
      return json(res, 429, { error: 'too_many_notification_streams', reason: subscription.reason });
    }

    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      'connection': 'keep-alive',
      'x-accel-buffering': 'no'
    });
    res.flushHeaders?.();

    writeSseFrame(res, {
      event: 'ready',
      data: {
        ok: true,
        role,
        lastSeq: hub.stats().lastSeq,
        serverTime: new Date().toISOString()
      }
    });

    if (sinceSeq > 0) {
      const missed = hub.getRecent({ role, userId, sinceSeq, limit: 30 });
      for (const item of missed) {
        if (!writeSseFrame(res, { id: item.seq, event: 'notification', data: item })) {
          cleanup();
          return;
        }
      }
    }

    heartbeatTimer = setInterval(() => {
      if (res.writableEnded || res.destroyed) {
        cleanup();
        return;
      }
      try {
        res.write(': keepalive\n\n');
      } catch {
        cleanup();
      }
    }, hub.heartbeatMs || 25000);
    heartbeatTimer.unref?.();

    req.on('close', cleanup);
    res.on('close', cleanup);
    return;
  }

  return NOT_HANDLED;
}
