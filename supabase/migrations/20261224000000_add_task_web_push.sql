create table if not exists public.task_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);

alter table public.task_push_subscriptions enable row level security;

drop policy if exists "Users can view their own task push subscriptions" on public.task_push_subscriptions;
create policy "Users can view their own task push subscriptions"
  on public.task_push_subscriptions for select
  using ((select auth.uid()) = user_id);

drop policy if exists "Users can create their own task push subscriptions" on public.task_push_subscriptions;
create policy "Users can create their own task push subscriptions"
  on public.task_push_subscriptions for insert
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can update their own task push subscriptions" on public.task_push_subscriptions;
create policy "Users can update their own task push subscriptions"
  on public.task_push_subscriptions for update
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can delete their own task push subscriptions" on public.task_push_subscriptions;
create policy "Users can delete their own task push subscriptions"
  on public.task_push_subscriptions for delete
  using ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.task_push_subscriptions to authenticated;
grant all on public.task_push_subscriptions to service_role;

create table if not exists public.task_push_deliveries (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.tasks (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  due_at timestamptz not null,
  endpoint text not null,
  status text not null check (status in ('sending', 'sent', 'failed')),
  attempt_count integer not null default 1,
  attempted_at timestamptz not null default now(),
  delivered_at timestamptz,
  error_message text,
  unique (task_id, due_at, endpoint)
);

create index if not exists task_push_deliveries_user_id_idx
  on public.task_push_deliveries (user_id, attempted_at desc);

alter table public.task_push_deliveries enable row level security;
grant all on public.task_push_deliveries to service_role;

create or replace function public.claim_task_push_delivery(
  p_task_id uuid,
  p_due_at timestamptz,
  p_endpoint text
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  claimed_id uuid;
begin
  insert into public.task_push_deliveries (
    task_id, user_id, due_at, endpoint, status, attempt_count, attempted_at
  )
  select task.id, task.user_id, task.due_at, subscription.endpoint, 'sending', 1, now()
  from public.tasks as task
  join public.task_push_subscriptions as subscription
    on subscription.user_id = task.user_id and subscription.endpoint = p_endpoint
  where task.id = p_task_id
    and task.due_at = p_due_at
    and task.due_at <= now()
    and task.completed_at is null
  on conflict (task_id, due_at, endpoint) do update
    set status = 'sending',
        attempt_count = public.task_push_deliveries.attempt_count + 1,
        attempted_at = now(),
        error_message = null
    where public.task_push_deliveries.status in ('failed', 'sending')
      and public.task_push_deliveries.attempted_at < now() - interval '5 minutes'
  returning id into claimed_id;

  return claimed_id;
end;
$$;

revoke all on function public.claim_task_push_delivery(uuid, timestamptz, text) from public, anon, authenticated;
grant execute on function public.claim_task_push_delivery(uuid, timestamptz, text) to service_role;
