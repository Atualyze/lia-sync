import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import {
  CatalogStore,
  formatCatalogPrice,
  formatItemForAI,
  normalizeFieldKey,
  parsePriceCents
} from './catalog.mjs';
import { executeToolCall, getToolExecutionPolicy, isClientToolAllowed } from './tools/index.mjs';
import { setPricingSource, setCatalogPricingSource, getAllowedPrices } from './faq.mjs';
import { filterReply } from './safety.mjs';
import { buildSystemPrompt } from './knowledge.mjs';
import { createRouter, requiredRole } from './http/router.mjs';

function createMockSupabaseClient({ enabled = true } = {}) {
  const tables = {
    catalog_field_definitions: [],
    catalog_items: []
  };
  const extractId = (query = '') => {
    const match = String(query).match(/id=eq\.([^&]+)/);
    return match ? decodeURIComponent(match[1]) : '';
  };
  return {
    enabled,
    tables,
    async select(table) {
      return (tables[table] || []).map(row => ({ ...row }));
    },
    async insert(table, rows) {
      const list = Array.isArray(rows) ? rows : [rows];
      tables[table] ??= [];
      const inserted = list.map(row => ({ ...row }));
      tables[table].push(...inserted);
      return inserted;
    },
    async patch(table, query, body) {
      const id = extractId(query);
      const list = tables[table] || [];
      const idx = list.findIndex(r => r.id === id);
      if (idx < 0) return [];
      list[idx] = { ...list[idx], ...body };
      return [{ ...list[idx] }];
    },
    async request(table, { method = 'GET', query = '' } = {}) {
      if (method === 'DELETE') {
        const id = extractId(query);
        tables[table] = (tables[table] || []).filter(r => r.id !== id);
        return null;
      }
      return this.select(table, query);
    }
  };
}

function makeMockReqRes({ method = 'GET', url = '/api/dashboard/catalog', body = null } = {}) {
  const raw = body !== null ? JSON.stringify(body) : '';
  const req = Readable.from(raw ? [Buffer.from(raw)] : []);
  req.method = method;
  req.url = url;
  req.headers = {
    host: 'localhost:3000',
    ...(body !== null ? { 'content-type': 'application/json' } : {})
  };
  let statusCode = 200;
  let headers = {};
  let payload = '';
  const res = {
    headersSent: false,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    writeHead(code, hdrs = {}) {
      statusCode = code;
      headers = { ...headers, ...hdrs };
      this.headersSent = true;
    },
    end(chunk = '') {
      payload += String(chunk || '');
      this.headersSent = true;
    }
  };
  return {
    req,
    res,
    result: () => ({
      statusCode,
      headers,
      json: payload ? JSON.parse(payload) : null
    })
  };
}

test('CatalogStore falha fechado (503) quando Supabase não está configurado — sem fallback local', async () => {
  const store = new CatalogStore({ client: null });
  assert.equal(store.enabled, false);
  assert.equal(store.persistence, 'unconfigured');

  const snapshot = await store.getSnapshot();
  assert.equal(snapshot.configured, false);
  assert.equal(snapshot.persistence, 'unconfigured');
  assert.deepEqual(snapshot.items, []);
  assert.deepEqual(snapshot.fields, []);

  await assert.rejects(
    () => store.createField({ label: 'Garantia', fieldType: 'text' }),
    err => err.code === 'catalog_persistence_unavailable' && err.statusCode === 503
  );
  await assert.rejects(
    () => store.createItem({ name: 'Consultoria', itemType: 'service', pricingMode: 'fixed', price: '200,00' }),
    err => err.code === 'catalog_persistence_unavailable' && err.statusCode === 503
  );
});

test('Helpers de catálogo normalizam chaves, preços e formatação BRL corretamente', () => {
  assert.equal(normalizeFieldKey('Prazo de Entrega!'), 'prazo_de_entrega');
  assert.equal(normalizeFieldKey('123 Cor'), 'c_123_cor');
  assert.equal(parsePriceCents('R$ 1.250,50'), 125050);
  assert.equal(parsePriceCents('299,90'), 29990);
  assert.equal(formatCatalogPrice({ pricingMode: 'fixed', priceCents: 29990, billingPeriod: 'none' }), 'R$ 299,90');
  assert.equal(formatCatalogPrice({ pricingMode: 'starting_at', priceCents: 15000, billingPeriod: 'per_session' }), 'A partir de R$ 150,00/sessão');
  assert.equal(formatCatalogPrice({ pricingMode: 'recurring', priceCents: 49700, billingPeriod: 'monthly' }), 'R$ 497,00/mês');
  assert.equal(formatCatalogPrice({ pricingMode: 'on_request', priceCents: 99900, billingPeriod: 'monthly' }), 'Sob consulta');
});

