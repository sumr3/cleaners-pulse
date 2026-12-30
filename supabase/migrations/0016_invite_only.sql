-- Invite-only for now: only approved emails can create a new company.
-- People invited to an existing company are not affected (invites add a membership, not a company).
-- Anyone else can send a request for access, which the CleanPulse owner reviews.

create table if not exists public.access_allow (
  email text primary key,
  note text,
  added_at timestamptz not null default now()
);
alter table public.access_allow enable row level security;
revoke all on public.access_allow from anon, authenticated;

create table if not exists public.access_requests (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  name text not null,
  business text not null,
  email text not null,
  phone text,
  stores text,
  pos text,
  note text,
  status text not null default 'new' check (status in ('new','approved','declined'))
);
alter table public.access_requests enable row level security;
revoke all on public.access_requests from anon, authenticated;

-- Public form posts through this function only. Basic checks; one request per email per day.
create or replace function public.request_access(p_name text, p_business text, p_email text, p_phone text default null, p_stores text default null, p_pos text default null, p_note text default null)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare e text := lower(trim(coalesce(p_email,'')));
begin
  if length(trim(coalesce(p_name,''))) < 2 or length(trim(coalesce(p_business,''))) < 2 then raise exception 'Please fill in your name and business.'; end if;
  if e !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then raise exception 'Please enter a valid email.'; end if;
  if exists (select 1 from public.access_requests where email = e and created_at > now() - interval '1 day') then return 'already'; end if;
  insert into public.access_requests (name, business, email, phone, stores, pos, note)
  values (left(trim(p_name),120), left(trim(p_business),160), e, left(p_phone,40), left(p_stores,40), left(p_pos,80), left(p_note,1000));
  return 'ok';
end $$;
revoke all on function public.request_access(text,text,text,text,text,text,text) from public;
grant execute on function public.request_access(text,text,text,text,text,text,text) to anon, authenticated;

create or replace function public.create_company(company_name text, tz text default 'America/Chicago')
returns uuid
language plpgsql
security definer
set search_path = public, auth
as $$
declare cid uuid; me text;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  select lower(email) into me from auth.users where id = auth.uid();
  if not exists (select 1 from public.access_allow a where a.email = me) then
    raise exception 'INVITE_ONLY';
  end if;
  insert into public.companies (name, time_zone) values (company_name, tz) returning id into cid;
  insert into public.memberships (company_id, user_id, role) values (cid, auth.uid(), 'owner');
  insert into public.pos_connections (company_id) values (cid);
  return cid;
end $$;
