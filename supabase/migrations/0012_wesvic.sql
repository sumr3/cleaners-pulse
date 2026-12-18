-- CleanPulse — Wesvic PieceCounter connection: presser pieces and station hours, pulled nightly.
-- Wesvic asks for no more than one API call every five minutes, so the pull runs one step at a time
-- (sign in, then work history, then the employee list when it's stale), five minutes apart.

-- What the owner sees: whether a login is saved, and how the last pull went. No credentials here.
create table if not exists public.wesvic_connections (
  company_id uuid primary key references public.companies(id) on delete cascade,
  secret_id uuid, saved_at timestamptz, enabled boolean not null default false,
  last_pull_at timestamptz, last_status text, last_detail text
);
alter table public.wesvic_connections enable row level security;
create policy "owner sees wesvic status" on public.wesvic_connections for select using (public.my_role(company_id) = 'owner');
create policy "owner turns wesvic on or off" on public.wesvic_connections for update
  using (public.my_role(company_id) = 'owner') with check (public.my_role(company_id) = 'owner');

-- Server-only working state (sign-in cookie, the step it's on, employee names). No policies: only the server pull can read it.
create table if not exists public.wesvic_state (
  company_id uuid primary key references public.companies(id) on delete cascade,
  step text not null default 'idle', next_at timestamptz, last_call_at timestamptz,
  cookie text, employees jsonb not null default '{}'::jsonb, employees_at timestamptz, run_day date
);
alter table public.wesvic_state enable row level security;
revoke all on public.wesvic_state from anon, authenticated;
grant all on public.wesvic_state, public.wesvic_connections to service_role;
revoke all on public.wesvic_connections from anon, authenticated;
grant select on public.wesvic_connections to authenticated;
grant update (enabled) on public.wesvic_connections to authenticated;

-- Tighten the POS connection the same way: owners can change the API address, never which sealed key it points to.
revoke insert, update, delete on public.pos_connections from authenticated;
grant update (api_url) on public.pos_connections to authenticated;

-- The owner saves the Wesvic username, password and customer code; they're sealed in Vault and never readable again.
create or replace function public.set_wesvic_login(c uuid, username text, password text, customer_code text) returns void
language plpgsql security definer set search_path = public, vault as $$
declare sid uuid; v text;
begin
  if public.my_role(c) is distinct from 'owner' then raise exception 'Only the owner can save the Wesvic login'; end if;
  if coalesce(username, '') = '' or coalesce(password, '') = '' or coalesce(customer_code, '') = '' then raise exception 'Enter the username, password and customer code'; end if;
  v := json_build_object('u', username, 'p', password, 'c', customer_code)::text;
  select secret_id into sid from public.wesvic_connections where company_id = c;
  if sid is null then
    sid := vault.create_secret(v, 'wesvic_' || c::text, 'Wesvic PieceCounter login');
    insert into public.wesvic_connections (company_id, secret_id, saved_at, enabled) values (c, sid, now(), true)
      on conflict (company_id) do update set secret_id = excluded.secret_id, saved_at = now(), enabled = true;
  else
    perform vault.update_secret(sid, v);
    update public.wesvic_connections set saved_at = now(), enabled = true where company_id = c;
  end if;
  insert into public.wesvic_state (company_id) values (c) on conflict (company_id) do update set cookie = null, step = 'idle';
end $$;
revoke all on function public.set_wesvic_login(uuid, text, text, text) from public, anon;
grant execute on function public.set_wesvic_login(uuid, text, text, text) to authenticated;

create or replace function public.get_wesvic_login(c uuid) returns text
language sql security definer set search_path = public, vault as $$
  select s.decrypted_secret from vault.decrypted_secrets s
  join public.wesvic_connections k on k.secret_id = s.id where k.company_id = c
$$;
revoke all on function public.get_wesvic_login(uuid) from public, anon, authenticated;
grant execute on function public.get_wesvic_login(uuid) to service_role;

-- Every five minutes: take the next Wesvic step for any company that has one waiting.
select cron.unschedule(jobid) from cron.job where jobname = 'cleanpulse-wesvic';
select cron.schedule('cleanpulse-wesvic', '*/5 * * * *', $job$
  select net.http_post(
    url := 'https://pdghkataxjrrufqoofcz.supabase.co/functions/v1/pos-pull',
    headers := '{"Content-Type":"application/json"}'::jsonb,
    body := jsonb_build_object('cron_token', (select decrypted_secret from vault.decrypted_secrets where name = 'cp_cron_token'), 'job', 'wesvic'),
    timeout_milliseconds := 60000
  ) where exists (select 1 from public.wesvic_state where step <> 'idle' and (next_at is null or next_at <= now()) );
$job$);
