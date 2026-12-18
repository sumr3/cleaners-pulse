-- CleanPulse — the rest of the productivity spreadsheet: pay rate history, salaried standard hours and days off,
-- presser station hours by day, and the payroll check (what payroll actually paid).

-- Salaried people's normal weekly hours, counted in their department's hours (for pieces per labor hour).
alter table public.people add column if not exists std_hours numeric;

-- Pay rate history: a raise applies from its date, so older weeks keep the old rate.
create table if not exists public.pay_rate_history (
  id bigint generated always as identity primary key,
  company_id uuid not null references public.companies(id) on delete cascade,
  person text not null, dept text not null default '',
  effective date not null, rate numeric, weekly_salary numeric,
  created_at timestamptz not null default now()
);
create index if not exists pay_rate_history_lookup on public.pay_rate_history (company_id, person, effective);
alter table public.pay_rate_history enable row level security;
create policy "rate history follows pay access" on public.pay_rate_history for select using (public.can_see_pay(company_id, dept));
create policy "owner manages rate history" on public.pay_rate_history for all
  using (public.my_role(company_id) = 'owner') with check (public.my_role(company_id) = 'owner');

-- Days off: holidays and plant closures (person = 'ALL') and salaried people's vacation, sick and personal days.
create table if not exists public.days_off (
  id bigint generated always as identity primary key,
  company_id uuid not null references public.companies(id) on delete cascade,
  day date not null, person text not null default 'ALL', hours numeric,
  kind text not null default 'Holiday' check (kind in ('Holiday','Vacation','Personal','Sick','Plant closed')),
  note text
);
create index if not exists days_off_lookup on public.days_off (company_id, day);
alter table public.days_off enable row level security;
create policy "members see days off" on public.days_off for select using (public.my_role(company_id) is not null);
create policy "owner manages days off" on public.days_off for all
  using (public.my_role(company_id) = 'owner') with check (public.my_role(company_id) = 'owner');

-- Presser counts can now carry a day and station hours (from an assembly system like Wesvic).
alter table public.weekly_person_pieces add column if not exists day date;
alter table public.weekly_person_pieces add column if not exists hours numeric;
alter table public.weekly_person_pieces drop constraint if exists weekly_person_pieces_pkey;
alter table public.weekly_person_pieces add column if not exists id bigint generated always as identity;
alter table public.weekly_person_pieces add primary key (id);
create index if not exists weekly_person_pieces_lookup on public.weekly_person_pieces (company_id, week_start, person);

-- Payroll check: gross pay per person per week from the payroll register, to compare with CleanPulse labor $.
create table if not exists public.payroll_paid (
  company_id uuid not null references public.companies(id) on delete cascade,
  week_start date not null, person text not null, gross numeric not null default 0,
  reg_hours numeric, ot_hours numeric, source text not null default 'csv', uploaded_at timestamptz not null default now(),
  primary key (company_id, week_start, person)
);
alter table public.payroll_paid enable row level security;
create policy "owner sees payroll paid" on public.payroll_paid for select using (public.my_role(company_id) = 'owner');
create policy "owner manages payroll paid" on public.payroll_paid for all
  using (public.my_role(company_id) = 'owner') with check (public.my_role(company_id) = 'owner');

grant select, insert, update, delete on public.pay_rate_history, public.days_off, public.payroll_paid to authenticated;
revoke all on public.pay_rate_history, public.days_off, public.payroll_paid from anon;
revoke truncate, references, trigger on public.pay_rate_history, public.days_off, public.payroll_paid from authenticated;
grant all on public.pay_rate_history, public.days_off, public.payroll_paid to service_role;

-- The list of pay weeks with hours (row rules still apply, so people only see weeks they can see).
create or replace function public.week_list(c uuid) returns setof date
language sql stable security invoker set search_path = '' as $$
  select distinct week_start from public.weekly_grid where company_id = c order by 1 desc limit 120;
$$;
revoke all on function public.week_list(uuid) from public, anon;
grant execute on function public.week_list(uuid) to authenticated;
