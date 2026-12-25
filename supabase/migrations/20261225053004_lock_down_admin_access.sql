-- Limit business data to accounts on an explicit admin list.
--
-- Before: every "auth_*" policy allowed any signed-in account.
-- After:  the account must be listed in private.admin_users.
--
-- Apply this file on its own (SQL editor). Do NOT use `supabase db push`: the live project's
-- migration history does not match this folder, so push could replay older files.
-- Safe to run more than once. Apply it before deploying onboarding-update and monthly-report.

begin;

-- ── Admin list, in a schema the API does not expose ─────────────────────────
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to service_role;

create table if not exists private.admin_users (
  user_id  uuid primary key references auth.users (id) on delete cascade,
  added_at timestamptz not null default now()
);
alter table private.admin_users enable row level security;
revoke all on private.admin_users from public, anon, authenticated;
grant select on private.admin_users to service_role;

-- Enroll the existing owner. Stops, changing nothing, if there is any doubt who that is.
do $$
begin
  if not exists (select 1 from private.admin_users) then
    if (select count(*) from auth.users) <> 1
       or (select count(*) from auth.users where email_confirmed_at is not null) <> 1 then
      raise exception 'Expected exactly one confirmed account. Review Authentication > Users, then add the owner to private.admin_users by hand.';
    end if;
    insert into private.admin_users (user_id) select id from auth.users;
  end if;
end
$$;

-- Used by the policies below: is the caller an admin?
create or replace function private.is_admin()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from private.admin_users where user_id = (select auth.uid()));
$$;
revoke all on function private.is_admin() from public, anon, authenticated;
grant execute on function private.is_admin() to authenticated;

-- ── Table rules ─────────────────────────────────────────────────────────────
alter policy auth_activity   on public.activity_log         using ((select private.is_admin())) with check ((select private.is_admin()));
alter policy auth_bookings   on public.bookings             using ((select private.is_admin())) with check ((select private.is_admin()));
alter policy auth_clients    on public.clients              using ((select private.is_admin())) with check ((select private.is_admin()));
alter policy auth_daily      on public.daily_activity       using ((select private.is_admin())) with check ((select private.is_admin()));
alter policy auth_emails     on public.emails               using ((select private.is_admin())) with check ((select private.is_admin()));
alter policy auth_leads      on public.leads                using ((select private.is_admin())) with check ((select private.is_admin()));
alter policy auth_payments   on public.payments             using ((select private.is_admin())) with check ((select private.is_admin()));
alter policy auth_seq_enroll on public.sequence_enrollments using ((select private.is_admin())) with check ((select private.is_admin()));
alter policy auth_seq_steps  on public.sequence_steps       using ((select private.is_admin())) with check ((select private.is_admin()));
alter policy auth_sequences  on public.sequences            using ((select private.is_admin())) with check ((select private.is_admin()));
alter policy auth_sms        on public.sms_messages         using ((select private.is_admin())) with check ((select private.is_admin()));

-- Unused: the site's forms save leads through edge functions, not directly.
drop policy if exists anon_insert_leads on public.leads;

-- ── Checks the edge functions call (service role only) ──────────────────────
create or replace function public.is_admin_user(p_user_id uuid)
returns boolean
language sql stable security invoker set search_path = ''
as $$
  select exists (select 1 from private.admin_users where user_id = p_user_id);
$$;
revoke all on function public.is_admin_user(uuid) from public, anon, authenticated;
grant execute on function public.is_admin_user(uuid) to service_role;

create or replace function public.check_job_secret(p_secret text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(
    (select p_secret = decrypted_secret from vault.decrypted_secrets where name = 'Monthly_Report_Secret'),
    false);
$$;
revoke all on function public.check_job_secret(text) from public, anon, authenticated;
grant execute on function public.check_job_secret(text) to service_role;

-- ── Monthly report: the database makes its own secret and the job sends it ───
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'Monthly_Report_Secret') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'Monthly_Report_Secret');
  end if;
end
$$;

select cron.schedule('monthly-report', '0 9 1 * *', $$select net.http_post(
    url := 'https://qpuhzipouxictfnufuiu.supabase.co/functions/v1/monthly-report',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'Cron_Key'),
      'x-job-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'Monthly_Report_Secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 15000)$$);

-- Two jobs with this name would email every client twice.
do $$
begin
  if (select count(*) from cron.job where jobname = 'monthly-report') <> 1 then
    raise exception 'Expected exactly one monthly-report job.';
  end if;
end
$$;

commit;
