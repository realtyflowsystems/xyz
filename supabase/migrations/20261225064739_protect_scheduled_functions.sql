-- Make the four scheduled jobs send the secret their functions will now require.
-- Names and schedules are unchanged. Apply this BEFORE deploying the functions:
-- the old functions ignore the extra header, the new ones refuse calls without it.
-- All jobs share the secret that monthly-report already uses (public.check_job_secret).

begin;

do $$
begin
  if not exists (
    select 1 from vault.decrypted_secrets
    where name = 'Monthly_Report_Secret' and length(decrypted_secret) > 0
  ) then
    raise exception 'Vault secret Monthly_Report_Secret is missing. Apply lock_down_admin_access first.';
  end if;
end
$$;

select cron.schedule('external-sync', '*/15 * * * *', $$select net.http_post(
    url := 'https://qpuhzipouxictfnufuiu.supabase.co/functions/v1/external-sync',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'Cron_Key'),
      'x-job-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'Monthly_Report_Secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 15000)$$);

select cron.schedule('sequence-runner', '*/30 * * * *', $$select net.http_post(
    url := 'https://qpuhzipouxictfnufuiu.supabase.co/functions/v1/sequence-runner',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'Cron_Key'),
      'x-job-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'Monthly_Report_Secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 15000)$$);

select cron.schedule('sms-reminder', '*/5 * * * *', $$select net.http_post(
    url := 'https://qpuhzipouxictfnufuiu.supabase.co/functions/v1/sms-reminder',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'Cron_Key'),
      'x-job-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'Monthly_Report_Secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 15000)$$);

select cron.schedule('state-sync', '0 * * * *', $$select net.http_post(
    url := 'https://qpuhzipouxictfnufuiu.supabase.co/functions/v1/state-sync',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'Cron_Key'),
      'x-job-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'Monthly_Report_Secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 15000)$$);

-- Two jobs with the same name could text or email people twice.
do $$
begin
  if (select count(*) from cron.job
      where jobname in ('external-sync', 'sequence-runner', 'sms-reminder', 'state-sync')) <> 4 then
    raise exception 'Expected exactly one of each scheduled job.';
  end if;
end
$$;

commit;
