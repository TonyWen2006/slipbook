-- =============================================================================
-- AI Receipt Tracker (V2 + V3) - Supabase PostgreSQL & Storage Schema + RLS
-- Safe to run on both fresh projects and existing V1 databases
-- =============================================================================

create table if not exists public.expenses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  merchant_name text not null,
  transaction_date date not null default current_date,
  total_amount numeric(12, 2) not null check (total_amount >= 0),
  currency text not null default 'HKD',
  category text not null default 'other',
  items jsonb not null default '[]'::jsonb,
  notes text not null default '',
  tags text[] not null default '{}',
  receipt_image_path text,
  image_hash text,
  is_warranty boolean not null default false,
  warranty_months integer not null default 0,
  is_recurring boolean not null default false,
  status text not null default 'confirmed' check (status in ('draft', 'confirmed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Non-destructive V2/V3 column upgrades for existing V1 tables
alter table public.expenses add column if not exists image_hash text;
alter table public.expenses add column if not exists is_warranty boolean not null default false;
alter table public.expenses add column if not exists warranty_months integer not null default 0;
alter table public.expenses add column if not exists is_recurring boolean not null default false;

create index if not exists idx_expenses_user_date
  on public.expenses (user_id, transaction_date desc);

create index if not exists idx_expenses_user_category
  on public.expenses (user_id, category);

create index if not exists idx_expenses_user_updated
  on public.expenses (user_id, updated_at desc);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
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
