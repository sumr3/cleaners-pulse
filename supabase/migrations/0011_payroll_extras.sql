-- CleanPulse — holiday, PTO and bonus pay come in from the owner's payroll register upload.
create policy "owner uploads pay extras" on public.weekly_extras for insert with check (public.my_role(company_id) = 'owner');
create policy "owner replaces pay extras" on public.weekly_extras for delete using (public.my_role(company_id) = 'owner');
