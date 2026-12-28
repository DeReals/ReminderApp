alter table public.finance_accounts
  add column if not exists payment_due_day smallint,
  add column if not exists payment_account_id uuid references public.finance_accounts (id) on delete set null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'finance_accounts_payment_schedule_check'
      and conrelid = 'public.finance_accounts'::regclass
  ) then
    alter table public.finance_accounts
      add constraint finance_accounts_payment_schedule_check check (
        (payment_due_day is null or payment_due_day between 1 and 31)
        and (payment_account_id is null or kind in ('credit_card', 'loan'))
      );
  end if;
end;
$$;

create or replace function public.validate_finance_payment_account_owner()
returns trigger
language plpgsql
as $$
begin
  if new.payment_account_id is not null and not exists (
    select 1 from public.finance_accounts
    where id = new.payment_account_id
      and user_id = new.user_id
      and kind in ('checking', 'savings', 'cash')
  ) then
    raise exception 'The payment account must be a liquid account owned by the debt account owner.'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists validate_finance_payment_account_owner on public.finance_accounts;
create trigger validate_finance_payment_account_owner
  before insert or update of user_id, kind, payment_account_id on public.finance_accounts
  for each row execute function public.validate_finance_payment_account_owner();
