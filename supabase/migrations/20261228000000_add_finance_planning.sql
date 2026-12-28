create table if not exists public.finance_budgets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  category_id uuid not null references public.finance_categories (id) on delete restrict,
  amount_cents bigint not null check (amount_cents between 1 and 9007199254740991),
  cycle_type text not null check (cycle_type in ('monthly', 'custom')),
  custom_cycle_start date,
  custom_cycle_days integer,
  alert_percent smallint not null default 80 check (alert_percent between 1 and 100),
  created_at timestamptz not null default now(),
  check (
    (cycle_type = 'monthly' and custom_cycle_start is null and custom_cycle_days is null)
    or (cycle_type = 'custom' and custom_cycle_start is not null and custom_cycle_days is not null and custom_cycle_days between 1 and 3650)
  )
);

create unique index if not exists finance_budgets_unique_cycle_idx
  on public.finance_budgets (
    user_id,
    category_id,
    cycle_type,
    coalesce(custom_cycle_start, '0001-01-01'::date)
  );
create index if not exists finance_budgets_user_idx on public.finance_budgets (user_id);

create or replace function public.validate_finance_budget_owner()
returns trigger
language plpgsql
as $$
begin
  if not exists (
    select 1 from public.finance_categories
    where id = new.category_id and user_id = new.user_id and kind = 'expense'
  ) then
    raise exception 'A budget category must be an expense category owned by the budget owner.'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists validate_finance_budget_owner on public.finance_budgets;
create trigger validate_finance_budget_owner
  before insert or update on public.finance_budgets
  for each row execute function public.validate_finance_budget_owner();

create table if not exists public.finance_recurring (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 100),
  kind text not null check (kind in ('income', 'expense')),
  amount_cents bigint not null check (amount_cents between 1 and 9007199254740991),
  cadence text not null check (cadence in ('weekly', 'biweekly', 'monthly')),
  next_due_date date not null,
  day_of_month smallint,
  account_id uuid not null references public.finance_accounts (id) on delete restrict,
  category_id uuid not null references public.finance_categories (id) on delete restrict,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  check (
    (cadence = 'monthly' and day_of_month is not null and day_of_month between 1 and 31)
    or (cadence in ('weekly', 'biweekly') and day_of_month is null)
  )
);
create index if not exists finance_recurring_user_due_idx
  on public.finance_recurring (user_id, active, next_due_date);

create or replace function public.validate_finance_recurring_owner()
returns trigger
language plpgsql
as $$
begin
  if not exists (
    select 1 from public.finance_accounts
    where id = new.account_id and user_id = new.user_id
  ) then
    raise exception 'The recurring account must belong to the recurring item owner.' using errcode = '23514';
  end if;
  if not exists (
    select 1 from public.finance_categories
    where id = new.category_id and user_id = new.user_id and kind = new.kind
  ) then
    raise exception 'The recurring category must belong to the owner and match the recurring item type.'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists validate_finance_recurring_owner on public.finance_recurring;
create trigger validate_finance_recurring_owner
  before insert or update on public.finance_recurring
  for each row execute function public.validate_finance_recurring_owner();

create table if not exists public.finance_savings_goals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 100),
  target_cents bigint not null check (target_cents between 1 and 9007199254740991),
  deadline date,
  monthly_auto_cents bigint not null default 0 check (monthly_auto_cents between 0 and 9007199254740991),
  next_auto_date date,
  auto_day_of_month smallint,
  created_at timestamptz not null default now(),
  check (
    (monthly_auto_cents = 0 and next_auto_date is null and auto_day_of_month is null)
    or (monthly_auto_cents > 0 and next_auto_date is not null and auto_day_of_month is not null and auto_day_of_month between 1 and 31)
  )
);
create index if not exists finance_savings_goals_user_idx on public.finance_savings_goals (user_id);

create table if not exists public.finance_goal_contributions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  goal_id uuid not null references public.finance_savings_goals (id) on delete cascade,
  amount_cents bigint not null check (amount_cents between 1 and 9007199254740991),
  contribution_date date not null,
  source text not null check (source in ('manual', 'automatic')),
  idempotency_key text not null unique check (char_length(idempotency_key) between 1 and 180),
  created_at timestamptz not null default now()
);
create index if not exists finance_goal_contributions_user_goal_idx
  on public.finance_goal_contributions (user_id, goal_id, contribution_date);

