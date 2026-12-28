alter table public.finance_accounts
  add column if not exists credit_limit_cents bigint,
  add column if not exists interest_rate_bps integer not null default 0,
  add column if not exists promotional_rate_bps integer,
  add column if not exists promo_expiry_date date,
  add column if not exists minimum_payment_cents bigint not null default 0;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'finance_accounts_debt_terms_check'
      and conrelid = 'public.finance_accounts'::regclass
  ) then
    alter table public.finance_accounts
      add constraint finance_accounts_debt_terms_check check (
        interest_rate_bps between 0 and 100000
        and (promotional_rate_bps is null or promotional_rate_bps between 0 and 100000)
        and (minimum_payment_cents between 0 and 9007199254740991)
        and (credit_limit_cents is null or (kind = 'credit_card' and credit_limit_cents between 0 and 9007199254740991))
        and (
          (promotional_rate_bps is null and promo_expiry_date is null)
          or (promotional_rate_bps is not null and promo_expiry_date is not null)
        )
        and (
          kind in ('credit_card', 'loan')
          or (
            interest_rate_bps = 0
            and promotional_rate_bps is null
            and promo_expiry_date is null
            and minimum_payment_cents = 0
            and credit_limit_cents is null
          )
        )
      );
  end if;
end;
$$;

create table if not exists public.finance_debt_settings (
  user_id uuid primary key references auth.users (id) on delete cascade,
  monthly_payment_budget_cents bigint check (
    monthly_payment_budget_cents is null
    or monthly_payment_budget_cents between 0 and 9007199254740991
  ),
  roundups_enabled boolean not null default false,
  snowflake_cents bigint not null default 0 check (snowflake_cents between 0 and 9007199254740991),
  snowflake_target_account_id uuid references public.finance_accounts (id) on delete set null,
  round_up_target_account_id uuid references public.finance_accounts (id) on delete set null,
  custom_order uuid[] not null default '{}',
  updated_at timestamptz not null default now()
);

create or replace function public.validate_finance_debt_settings_owner()
returns trigger
language plpgsql
as $$
begin
  if new.snowflake_target_account_id is not null and not exists (
    select 1 from public.finance_accounts
    where id = new.snowflake_target_account_id
      and user_id = new.user_id
      and kind in ('credit_card', 'loan')
  ) then
    raise exception 'The snowflake target must be a debt account owned by the settings owner.'
      using errcode = '23514';
  end if;

  if new.round_up_target_account_id is not null and not exists (
    select 1 from public.finance_accounts
    where id = new.round_up_target_account_id
      and user_id = new.user_id
      and kind in ('credit_card', 'loan')
  ) then
    raise exception 'The round-up target must be a debt account owned by the settings owner.'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists validate_finance_debt_settings_owner on public.finance_debt_settings;
create trigger validate_finance_debt_settings_owner
  before insert or update on public.finance_debt_settings
  for each row execute function public.validate_finance_debt_settings_owner();

alter table public.finance_debt_settings enable row level security;

drop policy if exists "Users manage their finance debt settings" on public.finance_debt_settings;
create policy "Users manage their finance debt settings" on public.finance_debt_settings
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.finance_debt_settings to authenticated;
