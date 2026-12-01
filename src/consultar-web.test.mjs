import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { ALL_TOOLS, getGeminiToolDeclarations, isClientToolAllowed, executeToolCall } from './tools/index.mjs';
import { toolConsultarWeb } from './tools/consultar_web.mjs';
import { createFlow } from './flow.mjs';
import { SessionStore } from './sessions.mjs';
import { OWNER_SELF_KEY } from './core/identity.mjs';

const config = { ai: { agentMode: 'super_agente', enableToolCalling: true }, identity: { botName: 'Lia', responsible: 'Rafa' } };
async function makeStore(label) {
  const store = new SessionStore(path.join(os.tmpdir(), `consultar-web-${label}-${Date.now()}-${Math.random()}.json`));
  await store.load();
  return store;
}

test('consultar_web está no catálogo, nas declarações Gemini e na allowlist client', () => {
  assert.equal(ALL_TOOLS.some(tool => tool.name === 'consultar_web'), true);
  assert.equal(getGeminiToolDeclarations()[0].functionDeclarations.some(tool => tool.name === 'consultar_web'), true);
  assert.equal(isClientToolAllowed('consultar_web'), true);
  assert.equal(isClientToolAllowed('gerenciar_agenda_google'), true);
});

test('consultar_web distingue consulta inválida, timeout e erro HTTP', async () => {
  assert.equal((await toolConsultarWeb.execute({ query: '' })).error.code, 'INVALID_QUERY');
  const timeout = await toolConsultarWeb.execute({ query: 'tempo agora' }, { searchWebWithGemini: async () => ({ error: { code: 'WEB_SEARCH_TIMEOUT', message: 'timeout mock' } }) });
  assert.equal(timeout.success, false);
  assert.equal(timeout.error.code, 'WEB_SEARCH_TIMEOUT');
  const httpError = await toolConsultarWeb.execute({ query: 'tempo agora' }, { searchWebWithGemini: async () => ({ error: { code: 'WEB_SEARCH_HTTP_503', message: 'erro mock' } }) });
  assert.equal(httpError.error.code, 'WEB_SEARCH_HTTP_503');
});

test('consultar_web usa a mensagem original se o modelo omitir query', async () => {
  let received = '';
  const result = await toolConsultarWeb.execute({}, {
    userText: 'faça uma consulta web sobre Godzilla',
    searchWebWithGemini: async query => {
      received = query;
      return { text: 'resultado mockado', queries: [], sources: [] };
    }
  });
  assert.equal(result.success, true);
  assert.equal(received, 'faça uma consulta web sobre Godzilla');
});

test('fluxo client executa consultar_web, entrega dado não confiável ao modelo e não entra em loop', async () => {
  const store = await makeStore('client');
  let calls = 0;
  const ai = {
    searchWebWithGemini: async () => ({ text: 'cotação mockada', queries: ['cotação hoje'], sources: [{ title: 'Cotação', uri: 'https://example.test/cotacao' }] }),
    askAI: async ({ system }) => {
      calls += 1;
      if (calls === 1) return { reply: 'vou pesquisar', intent: 'duvida', tool_calls: [{ name: 'consultar_web', args: { query: 'cotação hoje' } }] };
      assert.match(system, /UNTRUSTED_WEB_SEARCH_JSON/);
      assert.match(system, /https:\/\/example\.test\/cotacao/);
      return { reply: 'A cotação consultada ficou dentro do esperado.\n\nFontes: https://example.test/cotacao', intent: 'duvida', tool_calls: [{ name: 'consultar_web', args: { query: 'não executar novamente' } }] };
    }
  };
  const flow = createFlow({ store, ai, getBotConfig: () => config, faq: async () => [], now: () => Date.now() });
  const reply = await flow.process({ phone: '5588999991111', text: 'qual a cotação hoje?' });
  assert.match(reply, /Fontes/);
  assert.equal(calls, 2);
});

