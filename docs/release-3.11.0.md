# Release Notes — Lia Sync 3.11.0

## Resumo
A versão **3.11.0** combina duas entregas estruturais de alto impacto: o **Módulo Financeiro Comercial** completo integrado ao Supabase (com cobranças Pix/InfinitePay, baixa automática por webhook, automações comerciais e cálculo de ROI com IA) e o **Motor de IA Multi-Tier** (roteamento real Lite/Flash/Pro com override manual no painel, Prompt Caching com separação estática/dinâmica, Índice Vetorial RAG persistido em lote, compressão semântica híbrida para conversas longas e painel de Qualidade & ROI real por modelo).

## Principais Entregas

### 1. Módulo Financeiro Comercial Integrado ao Supabase
- **Persistência Híbrida (`src/finance.mjs`, `supabase/migrations/20261130120000_finance_module.sql`):** novas tabelas `finance_transactions` e `finance_settings` com RLS backend-only (`service_role` exclusivo) e fallback local atômico em `data/finance.json`.
- **Cobranças, Receitas, Despesas & Fluxo de Caixa (`src/http/finance-routes.mjs`, `public/index.html`, `public/app.js`):** novo menu **Financeiro** com abas *Visão Geral & ROI*, *Cobranças*, *Despesas & Recorrências* e *Automações*, KPIs de receita paga, a receber, inadimplência, lucro líquido e ROI de IA, filtros por mês/status/categoria e exportação CSV.
- **Integração Pix & InfinitePay:** geração de cobrança aproveitando a chave Pix e o Checkout InfinitePay já configurados, com baixa automática via webhook InfinitePay (`handlePaymentOrderPaid`) e vinculação ao portal `/pix`.
- **Automações Financeiras:**
  - Geração automática de cobrança ao mover um lead para o estágio **Ganho** no Funil/CRM.
  - Envio automático de **lembretes de vencimento via WhatsApp** no scheduler respeitando o horário de expediente (`business.hoursConfig`), opt-out e deduplicação.
  - Consulta e criação de cobranças direto no chat pela Lia via `gerenciar_cobranca_pagamento` (`consultar_cobrancas`, `registrar_cobranca`, `criar_pix`, `criar_checkout`, `verificar_pagamento`), mantendo isolamento estrito de clientes ao próprio telefone.

### 2. Motor de IA Multi-Tier (Lite / Flash / Pro)
- **Roteamento Real por Complexidade (`src/model-router.mjs`, `src/ai/call.mjs`, `src/admin-config.mjs`):** o roteador alterna automaticamente entre **Lite** (saudações, confirmações simples e resumos em segundo plano), **Flash** (atendimento padrão e ferramentas) e **Pro** (negociações longas, objeções sensíveis e análise profunda), com fallback automático para o modelo principal.
- **Override Manual no Painel (`public/index.html`, `public/app.js`):** em **Motor de IA & APIs → Motor & Reservas**, os campos opcionais `ai.liteModel` e `ai.proModel` permitem fixar modelos específicos ou deixar no modo automático por provedor.

### 3. Prompt Caching (Separação Estática vs. Dinâmica)
- **Prefixo Estável (`src/knowledge.mjs`, `src/ai/call.mjs`):** `buildSystemPromptParts` separa o bloco estável do prompt (identidade, regras fixas, diretrizes e instruções) do bloco dinâmico (data/hora, estado da sessão, FAQ/RAG do turno e memória), maximizando `prompt_cache_hit` nativo em Gemini, OpenAI, Anthropic (com `cache_control: ephemeral`) e OpenRouter, e contabilizando `cachedTokens` nas métricas.

### 4. Índice Vetorial RAG Persistido em Lote
- **Store Vetorial Persistido (`src/ai/kb-vector-store.mjs`, `src/ai/embeddings.mjs`, `src/knowledge-bases.mjs`, `supabase/migrations/20261130150000_ai_engine_upgrades.sql`):** gera embeddings por seção `##` em lote (evitando N chamadas por turno) com hash de conteúdo (`content_hash`) para reindexar apenas trechos alterados, persistindo em `kb_embedding_chunks` no Supabase com fallback local em `data/kb-embeddings.json`.
- **Gestão no Painel (`src/http/ai-engine-routes.mjs`, `public/index.html`):** barra de status do índice vetorial e botão **Reindexar Bases Agora** em **Motor de IA & APIs → Avançado & Diagnóstico**.

### 5. Compressão Semântica Híbrida de Conversas Longas
- **Extração Instantânea + Resumo em Segundo Plano (`src/ai/context-compressor.mjs`, `src/flow/client.mjs`):** turnos antigos de conversas longas preservam imediatamente fatos determinísticos (nome, valores, datas, promessas e objeções) e disparam um resumo semântico não bloqueante em segundo plano usando o tier **Lite**, reduzindo consumo de tokens sem perder continuidade.

### 6. Telemetria de Qualidade Real & ROI por Modelo
- **Telemetria Anonimizada (`src/ai/quality-store.mjs`, `src/http/ai-engine-routes.mjs`, `supabase/migrations/20261130150000_ai_engine_upgrades.sql`):** tabela `ai_quality_events` (zero PII, zero texto de mensagem, RLS backend-only) com fallback local em `data/ai-quality.json`, registrando taxa de acerto, taxa de Prompt Cache Hit, fallbacks, intervenções de segurança/handoff e latência por provedor/modelo/tier.
- **Visualização no Painel:** nova aba **Qualidade & Telemetria** em **Motor de IA & APIs** (filtros 24h / 7d / 30d) e card **ROI por Modelo de IA** em **Financeiro → Visão Geral & ROI**, cruzando vendas assistidas, receita gerada e custo de tokens por modelo.

### 7. Banco de Dados & Validação
- **Migrations adicionadas:**
  - `supabase/migrations/20261130120000_finance_module.sql` (`finance_transactions`, `finance_settings`)
  - `supabase/migrations/20261130150000_ai_engine_upgrades.sql` (`kb_embedding_chunks`, `ai_quality_events`)
  - Schema consolidado atualizado em `supabase/complete_schema_migration.sql`.
- **Suíte de validação:** **798/798** testes automatizados aprovados (incluindo `src/finance.test.mjs` e `src/ai-engine-upgrades.test.mjs`), **56/56** contratos `PASS`, `eslint --max-warnings=0` e build limpo.
