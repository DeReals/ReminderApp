create table if not exists public.finance_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  kind text not null check (kind in ('checking', 'savings', 'credit_card', 'cash', 'loan', 'investment')),
  opening_balance_cents bigint not null default 0 check (opening_balance_cents between -9007199254740991 and 9007199254740991),
  created_at timestamptz not null default now()
);

create table if not exists public.finance_categories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  kind text not null check (kind in ('income', 'expense')),
  parent_id uuid references public.finance_categories (id) on delete set null,
  created_at timestamptz not null default now()
);

create or replace function public.validate_finance_category_owner()
returns trigger
language plpgsql
as $$
declare
  parent_user_id uuid;
  parent_kind text;
  parent_parent_id uuid;
begin
  if new.parent_id is null then
    return new;
  end if;

  select user_id, kind, parent_id into parent_user_id, parent_kind, parent_parent_id
  from public.finance_categories where id = new.parent_id;
  if parent_user_id is distinct from new.user_id or parent_kind is distinct from new.kind or parent_parent_id is not null then
    raise exception 'A subcategory must have a parent category of the same type owned by the same user.'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists validate_finance_category_owner on public.finance_categories;
create trigger validate_finance_category_owner
  before insert or update of user_id, kind, parent_id on public.finance_categories
  for each row execute function public.validate_finance_category_owner();

create unique index if not exists finance_categories_user_name_kind_idx
  on public.finance_categories (user_id, lower(name), kind, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid));

create or replace function public.finance_splits_are_valid(p_splits jsonb, p_amount_cents bigint)
returns boolean
language plpgsql
immutable
as $$
declare
  line jsonb;
  line_total bigint := 0;
  line_amount bigint;
begin
  if jsonb_typeof(p_splits) <> 'array' then
    return false;
  end if;
  if jsonb_array_length(p_splits) = 0 then
    return true;
  end if;

  for line in select value from jsonb_array_elements(p_splits)
  loop
    if jsonb_typeof(line) <> 'object'
      or coalesce(line->>'category_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or coalesce(line->>'amount_cents', '') !~ '^[1-9][0-9]*$' then
      return false;
    end if;
    line_amount := (line->>'amount_cents')::bigint;
    line_total := line_total + line_amount;
  end loop;

  return line_total = p_amount_cents;
exception when numeric_value_out_of_range or invalid_text_representation then
  return false;
end;
$$;

create table if not exists public.finance_transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('income', 'expense', 'transfer')),
  amount_cents bigint not null check (amount_cents between 1 and 9007199254740991),
  transaction_date date not null default current_date,
  account_id uuid not null references public.finance_accounts (id) on delete restrict,
  transfer_account_id uuid references public.finance_accounts (id) on delete restrict,
  category_id uuid references public.finance_categories (id) on delete set null,
  notes text not null default '' check (char_length(notes) <= 1000),
  tags text[] not null default '{}',
  split_lines jsonb not null default '[]'::jsonb,
  receipt_path text,
  created_at timestamptz not null default now(),
  check (public.finance_splits_are_valid(split_lines, amount_cents)),
  check (
    (kind = 'transfer' and transfer_account_id is not null and transfer_account_id <> account_id and category_id is null and split_lines = '[]'::jsonb)
    or (kind in ('income', 'expense') and transfer_account_id is null and (category_id is not null or jsonb_array_length(split_lines) > 0))
  )
);

create or replace function public.validate_finance_transaction_owner()
returns trigger
language plpgsql
as $$
declare
  line jsonb;
  line_category_id uuid;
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
  return new;
end;
$$;

drop trigger if exists validate_finance_transaction_owner on public.finance_transactions;
create trigger validate_finance_transaction_owner
  before insert or update on public.finance_transactions
  for each row execute function public.validate_finance_transaction_owner();

create index if not exists finance_accounts_user_idx on public.finance_accounts (user_id);
create index if not exists finance_categories_user_idx on public.finance_categories (user_id, kind);
create index if not exists finance_transactions_user_date_idx on public.finance_transactions (user_id, transaction_date desc);

alter table public.finance_accounts enable row level security;
alter table public.finance_categories enable row level security;
alter table public.finance_transactions enable row level security;

drop policy if exists "Users manage their finance accounts" on public.finance_accounts;
create policy "Users manage their finance accounts" on public.finance_accounts
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists "Users manage their finance categories" on public.finance_categories;
create policy "Users manage their finance categories" on public.finance_categories
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists "Users manage their finance transactions" on public.finance_transactions;
create policy "Users manage their finance transactions" on public.finance_transactions
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.finance_accounts to authenticated;
grant select, insert, update, delete on public.finance_categories to authenticated;
grant select, insert, update, delete on public.finance_transactions to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('finance-receipts', 'finance-receipts', false, 10485760, array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
on conflict (id) do nothing;

drop policy if exists "Users manage their own finance receipts" on storage.objects;
create policy "Users manage their own finance receipts" on storage.objects
  for all to authenticated
  using (bucket_id = 'finance-receipts' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'finance-receipts' and (storage.foldername(name))[1] = (select auth.uid())::text);
