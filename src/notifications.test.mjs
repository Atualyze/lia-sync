import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import {
  createNotificationHub,
  maskPhoneLabel,
  resolveContactLabel,
  filterNotificationForRole
} from './notifications.mjs';
import { handleNotificationRoutes } from './http/notifications-routes.mjs';
import { requiredRole } from './http/router.mjs';

function makeReq(method, url, { headers = {}, body = null } = {}) {
  const chunks = body !== null
    ? [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]
    : [];
  const req = Readable.from(chunks);
  req.method = method;
  req.url = url;
  req.headers = headers;
  return req;
}

function makeRes() {
  const res = new EventEmitter();
  res.statusCode = 0;
  res.headers = {};
  res.chunks = [];
  res.writableEnded = false;
  res.destroyed = false;
  res.writeHead = (status, headers = {}) => {
    res.statusCode = status;
    res.headers = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  };
  res.write = (chunk) => {
    res.chunks.push(String(chunk));
    return true;
  };
  res.end = (chunk = '') => {
    if (chunk) res.chunks.push(String(chunk));
    res.writableEnded = true;
    res.emit('close');
  };
  res.bodyText = () => res.chunks.join('');
  res.bodyJson = () => JSON.parse(res.bodyText());
  return res;
}

test('maskPhoneLabel e resolveContactLabel nunca expõem número completo', () => {
  assert.equal(maskPhoneLabel('5511987654321'), 'Contato ••••4321');
  assert.equal(resolveContactLabel('5511987654321', '5511987654321'), 'Contato ••••4321');
  assert.equal(resolveContactLabel('Maria Silva', '5511987654321'), 'Maria Silva');
});

test('NotificationHub isola sessões de simulação (sim:) dos alertas operacionais reais', () => {
  const hub = createNotificationHub();
  const blockedInbound = hub.emit({
    type: 'inbound_message',
    title: 'Teste sim',
    body: 'oi',
    sessionId: 'sim:5511999999999'
  });
  const blockedHandoff = hub.emit({
    type: 'handoff',
    title: 'Handoff sim',
    body: 'urgente',
    sessionId: 'sim:5511999999999'
  });
  const allowedReal = hub.emit({
    type: 'inbound_message',
    title: 'Nova mensagem',
    body: 'Quero orçamento',
    sessionId: '5511988887777'
  });

  assert.equal(blockedInbound, null);
  assert.equal(blockedHandoff, null);
  assert.ok(allowedReal);
  assert.equal(hub.stats().historySize, 1);
});

test('NotificationHub deduplica rajadas dentro da janela configurada e sanitiza texto', () => {
  const hub = createNotificationHub({ defaultDedupeMs: 5000 });
  const first = hub.emit({
    type: 'handoff',
    title: 'Transferência\n\rcom controle',
    body: 'A'.repeat(200),
    sessionId: '5511912345678',
    dedupeKey: 'handoff:5511912345678'
  });
  const duplicate = hub.emit({
    type: 'handoff',
    title: 'Transferência duplicada',
    body: 'Não deve disparar duas vezes',
    sessionId: '5511912345678',
    dedupeKey: 'handoff:5511912345678'
  });

  assert.ok(first);
  assert.equal(duplicate, null);
  assert.equal(first.title, 'Transferência com controle');
  assert.ok(first.body.length <= 140);
  assert.ok(first.body.endsWith('…'));
});

test('RBAC: viewer não recebe mensagens nem handoffs de clientes, apenas alertas operacionais seguros', () => {
  const hub = createNotificationHub();
  hub.emit({
    type: 'inbound_message',
    title: 'Nova mensagem · João',
    body: 'Conteúdo privado do cliente',
    sessionId: '5511999990000'
  });
  hub.emit({
    type: 'handoff',
    title: 'Transferência · João',
    body: 'Precisa de humano',
    sessionId: '5511999990000'
  });
  hub.emit({
    type: 'whatsapp_status',
    severity: 'warning',
    title: 'Conexão WhatsApp interrompida',
    body: 'Reconectando...',
    view: 'integrations'
  });

  const viewerItems = hub.getRecent({ role: 'viewer', userId: 'u-viewer' });
  const operatorItems = hub.getRecent({ role: 'operator', userId: 'u-op' });

  assert.equal(viewerItems.length, 1);
  assert.equal(viewerItems[0].type, 'whatsapp_status');
  assert.equal(viewerItems[0].sessionId, null);
  assert.equal(operatorItems.length, 3);
  assert.equal(filterNotificationForRole({ type: 'inbound_message', sessionId: '5511999990000' }, 'viewer', 'u1'), null);
});

test('Rotas de notificação exigem papel explícito na matriz do router e fazem replay via Last-Event-ID no SSE', async () => {
  assert.equal(requiredRole('/api/dashboard/notifications/stream', 'GET'), 'viewer');
  assert.equal(requiredRole('/api/dashboard/notifications/recent', 'GET'), 'viewer');
  assert.equal(requiredRole('/api/dashboard/notifications/test', 'POST'), 'viewer');

  const hub = createNotificationHub({ heartbeatMs: 60000 });
  const first = hub.emit({
    type: 'whatsapp_status',
    severity: 'success',
    title: 'WhatsApp conectado',
    body: 'Pronto',
    dedupeWindowMs: 0
  });
  hub.emit({
    type: 'system_alert',
    severity: 'info',
    title: 'Evento após reconexão',
    body: 'Recuperado via Last-Event-ID',
    dedupeWindowMs: 0
  });

  const req = makeReq('GET', '/api/dashboard/notifications/stream', {
    headers: { 'last-event-id': String(first.seq) }
  });
  const res = makeRes();

  await handleNotificationRoutes({
    req,
    res,
    u: new URL('http://localhost/api/dashboard/notifications/stream'),
    authContext: { role: 'operator', userId: 'op-1' },
    hub
  });

  assert.equal(res.statusCode, 200);
  assert.match(res.headers['content-type'], /text\/event-stream/i);
  assert.equal(hub.stats().activeSubscribers, 1);

  // Evento em tempo real entregue pelo stream
  hub.emit({
    type: 'handoff',
    severity: 'urgent',
    title: 'Urgente · Cliente VIP',
    body: 'Solicitou retorno imediato',
    sessionId: '5511977776666',
    dedupeWindowMs: 0
  });

  const streamOutput = res.bodyText();
  assert.match(streamOutput, /event: ready/);
  assert.match(streamOutput, /Evento após reconexão/);
  assert.match(streamOutput, /Urgente · Cliente VIP/);
  assert.doesNotMatch(streamOutput, /WhatsApp conectado/);

  // Fecha a conexão e valida limpeza sem vazamento de listeners
  req.emit('close');
  assert.equal(hub.stats().activeSubscribers, 0);
});

test('POST /api/dashboard/notifications/test entrega apenas para o usuário solicitante', async () => {
  const hub = createNotificationHub();
  const req = makeReq('POST', '/api/dashboard/notifications/test', {
    body: { title: 'Teste individual', body: 'OK', severity: 'success' }
  });
  const res = makeRes();

  await handleNotificationRoutes({
    req,
    res,
    u: new URL('http://localhost/api/dashboard/notifications/test'),
    authContext: { role: 'operator', userId: 'user-A' },
    hub
  });

  assert.equal(res.statusCode, 200);
  const payload = res.bodyJson();
  assert.equal(payload.ok, true);
  assert.equal(payload.event.type, 'test');

  assert.equal(hub.getRecent({ role: 'operator', userId: 'user-A' }).length, 1);
  assert.equal(hub.getRecent({ role: 'operator', userId: 'user-B' }).length, 0);
});
