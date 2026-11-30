import test from 'node:test';
import assert from 'node:assert/strict';
import { decidirModeloPorContexto, resolveTierModels } from './model-router.mjs';

const publishedModel = 'gemini-3.8-flash';

test('model-router: roteia saudações e mensagens curtas para tier Lite real quando autoRouting está ativo', () => {
  for (const userText of ['Oi, tudo bem?', 'bom dia!', 'qual o link do portal?']) {
    const result = decidirModeloPorContexto({ userText, configuredModel: publishedModel, provider: 'gemini' });
    assert.equal(result.tier, 'lite');
    assert.equal(result.model, 'gemini-3.1-flash-lite');
    assert.equal(result.tierSwitched, true);
  }
});

test('model-router: mantém o modelo principal (Flash) em comandos de ferramentas e atendimento padrão', () => {
  const r1 = decidirModeloPorContexto({
    userText: 'Gostaria de agendar um retorno para amanhã às 14h com o setor comercial',
    isSuperAgent: true,
    configuredModel: publishedModel,
    provider: 'gemini'
  });
  assert.equal(r1.model, publishedModel);
  assert.equal(r1.tier, 'flash');
  assert.equal(r1.tierSwitched, false);

  const r2 = decidirModeloPorContexto({
    userText: 'Pode me transferir para o financeiro?',
    configuredModel: publishedModel,
    provider: 'gemini'
  });
  assert.equal(r2.model, publishedModel);
  assert.equal(r2.tier, 'flash');
});

test('model-router: roteia análise estratégica do responsável para tier Pro real e respeita override manual', () => {
  const r1 = decidirModeloPorContexto({
    userText: 'Lia, faça uma análise profunda e consolide o relatório estratégico de vendas do mês',
    isOwner: true,
    configuredModel: publishedModel,
    provider: 'gemini'
  });
  assert.equal(r1.tier, 'pro');
  assert.equal(r1.model, 'gemini-2.5-pro');
  assert.equal(r1.tierSwitched, true);

  const rManual = decidirModeloPorContexto({
    userText: 'Lia, faça uma análise profunda e consolide o relatório estratégico de vendas do mês',
    isOwner: true,
    configuredModel: publishedModel,
    provider: 'gemini',
    proModel: 'gemini-4-neon'
  });
  assert.equal(rManual.tier, 'pro');
  assert.equal(rManual.model, 'gemini-4-neon');

  const r2 = decidirModeloPorContexto({
    userText: 'Lia, qual a situação da fila agora?',
    isOwner: true,
    configuredModel: publishedModel,
    provider: 'gemini'
  });
  assert.equal(r2.tier, 'flash');
  assert.equal(r2.model, publishedModel);
});

test('model-router: respeita modelo fixo quando autoRoutingEnabled é falso e bloqueia modelos pagos no OpenRouter freeOnly', () => {
  const r1 = decidirModeloPorContexto({
    userText: 'Oi',
    autoRoutingEnabled: false,
    configuredModel: 'gemini-2.5-pro',
    provider: 'gemini'
  });
  assert.equal(r1.model, 'gemini-2.5-pro');
  assert.equal(r1.tierSwitched, false);

  const r2 = decidirModeloPorContexto({
    userText: 'Oi',
    provider: 'openrouter',
    configuredModel: 'google/gemma-4-31b:free',
    openrouterFreeOnly: true
  });
  assert.ok(r2.model.endsWith(':free'));

  const tiersFree = resolveTierModels({
    provider: 'openrouter',
    configuredModel: 'google/gemma-4-31b:free',
    openrouterFreeOnly: true
  });
  assert.ok(tiersFree.lite.endsWith(':free'));
  assert.equal(tiersFree.pro, 'google/gemma-4-31b:free');
});

test('model-router: mensagens curtas que exigem busca web, agenda, lembretes ou documentos não caem no lite', () => {
  const webShort = decidirModeloPorContexto({ userText: 'qual a cotação do dólar hoje?', configuredModel: publishedModel });
  assert.equal(webShort.tier, 'flash');
  assert.equal(webShort.model, publishedModel);
  assert.ok(webShort.capabilities.includes('web_search'));

  const reminderShort = decidirModeloPorContexto({ userText: 'me lembra amanhã às 10h', configuredModel: publishedModel });
  assert.equal(reminderShort.tier, 'flash');
  assert.ok(reminderShort.capabilities.includes('tools'));

  const calendarShort = decidirModeloPorContexto({ userText: 'tem horário livre hoje?', configuredModel: publishedModel });
  assert.equal(calendarShort.tier, 'flash');
  assert.ok(calendarShort.capabilities.includes('tools'));

  const docContextShort = decidirModeloPorContexto({
    userText: 'qual é o valor total?',
    configuredModel: publishedModel,
    system: 'Você é a Lia.\n[ULTIMO_DOCUMENTO_ANALISADO_NA_SESSAO]\n{"summary":"Recibo R$ 500"}\n[/ULTIMO_DOCUMENTO_ANALISADO_NA_SESSAO]'
  });
  assert.equal(docContextShort.tier, 'flash');
  assert.ok(docContextShort.capabilities.includes('document_context'));
});
