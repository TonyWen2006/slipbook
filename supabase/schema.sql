-- =============================================================================
-- Slipbook (Schema v2) - Supabase PostgreSQL & Storage Schema + RLS
-- Safe to run on both fresh projects and existing v1 databases
-- =============================================================================

create table if not exists public.expenses (
  id uuid primary key default gen_random_uuid(),
  ledger_id text not null default 'local-default',
  user_id uuid not null references auth.users(id) on delete cascade,
  type text not null default 'expense' check (type in ('expense', 'income', 'transfer', 'refund')),
  account_id text not null default 'acc-octopus',
  to_account_id text,
  parent_id uuid references public.expenses(id) on delete set null,
  merchant_name text not null,
  transaction_date date not null default current_date,
  total_amount numeric(14, 2) not null check (total_amount >= 0),
  currency text not null default 'HKD',
  fx_rate numeric(14, 6),
  base_amount numeric(14, 2),
  base_currency text,
  fx_rate_date text,
  category text not null default 'other',
  category_id text not null default 'cat-other',
  subcategory_id text,
  items jsonb not null default '[]'::jsonb,
  notes text not null default '',
  tags text[] not null default '{}',
  receipt_image_path text,
  image_hash text,
  perceptual_hash text,
  match_status text not null default 'unmatched' check (match_status in ('unmatched', 'matched', 'ignored')),
  import_batch_id text,
  is_warranty boolean not null default false,
  warranty_months integer not null default 0,
  is_recurring boolean not null default false,
  status text not null default 'confirmed' check (status in ('draft', 'confirmed')),
  version integer not null default 1,
  schema_version integer not null default 2,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Non-destructive v2 column upgrades for existing v1 tables
alter table public.expenses add column if not exists ledger_id text not null default 'local-default';
alter table public.expenses add column if not exists type text not null default 'expense';
alter table public.expenses add column if not exists account_id text not null default 'acc-octopus';
alter table public.expenses add column if not exists to_account_id text;
alter table public.expenses add column if not exists parent_id uuid references public.expenses(id) on delete set null;
alter table public.expenses add column if not exists fx_rate numeric(14, 6);
alter table public.expenses add column if not exists base_amount numeric(14, 2);
alter table public.expenses add column if not exists base_currency text;
alter table public.expenses add column if not exists fx_rate_date text;
alter table public.expenses add column if not exists category_id text not null default 'cat-other';
alter table public.expenses add column if not exists subcategory_id text;
alter table public.expenses add column if not exists image_hash text;
alter table public.expenses add column if not exists perceptual_hash text;
alter table public.expenses add column if not exists match_status text not null default 'unmatched';
alter table public.expenses add column if not exists import_batch_id text;
alter table public.expenses add column if not exists is_warranty boolean not null default false;
alter table public.expenses add column if not exists warranty_months integer not null default 0;
alter table public.expenses add column if not exists is_recurring boolean not null default false;
alter table public.expenses add column if not exists version integer not null default 1;
alter table public.expenses add column if not exists schema_version integer not null default 2;
alter table public.expenses add column if not exists deleted_at timestamptz;

create index if not exists idx_expenses_user_date
  on public.expenses (user_id, transaction_date desc);

create index if not exists idx_expenses_user_updated
  on public.expenses (user_id, updated_at desc, id);

create index if not exists idx_expenses_user_account
  on public.expenses (user_id, account_id, transaction_date desc);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_expenses_updated_at on public.expenses;
create trigger trg_expenses_updated_at
  before update on public.expenses
  for each row
  execute function public.set_updated_at();

alter table public.expenses enable row level security;

drop policy if exists "Users can view their own expenses" on public.expenses;
create policy "Users can view their own expenses"
  on public.expenses for select using (auth.uid() = user_id);

drop policy if exists "Users can insert their own expenses" on public.expenses;
create policy "Users can insert their own expenses"
  on public.expenses for insert with check (auth.uid() = user_id);

drop policy if exists "Users can update their own expenses" on public.expenses;
create policy "Users can update their own expenses"
  on public.expenses for update
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "Users can delete their own expenses" on public.expenses;
create policy "Users can delete their own expenses"
  on public.expenses for delete using (auth.uid() = user_id);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'receipts',
  'receipts',
  false,
  5242880,
  array['image/webp', 'image/jpeg', 'image/png']
)
on conflict (id) do update
set public = false,
    file_size_limit = 5242880,
    allowed_mime_types = array['image/webp', 'image/jpeg', 'image/png'];

drop policy if exists "Users can view their own receipt images" on storage.objects;
create policy "Users can view their own receipt images"
  on storage.objects for select
  using (bucket_id = 'receipts' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "Users can upload their own receipt images" on storage.objects;
create policy "Users can upload their own receipt images"
  on storage.objects for insert
  with check (bucket_id = 'receipts' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "Users can update their own receipt images" on storage.objects;
create policy "Users can update their own receipt images"
  on storage.objects for update
  using (bucket_id = 'receipts' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "Users can delete their own receipt images" on storage.objects;
create policy "Users can delete their own receipt images"
  on storage.objects for delete
  using (bucket_id = 'receipts' and (storage.foldername(name))[1] = auth.uid()::text);

-- Server-only shared API quota: atomic counters across Vercel instances.
create table if not exists public.slipbook_api_quota (
  key text primary key,
  used integer not null default 0,
  expires_at timestamptz not null
);
alter table public.slipbook_api_quota enable row level security;
revoke all on public.slipbook_api_quota from anon, authenticated;

create or replace function public.consume_slipbook_quota(bucket text, window_seconds integer, max_requests integer, daily_cap integer)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  slot text;
  today_key text;
  accepted integer;
begin
  if window_seconds < 1 or max_requests < 1 or daily_cap < 0 or length(bucket) > 160 then return false; end if;
  delete from public.slipbook_api_quota where expires_at < now();
  slot := 'window:' || bucket || ':' || floor(extract(epoch from now()) / window_seconds)::text;
  insert into public.slipbook_api_quota as q(key, used, expires_at)
    values (slot, 1, now() + make_interval(secs => window_seconds))
    on conflict (key) do update set used = q.used + 1 where q.used < max_requests
    returning used into accepted;
  if accepted is null then return false; end if;
  if daily_cap > 0 then
    today_key := 'global:' || (now() at time zone 'UTC')::date::text;
    accepted := null;
    insert into public.slipbook_api_quota as q(key, used, expires_at)
      values(today_key, 1, now() + interval '1 day')
      on conflict (key) do update set used = q.used + 1 where q.used < daily_cap
      returning used into accepted;
    if accepted is null then return false; end if;
  end if;
  return true;
end;
$$;
revoke all on function public.consume_slipbook_quota(text, integer, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_slipbook_quota(text, integer, integer, integer) to service_role;

-- Explicit Data API privileges for newly provisioned projects.
revoke all on table public.expenses from public, anon, authenticated;
grant select, insert, update, delete on table public.expenses to authenticated;
revoke all on table public.slipbook_api_quota from public, anon, authenticated;
grant select, insert, update, delete on table public.slipbook_api_quota to service_role;
