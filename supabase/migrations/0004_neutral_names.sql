-- Clean Pulse — neutral names. The app works with a point-of-sale (POS) system; behind-the-scenes names
-- don't use any other company's brand. Safe to run once; nothing is deleted.
alter table public.smrt_connections rename to pos_connections;
alter policy "owner sets SMRT address" on public.pos_connections rename to "owner sets POS address";
alter table public.report_codes rename column smrt_title to pos_title;
alter table public.weekly_grid alter column source set default 'pos';
alter table public.weekly_sales alter column source set default 'pos';
alter table public.weekly_counts alter column source set default 'pos';
update public.weekly_grid set source = 'pos' where source = 'smrt';
update public.weekly_sales set source = 'pos' where source = 'smrt';
update public.weekly_counts set source = 'pos' where source = 'smrt';

drop function if exists public.set_smrt_key(uuid, text);
drop function if exists public.get_smrt_key(uuid);

-- Owner saves (or replaces) the POS API key. Nobody, including the owner, can read it back.
create or replace function public.set_pos_key(c uuid, api_key text) returns void
language plpgsql security definer set search_path = public, vault as $$
declare sid uuid;
begin
  if public.my_role(c) <> 'owner' then raise exception 'Only the owner can save the API key'; end if;
  select key_secret_id into sid from public.pos_connections where company_id = c;
  if sid is null then
    sid := vault.create_secret(api_key, 'pos_key_' || c::text, 'POS API key');
    insert into public.pos_connections (company_id, key_secret_id, key_saved_at) values (c, sid, now())
      on conflict (company_id) do update set key_secret_id = excluded.key_secret_id, key_saved_at = now();
  else
    perform vault.update_secret(sid, api_key);
    update public.pos_connections set key_saved_at = now() where company_id = c;
  end if;
end $$;
revoke all on function public.set_pos_key(uuid, text) from public, anon;
grant execute on function public.set_pos_key(uuid, text) to authenticated;

-- Server-only: the pull reads the key here.
create or replace function public.get_pos_key(c uuid) returns text
language sql security definer set search_path = public, vault as $$
  select s.decrypted_secret from vault.decrypted_secrets s
  join public.pos_connections k on k.key_secret_id = s.id where k.company_id = c
$$;
revoke all on function public.get_pos_key(uuid) from public, anon, authenticated;
grant execute on function public.get_pos_key(uuid) to service_role;

create or replace function public.create_company(company_name text, tz text default 'America/Chicago') returns uuid
language plpgsql security definer set search_path = public as $$
declare cid uuid;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  insert into public.companies (name, time_zone) values (company_name, tz) returning id into cid;
  insert into public.memberships (company_id, user_id, role) values (cid, auth.uid(), 'owner');
  insert into public.pos_connections (company_id) values (cid);
  return cid;
end $$;
