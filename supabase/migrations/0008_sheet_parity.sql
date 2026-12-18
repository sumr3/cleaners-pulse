-- CleanPulse — everything the productivity spreadsheet had: pieces by person, morning snapshots (yesterday and
-- projection check), official weeks, and owner CSV uploads that sit alongside POS pulls.

-- New report: pieces by employee (presser rankings).
alter table public.report_codes drop constraint if exists report_codes_report_key_check;
alter table public.report_codes add constraint report_codes_report_key_check
  check (report_key in ('hours','punches','pieces','assembled','incoming','employees','pounds','personpieces'));

-- Pieces each person finished in a week (from the POS or an assembly-system CSV). Counts only, no pay.
create table if not exists public.weekly_person_pieces (
  company_id uuid not null references public.companies(id) on delete cascade,
  week_start date not null, person text not null, pieces numeric not null default 0,
  source text not null default 'pos', pulled_at timestamptz not null default now(),
  primary key (company_id, week_start, person, source)
);
alter table public.weekly_person_pieces enable row level security;
create policy "person pieces for members" on public.weekly_person_pieces for select using (public.my_role(company_id) is not null);
create policy "owner uploads person pieces" on public.weekly_person_pieces for insert with check (public.my_role(company_id) = 'owner' and source = 'csv');
create policy "owner replaces person pieces" on public.weekly_person_pieces for delete using (public.my_role(company_id) = 'owner' and source = 'csv');

-- The week so far as it stood each morning. Written only by the server pull. Same department rules as the weekly tables.
create table if not exists public.pulse_snap (
  id bigint generated always as identity primary key,
  company_id uuid not null references public.companies(id) on delete cascade,
  week_start date not null, day date not null,
  src text not null check (src in ('grid','sales','counts')),
  kind text not null default '', person text not null default '', dept text not null default '', store text not null default '',
  v1 numeric not null default 0, v2 numeric not null default 0
);
create index if not exists pulse_snap_lookup on public.pulse_snap (company_id, week_start, day);
alter table public.pulse_snap enable row level security;
create policy "snapshots by department" on public.pulse_snap for select using (public.can_see_dept(company_id, dept));

-- Weeks pulled after time cards were approved.
create table if not exists public.official_weeks (
  company_id uuid not null references public.companies(id) on delete cascade,
  week_start date not null, marked_at timestamptz not null default now(),
  primary key (company_id, week_start)
);
alter table public.official_weeks enable row level security;
create policy "members see official weeks" on public.official_weeks for select using (public.my_role(company_id) is not null);

-- Owner CSV uploads. Hours uploads only touch rows marked 'csv', so they add to POS hours instead of replacing them.
create policy "owner uploads hours" on public.weekly_grid for insert with check (public.my_role(company_id) = 'owner' and source = 'csv');
create policy "owner replaces uploaded hours" on public.weekly_grid for delete using (public.my_role(company_id) = 'owner' and source = 'csv');
create policy "owner uploads sales" on public.weekly_sales for insert with check (public.my_role(company_id) = 'owner' and source = 'csv');
create policy "owner replaces sales" on public.weekly_sales for delete using (public.my_role(company_id) = 'owner');
create policy "owner uploads counts" on public.weekly_counts for insert with check (public.my_role(company_id) = 'owner' and source = 'csv');
create policy "owner replaces counts" on public.weekly_counts for delete using (public.my_role(company_id) = 'owner');

grant select, insert, update, delete on public.weekly_person_pieces, public.pulse_snap, public.official_weeks to authenticated;
revoke truncate, references, trigger on public.weekly_person_pieces, public.pulse_snap, public.official_weeks from authenticated, anon;
grant all on public.weekly_person_pieces, public.pulse_snap, public.official_weeks to service_role;
revoke all on public.weekly_person_pieces, public.pulse_snap, public.official_weeks from anon;
