-- Catálogo Personalizável de Produtos e Serviços da Lia Sync
-- Fonte única persistida em banco (service-role only, sem acesso direto do navegador).

begin;

create table if not exists public.catalog_field_definitions (
  id uuid primary key default gen_random_uuid(),
  field_key text not null unique check (field_key ~ '^[a-z][a-z0-9_]{1,47}$'),
  label text not null check (char_length(trim(label)) between 1 and 80),
  field_type text not null default 'text'
    check (field_type in ('text', 'textarea', 'number', 'currency', 'select', 'boolean')),
  applies_to text not null default 'all'
    check (applies_to in ('all', 'product', 'service')),
  options jsonb not null default '[]'::jsonb
    check (jsonb_typeof(options) = 'array'),
  required boolean not null default false,
  visible_to_ai boolean not null default true,
  placeholder text not null default '',
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists catalog_field_definitions_sort_idx
  on public.catalog_field_definitions (sort_order asc, created_at asc);

create table if not exists public.catalog_items (
  id uuid primary key default gen_random_uuid(),
  item_type text not null default 'service'
    check (item_type in ('product', 'service')),
  name text not null check (char_length(trim(name)) between 1 and 140),
  category text not null default '',
  sku text not null default '',
  summary text not null default '',
  description text not null default '',
  pricing_mode text not null default 'fixed'
    check (pricing_mode in ('fixed', 'starting_at', 'recurring', 'on_request')),
  price_cents integer check (price_cents is null or price_cents >= 0),
  billing_period text not null default 'none'
    check (billing_period in ('none', 'monthly', 'quarterly', 'yearly', 'hourly', 'per_session')),
  unit_label text not null default '',
  tags jsonb not null default '[]'::jsonb
    check (jsonb_typeof(tags) = 'array'),
  ai_notes text not null default '',
  custom_fields jsonb not null default '{}'::jsonb
    check (jsonb_typeof(custom_fields) = 'object'),
  active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists catalog_items_active_type_idx
  on public.catalog_items (active, item_type, sort_order asc);

create index if not exists catalog_items_category_idx
  on public.catalog_items (category, name);

do $$
declare
  tbl text;
begin
  foreach tbl in array array['catalog_field_definitions', 'catalog_items'] loop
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

comment on table public.catalog_field_definitions is 'Definições de campos personalizados do catálogo de produtos e serviços (service-role only).';
comment on table public.catalog_items is 'Catálogo oficial de produtos e serviços consultado pela Lia e gerenciado no painel (service-role only).';

commit;
