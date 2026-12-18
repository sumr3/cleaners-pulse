-- CleanPulse — Pulse Check: the pay week so far, with optional nightly pulls at the company's local midnight.
-- An hourly database job calls the pos-pull function. It proves itself with a random token that the database
-- makes and keeps in Vault, so no person ever types, sees or copies a key.

-- Automatic pulls are opt-in.
alter table public.companies alter column pull_schedule set default 'manual';
-- Last full day included in the Pulse Check numbers. Written only by the server pull.
alter table public.companies add column if not exists pulse_through date;

create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron with schema pg_catalog;

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'cp_cron_token') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'cp_cron_token', 'Lets the hourly CleanPulse job start nightly pulls');
  end if;
end $$;

create or replace function public.cron_token_ok(t text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from vault.decrypted_secrets where name = 'cp_cron_token' and decrypted_secret = t);
$$;
revoke all on function public.cron_token_ok(text) from public, anon, authenticated;
grant execute on function public.cron_token_ok(text) to service_role;

-- Every hour at :02. The function only pulls companies whose local time is midnight to 1 AM.
select cron.unschedule(jobid) from cron.job where jobname = 'cleanpulse-nightly';
select cron.schedule('cleanpulse-nightly', '2 * * * *', $job$
  select net.http_post(
    url := 'https://pdghkataxjrrufqoofcz.supabase.co/functions/v1/pos-pull',
    headers := '{"Content-Type":"application/json"}'::jsonb,
    body := jsonb_build_object('cron_token', (select decrypted_secret from vault.decrypted_secrets where name = 'cp_cron_token')),
    timeout_milliseconds := 120000
  );
$job$);
