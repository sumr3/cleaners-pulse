-- Cleaner's Pulse — first database setup.
-- Every table holds one company's data per row and is locked so people only see their own company.
-- Pay (rates, wages) is visible to owners, and to managers only when the owner allows it, for their departments.
-- The SMRT API key is stored encrypted in Supabase Vault and can only be read by the server.

create extension if not exists supabase_vault with schema vault;

-- Companies and who belongs to them ------------------------------------------------
create table public.companies (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  time_zone text not null default 'America/Chicago',
  week_starts_on int not null default 1 check (week_starts_on between 0 and 6),
  settings jsonb not null default '{}'::jsonb,       -- goals, sales bases, OT threshold, closed days, task map
  pull_schedule text not null default 'weekly' check (pull_schedule in ('daily','weekly','monthly','manual')),
  created_at timestamptz not null default now()
);

create table public.memberships (
  company_id uuid not null references public.companies(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('owner','manager','viewer')),
  departments text[] not null default '{}',          -- empty for owners (they see all)
  can_see_pay boolean not null default false,
  primary key (company_id, user_id)
);

-- Helpers used by the locks below (run as the table owner so they can read memberships)
create or replace function public.my_role(c uuid) returns text
language sql stable security definer set search_path = public as $$
  select role from public.memberships where company_id = c and user_id = auth.uid()
$$;
create or replace function public.can_see_dept(c uuid, dept text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.memberships m where m.company_id = c and m.user_id = auth.uid()
                 and (m.role = 'owner' or dept = any(m.departments)))
$$;
create or replace function public.can_see_pay(c uuid, dept text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.memberships m where m.company_id = c and m.user_id = auth.uid()
                 and (m.role = 'owner' or (m.can_see_pay and dept = any(m.departments))))
$$;

-- SMRT connection (key lives in Vault, never in a readable column) ------------------
create table public.smrt_connections (
  company_id uuid primary key references public.companies(id) on delete cascade,
  api_url text,
  key_secret_id uuid,                                -- points at vault.secrets; not readable by anyone in the app
  key_saved_at timestamptz,
  last_test jsonb
);

create table public.report_codes (
  company_id uuid not null references public.companies(id) on delete cascade,
  report_key text not null check (report_key in ('hours','punches','pieces','assembled','incoming','employees','pounds')),
  report_id text not null,
  smrt_title text,                                   -- filled by "Test connection" so the owner can confirm
  primary key (company_id, report_key)
);

-- Owner saves (or replaces) the key. Nobody, including the owner, can read it back.
create or replace function public.set_smrt_key(c uuid, api_key text) returns void
language plpgsql security definer set search_path = public, vault as $$
declare sid uuid;
begin
  if public.my_role(c) <> 'owner' then raise exception 'Only the owner can save the SMRT key'; end if;
  select key_secret_id into sid from public.smrt_connections where company_id = c;
  if sid is null then
    sid := vault.create_secret(api_key, 'smrt_key_' || c::text, 'SMRT API key');
    insert into public.smrt_connections (company_id, key_secret_id, key_saved_at) values (c, sid, now())
      on conflict (company_id) do update set key_secret_id = excluded.key_secret_id, key_saved_at = now();
  else
    perform vault.update_secret(sid, api_key);
    update public.smrt_connections set key_saved_at = now() where company_id = c;
  end if;
end $$;
revoke all on function public.set_smrt_key(uuid, text) from public, anon;
grant execute on function public.set_smrt_key(uuid, text) to authenticated;

-- Server-only: the scheduled pull reads the key here.
create or replace function public.get_smrt_key(c uuid) returns text
language sql security definer set search_path = public, vault as $$
  select s.decrypted_secret from vault.decrypted_secrets s
  join public.smrt_connections k on k.key_secret_id = s.id where k.company_id = c
$$;
revoke all on function public.get_smrt_key(uuid) from public, anon, authenticated;
grant execute on function public.get_smrt_key(uuid) to service_role;

-- People and pay ----------------------------------------------------------------------
create table public.people (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  name text not null,                                -- SMRT short name, e.g. "Jane D"
  full_name text, employee_code text, last_first text,
  pay_type text not null default 'Hourly' check (pay_type in ('Hourly','Salary','Temp')),
  rate numeric, weekly_salary numeric, home_dept text,
  ignore_clock_ins boolean not null default false,
  exclude_from_pplh boolean not null default false,
  active boolean not null default true,
  unique (company_id, name)
);

