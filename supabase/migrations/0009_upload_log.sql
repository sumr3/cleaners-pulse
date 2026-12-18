-- CleanPulse — remember which CSV file each upload came from, so the heartbeat can show it.
create policy "owner logs uploads" on public.pull_log for insert
  with check (public.my_role(company_id) = 'owner' and kind = 'upload' and status = 'ok');
