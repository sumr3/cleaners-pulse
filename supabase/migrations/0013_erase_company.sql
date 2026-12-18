-- CleanPulse — when a company stops paying (or the owner asks), erase all of its data.
-- Every company table is tied to companies with "on delete cascade", so deleting the company row removes
-- its hours, sales, pieces, people, pay, snapshots, uploads, settings and memberships. The sealed POS key and
-- Wesvic login are removed from Vault first, and sign-ins that belonged only to this company are removed too.

alter table public.companies add column if not exists cancelled_at timestamptz;

create or replace function public.erase_company(c uuid) returns void
language plpgsql security definer set search_path = public, vault, auth as $$
declare users uuid[];
begin
  -- The owner can erase their own company. The server (no signed-in user) can erase after a cancellation.
  if auth.uid() is not null and public.my_role(c) is distinct from 'owner' then raise exception 'Only the owner can erase this company'; end if;
  select array_agg(user_id) into users from public.memberships m
    where m.company_id = c and not exists (select 1 from public.memberships o where o.user_id = m.user_id and o.company_id <> c);
  delete from vault.secrets where id in (
    select key_secret_id from public.pos_connections where company_id = c and key_secret_id is not null
    union select secret_id from public.wesvic_connections where company_id = c and secret_id is not null);
  delete from public.companies where id = c;
  if users is not null then delete from auth.users where id = any(users); end if;
end $$;
revoke all on function public.erase_company(uuid) from public, anon;
grant execute on function public.erase_company(uuid) to authenticated, service_role;

-- Companies cancelled more than 30 days ago are erased by the nightly job (the 30 days let an owner download
-- their data or change their mind).
create or replace function public.erase_cancelled_companies() returns integer
language plpgsql security definer set search_path = public as $$
declare r record; n integer := 0;
begin
  for r in select id from public.companies where cancelled_at is not null and cancelled_at < now() - interval '30 days' loop
    perform public.erase_company(r.id); n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.erase_cancelled_companies() from public, anon, authenticated;
grant execute on function public.erase_cancelled_companies() to service_role;

select cron.unschedule(jobid) from cron.job where jobname = 'cleanpulse-erase-cancelled';
select cron.schedule('cleanpulse-erase-cancelled', '17 8 * * *', $job$ select public.erase_cancelled_companies(); $job$);

-- Owners can change their own settings, but not billing status or server-written fields.
revoke update on public.companies from authenticated;
grant update (name, time_zone, week_starts_on, settings, pull_schedule) on public.companies to authenticated;
