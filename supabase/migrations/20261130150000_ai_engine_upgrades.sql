-- Evolução do Motor de IA: Índice Vetorial de Bases de Conhecimento (RAG) e Telemetria de Qualidade
-- Acesso restrito exclusivamente ao backend via service_role (RLS ativado, zero policies de navegador).

begin;

create table if not exists public.kb_embedding_chunks (
  chunk_key text primary key,
  kb_id text not null,
  section_heading text not null default '',
  content_hash text not null,
  provider text not null,
  model text not null,
  dimensions integer not null default 0 check (dimensions >= 0),
  embedding jsonb not null default '[]'::jsonb check (jsonb_typeof(embedding) = 'array'),
  updated_at timestamptz not null default now()
);

create index if not exists kb_embedding_chunks_kb_idx
  on public.kb_embedding_chunks (kb_id);

create index if not exists kb_embedding_chunks_provider_model_idx
  on public.kb_embedding_chunks (provider, model);

create index if not exists kb_embedding_chunks_updated_idx
  on public.kb_embedding_chunks (updated_at desc);

drop trigger if exists kb_embedding_chunks_set_updated_at on public.kb_embedding_chunks;
create trigger kb_embedding_chunks_set_updated_at
  before update on public.kb_embedding_chunks
  for each row execute function public.set_updated_at();

create table if not exists public.ai_quality_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  model text not null,
  tier text not null default 'flash'
    check (tier in ('lite', 'flash', 'pro', 'eco', 'custom')),
  origin text not null default 'real'
    check (origin in ('real', 'sim', 'owner', 'system')),
  prompt_tokens integer not null default 0 check (prompt_tokens >= 0),
  cached_prompt_tokens integer not null default 0 check (cached_prompt_tokens >= 0),
  completion_tokens integer not null default 0 check (completion_tokens >= 0),
  total_tokens integer not null default 0 check (total_tokens >= 0),
  latency_ms integer not null default 0 check (latency_ms >= 0),
  success boolean not null default true,
  fallback_used boolean not null default false,
  empty_reply boolean not null default false,
  json_recovered boolean not null default false,
  safety_modified boolean not null default false,
  safety_blocked boolean not null default false,
  handoff_triggered boolean not null default false,
  intent text not null default 'outro',
  estimated_usd numeric(12, 6) not null default 0 check (estimated_usd >= 0),
  created_at timestamptz not null default now()
);

create index if not exists ai_quality_events_created_idx
  on public.ai_quality_events (created_at desc);

create index if not exists ai_quality_events_provider_model_idx
  on public.ai_quality_events (provider, model, created_at desc);

create index if not exists ai_quality_events_origin_idx
  on public.ai_quality_events (origin, created_at desc);

do $$
declare
  tbl text;
begin
  foreach tbl in array array['kb_embedding_chunks', 'ai_quality_events'] loop
    execute format('alter table public.%I enable row level security', tbl);
    execute format('revoke all on public.%I from public', tbl);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on public.%I from anon', tbl);
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('revoke all on public.%I from authenticated', tbl);
    end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('grant select, insert, update, delete on public.%I to service_role', tbl);
    end if;
  end loop;
end $$;

comment on table public.kb_embedding_chunks is 'Índice vetorial persistido de seções das bases de conhecimento (service-role only).';
comment on table public.ai_quality_events is 'Telemetria anônima de qualidade de respostas da IA por provedor/modelo/tier sem PII (service-role only).';

commit;
