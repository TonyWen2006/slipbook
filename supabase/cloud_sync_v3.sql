-- Slipbook cloud metadata v3. Additive migration; existing expenses and quota untouched.
create table if not exists public.slipbook_sync_records (
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('accounts','categories','budgets','rules','statement_txns','monthly_closures','reports','settings')),
  record_id text not null check (length(record_id) between 1 and 250),
  revision bigint not null default 1 check (revision > 0),
  payload jsonb,
  deleted boolean not null default false,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (user_id, kind, record_id),
  check ((deleted and payload is null) or (not deleted and jsonb_typeof(payload) = 'object' and payload is not null))
);
alter table public.slipbook_sync_records enable row level security;
revoke all on public.slipbook_sync_records from public, anon, authenticated;
grant select, insert, update on public.slipbook_sync_records to authenticated;
create policy slipbook_records_select on public.slipbook_sync_records for select to authenticated using ((select auth.uid()) = user_id);
create policy slipbook_records_insert on public.slipbook_sync_records for insert to authenticated with check ((select auth.uid()) = user_id);
create policy slipbook_records_update on public.slipbook_sync_records for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create or replace function public.slipbook_apply_metadata(p_changes jsonb)
returns setof public.slipbook_sync_records
language plpgsql security invoker set search_path = ''
as $$
declare
  change jsonb;
  owner_id uuid := auth.uid();
  expected bigint;
  k text;
  rid text;
  body jsonb;
begin
  if owner_id is null then raise exception 'Authentication required'; end if;
  if jsonb_typeof(p_changes) is distinct from 'array' or jsonb_array_length(p_changes) > 100 then
    raise exception 'Invalid metadata batch';
  end if;
  for change in select value from jsonb_array_elements(p_changes)
  loop
    k := change->>'kind';
    rid := change->>'record_id';
    expected := (change->>'expected_revision')::bigint;
    body := case when change->'payload' = 'null'::jsonb then null else change->'payload' end;
    if expected is null or expected < 0 then raise exception 'Invalid expected revision'; end if;
    if expected = 0 then
      if body is not null then
        return query insert into public.slipbook_sync_records(user_id,kind,record_id,revision,payload,deleted)
        values(owner_id,k,rid,1,body,false)
        on conflict(user_id,kind,record_id) do nothing returning *;
      end if;
    else
      return query update public.slipbook_sync_records as r
      set payload=body, deleted=(body is null), revision=r.revision+1, updated_at=clock_timestamp()
      where r.user_id=owner_id and r.kind=k and r.record_id=rid and r.revision=expected returning r.*;
    end if;
  end loop;
end;
$$;
revoke all on function public.slipbook_apply_metadata(jsonb) from public, anon, authenticated;
grant execute on function public.slipbook_apply_metadata(jsonb) to authenticated;
