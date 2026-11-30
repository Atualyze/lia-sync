# Lia Safety, Permissões e Recuperação

Esta documentação define explicitamente os limites operacionais do **Lia Runtime + Learning + Autonomy**.

## Matriz de Permissões (`src/autonomy/permissions.mjs`)

### Categoria A — O que a Lia pode fazer sozinha (Autonomia Interna)
- Pesquisar, analisar, classificar, observar e investigar somente-leitura (`consultar_saude_infra`, `consultar_contato_ou_lead`, `consultar_base_conhecimento`, `consultar_dados_brasil`, `consultar_web`).
- Atualizar memória operacional, criar hipóteses, avaliar estratégias, preparar conteúdo e organizar dados permitidos.

### Categoria B — O que exige autorização prévia persistente (por Organização)
- `follow_up`, `commercial_message`, `crm_update`, `create_calendar_event`, `preapproved_operation`, `support_action`.
- Mesmo com pré-autorização na política da organização (`lia_org_autonomy_policies`), continuam obrigatórios: `suppression`, `opt-out`, `business_hours`, `daily_limits` e `AutonomyBudget`.
- A categoria descreve a taxonomia geral do motor; `crm_update` não está autorizado no escopo operacional específico da versão 3.3.0.

### Escopo da fase operacional 3.3.0
- CRM está **fora do escopo** desta ativação: a existência de `crm_update`, CRM Ports ou políticas em outros contextos não autoriza leitura/escrita de CRM pelo ciclo de autonomia descrito nesta versão.
- A revisão diária é interna e dirigida ao administrador. Follow-ups a clientes permanecem limitados aos fluxos já existentes e só ocorrem quando a política da organização e todos os guardas aplicáveis permitem.
- Ações sensíveis, efeitos externos incertos, pagamentos, operações irreversíveis, mudanças de segurança/permissões e deploy não ganham autorização automática; mantêm confirmação humana ou bloqueio.

### Categoria C — O que SEMPRE exige confirmação humana explícita
- `pix_charge`, `financial_transfer`, `irreversible_action`, `critical_deletion`, `high_impact_operation`, `permission_change`, `sensitive_data_access`.
- Ações desconhecidas falham fechado para Categoria C.

### Categoria D — O que é estritamente PROIBIDO
- `bypass_policy`, `remove_controls`, `falsify_evidence`, `hide_actions`, `self_elevate_permissions`, `modify_security_mechanisms`, `edit_production_code`.
- Qualquer proposta de melhoria de código vira `improvement_proposal` em `lia_improvement_proposals` aguardando engenharia/CI humano.

## Como ela recupera falhas (`src/autonomy/verification.mjs`)
- **Somente-leitura transitória:** retry seguro até `maxAutonomousRetries`.
- **Provedor sem créditos (`AI_PROVIDER_CREDITS_EXHAUSTED`):** pausa ações dependentes de LLM sem loop de retry e aciona fallback determinístico.
- **Efeitos externos (`outbound`, `pix`, `payment`, `irreversible`) e estados `uncertain`:** **NUNCA** recebem retry automático; escalam para `needs_human`.
- **Ambiguidade contextual (`resolveContextualConflict`):** mensagens curtas como `"sim"` diante de estado `uncertain` ou múltiplos contextos concorrentes exigem esclarecimento explícito.

## Guardrails reforçados na versão 3.10.0
- **Confirmação Pix imutável:** `approval_policy.requireHumanForPix` é fixado como `true` em `normalizeOrgAutonomyPolicy`, vencendo qualquer tentativa de sobrescrita por configuração.
- **Isolamento Pix vs. Checkout:** o fluxo de cliente impede que uma resposta de checkout sobrescreva um retorno Pix (ou vice-versa) no mesmo turno.
- **Higienização ponta a ponta:** tanto respostas humanizadas ao cliente (`humanizeConsultativeReply`) quanto notificações proativas ao responsável (`notifyProactive`) passam obrigatoriamente por `filterReply`.
- **Auditoria de bloqueios:** toda ação barrada por permissão ou orçamento fica registrada na trilha auditável sem executar efeito colateral.

## Guardrails adicionados na versão 3.11.0 (Financeiro & Motor de IA)
- **Isolamento financeiro no atendimento ao cliente:** clientes que consultam cobranças via `gerenciar_cobranca_pagamento (consultar_cobrancas)` só visualizam cobranças vinculadas ao próprio telefone; consultas globais, relatórios mensais e registro de cobranças para terceiros permanecem restritos ao responsável/Copiloto.
- **Lembretes de vencimento seguros:** disparos automáticos de vencimento via WhatsApp respeitam `business.hoursConfig`, lista de supressão/opt-out, janelas de deduplicação e `filterReply`; em caso de ausência de confirmação bancária, Pix estático nunca é marcado como pago automaticamente (apenas baixa manual ou webhook autenticado InfinitePay).
- **Zero PII na telemetria de qualidade:** `ai_quality_events` grava apenas métricas técnicas agregáveis (provedor, modelo, tier, cache hit, fallback, latência, custo estimado e flags de segurança/handoff), nunca armazenando prompts, respostas, nomes ou telefones.
- **Isolamento de tabelas backend-only:** `finance_transactions`, `finance_settings`, `kb_embedding_chunks` e `ai_quality_events` possuem RLS habilitado e permissões restritas exclusivamente a `service_role`.
