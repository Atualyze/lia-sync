import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { FinanceStore, parseMoneyToCents, formatBrlFromCents } from './finance.mjs';
import { handleFinanceRoutes } from './http/finance-routes.mjs';
import { toolGerenciarCobrancaPagamento, InfinitePayOrderStore } from './tools/gerenciar_cobranca_pagamento.mjs';
import { processInfinitePayWebhook } from './http/infinitepay-webhook.mjs';

async function tempFinanceFile(name = 'finance.json') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lia-finance-test-'));
  return { dir, filePath: path.join(dir, name) };
}

function mockReqRes(method, rawUrl, bodyObj = null) {
  const payload = bodyObj !== null ? JSON.stringify(bodyObj) : '';
  const req = Readable.from(payload ? [Buffer.from(payload, 'utf8')] : []);
  req.method = method;
  req.url = rawUrl;
  req.headers = { 'content-type': 'application/json' };
  const state = { status: 200, headers: {}, body: '' };
  const res = {
    writeHead(code, headers = {}) {
      state.status = code;
      state.headers = headers;
    },
    end(chunk = '') {
      state.body += String(chunk || '');
    }
  };
  return { req, res, u: new URL(rawUrl, 'http://localhost'), state };
}

test('FinanceStore persiste em tabelas Supabase, reconcilia pedidos e evita duplicação no CRM Ganho', async () => {
  const { dir, filePath } = await tempFinanceFile();
  try {
    const dbTables = {
      finance_entries: new Map(),
      finance_settings: new Map(),
      payment_orders: [
        {
          order_nsu: 'ORD-EXIST-1',
          status: 'paid',
          phone: '5511999991111',
          client_name: 'Carlos Silva',
          payment_method: 'checkout',
          amount_cents: 45000,
          paid_amount_cents: 45000,
          description: 'Setup Inicial',
          checkout_url: 'https://checkout.infinitepay.io/c/ord-exist-1',
          created_at: '2026-11-10T10:00:00.000Z',
          paid_at: '2026-11-10T12:00:00.000Z'
        }
      ]
    };

    const fakeClient = {
      enabled: true,
      async select(table) {
        if (table === 'finance_entries') return [...dbTables.finance_entries.values()];
        if (table === 'finance_settings') return [...dbTables.finance_settings.values()];
        if (table === 'payment_orders') return dbTables.payment_orders;
        return [];
      },
      async upsert(table, rows) {
        for (const r of rows) {
          if (table === 'finance_entries') dbTables.finance_entries.set(r.id, r);
          if (table === 'finance_settings') dbTables.finance_settings.set(r.id, r);
        }
        return rows;
      },
      async delete(table, query) {
        const id = decodeURIComponent(String(query || '').replace(/^id=eq\./, ''));
        if (table === 'finance_entries') dbTables.finance_entries.delete(id);
      }
    };

    const fixedNow = () => Date.parse('2026-11-20T14:00:00.000Z');
    const store = new FinanceStore(filePath, { client: fakeClient, now: fixedNow });
    await store.load();

    assert.equal(store.persistenceMode, 'supabase_tables');
    const synced = store.findByOrderNsu('ORD-EXIST-1');
    assert.ok(synced, 'deve importar pedido payment_orders já existente');
    assert.equal(synced.status, 'paid');
    assert.equal(synced.amountCents, 45000);

    // Lead ganho no CRM: idempotente via crmDealKey
    const won1 = await store.ensureReceivableForWonDeal({
      phone: '5511988887777',
      clientName: 'Ana Souza',
      dealValue: 1200
    });
    assert.equal(won1.created, true);
    assert.equal(won1.entry.amountCents, 120000);
    assert.equal(won1.entry.dueDate, '2026-11-23');
    assert.equal(dbTables.finance_entries.has(won1.entry.id), true);

    const won2 = await store.ensureReceivableForWonDeal({
      phone: '5511988887777',
      clientName: 'Ana Souza',
      dealValue: 1200
    });
    assert.equal(won2.created, false);
    assert.equal(won2.duplicate, true);
    assert.equal(won2.entry.id, won1.entry.id);

    // Despesa + cálculo de resumo e ROI de IA
    await store.create({
      entryType: 'expense',
      title: 'Servidor VPS',
      category: 'infraestrutura',
      amountCents: 10000,
      status: 'paid',
      dueDate: '2026-11-15'
    });

    const summary = store.computeSummary({
      month: '2026-11',
      aiCostUsd: 5.0, // $5 * R$5.80 = R$29,00 (2900 cents)
      aiByProviderModel: [{ provider: 'gemini', model: 'gemini-2.5-flash', calls: 120, estimatedCostUsd: 5.0 }]
    });

    assert.equal(summary.receivedCents, 45000);
    assert.equal(summary.pendingCents, 120000);
    assert.equal(summary.expensesTotalCents, 10000);
    assert.equal(summary.aiCostBrlCents, 2900);
    assert.equal(summary.netBalanceCents, 45000 - 10000 - 2900);
    assert.equal(summary.aiRoiMultiple, Math.round((45000 / 2900) * 10) / 10);
    assert.equal(summary.monthlySeries.length, 6);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('FinanceStore cai graciosamente para runtime_projections quando tabela SQL ainda não existe', async () => {
  const { dir, filePath } = await tempFinanceFile();
  try {
    let savedProjection = null;
    const missingTableClient = {
      enabled: true,
      async select(table) {
        if (table === 'finance_entries' || table === 'finance_settings') {
          throw new Error('PGRST205: Could not find the table public.finance_entries');
        }
        if (table === 'runtime_projections') return [];
        return [];
      },
      async upsert(table, rows) {
        if (table === 'runtime_projections') savedProjection = rows[0];
        return rows;
      }
    };
    const store = new FinanceStore(filePath, { client: missingTableClient });
    await store.load();
    assert.equal(store.persistenceMode, 'runtime_projection');

    await store.create({ title: 'Consultoria', amountCents: 30000, dueDate: '2026-11-25' });
    assert.ok(savedProjection);
    assert.equal(savedProjection.key, 'finance_state');
    assert.equal(savedProjection.payload.entries.length, 1);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('FinanceStore neutraliza fórmulas no CSV e respeita supressão/horário/sim: nos lembretes', async () => {
  const { dir, filePath } = await tempFinanceFile();
  try {
    const fixedNow = () => Date.parse('2026-11-20T14:00:00.000Z'); // 11:00 America/Sao_Paulo (sexta)
    const store = new FinanceStore(filePath, { now: fixedNow });
    await store.load();

    await store.create({ title: '=CMD() Teste', amountCents: 15000, dueDate: '2026-11-20', phone: '5511977771111', clientName: 'Maria' });
    await store.create({ title: 'Suprimido', amountCents: 10000, dueDate: '2026-11-20', phone: '5511977772222', clientName: 'Bloqueado' });
    await store.create({ title: 'Simulação', amountCents: 10000, dueDate: '2026-11-20', phone: 'sim:5511977773333', clientName: 'Sim' });

    const csv = store.toCsv();
    assert.ok(csv.includes('"\'=CMD() Teste"'), 'deve neutralizar célula iniciada com =');

    // Desativado por padrão
    const sentMessages = [];
    const resDisabled = await store.runDueDateReminders({
      sendText: async (p, msg) => sentMessages.push({ p, msg })
    });
    assert.equal(resDisabled.skipped, 'disabled');
    assert.equal(sentMessages.length, 0);

    // Ativa lembretes
    await store.updateSettings({ whatsappReminderEnabled: true, reminderOnDueDate: true });
    const resEnabled = await store.runDueDateReminders({
      sendText: async (p, msg) => sentMessages.push({ p, msg }),
      operationsStore: { isSuppressed: async (p) => p === '5511977772222' },
      botConfig: { business: { hoursConfig: { enabled: true, timezone: 'America/Sao_Paulo', start: '08:00', end: '18:00', weekdays: [1, 2, 3, 4, 5] } } }
    });
    assert.equal(resEnabled.sent, 1);
    assert.equal(sentMessages.length, 1);
    assert.equal(sentMessages[0].p, '5511977771111');
    assert.equal(typeof sentMessages[0].msg, 'string');
    assert.ok(sentMessages[0].msg.includes('150,00'));

    // Segunda execução no mesmo dia não duplica
    const resDedup = await store.runDueDateReminders({
      sendText: async (p, msg) => sentMessages.push({ p, msg }),
      operationsStore: { isSuppressed: async (p) => p === '5511977772222' }
    });
    assert.equal(resDedup.sent, 0);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('handleFinanceRoutes aplica RBAC (operator vs admin), baixa e reconciliação de pagamento', async () => {
  const { dir, filePath } = await tempFinanceFile();
  try {
    const financeStore = new FinanceStore(filePath);
    await financeStore.load();

    // Operator NÃO pode lançar despesa
    const opExp = mockReqRes('POST', '/api/dashboard/finance/entries', {
      entryType: 'expense',
      title: 'Tráfego',
      amount: '500,00'
    });
    await handleFinanceRoutes({ ...opExp, financeStore, authContext: { role: 'operator' } });
    assert.equal(opExp.state.status, 403);

    // Operator PODE criar recebível
    const opRec = mockReqRes('POST', '/api/dashboard/finance/entries', {
      entryType: 'receivable',
      title: 'Projeto Website',
      amount: '2500,00',
      phone: '5511966665555',
      clientName: 'João'
    });
    await handleFinanceRoutes({ ...opRec, financeStore, authContext: { role: 'operator' } });
    assert.equal(opRec.state.status, 201);
    const created = JSON.parse(opRec.state.body).entry;
    assert.equal(created.amountCents, 250000);

    // Operator NÃO pode excluir lançamento
    const opDel = mockReqRes('DELETE', `/api/dashboard/finance/entries/${created.id}`);
    await handleFinanceRoutes({ ...opDel, financeStore, authContext: { role: 'operator' } });
    assert.equal(opDel.state.status, 403);

    // Operator PODE dar baixa em recebível
    const opPay = mockReqRes('POST', `/api/dashboard/finance/entries/${created.id}/mark-paid`, {});
    await handleFinanceRoutes({ ...opPay, financeStore, authContext: { role: 'operator' } });
    assert.equal(opPay.state.status, 200);
    assert.equal(JSON.parse(opPay.state.body).entry.status, 'paid');

    // Admin PODE lançar despesa e salvar configurações
    const admExp = mockReqRes('POST', '/api/dashboard/finance/entries', {
      entryType: 'expense',
      title: 'Meta Ads',
      amount: '800,00'
    });
    await handleFinanceRoutes({ ...admExp, financeStore, authContext: { role: 'admin' } });
    assert.equal(admExp.state.status, 201);

    const admSet = mockReqRes('PUT', '/api/dashboard/finance/settings', { usdToBrlRate: 6.1, defaultDueDays: 5 });
    await handleFinanceRoutes({ ...admSet, financeStore, authContext: { role: 'admin' } });
    assert.equal(admSet.state.status, 200);
    assert.equal(JSON.parse(admSet.state.body).settings.usdToBrlRate, 6.1);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('toolGerenciarCobrancaPagamento isola cobranças por telefone para clientes e concilia webhook InfinitePay', async () => {
  const { dir, filePath } = await tempFinanceFile();
  try {
    const financeStore = new FinanceStore(filePath);
    await financeStore.load();
    const orderStore = new InfinitePayOrderStore(path.join(dir, 'orders.json'));

    await financeStore.create({ title: 'Plano Cliente A', amountCents: 19900, phone: '5511911110001', clientName: 'Cliente A' });
    await financeStore.create({ title: 'Plano Cliente B', amountCents: 39900, phone: '5511911110002', clientName: 'Cliente B' });
    await financeStore.create({ entryType: 'expense', title: 'Despesa Secreta', amountCents: 50000 });

    // Cliente A só enxerga a própria cobrança (nunca Cliente B nem despesas)
    const clientView = await toolGerenciarCobrancaPagamento.execute(
      { acao: 'consultar_cobrancas' },
      { actor: 'client', phone: '5511911110001', financeStore }
    );
    assert.equal(clientView.success, true);
    assert.equal(clientView.total, 1);
    assert.equal(clientView.cobrancas[0].titulo, 'Plano Cliente A');
    assert.equal(clientView.resumo, undefined);

    // Cliente NÃO pode registrar cobrança manual
    const blockedReg = await toolGerenciarCobrancaPagamento.execute(
      { acao: 'registrar_cobranca', valor: 100, descricao: 'Teste' },
      { actor: 'client', phone: '5511911110001', financeStore }
    );
    assert.equal(blockedReg.success, false);
    assert.equal(blockedReg.error, 'owner_only');

    // Dono vê resumo + todas as cobranças
    const ownerView = await toolGerenciarCobrancaPagamento.execute(
      { acao: 'consultar_cobrancas' },
      { actor: 'owner', financeStore }
    );
    assert.equal(ownerView.success, true);
    assert.equal(ownerView.total, 2);
    assert.equal(typeof ownerView.resumo.aReceber, 'number');

    // Webhook InfinitePay verificado concilia automaticamente no FinanceStore
    orderStore.recordOrder({
      orderNsu: 'LIA-HOOK-1',
      handle: 'minhaloja',
      amountCents: 29900,
      phone: '5511911110001',
      clientName: 'Cliente A',
      description: 'Assinatura Pro'
    });
    const wh = await processInfinitePayWebhook({
      payload: { order_nsu: 'LIA-HOOK-1', transaction_nsu: 'TX-1', slug: 'slg-1' },
      orderStore,
      financeStore,
      sendText: async () => {},
      checkPayment: async () => ({ paid: true, paidAmount: 29900, captureMethod: 'pix' })
    });
    assert.equal(wh.status, 200);
    await wh.backgroundTask;

    const reconciled = financeStore.findByOrderNsu('LIA-HOOK-1');
    assert.ok(reconciled);
    assert.equal(reconciled.status, 'paid');
    assert.equal(reconciled.paidAmountCents, 29900);
    assert.equal(parseMoneyToCents('1.250,50'), 125050);
    assert.equal(formatBrlFromCents(125050).replace(/\s/g, ' '), 'R$ 1.250,50');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
