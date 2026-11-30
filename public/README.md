# Console Operacional Lia Sync (`public/`)

Versão do motor e interface: **3.11.0**. A arquitetura completa do backend está descrita em [`../ARCHITECTURE.md`](../ARCHITECTURE.md).

Acesse em `/dashboard` (ex.: `https://crm.atualyze.com.br/dashboard`). O console opera como um **Web App reativo 100% integrado**, servido pelo próprio processo da Lia Sync com autenticação Supabase JWT + Turnstile e controle de acesso por papéis (`admin`, `operator`, `viewer`).

---

## Recursos do Console Operacional v3.11.0

1. **Início & Conversas em Tempo Real (`inicio-view`, `inbox-view`):**
   - Resumo executivo do CRM com KPIs de volume de conversas, tempo médio de resposta, fila de transbordo e atalhos rápidos.
   - Inbox em 3 colunas (lista de conversas com filtros por etapa/controle + chat ao vivo + dossiê CRM com notas privadas, timeline, **Raio-X da Lia** por turno e vinculação de bases de suporte `.md`).
2. **CRM Avançado, Funil Kanban & Agenda Unificada (`funnel-view`, `contacts-view`, `agenda-view`):**
   - Kanban em etapas com automações por estágio, SLA de leads parados, campos customizados e flag `notALead`.
   - Agenda Unificada reunindo reuniões próprias (`AgendaStore`), retornos WhatsApp, compromissos do Runtime e sincronização opcional com Google Calendar.
3. **Módulo Financeiro Comercial & ROI (`finance-view`):**
   - 4 sub-abas: **Visão Geral & ROI** (KPIs de caixa + tabela **ROI por Modelo de IA**), **Cobranças** (Pix + Checkout InfinitePay com baixa automática por webhook), **Despesas & Recorrências** e **Automações** (cobrança automática ao marcar lead como Ganho e lembretes de vencimento no WhatsApp respeitando o expediente), além de exportação CSV.
4. **Motor de IA & APIs (`ai-hub-view`):**
   - **Motor & Reservas:** seleção de provedor/modelo principal, até 3 fallbacks e **Roteamento dinâmico por complexidade (Lite / Flash / Pro)** com overrides opcionais `ai.liteModel` e `ai.proModel`.
   - **Provedores & Chaves:** gerenciamento hot-reload de credenciais nativas e provedores customizados OpenAI-compatible.
   - **Avançado & Diagnóstico:** busca semântica por embeddings, status do índice vetorial persistido (`kb_embedding_chunks`), botão **Reindexar Bases Agora**, protocolo OpenRouter e matriz de capacidades.
   - **Qualidade & Telemetria:** taxa de acerto, taxa de Prompt Cache Hit, fallbacks, intervenções de segurança/handoff e latência real por modelo (24h / 7d / 30d).
5. **Autonomia, Memória PARA & Operação (`runtime-view`, `automations-view`, `prospecting-view`, `admin-view`, `integrations-view`, `metrics-view`):**
   - Gestão de políticas de autonomia, objetivos, compromissos recorrentes, propostas de melhoria, reconciliação de tarefas incertas e **Memória Estruturada PARA**.
   - Configuração centralizada com rascunho, barra flutuante de publicação/descarte, preview isolado, histórico de revisões com rollback em 1 clique, Command Palette (`Ctrl+K`) e layout responsivo para desktop, tablet e mobile.
