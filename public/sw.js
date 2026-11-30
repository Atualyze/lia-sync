// Lia Sync — Service Worker dedicado a notificações nativas (Desktop/OS & Navegador)
// Intencionalmente NÃO intercepta requisições fetch para garantir máxima estabilidade sem cache obsoleto.

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('message', (event) => {
  const payload = event?.data;
  if (!payload || typeof payload !== 'object') return;

  if (payload.type === 'LIA_SW_PING') {
    event.ports?.[0]?.postMessage?.({ ok: true, version: '3.11.0' });
    return;
  }

  if (payload.type === 'LIA_SHOW_NOTIFICATION') {
    const title = String(payload.title || 'Lia Sync').slice(0, 100);
    const options = {
      body: String(payload.body || '').slice(0, 180),
      icon: payload.icon || '/dashboard/logo.png',
      badge: payload.badge || '/dashboard/logo.png',
      tag: payload.tag || 'lia-sync-alert',
      renotify: Boolean(payload.renotify),
      requireInteraction: Boolean(payload.requireInteraction),
      silent: Boolean(payload.silent),
      timestamp: Number(payload.timestamp) || Date.now(),
      data: payload.data && typeof payload.data === 'object' ? payload.data : {}
    };
    event.waitUntil(
      self.registration.showNotification(title, options).catch(() => {})
    );
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification?.data || {};
  const targetUrl = typeof data.url === 'string' && data.url.startsWith('/') ? data.url : '/dashboard';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        try {
          const url = new URL(client.url);
          if (url.pathname === '/' || url.pathname.startsWith('/dashboard') || url.pathname === '/legacy-dashboard') {
            client.postMessage({ type: 'lia:notification-click', data });
            if (typeof client.focus === 'function') {
              return client.focus();
            }
            return undefined;
          }
        } catch {
          // ignore malformed client URL
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