-- Weekly data (written by the server pull or a CSV upload; a re-pull replaces that week) ---
create table public.weekly_grid (
  company_id uuid not null references public.companies(id) on delete cascade,
  week_start date not null, person text not null, dept text not null, task text not null,
  reg_hours numeric not null default 0, ot_hours numeric not null default 0,
  source text not null default 'smrt', pulled_at timestamptz not null default now(),
  primary key (company_id, week_start, person, dept, task)
);
create table public.weekly_sales (
  company_id uuid not null references public.companies(id) on delete cascade,
  week_start date not null, kind text not null check (kind in ('assembled','incoming')),
  dept text not null, store text not null, sales numeric not null,
  source text not null default 'smrt', pulled_at timestamptz not null default now(),
  primary key (company_id, week_start, kind, dept, store)
);
create table public.weekly_counts (
  company_id uuid not null references public.companies(id) on delete cascade,
  week_start date not null, kind text not null check (kind in ('pieces','pounds')),
  dept text not null, value numeric not null,
  source text not null default 'smrt', pulled_at timestamptz not null default now(),
  primary key (company_id, week_start, kind, dept)
);
create table public.weekly_extras (                  -- PTO, holiday and bonus pay
  company_id uuid not null references public.companies(id) on delete cascade,
  week_start date not null, person text not null, dept text not null,
  kind text not null check (kind in ('PTO','Holiday','Bonus')), amount numeric not null,
  source text not null default 'payroll_csv', pulled_at timestamptz not null default now()
);
create table public.pull_log (
  id bigint generated always as identity primary key,
  company_id uuid not null references public.companies(id) on delete cascade,
  run_at timestamptz not null default now(), week_start date,
  kind text not null, status text not null, detail text
);

-- Locks (row level security) ------------------------------------------------------------
alter table public.companies enable row level security;
alter table public.memberships enable row level security;
alter table public.smrt_connections enable row level security;
alter table public.report_codes enable row level security;
alter table public.people enable row level security;
alter table public.weekly_grid enable row level security;
alter table public.weekly_sales enable row level security;
alter table public.weekly_counts enable row level security;
alter table public.weekly_extras enable row level security;
alter table public.pull_log enable row level security;

create policy "members see their company" on public.companies for select using (public.my_role(id) is not null);
create policy "owner edits company" on public.companies for update using (public.my_role(id) = 'owner');

create policy "see own membership or owner sees all" on public.memberships for select
  using (user_id = auth.uid() or public.my_role(company_id) = 'owner');
create policy "owner manages team" on public.memberships for all
  using (public.my_role(company_id) = 'owner') with check (public.my_role(company_id) = 'owner');

create policy "owner sees connection status" on public.smrt_connections for select using (public.my_role(company_id) = 'owner');
create policy "owner sets SMRT address" on public.smrt_connections for update using (public.my_role(company_id) = 'owner');

create policy "owner manages report codes" on public.report_codes for all
  using (public.my_role(company_id) = 'owner') with check (public.my_role(company_id) = 'owner');

create policy "pay visible to owner or allowed managers" on public.people for select
  using (public.can_see_pay(company_id, coalesce(home_dept, '')));
create policy "owner manages people" on public.people for all
  using (public.my_role(company_id) = 'owner') with check (public.my_role(company_id) = 'owner');

create policy "hours by department" on public.weekly_grid for select using (public.can_see_dept(company_id, dept));
create policy "sales by department" on public.weekly_sales for select using (public.can_see_dept(company_id, dept));
create policy "counts by department" on public.weekly_counts for select using (public.can_see_dept(company_id, dept));
create policy "extras only with pay access" on public.weekly_extras for select using (public.can_see_pay(company_id, dept));
create policy "owner sees pull log" on public.pull_log for select using (public.my_role(company_id) = 'owner');
-- Uploads and pulls write through the server (service role), which these locks do not limit.

-- A new owner creates their company and becomes its owner in one step.
create or replace function public.create_company(company_name text, tz text default 'America/Chicago') returns uuid
language plpgsql security definer set search_path = public as $$
declare cid uuid;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  insert into public.companies (name, time_zone) values (company_name, tz) returning id into cid;
  insert into public.memberships (company_id, user_id, role) values (cid, auth.uid(), 'owner');
  insert into public.smrt_connections (company_id) values (cid);
  return cid;
end $$;
revoke all on function public.create_company(text, text) from public, anon;
grant execute on function public.create_company(text, text) to authenticated;
