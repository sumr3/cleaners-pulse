-- Clean Pulse — fixes found by supabase/tests/security_check.sql (27/27 passing after this).
-- 1. Only the owner of THAT company can save its POS key (a null check let non-members through).
create or replace function public.set_pos_key(c uuid, api_key text) returns void
language plpgsql security definer set search_path = public, vault as $$
declare sid uuid;
begin
  if public.my_role(c) is distinct from 'owner' then raise exception 'Only the owner can save the API key'; end if;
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
-- 2. Signed-in users get only the table rights the app needs; row-level security decides which rows.
grant select, insert, update, delete on all tables in schema public to authenticated;
revoke truncate, references, trigger on all tables in schema public from authenticated, anon;
grant all on all tables in schema public to service_role;
