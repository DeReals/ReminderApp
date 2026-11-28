alter table public.discipline_habits
  add column if not exists archived_at timestamptz,
  add column if not exists target_action text,
  add column if not exists anchor_cue text,
  add column if not exists identity_line text,
  add column if not exists time_of_day text check (time_of_day is null or time_of_day in ('morning', 'afternoon', 'evening')),
  add column if not exists estimated_minutes smallint check (estimated_minutes is null or estimated_minutes between 1 and 1440),
  add column if not exists linked_course text,
  add column if not exists color text,
  add column if not exists icon text,
  add column if not exists sort_order integer not null default 0,
  add column if not exists frequency_type text not null default 'weekdays'
    check (frequency_type in ('weekdays', 'weekly')),
  add column if not exists weekly_target smallint check (weekly_target is null or weekly_target between 1 and 7),
  add column if not exists day_ends_at time not null default time '03:00';

create table if not exists public.discipline_schedule_history (
  id uuid primary key default gen_random_uuid(),
  habit_id uuid not null references public.discipline_habits(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  effective_from date not null,
  days_of_week smallint[] not null,
  frequency_type text not null default 'weekdays'
    check (frequency_type in ('weekdays', 'weekly')),
  weekly_target smallint check (weekly_target is null or weekly_target between 1 and 7),
  unique (habit_id, effective_from)
);

create index if not exists discipline_schedule_history_habit_date_idx
  on public.discipline_schedule_history (habit_id, effective_from desc);

alter table public.discipline_schedule_history enable row level security;

drop policy if exists "Users can manage their own discipline schedule history" on public.discipline_schedule_history;
create policy "Users can manage their own discipline schedule history"
  on public.discipline_schedule_history for all
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.discipline_schedule_history to authenticated;

insert into public.discipline_schedule_history (habit_id, user_id, effective_from, days_of_week, frequency_type, weekly_target)
select id, user_id, created_at::date, days_of_week,
       coalesce(frequency_type, 'weekdays'), weekly_target
from public.discipline_habits
where not exists (
  select 1 from public.discipline_schedule_history h
  where h.habit_id = discipline_habits.id
);

alter table public.discipline_logs
  add column if not exists local_date date,
  add column if not exists tier text check (tier is null or tier in ('minimum', 'full', 'exceeded')),
  add column if not exists note text,
  add column if not exists missed_reason text,
  add column if not exists completed_at timestamptz;

update public.discipline_logs
set local_date = completed_on
where local_date is null;

alter table public.discipline_logs
  alter column local_date set not null,
  alter column completed_at set default now();

alter table public.discipline_logs
  drop constraint if exists discipline_logs_one_checkin_per_day;

drop index if exists discipline_logs_habit_local_date_key;
create unique index discipline_logs_habit_local_date_key
  on public.discipline_logs (habit_id, local_date);

create table if not exists public.discipline_vacations (
  id uuid primary key default gen_random_uuid(),
  habit_id uuid not null references public.discipline_habits(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  start_date date not null,
  end_date date not null,
  reason text,
  created_at timestamptz not null default now(),
  check (end_date >= start_date)
);

alter table public.discipline_vacations enable row level security;

drop policy if exists "Users can manage their own discipline vacations" on public.discipline_vacations;
create policy "Users can manage their own discipline vacations"
  on public.discipline_vacations for all
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.discipline_vacations to authenticated;

create index if not exists discipline_vacations_habit_dates_idx
  on public.discipline_vacations (habit_id, start_date, end_date);

create table if not exists public.discipline_miss_reasons (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  habit_id uuid not null references public.discipline_habits(id) on delete cascade,
  local_date date not null,
  reason text not null check (reason in ('tired', 'busy', 'forgot', 'too_hard', 'sick', 'other')),
  created_at timestamptz not null default now(),
  unique (habit_id, local_date)
);

alter table public.discipline_miss_reasons enable row level security;

drop policy if exists "Users can manage their own discipline miss reasons" on public.discipline_miss_reasons;
create policy "Users can manage their own discipline miss reasons"
  on public.discipline_miss_reasons for all
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.discipline_miss_reasons to authenticated;

create or replace view public.discipline_daily_stats as
select
  h.id as habit_id,
  h.user_id,
  d.day,
  (d.day >= h.created_at::date
   and h.active
   and h.archived_at is null
   and d.day >= (
     select coalesce(max(sh.effective_from), h.created_at::date)
     from public.discipline_schedule_history sh
     where sh.habit_id = h.id and sh.effective_from <= d.day
   )
   and d.day = d.day) as eligible,
  exists (
    select 1
    from public.discipline_logs l
    where l.habit_id = h.id
      and l.local_date = d.day
  ) as completed,
  exists (
    select 1
    from public.discipline_vacations v
    where v.habit_id = h.id
      and d.day between v.start_date and v.end_date
  ) as vacation
from public.discipline_habits h
cross join lateral generate_series(
  (current_date - interval '365 days')::date,
  current_date,
  interval '1 day'
) d(day);

create or replace function public.discipline_30_day_stats(p_habit_id uuid)
returns table (consistency_percent integer, completed_days integer, planned_days integer)
language sql
stable
security invoker
as $$
  with habit as (
    select h.*
    from public.discipline_habits h
    where h.id = p_habit_id and h.user_id = auth.uid()
  ),
  days as (
    select generate_series((current_date - 29), current_date, interval '1 day')::date as day
  ),
  planned as (
    select d.day,
      exists (
        select 1
        from habit h
        left join lateral (
          select sh.days_of_week, sh.frequency_type
          from public.discipline_schedule_history sh
          where sh.habit_id = h.id and sh.effective_from <= d.day
          order by sh.effective_from desc
          limit 1
        ) schedule on true
        where d.day >= h.created_at::date
          and h.archived_at is null
          and not exists (
            select 1 from public.discipline_vacations v
            where v.habit_id = h.id
              and d.day between v.start_date and v.end_date
          )
          and (
            coalesce(schedule.frequency_type, h.frequency_type) = 'weekly'
            or extract(dow from d.day)::smallint = any(coalesce(schedule.days_of_week, h.days_of_week))
          )
      ) as is_planned
    from days d
  )
  select
    coalesce(round(
      100.0 * count(l.id) filter (where p.is_planned)
      / nullif(count(*) filter (where p.is_planned), 0)
    ), 0)::integer,
    count(l.id) filter (where p.is_planned)::integer,
    count(*) filter (where p.is_planned)::integer
  from planned p
  left join public.discipline_logs l
    on l.habit_id = p_habit_id
   and l.local_date = p.day
  cross join habit h
  where h.id = p_habit_id;
$$;

grant execute on function public.discipline_30_day_stats(uuid) to authenticated;

