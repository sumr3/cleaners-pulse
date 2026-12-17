-- Clean Pulse — clock-in details (one row per punch) so owners and managers can see where every hour came from.
-- Written only by the server pull (service role). Read access follows the department rules.
create table public.weekly_punches (
  id bigint generated always as identity primary key,
  company_id uuid not null references public.companies(id) on delete cascade,
  week_start date not null,
  person text not null, dept text not null, task text not null,
  start_at text not null, end_at text,
  hours numeric not null, reg_hours numeric not null default 0, ot_hours numeric not null default 0,
  pulled_at timestamptz not null default now()
);
create index weekly_punches_lookup on public.weekly_punches (company_id, week_start, person);
alter table public.weekly_punches enable row level security;
create policy "punches by department" on public.weekly_punches for select
  using (public.can_see_dept(company_id, dept));