test('CatalogStore CRUD completo com campos personalizados, validação e isolamento de campos ocultos', async () => {
  const client = createMockSupabaseClient({ enabled: true });
  const store = new CatalogStore({ client });

  // Cria campo obrigatório tipo select visível na IA
  const modality = await store.createField({
    label: 'Modalidade',
    fieldType: 'select',
    appliesTo: 'service',
    options: ['Online', 'Presencial', 'Híbrido'],
    required: true,
    visibleToAi: true
  });
  assert.equal(modality.fieldKey, 'modalidade');
  assert.deepEqual(modality.options, ['Online', 'Presencial', 'Híbrido']);

  // Chave duplicada rejeitada (409)
  await assert.rejects(
    () => store.createField({ label: 'Modalidade', fieldType: 'text' }),
    err => err.code === 'duplicate_field_key' && err.statusCode === 409
  );

  // Campo select sem opções rejeitado (400)
  await assert.rejects(
    () => store.createField({ label: 'Tamanho', fieldType: 'select', options: [] }),
    err => err.code === 'invalid_catalog_field' && err.statusCode === 400
  );

  // Campo interno oculto para a IA (custo interno)
  await store.createField({
    label: 'Custo Interno',
    fieldKey: 'custo_interno',
    fieldType: 'currency',
    appliesTo: 'all',
    required: false,
    visibleToAi: false
  });

  // Campo de moeda visível para a IA (taxa de adesão)
  await store.createField({
    label: 'Taxa de Adesão',
    fieldKey: 'taxa_adesao',
    fieldType: 'currency',
    appliesTo: 'service',
    required: false,
    visibleToAi: true
  });

  // Criar serviço sem campo obrigatório 'modalidade' falha
  await assert.rejects(
    () => store.createItem({
      itemType: 'service',
      name: 'Mentoria Pro',
      pricingMode: 'recurring',
      price: '497,00',
      billingPeriod: 'monthly'
    }),
    err => err.code === 'invalid_catalog_item' && err.statusCode === 400
  );

  // Criar serviço com opção inválida falha
  await assert.rejects(
    () => store.createItem({
      itemType: 'service',
      name: 'Mentoria Pro',
      pricingMode: 'recurring',
      price: '497,00',
      billingPeriod: 'monthly',
      customFields: { modalidade: 'Telepático' }
    }),
    err => err.code === 'invalid_catalog_item' && err.statusCode === 400
  );

  // Criação válida
  const mentoria = await store.createItem({
    itemType: 'service',
    name: 'Mentoria Pro',
    category: 'Consultoria',
    sku: 'SRV-01',
    pricingMode: 'recurring',
    price: '497,00',
    billingPeriod: 'monthly',
    summary: 'Acompanhamento quinzenal para equipes comerciais.',
    tags: 'b2b, destaque',
    aiNotes: 'Inclui diagnóstico inicial.',
    customFields: {
      modalidade: 'Online',
      custo_interno: '85,00',
      taxa_adesao: '120,00'
    },
    active: true
  });
  assert.equal(mentoria.formattedPrice, 'R$ 497,00/mês');
  assert.equal(mentoria.customFields.modalidade, 'Online');

  // Produto "Sob consulta" e item inativo
  const projeto = await store.createItem({
    itemType: 'product',
    name: 'Kit Enterprise Sob Medida',
    category: 'Equipamentos',
    pricingMode: 'on_request',
    summary: 'Montado conforme demanda.',
    active: true
  });
  assert.equal(projeto.formattedPrice, 'Sob consulta');
  assert.equal(projeto.priceCents, null);

  const duplicado = await store.duplicateItem(mentoria.id);
  assert.equal(duplicado.active, false);
  assert.match(duplicado.name, /cópia/i);

  // formatItemForAI oculta custo_interno mas exibe modalidade e taxa_adesao
  const aiView = formatItemForAI(mentoria, store.fields);
  assert.equal(aiView.attributes.some(a => a.key === 'custo_interno'), false);
  assert.equal(aiView.attributes.some(a => a.key === 'modalidade' && a.value === 'Online'), true);
  assert.equal(aiView.attributes.some(a => a.key === 'taxa_adesao' && a.value === 'R$ 120,00'), true);

  // Atualiza preço do duplicado inativo para 999,00 para garantir que inativo não vaze no allowlist
  await store.updateItem(duplicado.id, { price: '999,00', active: false });

  // Allowlist de preços (faq.mjs + filterReply)
  const allowedPrices = store.getAllowedPriceStrings();
  assert.ok(allowedPrices.includes('R$ 497,00'));
  assert.ok(allowedPrices.includes('R$ 120,00'));
  assert.equal(allowedPrices.includes('R$ 85,00'), false, 'campo oculto para IA não pode entrar no allowlist');
  assert.equal(allowedPrices.includes('R$ 999,00'), false, 'item inativo não pode entrar no allowlist');

  setPricingSource(() => ({}));
  setCatalogPricingSource(() => store.getAllowedPriceStrings());
  try {
    const allowedSet = getAllowedPrices();
    assert.ok(allowedSet.has('R$497,00'));
    assert.equal(allowedSet.has('R$999,00'), false);

    const safeOfficial = filterReply('A Mentoria Pro custa R$ 497,00 por mês.', { allowedPrices: allowedSet, strictPrices: true });
    assert.equal(safeOfficial.blocked, false);

    const blockedInvented = filterReply('O Kit Enterprise custa R$ 999,00.', { allowedPrices: allowedSet, strictPrices: true });
    assert.equal(blockedInvented.blocked, true);
    assert.ok(blockedInvented.violations.includes('preco'));
  } finally {
    setPricingSource(null);
    setCatalogPricingSource(null);
  }

  // Delete item e campo
  await store.deleteItem(duplicado.id);
  const snapAfterDelete = await store.getSnapshot({ force: true });
  assert.equal(snapAfterDelete.stats.total, 2);
});