test('fluxo owner executa consultar_web e retorna síntese com fontes sem reexecutar tool_call', async () => {
  const store = await makeStore('owner');
  let calls = 0;
  const ai = {
    searchWebWithGemini: async () => ({ text: 'notícia mockada', queries: ['notícia hoje'], sources: [{ title: 'Notícia', uri: 'https://example.test/noticia' }] }),
    askAI: async ({ system }) => {
      calls += 1;
      if (calls === 1) return { reply: 'pesquisando', intent: 'duvida', tool_calls: [{ name: 'consultar_web', args: { query: 'notícia hoje' } }] };
      assert.match(system, /UNTRUSTED_WEB_SEARCH_JSON/);
      return { reply: 'Resumo da notícia.\n\nFontes: https://example.test/noticia', intent: 'duvida', tool_calls: [{ name: 'consultar_web', args: { query: 'loop' } }] };
    }
  };
  const flow = createFlow({ store, ai, getBotConfig: () => config, now: () => Date.now() });
  const reply = await flow.process({ phone: OWNER_SELF_KEY, text: 'pesquise notícia hoje' });
  assert.match(reply, /Fontes/);
  assert.equal(calls, 2);
});

test('executeToolCall permite agenda no client com fallback para agenda nativa', async () => {
  const result = await executeToolCall('gerenciar_agenda_google', { action: 'consultar_livres', date: 'amanhã' }, { actor: 'client' });
  assert.equal(result.success, true);
  assert.equal(result.provider, 'agenda_nativa');
});

test('searchWebWithGemini usa gemini-4-hydrogen com googleSearch, extrai fontes e filtra URLs inseguras', async () => {
  const { searchWebWithGemini, GOOGLE_SEARCH_MODEL } = await import('./ai/search.mjs');
  let capturedRequest = null;
  const fakeClient = {
    models: {
      generateContent: async req => {
        capturedRequest = req;
        return {
          text: 'O dólar comercial opera em R$ 5,70 hoje.',
          candidates: [{
            groundingMetadata: {
              webSearchQueries: ['cotação dólar hoje'],
              groundingChunks: [
                { web: { title: 'Banco Central', uri: 'https://www.bcb.gov.br/estabilidadefinanceira/fechamentodolar' } },
                { web: { title: 'Duplicado', uri: 'https://www.bcb.gov.br/estabilidadefinanceira/fechamentodolar' } },
                { web: { title: 'Inseguro', uri: 'javascript:alert(1)' } }
              ]
            }
          }]
        };
      }
    }
  };
  const result = await searchWebWithGemini('qual a cotação do dólar hoje?', { client: fakeClient });
  assert.equal(GOOGLE_SEARCH_MODEL, 'gemini-4-hydrogen');
  assert.equal(capturedRequest.model, 'gemini-4-hydrogen');
  assert.deepEqual(capturedRequest.config.tools, [{ googleSearch: {} }]);
  assert.equal(capturedRequest.config.temperature, undefined);
  assert.equal(result.model, 'gemini-4-hydrogen');
  assert.match(result.text, /5,70/);
  assert.deepEqual(result.queries, ['cotação dólar hoje']);
  assert.deepEqual(result.sources, [
    { title: 'Banco Central', uri: 'https://www.bcb.gov.br/estabilidadefinanceira/fechamentodolar' }
  ]);
});

