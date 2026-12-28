alter table public.finance_categories
  add column if not exists is_essential boolean not null default false;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'finance_categories_essential_kind_check'
      and conrelid = 'public.finance_categories'::regclass
  ) then
    alter table public.finance_categories
      add constraint finance_categories_essential_kind_check check (
        not is_essential or kind = 'expense'
      );
  end if;
end;
$$;

create table if not exists public.finance_growth_settings (
  user_id uuid primary key references auth.users (id) on delete cascade,
  allocation_debt_percent smallint not null default 50 check (allocation_debt_percent between 0 and 100),
  allocation_emergency_percent smallint not null default 30 check (allocation_emergency_percent between 0 and 100),
  allocation_investing_percent smallint not null default 20 check (allocation_investing_percent between 0 and 100),
  idle_cash_threshold_cents bigint not null default 100000 check (
    idle_cash_threshold_cents between 0 and 9007199254740991
  ),
  check (allocation_debt_percent + allocation_emergency_percent + allocation_investing_percent = 100)
);

alter table public.finance_growth_settings enable row level security;

drop policy if exists "Users manage their finance growth settings" on public.finance_growth_settings;
create policy "Users manage their finance growth settings" on public.finance_growth_settings
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.finance_growth_settings to authenticated;

create table if not exists public.finance_sweep_rules (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  source_account_id uuid not null references public.finance_accounts (id) on delete cascade,
  destination_account_id uuid not null references public.finance_accounts (id) on delete cascade,
  threshold_balance_cents bigint not null check (threshold_balance_cents between 0 and 9007199254740991),
  sweep_mode text not null check (sweep_mode in ('excess', 'fixed')),
  fixed_amount_cents bigint,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  check (source_account_id <> destination_account_id),
  check (
    (sweep_mode = 'excess' and fixed_amount_cents is null)
    or (
      sweep_mode = 'fixed'
      and fixed_amount_cents is not null
      and fixed_amount_cents between 1 and 9007199254740991
    )
  )
);

create index if not exists finance_sweep_rules_user_created_idx
  on public.finance_sweep_rules (user_id, created_at);

create or replace function public.validate_finance_sweep_rule_owner()
returns trigger
language plpgsql
as $$
begin
  if not exists (
    select 1 from public.finance_accounts
    where id = new.source_account_id
      and user_id = new.user_id
      and kind in ('checking', 'savings', 'cash')
  ) then
    raise exception 'The sweep source must be a liquid account owned by the rule owner.'
      using errcode = '23514';
  end if;

  if not exists (
    select 1 from public.finance_accounts
    where id = new.destination_account_id
      and user_id = new.user_id
  ) then
    raise exception 'The sweep destination must be an account owned by the rule owner.'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists validate_finance_sweep_rule_owner on public.finance_sweep_rules;
create trigger validate_finance_sweep_rule_owner
  before insert or update of user_id, source_account_id, destination_account_id
  on public.finance_sweep_rules
  for each row execute function public.validate_finance_sweep_rule_owner();

alter table public.finance_sweep_rules enable row level security;

drop policy if exists "Users manage their finance sweep rules" on public.finance_sweep_rules;
create policy "Users manage their finance sweep rules" on public.finance_sweep_rules
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.finance_sweep_rules to authenticated;
