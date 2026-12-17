-- Clean Pulse — two-step sign-in (authenticator app codes).
-- Anyone who has turned on two-step sign-in must have entered their code this session to see ANY company data.
-- Enforced in the database, so skipping the code screen gets nothing.
create or replace function public.mfa_ok() returns boolean
language sql stable security definer set search_path = public, auth as $$
  select coalesce(auth.jwt()->>'aal', 'aal1') = 'aal2'
      or not exists (select 1 from auth.mfa_factors f where f.user_id = auth.uid() and f.status = 'verified')
$$;
revoke all on function public.mfa_ok() from public, anon;
grant execute on function public.mfa_ok() to authenticated, service_role;

create or replace function public.my_role(c uuid) returns text
language sql stable security definer set search_path = public as $$
  select role from public.memberships where company_id = c and user_id = auth.uid() and public.mfa_ok()
$$;
create or replace function public.can_see_dept(c uuid, dept text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.mfa_ok() and exists (select 1 from public.memberships m where m.company_id = c and m.user_id = auth.uid()
                 and (m.role = 'owner' or dept = any(m.departments)))
$$;
create or replace function public.can_see_pay(c uuid, dept text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.mfa_ok() and exists (select 1 from public.memberships m where m.company_id = c and m.user_id = auth.uid()
                 and (m.role = 'owner' or (m.can_see_pay and dept = any(m.departments))))
$$;
drop policy if exists "see own membership or owner sees all" on public.memberships;
create policy "see own membership or owner sees all" on public.memberships for select
  using ((user_id = auth.uid() and public.mfa_ok()) or public.my_role(company_id) = 'owner');
