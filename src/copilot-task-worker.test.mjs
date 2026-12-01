import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import test from 'node:test';
import { CopilotTaskStore } from './copilot-tasks.mjs';
import { createCopilotTaskWorker, isBackgroundCopilotTool } from './copilot-task-worker.mjs';

test('worker executa consulta permitida em segundo plano e notifica o resultado', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lia-copilot-worker-'));
  const session = { history: [] };
  const sent = [];
  try {
    const taskStore = new CopilotTaskStore({
      filePath: path.join(dir, 'tasks.json'),
      logger: { warn() {}, error() {} }
    });
    await taskStore.load();
    await taskStore.enqueue({
      taskKey: 'copilot:worker-test',
      ownerKey: 'owner_self',
      targetPhone: '5588999999999',
      actorLabel: 'responsável',
      requestSummary: 'Pesquisar um assunto',
      steps: [{ name: 'consultar_web', args: { query: 'assunto' } }],
      retryPolicy: 'read_only'
    });
    const worker = createCopilotTaskWorker({
      taskStore,
      store: {
        get: () => session,
        markDirty() {},
        flush: async () => {}
      },
      ai: { askAI: async () => ({ reply: 'Encontrei informações relevantes.' }) },
      getBotConfig: () => ({}),
      sendText: async (target, message) => { sent.push({ target, message }); },
      getHumanPhone: () => '5588999999999',
      logger: { error() {} },
      execute: async name => {
        assert.equal(name, 'consultar_web');
        return { success: true, sources: [{ title: 'Fonte', url: 'https://example.com' }] };
      }
    });

    assert.equal(await worker.runOnce(), true); // executa e conclui a tarefa
    assert.equal(await worker.runOnce(), true); // reivindica e envia a notificação pendente
    assert.equal(sent.length, 1);
    assert.equal(sent[0].target, '5588999999999');
    assert.match(sent[0].message, /informações relevantes/i);
    assert.equal(session.history.length, 1);
    const latest = await taskStore.getLatest('owner_self');
    assert.equal(latest.status, 'succeeded');
    assert.equal(latest.notificationStatus, 'sent');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('somente consultas explicitamente permitidas entram no worker', () => {
  assert.equal(isBackgroundCopilotTool('consultar_web'), true);
  assert.equal(isBackgroundCopilotTool('consultar_contato_ou_lead'), true);
  assert.equal(isBackgroundCopilotTool('consultar_planilha_google', { acao: 'buscar_linhas' }), true);
  assert.equal(isBackgroundCopilotTool('consultar_planilha_google', { acao: 'adicionar_linha' }), false);
  assert.equal(isBackgroundCopilotTool('gerenciar_drive_google', { acao: 'buscar_arquivo' }), true);
  assert.equal(isBackgroundCopilotTool('gerenciar_drive_google', { acao: 'enviar_arquivo_whatsapp' }), false);
  assert.equal(isBackgroundCopilotTool('gerenciar_agenda_google', { action: 'listar_eventos' }), true);
  assert.equal(isBackgroundCopilotTool('gerenciar_agenda_google', { action: 'criar_evento' }), false);
  assert.equal(isBackgroundCopilotTool('enviar_mensagem_contato'), false);
  assert.equal(isBackgroundCopilotTool('atualizar_dados_crm'), false);
  assert.equal(isBackgroundCopilotTool('gerenciar_cobranca_pagamento'), false);
  assert.equal(isBackgroundCopilotTool('gerenciar_cobranca_pagamento', { acao: 'criar_checkout' }), false);
  assert.equal(isBackgroundCopilotTool('gerenciar_cobranca_pagamento', { acao: 'verificar_pagamento' }), true);
});


test('worker informa falha terminal e não deixa a tarefa silenciosa', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lia-copilot-worker-failure-'));
  const sent = [];
  try {
    const taskStore = new CopilotTaskStore({
      filePath: path.join(dir, 'tasks.json'),
      logger: { warn() {}, error() {} }
    });
    await taskStore.load();
    await taskStore.enqueue({
      taskKey: 'copilot:worker-failure',
      ownerKey: 'owner_self',
      targetPhone: '5588999999999',
      requestSummary: 'Pesquisar um assunto',
      steps: [{ name: 'consultar_web', args: { query: 'assunto' } }],
      retryPolicy: 'read_only'
    });
    const worker = createCopilotTaskWorker({
      taskStore,
      store: { get: () => ({ history: [] }), markDirty() {}, flush: async () => {} },
      getBotConfig: () => ({}),
      sendText: async (target, message) => { sent.push({ target, message }); },
      getHumanPhone: () => '5588999999999',
      logger: { error() {} },
      execute: async () => ({ success: false, error: 'source_timeout' })
    });

    assert.equal(await worker.runOnce(), false);
    assert.equal(await worker.runOnce(), true);
    assert.equal(sent.length, 1);
    assert.match(sent[0].message, /não foi concluída/i);
    const latest = await taskStore.getLatest('owner_self');
    assert.equal(latest.status, 'failed');
    assert.equal(latest.notificationStatus, 'sent');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});


test('worker interrompe cadeia quando a primeira consulta não encontra correspondência', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lia-copilot-worker-no-match-'));
  const sent = [];
  const executed = [];
  try {
    const taskStore = new CopilotTaskStore({
      filePath: path.join(dir, 'tasks.json'),
      logger: { warn() {}, error() {} }
    });
    await taskStore.load();
    await taskStore.enqueue({
      taskKey: 'copilot:worker-no-match',
      ownerKey: 'owner_self',
      targetPhone: '5588999999999',
      requestSummary: 'Consultar contato e depois pesquisar',
      steps: [
        { name: 'consultar_contato_ou_lead', args: { phone: '5588999999999' } },
        { name: 'consultar_web', args: { query: 'assunto relacionado' } }
      ],
      retryPolicy: 'read_only'
    });
    const worker = createCopilotTaskWorker({
      taskStore,
      store: { get: () => ({ history: [] }), markDirty() {}, flush: async () => {} },
      getBotConfig: () => ({}),
      sendText: async (target, message) => { sent.push(message); },
      getHumanPhone: () => '5588999999999',
      logger: { error() {} },
      execute: async name => {
        executed.push(name);
        return { success: true, found: false };
      }
    });

    assert.equal(await worker.runOnce(), false);
    assert.equal(await worker.runOnce(), true);
    assert.deepEqual(executed, ['consultar_contato_ou_lead']);
    assert.match(sent[0], /não encontrei um registro correspondente/i);
    assert.equal((await taskStore.getLatest('owner_self')).status, 'failed');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});


test('worker bloqueia plano Pix com mais de uma etapa antes de qualquer chamada', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lia-copilot-worker-pix-chain-'));
  const sent = [];
  const executed = [];
  try {
    const taskStore = new CopilotTaskStore({
      filePath: path.join(dir, 'tasks.json'),
      logger: { warn() {}, error() {} }
    });
    await taskStore.load();
    await taskStore.enqueue({
      taskKey: 'copilot:pix-chain',
      ownerKey: 'owner_self',
      targetPhone: '5588999999999',
      requestSummary: 'Gerar Pix e pesquisar',
      steps: [
        { name: 'gerenciar_cobranca_pagamento', args: { valor: 20, descricao: 'teste', enviarWhatsApp: false } },
        { name: 'consultar_web', args: { query: 'teste' } }
      ],
      retryPolicy: 'never'
    });
    const worker = createCopilotTaskWorker({
      taskStore,
      store: { get: () => ({ history: [] }), markDirty() {}, flush: async () => {} },
      getBotConfig: () => ({ tools: { enabled: { gerenciar_cobranca_pagamento: true } } }),
      sendText: async (target, message) => { sent.push(message); },
      getHumanPhone: () => '5588999999999',
      logger: { error() {} },
      execute: async name => { executed.push(name); return { success: true }; }
    });

    assert.equal(await worker.runOnce(), false);
    assert.equal(await worker.runOnce(), true);
    assert.deepEqual(executed, []);
    assert.match(sent[0], /precisa ser uma tarefa isolada/i);
    assert.equal((await taskStore.getLatest('owner_self')).status, 'failed');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('worker expõe motivo estruturado em falha de consultar_web e fallbackSummary preserva texto + uri', async () => {
  const { getCopilotToolRecovery } = await import('./flow/copilot-tool-plan.mjs');
  const recovery = getCopilotToolRecovery('consultar_web', {
    success: false,
    error: { code: 'WEB_SEARCH_TIMEOUT', message: 'A pesquisa web excedeu o tempo limite.' }
  });
  assert.equal(recovery.action, 'retry_after_review');

  const dir = await mkdtemp(path.join(os.tmpdir(), 'lia-copilot-worker-web-'));
  const sent = [];
  const warnings = [];
  try {
    const taskStore = new CopilotTaskStore({
      filePath: path.join(dir, 'tasks.json'),
      logger: { warn() {}, error() {} }
    });
    await taskStore.load();

    // 1) Falha estruturada exibe motivo real e registra log sanitizado
    await taskStore.enqueue({
      taskKey: 'copilot:web-err',
      ownerKey: 'owner_self',
      targetPhone: '5588999999999',
      requestSummary: 'Pesquisar Selic',
      steps: [{ name: 'consultar_web', args: { query: 'selic hoje' } }],
      retryPolicy: 'read_only'
    });
    const failWorker = createCopilotTaskWorker({
      taskStore,
      store: { get: () => ({ history: [] }), markDirty() {}, flush: async () => {} },
      getBotConfig: () => ({}),
      sendText: async (_target, message) => { sent.push(message); },
      getHumanPhone: () => '5588999999999',
      logger: { warn(msg) { warnings.push(msg); }, error() {} },
      execute: async () => ({
        success: false,
        error: { code: 'WEB_SEARCH_RATE_LIMIT', message: 'Limite de requisições da pesquisa web atingido.' }
      })
    });
    assert.equal(await failWorker.runOnce(), false);
    assert.equal(await failWorker.runOnce(), true);
    assert.match(sent[0], /não foi concluída/i);
    assert.match(sent[0], /Limite de requisições da pesquisa web atingido/i);
    assert.equal(warnings.some(line => line.includes('WEB_SEARCH_RATE_LIMIT')), true);

    // 2) Sucesso sem ai.askAI usa fallbackSummary preservando text + source.uri
    await taskStore.enqueue({
      taskKey: 'copilot:web-ok-fallback',
      ownerKey: 'owner_self',
      targetPhone: '5588999999999',
      requestSummary: 'Pesquisar dólar',
      steps: [{ name: 'consultar_web', args: { query: 'dólar hoje' } }],
      retryPolicy: 'read_only'
    });
    const okWorker = createCopilotTaskWorker({
      taskStore,
      store: { get: () => ({ history: [] }), markDirty() {}, flush: async () => {} },
      ai: {},
      getBotConfig: () => ({}),
      sendText: async (_target, message) => { sent.push(message); },
      getHumanPhone: () => '5588999999999',
      logger: { warn() {}, error() {} },
      execute: async () => ({
        success: true,
        text: 'Dólar comercial hoje a R$ 5,70.',
        sources: [{ title: 'Banco Central', uri: 'https://www.bcb.gov.br/cotacao' }]
      })
    });
    assert.equal(await okWorker.runOnce(), true);
    assert.equal(await okWorker.runOnce(), true);
    assert.match(sent[1], /5,70/);
    assert.match(sent[1], /https:\/\/www\.bcb\.gov\.br\/cotacao/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

