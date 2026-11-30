-- Módulo Financeiro Comercial & ROI com IA: lançamentos (cobranças e despesas) e configurações.
-- Acesso estrito pelo backend service-role (RLS habilitado sem políticas para anon/authenticated).
begin;

create table if not exists public.finance_entries (
  id text primary key,
  entry_type text not null check (entry_type in ('receivable', 'expense')),
  title text not null,
  category text not null default 'venda',
  amount_cents integer not null check (amount_cents >= 0),
  paid_amount_cents integer not null default 0 check (paid_amount_cents >= 0),
  status text not null default 'pending' check (status in ('pending', 'paid', 'overdue', 'cancelled')),
  due_date date not null,
  paid_at timestamptz,
  phone text not null default '',
  client_name text not null default '',
  crm_deal_key text,
  order_nsu text,
  payment_method text not null default 'manual'
    check (payment_method in ('manual', 'pix_copy_paste', 'pix_key', 'checkout', 'bank_transfer', 'credit_card', 'boleto', 'cash')),
  payment_url text not null default '',
  checkout_url text not null default '',
  pix_payload text not null default '',
  recurring_mode text not null default 'none'
    check (recurring_mode in ('none', 'monthly', 'weekly', 'yearly')),
  source text not null default 'manual',
  notes text not null default '',
  reminders_sent jsonb not null default '{}'::jsonb check (jsonb_typeof(reminders_sent) = 'object'),
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists finance_entries_type_due_idx
  on public.finance_entries (entry_type, due_date desc);

create index if not exists finance_entries_status_due_idx
  on public.finance_entries (status, due_date asc);

create index if not exists finance_entries_phone_created_idx
  on public.finance_entries (phone, created_at desc)
  where phone <> '';

create unique index if not exists finance_entries_crm_deal_key_uidx
  on public.finance_entries (crm_deal_key)
  where crm_deal_key is not null and crm_deal_key <> '';

create unique index if not exists finance_entries_order_nsu_uidx
  on public.finance_entries (order_nsu)
  where order_nsu is not null and order_nsu <> '';

drop trigger if exists finance_entries_set_updated_at on public.finance_entries;
create trigger finance_entries_set_updated_at
  before update on public.finance_entries
  for each row execute function public.set_updated_at();

create table if not exists public.finance_settings (
  id text primary key default 'default',
  auto_charge_on_won boolean not null default true,
  default_due_days integer not null default 3 check (default_due_days between 0 and 90),
  default_payment_method text not null default 'manual'
    check (default_payment_method in ('manual', 'pix_copy_paste', 'checkout')),
  usd_to_brl_rate numeric(10, 4) not null default 5.8000 check (usd_to_brl_rate > 0),
  whatsapp_reminder_enabled boolean not null default false,
  reminder_days_before integer not null default 2 check (reminder_days_before between 0 and 30),
  reminder_on_due_date boolean not null default true,
  reminder_days_overdue integer not null default 3 check (reminder_days_overdue between 0 and 60),
  reminder_template text not null default '',
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  updated_at timestamptz not null default now()
);

drop trigger if exists finance_settings_set_updated_at on public.finance_settings;
create trigger finance_settings_set_updated_at
  before update on public.finance_settings
  for each row execute function public.set_updated_at();

do $$
declare
  tbl text;
begin
  foreach tbl in array array['finance_entries', 'finance_settings'] loop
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

comment on table public.finance_entries is
  'Lançamentos financeiros comerciais (cobranças e despesas) conciliados com CRM e Pix/InfinitePay. Acesso backend-only.';
comment on table public.finance_settings is
  'Configurações do módulo financeiro (automação CRM, régua WhatsApp e câmbio ROI IA). Acesso backend-only.';

commit;