test('Ferramenta consultar_catalogo é read_only, liberada para cliente e responsável, e injeta grounding no system prompt', async () => {
  const client = createMockSupabaseClient({ enabled: true });
  const store = new CatalogStore({ client });

  await store.createItem({
    itemType: 'service',
    name: 'Limpeza de Pele Premium',
    category: 'Estética',
    pricingMode: 'fixed',
    price: '180,00',
    summary: 'Sessão completa de 60 minutos.',
    active: true
  });
  await store.createItem({
    itemType: 'service',
    name: 'Pacote Interno Descontinuado',
    category: 'Estética',
    pricingMode: 'fixed',
    price: '50,00',
    active: false
  });

  assert.equal(isClientToolAllowed('consultar_catalogo'), true);
  assert.equal(isClientToolAllowed('buscar_catalogo'), true);
  assert.equal(getToolExecutionPolicy('consultar_catalogo').mode, 'read_only');
  assert.equal(getToolExecutionPolicy('consultar_catalogo').approval, 'none');

  // Execução como cliente usando alias e sinônimo de argumento ('termo')
  const clientRes = await executeToolCall('buscar_catalogo', { termo: 'Limpeza', tipo: 'serviços' }, {
    actor: 'client',
    catalogStore: store,
    botConfig: {}
  });
  assert.equal(clientRes.success, true);
  assert.equal(clientRes.found, true);
  assert.equal(clientRes.items.length, 1);
  assert.equal(clientRes.items[0].name, 'Limpeza de Pele Premium');
  assert.equal(clientRes.items[0].officialPrice, 'R$ 180,00');

  // Itens inativos nunca são retornados
  const inactiveSearch = await executeToolCall('consultar_catalogo', { query: 'Descontinuado' }, {
    actor: 'client',
    catalogStore: store,
    botConfig: {}
  });
  assert.equal(inactiveSearch.success, true);
  assert.equal(inactiveSearch.found, false);
  assert.equal(inactiveSearch.items.length, 0);

  // System prompt recebe o bloco somente leitura do catálogo ativo
  const prompt = buildSystemPrompt({
    catalogItems: store.getPromptSnapshot(),
    botConfig: { ai: { agentMode: 'super_agente' } },
    isOwner: false
  });
  assert.match(prompt, /CATÁLOGO OFICIAL DE PRODUTOS E SERVIÇOS/);
  assert.match(prompt, /Limpeza de Pele Premium/);
  assert.match(prompt, /consultar_catalogo/);
  assert.doesNotMatch(prompt, /Descontinuado/);
});

