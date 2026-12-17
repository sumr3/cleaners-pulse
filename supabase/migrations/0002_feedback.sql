-- Report a problem / Suggest a change. Owners and managers can send; nobody in the app can read them.
-- Only the app's administrator sees them, in the Supabase dashboard (Table Editor -> feedback).
create table public.feedback (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  company_id uuid references public.companies(id) on delete cascade,
  kind text not null default 'problem' check (kind in ('problem','suggestion','question')),
  page text, pay_week text, message text not null check (length(message) between 3 and 4000),
  status text not null default 'new' check (status in ('new','seen','fixed','wont_fix'))
);
alter table public.feedback enable row level security;
create policy "signed-in users can send feedback" on public.feedback for insert to authenticated
  with check (user_id = auth.uid() and (company_id is null or public.my_role(company_id) is not null));
