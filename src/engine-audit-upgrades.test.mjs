import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { buildGeminiResponseSchema, parseAIResponse } from './ai/parsing.mjs';
import { call } from './ai/call.mjs';
import { config } from './config.mjs';
import { decidirModeloPorContexto } from './model-router.mjs';
import { generateMemoryEmbedding, MemoryStore } from './core/memory.mjs';
import { humanizeConsultativeReply } from './core/personality.mjs';
import { selectRelevantFaqForPrompt, buildSystemPrompt } from './knowledge.mjs';
import { findMatchingKnowledgeBasesSync, findRelevantKnowledgeHybrid } from './knowledge-bases.mjs';
import { toolConsultarBaseConhecimento } from './tools/consultar_base_conhecimento.mjs';
import { createFlow } from './flow.mjs';
import { createAutonomyEngine, LiaAutonomyStore } from './autonomy/index.mjs';
import { createLearningEngine, LiaLearningStore } from './learning/reflection.mjs';
import { createLiaRuntime, LiaRuntimeStore } from './runtime/index.mjs';
import { filterReply } from './safety.mjs';

test('Phase 1: buildGeminiResponseSchema inclui argumentos de ferramentas unificadas e parseAIResponse recupera objetos JSON stringificados', () => {
  const dynamicSchema = buildGeminiResponseSchema([
    {
      name: 'gerenciar_tarefas_autonomas',
      parameters: {
        type: 'OBJECT',
        properties: {
          acao: { type: 'STRING' },
          inMinutes: { type: 'NUMBER' },
          actionTool: { type: 'STRING' },
          actionArgs: { type: 'OBJECT' },
          customFlag: { type: 'BOOLEAN' }
        }
      }
    }
  ]);

  const argsProps = dynamicSchema.properties.tool_calls.items.properties.args.properties;
  assert.equal(argsProps.acao.type, 'STRING');
  assert.equal(argsProps.descricao.type, 'STRING');
  assert.equal(argsProps.cep.type, 'STRING');
  assert.equal(argsProps.cnpj.type, 'STRING');
  assert.equal(argsProps.inMinutes.type, 'NUMBER');
  assert.equal(argsProps.actionArgs.type, 'STRING');
  assert.equal(argsProps.customFlag.type, 'BOOLEAN');

  const parsed = parseAIResponse(JSON.stringify({
    reply: '',
    intent: 'comando',
    red_flags: false,
    handoff: false,
    handoff_category: null,
    commitment_required: false,
    commitment: null,
    needs_tool: true,
    conversation_state: { objective: 'agendar', need: 'verificar', next_step: 'executar', confirmed: [] },
    tool_calls: [{
      name: 'gerenciar_tarefas_autonomas',
      args: {
        acao: 'agendar_verificacao',
        inMinutes: 15,
        actionTool: 'consultar_saude_infra',
        actionArgs: '{"target":"geral"}'
      }
    }]
  }));

  assert.equal(parsed.tool_calls.length, 1);
  assert.deepEqual(parsed.tool_calls[0].args.actionArgs, { target: 'geral' });
});