test('Rotas HTTP do catálogo aplicam RBAC (viewer 403, operator GET 200 / POST 403, admin CRUD 201/200) e fail-closed sem DB', async () => {
  assert.equal(requiredRole('/api/dashboard/catalog', 'GET'), 'operator');
  assert.equal(requiredRole('/api/dashboard/catalog/items', 'POST'), 'admin');
  assert.equal(requiredRole('/api/dashboard/catalog/fields', 'POST'), 'admin');
  assert.equal(requiredRole('/api/dashboard/catalog/items/11111111-1111-1111-1111-111111111111', 'DELETE'), 'admin');

  const client = createMockSupabaseClient({ enabled: true });
  const catalogStore = new CatalogStore({ client });
  let currentRole = 'viewer';
  const audits = [];

  const router = createRouter({
    store: { sessions: {}, get: () => ({}) },
    f: {},
    adminConfig: { active: {} },
    auth: async () => ({ ok: true, role: currentRole, userId: 'u-1' }),
    webhookAuthorize: () => false,
    runtimeAI: () => ({}),
    faqFor: () => async () => [],
    rateMessage: '',
    schedule: () => {},
    getHumanPhone: () => '',
    getCachedInstanceOwner: () => '',
    updateInstanceOwner: async () => {},
    proxyToChatwoot: () => {},
    operationsStore: { audit: async entry => { audits.push(entry); } },
    catalogStore
  });

  // Viewer bloqueado no GET
  currentRole = 'viewer';
  let call = makeMockReqRes({ method: 'GET', url: '/api/dashboard/catalog' });
  await router(call.req, call.res);
  assert.equal(call.result().statusCode, 403);

  // Operator lê (200), mas não escreve (403)
  currentRole = 'operator';
  call = makeMockReqRes({ method: 'GET', url: '/api/dashboard/catalog' });
  await router(call.req, call.res);
  assert.equal(call.result().statusCode, 200);
  assert.equal(call.result().json.configured, true);

  call = makeMockReqRes({
    method: 'POST',
    url: '/api/dashboard/catalog/items',
    body: { name: 'Item Operador', itemType: 'service', pricingMode: 'fixed', price: '100,00' }
  });
  await router(call.req, call.res);
  assert.equal(call.result().statusCode, 403);

  // Admin cria campo + cria item + edita + duplica + exclui
  currentRole = 'admin';
  call = makeMockReqRes({
    method: 'POST',
    url: '/api/dashboard/catalog/fields',
    body: { label: 'Garantia', fieldType: 'text', appliesTo: 'product', visibleToAi: true }
  });
  await router(call.req, call.res);
  assert.equal(call.result().statusCode, 201);
  const fieldId = call.result().json.field.id;

  call = makeMockReqRes({
    method: 'POST',
    url: '/api/dashboard/catalog/items',
    body: {
      itemType: 'product',
      name: 'Scanner Óptico',
      category: 'Hardware',
      pricingMode: 'fixed',
      price: '1290,00',
      customFields: { garantia: '12 meses' }
    }
  });
  await router(call.req, call.res);
  assert.equal(call.result().statusCode, 201);
  const itemId = call.result().json.item.id;
  assert.equal(call.result().json.item.formattedPrice, 'R$ 1.290,00');

  call = makeMockReqRes({
    method: 'PATCH',
    url: `/api/dashboard/catalog/items/${itemId}`,
    body: { price: '1390,00' }
  });
  await router(call.req, call.res);
  assert.equal(call.result().statusCode, 200);
  assert.equal(call.result().json.item.formattedPrice, 'R$ 1.390,00');

  call = makeMockReqRes({
    method: 'POST',
    url: `/api/dashboard/catalog/items/${itemId}/duplicate`
  });
  await router(call.req, call.res);
  assert.equal(call.result().statusCode, 201);
  const copyId = call.result().json.item.id;

  call = makeMockReqRes({ method: 'DELETE', url: `/api/dashboard/catalog/items/${copyId}` });
  await router(call.req, call.res);
  assert.equal(call.result().statusCode, 200);

  call = makeMockReqRes({ method: 'DELETE', url: `/api/dashboard/catalog/fields/${fieldId}` });
  await router(call.req, call.res);
  assert.equal(call.result().statusCode, 200);

  assert.ok(audits.some(a => a.action === 'catalog_item_created'));
  assert.ok(audits.some(a => a.action === 'catalog_field_created'));

  // Sem Supabase configurado, mutação admin falha fechado (503)
  const unconfiguredRouter = createRouter({
    store: { sessions: {}, get: () => ({}) },
    f: {},
    adminConfig: { active: {} },
    auth: async () => ({ ok: true, role: 'admin', userId: 'u-1' }),
    webhookAuthorize: () => false,
    runtimeAI: () => ({}),
    faqFor: () => async () => [],
    rateMessage: '',
    schedule: () => {},
    getHumanPhone: () => '',
    getCachedInstanceOwner: () => '',
    updateInstanceOwner: async () => {},
    proxyToChatwoot: () => {},
    catalogStore: new CatalogStore({ client: null })
  });
  call = makeMockReqRes({
    method: 'POST',
    url: '/api/dashboard/catalog/items',
    body: { name: 'Sem Banco', itemType: 'service', pricingMode: 'on_request' }
  });
  await unconfiguredRouter(call.req, call.res);
  assert.equal(call.result().statusCode, 503);
  assert.equal(call.result().json.error, 'catalog_persistence_unavailable');
});
