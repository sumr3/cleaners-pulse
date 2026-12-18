-- CleanPulse connector for Claude (and other AI apps): the app acts as the signed-in user, through RLS.
-- Hours the app adds from a payroll time clock are marked source 'claude' so they can be replaced each week,
-- the same way owners replace hours they upload by CSV.
drop policy if exists "owner uploads hours" on public.weekly_grid;
drop policy if exists "owner replaces uploaded hours" on public.weekly_grid;
create policy "owner uploads hours" on public.weekly_grid for insert
  with check (public.my_role(company_id) = 'owner' and source in ('csv', 'claude'));
create policy "owner replaces uploaded hours" on public.weekly_grid for delete
  using (public.my_role(company_id) = 'owner' and source in ('csv', 'claude'));
