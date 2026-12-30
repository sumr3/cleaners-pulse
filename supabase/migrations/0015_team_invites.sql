-- Team invites: the "team" edge function looks up an existing sign-in by email.
-- Only the server (service_role) can call this; signed-in users and the public cannot.
create or replace function public.user_id_by_email(e text)
returns uuid
language sql
stable
security definer
set search_path = auth, public
as $$
  select id from auth.users where lower(email) = lower(trim(e)) limit 1
$$;
revoke all on function public.user_id_by_email(text) from public, anon, authenticated;
grant execute on function public.user_id_by_email(text) to service_role;