test('Phase 1: decidirModeloPorContexto define thinkingLevel e Gemini 4 omite temperature e thinkingBudget', async () => {
  const fast = decidirModeloPorContexto({
    userText: 'Oi, tudo bem?',
    configuredModel: 'gemini-4-hydrogen',
    autoRoutingEnabled: true
  });
  assert.equal(fast.thinkingLevel, 'LOW');

  const deep = decidirModeloPorContexto({
    userText: 'Faça uma análise estratégica completa e diagnóstico profundo do funil comercial',
    isOwner: true,
    configuredModel: 'gemini-4-hydrogen',
    autoRoutingEnabled: true
  });
  assert.equal(deep.thinkingLevel, 'HIGH');

  const prevKey = config.geminiKey;
  const prevFetch = globalThis.fetch;
  let capturedGenConfig = null;
  try {
    config.geminiKey = 'AIza-test-gemini-4-key';
    globalThis.fetch = async (_url, init) => {
      const payload = JSON.parse(init.body);
      capturedGenConfig = payload.generationConfig;
      return new Response(JSON.stringify({
        candidates: [{
          finishReason: 'STOP',
          content: {
            parts: [{
              text: JSON.stringify({
                reply: 'Tudo ótimo por aqui.',
                intent: 'saudacao',
                red_flags: false,
                handoff: false,
                handoff_category: null,
                commitment_required: false,
                commitment: null,
                needs_tool: false,
                conversation_state: { objective: 'atender', need: 'saudacao', next_step: 'ouvir', confirmed: [] }
              })
            }]
          }
        }]
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    };

    const res = await call('gemini', {
      system: 'Responda em JSON.',
      history: [],
      userText: 'Oi',
      fixedModel: 'gemini-4-hydrogen',
      routingDecision: deep,
      aiConfig: { activeProvider: 'gemini', activeModel: 'gemini-4-hydrogen' }
    });

    assert.ok(res?.raw);
    assert.equal(capturedGenConfig.temperature, undefined);
    assert.equal(capturedGenConfig.thinkingConfig?.thinkingBudget, undefined);
    assert.equal(capturedGenConfig.thinkingConfig?.thinkingLevel, 'HIGH');
  } finally {
    config.geminiKey = prevKey;
    globalThis.fetch = prevFetch;
  }
});

test('Phase 1: criar_pix no cliente não é sobrescrito pelo bloco de checkout nem corrompe pendingCheckout', async () => {
  const sessions = {};
  const store = {
    sessions,
    get(key) {
      if (!sessions[key]) sessions[key] = { phone: key, history: [], human: false };
      return sessions[key];
    },
    touch() {},
    markDirty() {}
  };

  const botConfig = {
    ai: { agentMode: 'super_agente', enableToolCalling: true },
    tools: {
      enabled: { gerenciar_cobranca_pagamento: true },
      settings: {
        gerenciar_cobranca_pagamento: {
          pixKey: 'pagamentos@empresa.com.br',
          merchantName: 'Empresa Teste',
          merchantCity: 'Fortaleza',
          enablePaymentPage: false
        }
      }
    }
  };

  const flow = createFlow({
    store,
    getBotConfig: () => botConfig,
    humanPhone: '5585999990000',
    ai: {
      askAI: async () => ({
        reply: '',
        intent: 'pagamento',
        needs_tool: true,
        tool_calls: [{ name: 'gerenciar_cobranca_pagamento', args: { acao: 'criar_pix', valor: 0, valorLivre: true, descricao: 'Contribuição livre' } }]
      })
    }
  });

  // Em simulação a ferramenta gerenciar_cobranca_pagamento executa diretamente no loop de tools;
  // garante que criar_pix não seja sobrescrito pelo ramo de checkout nem crie pendingCheckout.
  const reply = await flow.process({
    phone: '5585988887777',
    text: 'Gera um pix de 50 reais para consulta',
    origin: 'simulation'
  });

  const simSession = store.get('sim:5585988887777');
  assert.match(reply, /000201|Pix/i);
  assert.doesNotMatch(reply, /link de pagamento \(Pix ou Cartão\)/i);
  assert.equal(simSession.pendingCheckout, undefined);
});

test('Phase 2: MemoryStore usa gemini-embedding-2, aplica cota justa por escopo e faz stemming em português', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lia-mem-audit-'));
  const filePath = path.join(dir, 'memories.json');
  let capturedUrl = '';
  let capturedBody = null;
  try {
    const emb = await generateMemoryEmbedding('Prefiro respostas objetivas sobre agendamentos', {
      apiKey: 'AIza-test-embed',
      fetchImpl: async (url, init) => {
        capturedUrl = String(url);
        capturedBody = JSON.parse(init.body);
        return new Response(JSON.stringify({ embedding: { values: [0.1, 0.2, 0.3] } }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
    });
    assert.deepEqual(emb, [0.1, 0.2, 0.3]);
    assert.match(capturedUrl, /gemini-embedding-2:embedContent/);
    assert.equal(capturedBody.model, 'models/gemini-embedding-2');

    const mem = new MemoryStore(filePath);
    mem.remember({ scopeKey: 'default:cliente_a', type: 'fact', content: 'Cliente usa planos anuais com pagamento em boleto', importance: 0.8, confidence: 0.9 });
    // Consulta no singular deve recuperar memória no plural via stemming PT-BR
    const found = mem.retrieve({ scopeKey: 'default:cliente_a', query: 'qual plano anual ele usa?' });
    assert.equal(found.length, 1);
    assert.match(found[0].content, /planos anuais/i);

    // Encher escopo B não deve apagar memória do escopo A
    for (let i = 0; i < 165; i += 1) {
      mem.remember({
        scopeKey: 'default:cliente_b',
        type: 'fact',
        content: `Registro único número ${i} da operação do contato B`,
        importance: 0.7,
        confidence: 0.85
      });
    }
    assert.equal(mem.list('default:cliente_a').length, 1);
    assert.ok(mem.list('default:cliente_b').length <= 150);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Phase 2: busca híbrida de KB usa stemming/sinônimos e FAQ ranqueado preserva itens além de 3000 chars', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lia-kb-audit-'));
  try {
    const padding = 'Conteúdo introdutório geral sobre operações da empresa. '.repeat(260);
    await writeFile(
      path.join(dir, 'manual-extenso.md'),
      `# Manual de Operações Estendidas\n\n## Introdução\n${padding}\n\n## Política de Estorno e Arrependimento\nO cliente tem até 7 dias corridos para solicitar estorno integral conforme o CDC.\n`,
      'utf8'
    );

    const matches = findMatchingKnowledgeBasesSync('como funciona o reembolso e cancelamento?', dir, { maxChars: 1500 });
    assert.equal(matches.length, 1);
    assert.match(matches[0].content, /Estorno e Arrependimento/i);
    assert.match(matches[0].content, /7 dias corridos/i);

    const hybrid = await findRelevantKnowledgeHybrid('qual a politica de reembolso?', {
      dir,
      botConfig: { ai: { embeddingEnabled: false } },
      maxChars: 1500
    });
    assert.equal(hybrid.length, 1);
    assert.match(hybrid[0].content, /7 dias corridos/i);

    // FAQ com mais de 4000 chars: item específico no fim deve aparecer no topo após ranqueamento
    const bigFaq = Array.from({ length: 20 }, (_, i) => ({
      keys: [`topico_${i}`, `assunto_${i}`],
      question: `Pergunta genérica número ${i}`,
      answer: `Resposta padrão extensa número ${i} `.repeat(8)
    }));
    bigFaq.push({
      keys: ['garantia', 'troca'],
      question: 'Qual o prazo de garantia?',
      answer: 'A garantia oficial cobre 90 dias corridos contra defeitos.'
    });

    const selected = selectRelevantFaqForPrompt('qual o prazo de garantia do produto?', bigFaq, { maxChars: 2400 });
    assert.equal(selected[0].question, 'Qual o prazo de garantia?');

    const prompt = buildSystemPrompt({
      session: { phone: '5585999991111', lastUserText: 'qual o prazo de garantia?' },
      faq: bigFaq,
      learningInsights: ['Sempre responder primeiro à dúvida central antes de oferecer opções.']
    });
    assert.match(prompt, /90 dias corridos/);
    assert.match(prompt, /APRENDIZADOS OPERACIONAIS VALIDADOS/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Phase 2: consultar_base_conhecimento no cliente com KB vinculada faz fallback ao FAQ institucional sem vazar outras KBs', async () => {
  const res = await toolConsultarBaseConhecimento.execute(
    { termo: 'horario de atendimento' },
    {
      actor: 'client',
      session: { knowledgeBaseId: 'clubinho-homevet', supportModeEnabled: true },
      botConfig: {
        knowledge: {
          faq: [{
            keys: ['horario', 'atendimento'],
            answer: 'Atendemos de segunda a sexta, das 8h às 18h.'
          }]
        }
      }
    }
  );
  assert.equal(res.found, true);
  assert.match(res.resposta, /segunda a sexta/i);
});

test('Phase 3: humanizeConsultativeReply remove clichês robóticos e preserva códigos Pix e segurança via filterReply', () => {
  const cleaned = humanizeConsultativeReply('Claro! O atendimento funciona de segunda a sexta das 8h às 18h. Posso ajudar em algo mais?');
  assert.equal(cleaned, 'O atendimento funciona de segunda a sexta das 8h às 18h.');
  const safe = filterReply(cleaned, { allowedPrices: new Set(), strictPrices: true });
  assert.equal(safe.blocked, false);
  assert.equal(safe.text, cleaned);

  const pixPayload = 'Claro! 00020126360014br.gov.bcb.pix0114teste@pix.com5204000053039865802BR';
  assert.equal(humanizeConsultativeReply(pixPayload), pixPayload);
});

test('Phase 4: AutonomyEngine persiste decisões bloqueadas/adiadas e LearningEngine aplica reflexão enriquecida respeitando fronteiras', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lia-auton-audit-'));
  try {
    const autonomyStore = new LiaAutonomyStore({
      filePath: path.join(dir, 'autonomy.json'),
      allowLocalFallback: true,
      logger: { warn() {}, error() {} }
    });
    const engine = createAutonomyEngine({
      store: autonomyStore,
      logger: { warn() {}, error() {} }
    });
    await engine.start();

    const blocked = await engine.decideAndAct({
      tenantId: 'default',
      why: 'Tentativa de gerar Pix sem aprovação humana',
      proposedAction: 'generate_pix',
      expectedOutcome: 'Cobrança criada',
      risk: 'high',
      confidence: 0.95,
      execute: async () => ({ success: true })
    });

    assert.equal(blocked.executed, false);
    assert.equal(blocked.decision, 'ask_human');
    const savedDecisions = await autonomyStore.listDecisions({ limit: 20 });
    assert.ok(savedDecisions.some(d => d.id === blocked.contract.id
      && d.authorization_decision === 'requires_confirmation'
      && d.audit_chain?.outcome === 'requires_confirmation'));

    const learningStore = new LiaLearningStore({
      filePath: path.join(dir, 'learning.json'),
      allowLocalFallback: true,
      logger: { warn() {}, error() {} }
    });
    let receivedConfig = null;
    const learning = createLearningEngine({
      store: learningStore,
      getBotConfig: () => ({ ai: { activeProvider: 'gemini' } }),
      ai: {
        askAI: async ({ botConfig }) => {
          receivedConfig = botConfig;
          return {
            reply: JSON.stringify({
              why: 'Cliente pediu orçamento sem informar o serviço.',
              next_adjustment: 'Fazer uma pergunta direta sobre qual serviço deseja antes de propor etapas.'
            })
          };
        }
      },
      logger: { warn() {}, error() {} }
    });
    await learning.start();

    const expRes = await learning.experiences.record({
      source: 'whatsapp',
      scope: 'business',
      subject: 'default',
      action: 'qualificar_lead',
      outcome: 'failure',
      error: 'cliente_sem_resposta',
      significance: 'high'
    });
    const reflected = await learning.reflectOnExperience(expRes.experience.id, { bypassCooldown: true });
    assert.equal(reflected.reflected, true);
    assert.equal(receivedConfig?.ai?.activeProvider, 'gemini');
    assert.equal(reflected.reflection.generated_by, 'ai_enriched');
    assert.match(reflected.reflection.next_adjustment, /pergunta direta/i);

    // Conhecimento promovido via evidência positiva até 'supported' é retornado para o prompt
    const createdKnowledge = await learning.knowledge.create({
      kind: 'strategy',
      scope: 'business',
      subject: 'default',
      topic: 'atendimento',
      content: 'Responder primeiro ao ponto principal aumenta engajamento.',
      confidence: 0.65
    });
    for (let i = 0; i < 5; i += 1) {
      await learning.knowledge.recordEvidence(createdKnowledge.id, { positive: true, weight: 1 });
    }
    const insights = await learning.getPromptInsights({ scope: 'business' });
    assert.equal(insights.length, 1);
    assert.match(insights[0], /ponto principal/i);

    // Runtime alerta de compromisso vencido usa quebras de linha reais (sem \\n literal)
    const runtimeStore = new LiaRuntimeStore({
      filePath: path.join(dir, 'runtime.json'),
      allowLocalFallback: true,
      logger: { warn() {}, error() {} }
    });
    const ownerAlerts = [];
    let clock = Date.parse('2026-11-29T12:00:00Z');
    const rt = createLiaRuntime({
      store: runtimeStore,
      now: () => clock,
      getBotConfig: () => ({ business: { hoursConfig: { timezone: 'America/Sao_Paulo' } } }),
      notifyOwner: async (msg) => { ownerAlerts.push(msg); },
      logger: { warn() {}, error() {} }
    });
    await rt.start();
    await rt.commitments.create({
      title: 'Confirmar entrega com cliente',
      subject: 'owner',
      dueAt: new Date(clock + 60_000).toISOString(),
      recipientType: 'owner',
      ownerType: 'owner'
    });
    clock += 120_000;
    await rt.wake();
    assert.equal(ownerAlerts.length, 1);
    assert.ok(!ownerAlerts[0].includes('\\n'));
    assert.ok(ownerAlerts[0].includes('\n• *Tarefa:* Confirmar entrega com cliente'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