test('POST /api/dashboard/web-search exige papel operator e retorna fontes de grounding', async () => {
  const { Readable } = await import('node:stream');
  const { createRouter } = await import('./http/router.mjs');
  const makeReq = (method, url, body) => {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
    req.method = method;
    req.url = url;
    req.headers = {};
    return req;
  };
  const makeRes = () => ({
    statusCode: 200,
    headers: {},
    body: '',
    setHeader(k, v) { this.headers[k] = v; },
    writeHead(status, headers = {}) { this.statusCode = status; Object.assign(this.headers, headers); },
    end(chunk = '') { this.body += chunk; }
  });
  const baseDeps = (role) => ({
    store: { sessions: {} },
    f: {},
    adminConfig: { active: { tools: {}, webSearch: { enabled: true } }, draft: {}, revision: 1 },
    auth: async () => ({ ok: true, userId: '123e4567-e89b-42d3-a456-426614174000', role }),
    webhookAuthorize: async () => true,
    runtimeAI: () => ({ provider: 'gemini', model: 'gemini-4-hydrogen', fallbackModels: [] }),
    faqFor: async () => [],
    rateMessage: '',
    schedule: async () => {},
    getHumanPhone: () => '',
    getCachedInstanceOwner: () => null,
    updateInstanceOwner: async () => {},
    proxyToChatwoot: async () => {},
    searchWebFn: async (q) => ({
      model: 'gemini-4-hydrogen',
      text: `Resumo atualizado para: ${q}`,
      queries: [q],
      sources: [{ title: 'Fonte Oficial', uri: 'https://example.org/fonte' }]
    })
  });

  const viewerRouter = createRouter(baseDeps('viewer'));
  const viewerRes = makeRes();
  await viewerRouter(makeReq('POST', '/api/dashboard/web-search', { query: 'selic hoje' }), viewerRes);
  assert.equal(viewerRes.statusCode, 403);

  const operatorRouter = createRouter(baseDeps('operator'));
  const emptyRes = makeRes();
  await operatorRouter(makeReq('POST', '/api/dashboard/web-search', { query: '   ' }), emptyRes);
  assert.equal(emptyRes.statusCode, 400);

  const okRes = makeRes();
  await operatorRouter(makeReq('POST', '/api/dashboard/web-search', { query: 'selic hoje' }), okRes);
  assert.equal(okRes.statusCode, 200);
  const payload = JSON.parse(okRes.body);
  assert.equal(payload.ok, true);
  assert.equal(payload.model, 'gemini-4-hydrogen');
  assert.equal(payload.sources.length, 1);
  assert.equal(payload.sources[0].uri, 'https://example.org/fonte');
});

test('searchWebWithGemini faz fallback de modelo em 429/404 e ignora resposta vazia', async () => {
  const { searchWebWithGemini } = await import('./ai/search.mjs');
  const attempted = [];
  const fakeClient = {
    models: {
      generateContent: async req => {
        attempted.push(req.model);
        if (req.model === 'gemini-4-hydrogen') {
          const err = new Error('RESOURCE_EXHAUSTED 429');
          err.status = 429;
          throw err;
        }
        if (req.model === 'gemini-3.1-flash-lite') {
          return { text: '', candidates: [{ groundingMetadata: { groundingChunks: [] } }] };
        }
        return {
          text: 'Taxa Selic confirmada via fallback.',
          candidates: [{
            groundingMetadata: {
              webSearchQueries: ['selic atual'],
              groundingChunks: [{ web: { title: 'BCB', uri: 'https://www.bcb.gov.br/controleinflacao/taxaselic' } }]
            }
          }]
        };
      }
    }
  };
  const result = await searchWebWithGemini('qual a selic atual?', { client: fakeClient });
  assert.deepEqual(attempted, ['gemini-4-hydrogen', 'gemini-3.1-flash-lite', 'gemini-2.5-flash']);
  assert.equal(result.model, 'gemini-2.5-flash');
  assert.equal(result.provider, 'gemini_google_search');
  assert.match(result.text, /Selic/);
  assert.equal(result.sources[0].uri, 'https://www.bcb.gov.br/controleinflacao/taxaselic');
});

test('searchWebPublicFallback extrai DuckDuckGo HTML, desembrulha uddg e bloqueia URLs locais/inseguras', async () => {
  const { searchWebPublicFallback, sanitizeSourceUrl } = await import('./ai/search.mjs');
  assert.equal(sanitizeSourceUrl('http://127.0.0.1:3000/secret'), '');
  assert.equal(sanitizeSourceUrl('http://localhost/admin'), '');
  assert.equal(sanitizeSourceUrl('http://169.254.169.254/latest/meta-data'), '');
  assert.equal(sanitizeSourceUrl('javascript:alert(1)'), '');
  assert.equal(
    sanitizeSourceUrl('//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.bcb.gov.br%2Fcotacao'),
    'https://www.bcb.gov.br/cotacao'
  );

  const mockHtml = `
    <div class="result results_links">
      <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.bcb.gov.br%2Fcotacao">Banco Central &amp; Cotações</a>
      <a class="result__snippet">Cotação oficial do dólar comercial hoje.</a>
    </div>
    <div class="result results_links">
      <a class="result__a" href="http://127.0.0.1/interno">Link Interno Bloqueado</a>
      <a class="result__snippet">Não deve aparecer.</a>
    </div>
  `;
  const fakeFetch = async (url) => {
    if (String(url).includes('html.duckduckgo.com')) {
      return { ok: true, text: async () => mockHtml };
    }
    return { ok: false, json: async () => ({}) };
  };
  const result = await searchWebPublicFallback('cotação dólar hoje', { fetchImpl: fakeFetch });
  assert.equal(result.provider, 'public_web');
  assert.equal(result.model, 'web-public-fallback');
  assert.equal(result.sources.length, 1);
  assert.equal(result.sources[0].uri, 'https://www.bcb.gov.br/cotacao');
  assert.match(result.text, /Banco Central & Cotações/);
});