create or replace function public.validate_finance_goal_contribution_owner()
returns trigger
language plpgsql
as $$
begin
  if not exists (
    select 1 from public.finance_savings_goals
    where id = new.goal_id and user_id = new.user_id
  ) then
    raise exception 'The savings goal must belong to the contribution owner.' using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists validate_finance_goal_contribution_owner on public.finance_goal_contributions;
create trigger validate_finance_goal_contribution_owner
  before insert or update on public.finance_goal_contributions
  for each row execute function public.validate_finance_goal_contribution_owner();

alter table public.finance_transactions
  add column if not exists recurring_template_id uuid references public.finance_recurring (id) on delete restrict,
  add column if not exists recurring_occurrence_date date;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'finance_transactions_recurring_pair_check'
      and conrelid = 'public.finance_transactions'::regclass
  ) then
    alter table public.finance_transactions
      add constraint finance_transactions_recurring_pair_check check (
        (recurring_template_id is null and recurring_occurrence_date is null)
        or (recurring_template_id is not null and recurring_occurrence_date is not null)
      );
  end if;
end;
$$;

create unique index if not exists finance_transactions_recurring_occurrence_idx
  on public.finance_transactions (recurring_template_id, recurring_occurrence_date)
  where recurring_template_id is not null;

create or replace function public.validate_finance_transaction_owner()
returns trigger
language plpgsql
as $$
declare
  line jsonb;
  line_category_id uuid;
  recurring_kind text;
  recurring_amount bigint;
  recurring_account_id uuid;
  recurring_category_id uuid;
  recurring_due_date date;
begin
  if not exists (
    select 1 from public.finance_accounts
    where id = new.account_id and user_id = new.user_id
  ) then
    raise exception 'The transaction account must belong to the transaction owner.' using errcode = '23514';
  end if;

  if new.transfer_account_id is not null and not exists (
    select 1 from public.finance_accounts
    where id = new.transfer_account_id and user_id = new.user_id
  ) then
    raise exception 'The destination account must belong to the transaction owner.' using errcode = '23514';
  end if;

  if new.category_id is not null and not exists (
    select 1 from public.finance_categories
    where id = new.category_id and user_id = new.user_id and kind = new.kind
  ) then
    raise exception 'The transaction category must belong to the transaction owner and match its type.' using errcode = '23514';
  end if;

  for line in select value from jsonb_array_elements(new.split_lines)
  loop
    if coalesce(line->>'category_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'Every split line must have a valid category.' using errcode = '23514';
    end if;
    line_category_id := (line->>'category_id')::uuid;
    if not exists (
      select 1 from public.finance_categories
      where id = line_category_id and user_id = new.user_id and kind = new.kind
    ) then
      raise exception 'Every split category must belong to the transaction owner and match its type.' using errcode = '23514';
    end if;
  end loop;

  if new.recurring_template_id is not null then
    select kind, amount_cents, account_id, category_id, next_due_date
      into recurring_kind, recurring_amount, recurring_account_id, recurring_category_id, recurring_due_date
    from public.finance_recurring
    where id = new.recurring_template_id and user_id = new.user_id and active;
    if recurring_kind is distinct from new.kind
      or recurring_amount is distinct from new.amount_cents
      or recurring_account_id is distinct from new.account_id
      or recurring_category_id is distinct from new.category_id
      or recurring_due_date is distinct from new.recurring_occurrence_date then
      raise exception 'The transaction does not match its active recurring occurrence.'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

alter table public.finance_budgets enable row level security;
alter table public.finance_recurring enable row level security;
alter table public.finance_savings_goals enable row level security;
alter table public.finance_goal_contributions enable row level security;

drop policy if exists "Users manage their finance budgets" on public.finance_budgets;
create policy "Users manage their finance budgets" on public.finance_budgets
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists "Users manage their finance recurring items" on public.finance_recurring;
create policy "Users manage their finance recurring items" on public.finance_recurring
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists "Users manage their savings goals" on public.finance_savings_goals;
create policy "Users manage their savings goals" on public.finance_savings_goals
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists "Users manage their savings goal contributions" on public.finance_goal_contributions;
create policy "Users manage their savings goal contributions" on public.finance_goal_contributions
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.finance_budgets to authenticated;
grant select, insert, update, delete on public.finance_recurring to authenticated;
grant select, insert, update, delete on public.finance_savings_goals to authenticated;
grant select, insert, update, delete on public.finance_goal_contributions to authenticated;
