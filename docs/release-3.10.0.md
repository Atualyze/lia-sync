# Release Notes — Lia Sync 3.10.0

## Resumo
A versão **3.10.0** entrega a auditoria completa e evolução do motor cognitivo da Lia em quatro frentes integradas: suporte a **Gemini 4** e **Google Search Grounding** (com testador no painel), **busca híbrida** nas bases de conhecimento e memória com embeddings unificados e radicais PT-BR, **humanização consultiva** em runtime e **autonomia supervisionada auditável** com aprendizado consolidado, além da reorganização dos painéis de Início, Motor de IA & APIs, Autonomia e Memória.

## Principais Entregas

### 1. Motor Cognitivo, Gemini 4 & Correções Críticas
- **Schema dinâmico & `thinkingLevel` (`src/ai/parsing.mjs`, `src/ai/call.mjs`):** construção dinâmica de `responseSchema` para Gemini (`buildGeminiResponseSchema`) compatível com tool calling e suporte nativo ao parâmetro `thinkingLevel` na família Gemini 4.
- **Google Search Grounding (`src/ai/search.mjs`, `src/http/dashboard.mjs`, `public/`):** integração oficial via SDK `@google/genai` com testador direto no painel de Motor de IA & APIs e fallback seguro para `gemini-2.5-flash`.
- **Upgrade multimodal (`src/ai/documents.mjs`, `src/ai/voice.mjs`):** atualização das filas de modelos para leitura de PDFs/imagens (`gemini-4-hydrogen`, `gemini-3.8-flash`, `gemini-2.5-flash`) e transcrição de áudio (`gemini-3.5-transcribe`, `gemini-4-hydrogen`, `gemini-3.8-flash`, `gemini-3.5-flash-lite`, `gemini-2.5-flash`).
- **Isolamento Pix vs. Checkout (`src/flow/client.mjs`):** corrigida a sobrescrita acidental de resposta entre `criar_pix` e `criar_checkout` quando ferramentas de pagamento rodam no atendimento ao cliente.

### 2. Busca Híbrida em Bases de Conhecimento, FAQ e Memória
- **Embeddings unificados (`src/ai/embeddings.mjs`):** migração do modelo padrão Gemini para `gemini-embedding-2` com cache LRU e compatibilidade OpenAI (`text-embedding-3-small`).
- **Memória balanceada com radicais PT-BR (`src/core/memory.mjs`):** cotas justas por escopo (contato, empresa, conversa) e normalização morfológica em português para recuperação mais precisa.
- **Busca híbrida nas bases `.md` (`src/knowledge-bases.mjs`, `src/tools/consultar_base_conhecimento.mjs`):** pontuação híbrida com radicais/sinônimos PT-BR, ranqueamento por seção `##` no Copiloto e fallback automático para FAQ publicado no modo cliente.
- **FAQ ranqueado & memória sem bloqueio (`src/knowledge.mjs`, `src/flow/client.mjs`):** seleção ranqueada `selectRelevantFaqForPrompt` para enviar ao prompt apenas os itens mais pertinentes ao turno, enriquecimento de memória não bloqueante e correção de vazamento de histórico após chamadas de ferramentas.

### 3. Humanização Consultiva em Runtime
- **Refinamento natural (`src/core/personality.mjs`, `src/flow/client.mjs`):** `humanizeConsultativeReply` atua junto a `formatOutgoingMessage` antes da higienização obrigatória `filterReply`, removendo aberturas clichês, fechamentos mecânicos e listas artificiais para manter tom natural, consultivo e direto no WhatsApp.

### 4. Autonomia Supervisionada, Aprendizado Consolidado & Painel
- **Auditoria e revisão diária (`src/autonomy/engine.mjs`, `src/runtime/index.mjs`):** decisões bloqueadas por política ou aguardando orçamento passam a ser persistidas na trilha de auditoria; `runDailyReview` enriquecido; correção de escape de quebras de linha (`\n`) e fuso horário no runtime; aplicação garantida de `filterReply` nas notificações proativas ao responsável (`notifyProactive`).
- **Aprendizado com fronteira e injeção segura (`src/learning/reflection.mjs`, `src/server.mjs`, `src/flow.mjs`, `src/flow/client.mjs`, `src/knowledge.mjs`):** parsing e validação de fronteira em reflexões assistidas por IA e `getPromptInsights` injetando apenas aprendizados nos estados `supported`/`consolidated` no prompt de atendimento.
- **Painel reorganizado (`public/index.html`, `public/app.js`, `public/styles.css`):** novos KPIs em tempo real no Início (volume de conversas e tempo médio de resposta comparados ao período anterior) e reorganização limpa das telas **Motor de IA & APIs**, **Autonomia** e **Memória**.

### 5. CI/CD & Validação
- **Lockfile sincronizado (`package-lock.json`):** geração completa do `package-lock.json` (lockfileVersion 3) com hashes `resolved`/`integrity` do registro oficial npm incluindo `@google/genai`, restaurando `npm ci` no `ci / validate` e `npm ci --omit=dev` no `Dockerfile` (`ci / publish-docker`).
- **Testes automatizados (`src/engine-audit-upgrades.test.mjs`):** adicionados 8 testes de regressão cobrindo as entregas do motor; suíte validada com **761/761** testes aprovados, **52/52** contratos `PASS`, `eslint --max-warnings=0`, build, avaliação de naturalidade e fluxo de backup.