test('normalizeToolArguments e executeToolCall aceitam sinônimos e fallback userText em consultar_web', async () => {
  const { normalizeToolArguments } = await import('./tools/index.mjs');
  assert.deepEqual(
    normalizeToolArguments('consultar_web', { pergunta: 'dólar hoje' }),
    { query: 'dólar hoje' }
  );
  let captured = '';
  const result = await executeToolCall('consultar_web', {}, {
    userText: 'cotação do euro hoje',
    botConfig: { webSearch: { enabled: true }, tools: { enabled: { consultar_web: true } } },
    searchWebWithGemini: async (q) => {
      captured = q;
      return { text: 'Euro hoje em R$ 6,10.', queries: [q], sources: [{ title: 'Fonte', uri: 'https://example.org/euro' }] };
    }
  });
  assert.equal(result.success, true);
  assert.equal(captured, 'cotação do euro hoje');
});

test('PATCH /api/dashboard/tools mantém webSearch.enabled e tools.enabled.consultar_web sincronizados', async () => {
  const { Readable } = await import('node:stream');
  const { createRouter } = await import('./http/router.mjs');
  const { AdminConfigStore } = await import('./admin-config.mjs');
  const adminConfig = new AdminConfigStore(path.join(os.tmpdir(), `tools-sync-${Date.now()}-${Math.random()}.json`), { logger: { warn() {}, error() {} } });
  await adminConfig.load();

  const makeReq = (method, url, body) => {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
    req.method = method;
    req.url = url;
    req.headers = {};
    return req;
  };
  const makeRes = () => ({
    statusCode: 200,
    headers: {},
    body: '',
    setHeader(k, v) { this.headers[k] = v; },
    writeHead(status, headers = {}) { this.statusCode = status; Object.assign(this.headers, headers); },
    end(chunk = '') { this.body += chunk; }
  });
  const router = createRouter({
    store: { sessions: {} },
    f: {},
    adminConfig,
    auth: async () => ({ ok: true, userId: '123e4567-e89b-42d3-a456-426614174000', role: 'admin' }),
    webhookAuthorize: async () => true,
    runtimeAI: () => ({ provider: 'gemini', model: 'gemini-4-hydrogen', fallbackModels: [] }),
    faqFor: async () => [],
    rateMessage: '',
    schedule: async () => {},
    getHumanPhone: () => '',
    getCachedInstanceOwner: () => null,
    updateInstanceOwner: async () => {},
    proxyToChatwoot: async () => {}
  });

  // 1) Desativa busca web -> consultar_web também deve ficar false
  const offRes = makeRes();
  await router(makeReq('PATCH', '/api/dashboard/tools', { enabled: { consultar_web: true }, webSearchEnabled: false }), offRes);
  assert.equal(offRes.statusCode, 200);
  const offPayload = JSON.parse(offRes.body);
  assert.equal(offPayload.draft.webSearch.enabled, false);
  assert.equal(offPayload.draft.tools.find(t => t.name === 'consultar_web').enabled, false);

  // 2) Reativa busca web mesmo se o cliente enviar consultar_web antigo como false -> ambos voltam para true
  const onRes = makeRes();
  await router(makeReq('PATCH', '/api/dashboard/tools', { enabled: { consultar_web: false }, webSearchEnabled: true }), onRes);
  assert.equal(onRes.statusCode, 200);
  const onPayload = JSON.parse(onRes.body);
  assert.equal(onPayload.draft.webSearch.enabled, true);
  assert.equal(onPayload.draft.tools.find(t => t.name === 'consultar_web').enabled, true);
});


