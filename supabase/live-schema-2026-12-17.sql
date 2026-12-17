-- RealtyFlow Systems: live database schema, copied out on 2026-12-17
-- Source: Supabase project wufmcymarbkrjzaqapuu (us-east-2, Postgres 17.6), read-only catalog queries.
-- Structure only. No row data and no secrets are in this file.
-- Order: extensions, tables, constraints, indexes, functions, triggers, views, RLS + policies,
--        event trigger, Vault secret names, cron jobs.
-- To rebuild: run on a fresh Supabase (hosted or self-hosted) project, then load data, then
-- re-create Vault secrets and edge function secrets by hand, then deploy supabase/functions.

-- ── Extensions ──────────────────────────────────────────────────────────────
create extension if not exists pgcrypto with schema extensions;
create extension if not exists "uuid-ossp" with schema extensions;
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_stat_statements with schema extensions;
create extension if not exists supabase_vault with schema vault;
create extension if not exists hypopg with schema extensions;
create extension if not exists index_advisor with schema extensions;
create extension if not exists wrappers with schema extensions;  -- installed, no foreign servers in use

-- ── Tables ──────────────────────────────────────────────────────────────────
create table if not exists public.leads (
  id uuid default uuid_generate_v4() not null,
  fname text not null,
  lname text not null,
  email text not null,
  phone text,
  source text default 'Booking Page'::text,
  stage integer default 0,
  stage_name text default 'New Lead'::text,
  tier text,
  volume text,
  sides text,
  market text,
  db_size text,
  notes text,
  opted_out_sms boolean default false,
  created_at timestamp with time zone default now(),
  updated_at timestamp with time zone default now()
);

create table if not exists public.bookings (
  id uuid default uuid_generate_v4() not null,
  lead_id uuid,
  slot_time timestamp with time zone,
  duration_minutes integer default 30,
  status text default 'confirmed'::text,
  audit_notes text,
  google_event_id text,
  confirmation_sent boolean default false,
  reminder_24h_sent boolean default false,
  reminder_1h_sent boolean default false,
  created_at timestamp with time zone default now(),
  updated_at timestamp with time zone default now()
);

create table if not exists public.payments (
  id uuid default uuid_generate_v4() not null,
  lead_id uuid,
  stripe_payment_intent_id text,
  stripe_customer_id text,
  stripe_checkout_session_id text,
  amount_cents integer not null,
  currency text default 'usd'::text,
  status text default 'pending'::text,
  tier text,
  description text,
  created_at timestamp with time zone default now(),
  updated_at timestamp with time zone default now()
);

create table if not exists public.clients (
  id uuid default uuid_generate_v4() not null,
  lead_id uuid,
  payment_id uuid,
  portal_token text default encode(gen_random_bytes(32), 'hex'::text),
  onboarding_stage integer default 0,
  onboarding_stage_name text default 'Welcome'::text,
  intake_completed boolean default false,
  setup_completed boolean default false,
  go_live_date date,
  notes text,
  created_at timestamp with time zone default now(),
  updated_at timestamp with time zone default now()
);

create table if not exists public.emails (
  id uuid default uuid_generate_v4() not null,
  lead_id uuid,
  resend_id text,
  subject text not null,
  body_html text,
  type text default 'transactional'::text,
  sequence_id uuid,
  sequence_step integer,
  sent_at timestamp with time zone,
  opened_at timestamp with time zone,
  clicked_at timestamp with time zone,
  bounced_at timestamp with time zone,
  error text,
  created_at timestamp with time zone default now()
);

create table if not exists public.sms_messages (
  id uuid default uuid_generate_v4() not null,
  lead_id uuid,
  twilio_sid text,
  direction text default 'outbound'::text,
  body text not null,
  status text default 'queued'::text,
  type text default 'reminder'::text,
  sent_at timestamp with time zone,
  error text,
  created_at timestamp with time zone default now()
);
-- NOTE (2026-12-17): sequence-runner inserts a "provider" column into sms_messages, which does
-- not exist here. Consider adding: alter table public.sms_messages add column provider text;

create table if not exists public.sequences (
  id uuid default uuid_generate_v4() not null,
  name text not null,
  trigger_stage integer,
  active boolean default true,
  created_at timestamp with time zone default now()
);

create table if not exists public.sequence_steps (
  id uuid default uuid_generate_v4() not null,
  sequence_id uuid,
  step_number integer not null,
  delay_hours integer default 24,
  channel text default 'email'::text,
  subject text,
  body_html text,
  body_text text,
  created_at timestamp with time zone default now()
);

create table if not exists public.sequence_enrollments (
  id uuid default uuid_generate_v4() not null,
  lead_id uuid,
  sequence_id uuid,
  current_step integer default 0,
  next_send_at timestamp with time zone default now(),
  started_at timestamp with time zone default now(),
  completed_at timestamp with time zone,
  paused boolean default false,
  cancelled boolean default false
);

create table if not exists public.activity_log (
  id uuid default uuid_generate_v4() not null,
  lead_id uuid,
  type text not null,
  description text not null,
  metadata jsonb,
  created_at timestamp with time zone default now()
);

create table if not exists public.activity_snapshot (
  id bigint generated always as identity not null,
  run_at timestamp with time zone default now() not null,
  new_leads jsonb default '[]'::jsonb not null,
  new_bookings jsonb default '[]'::jsonb not null,
  new_payments jsonb default '[]'::jsonb not null,
  flagged_real_booking boolean default false not null,
  notes text
);

create table if not exists public.current_facts (
  key text not null,
  value text not null,
  updated_at timestamp with time zone default now() not null,
  updated_by text
);

create table if not exists public.daily_activity (
  id uuid default uuid_generate_v4() not null,
  date date not null,
  dms integer default 0,
  follow_ups integer default 0,
  replies integer default 0,
  looms integer default 0,
  calls integer default 0,
  closes integer default 0,
  revenue integer default 0,
  created_at timestamp with time zone default now(),
  updated_at timestamp with time zone default now()
);

create table if not exists public.chat_sessions (
  id uuid default gen_random_uuid() not null,
  session_key uuid default gen_random_uuid() not null,
  visitor_name text,
  visitor_email text,
  status text default 'open'::text,
  last_seen_at timestamp with time zone default now(),
  last_message_at timestamp with time zone default now(),
  created_at timestamp with time zone default now(),
  auto_reply_sent boolean default false
);

create table if not exists public.chat_messages (
  id uuid default gen_random_uuid() not null,
  session_id uuid not null,
  sender text not null,
  body text not null,
  created_at timestamp with time zone default now()
);

create table if not exists public.chat_settings (
  key text not null,
  value text not null
);

create table if not exists public.teams (
  id uuid default gen_random_uuid() not null,
  team_name text not null,
  market text,
  team_size integer default 1,
  primary_agent_id uuid,
  created_at timestamp with time zone default now(),
  updated_at timestamp with time zone default now()
);

create table if not exists public.agents (
  id uuid default gen_random_uuid() not null,
  name text not null,
  email text,
  phone text,
  team_id uuid,
  is_primary boolean default false,
  zillow_url text,
  instagram text,
  status text default 'pending'::text,
  notes text,
  created_at timestamp with time zone default now(),
  updated_at timestamp with time zone default now()
);

create table if not exists public.outreach_log (
  id uuid default gen_random_uuid() not null,
  agent_id uuid,
  team_id uuid,
  contact_method text not null,
  contacted_at timestamp with time zone default now(),
  status text default 'sent'::text,
  locked boolean default false,
  notes text,
  created_at timestamp with time zone default now()
);

create table if not exists public.suppression_registry (
  id uuid default gen_random_uuid() not null,
  email text not null,
  full_name text,
  company text,
  opt_out_date date not null,
  source_account text,
  method text,
  reason text default 'Opt-Out'::text,
  last_verification_date date,
  notes text,
  created_at timestamp with time zone default now(),
  updated_at timestamp with time zone default now()
);

create table if not exists public.apollo_prospect_history (
  id uuid default uuid_generate_v4() not null,
  apollo_contact_id text,
  email text not null,
  fname text,
  lname text,
  brokerage text,
  job_title text,
  office_location text,
  market text,
  company_website text,
  linkedin_url text,
  campaign_id text,
  email_sequence_step integer default 1,
  draft_created_at timestamp with time zone,
  gmail_draft_id text,
  outreach_status text default 'drafted'::text not null,
  suppressed boolean default false not null,
  suppression_reason text,
  suppressed_at timestamp with time zone,
  sourced_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);

-- ── Primary keys and unique constraints ─────────────────────────────────────
alter table public.activity_log add constraint activity_log_pkey PRIMARY KEY (id);
alter table public.activity_snapshot add constraint activity_snapshot_pkey PRIMARY KEY (id);
alter table public.agents add constraint agents_pkey PRIMARY KEY (id);
alter table public.apollo_prospect_history add constraint apollo_prospect_history_pkey PRIMARY KEY (id);
alter table public.bookings add constraint bookings_pkey PRIMARY KEY (id);
alter table public.chat_messages add constraint chat_messages_pkey PRIMARY KEY (id);
alter table public.chat_sessions add constraint chat_sessions_pkey PRIMARY KEY (id);
alter table public.chat_settings add constraint chat_settings_pkey PRIMARY KEY (key);
alter table public.clients add constraint clients_pkey PRIMARY KEY (id);
alter table public.current_facts add constraint current_facts_pkey PRIMARY KEY (key);
alter table public.daily_activity add constraint daily_activity_pkey PRIMARY KEY (id);
alter table public.emails add constraint emails_pkey PRIMARY KEY (id);
alter table public.leads add constraint leads_pkey PRIMARY KEY (id);
alter table public.outreach_log add constraint outreach_log_pkey PRIMARY KEY (id);
alter table public.payments add constraint payments_pkey PRIMARY KEY (id);
alter table public.sequence_enrollments add constraint sequence_enrollments_pkey PRIMARY KEY (id);
alter table public.sequence_steps add constraint sequence_steps_pkey PRIMARY KEY (id);
alter table public.sequences add constraint sequences_pkey PRIMARY KEY (id);
alter table public.sms_messages add constraint sms_messages_pkey PRIMARY KEY (id);
alter table public.suppression_registry add constraint suppression_registry_pkey PRIMARY KEY (id);
alter table public.teams add constraint teams_pkey PRIMARY KEY (id);

alter table public.agents add constraint agents_email_key UNIQUE (email);
alter table public.apollo_prospect_history add constraint uq_apollo_contact_id UNIQUE (apollo_contact_id);
alter table public.apollo_prospect_history add constraint uq_apollo_prospect_email UNIQUE (email);
alter table public.chat_sessions add constraint chat_sessions_session_key_key UNIQUE (session_key);
alter table public.clients add constraint clients_lead_id_key UNIQUE (lead_id);
alter table public.clients add constraint clients_portal_token_key UNIQUE (portal_token);
alter table public.daily_activity add constraint daily_activity_date_key UNIQUE (date);
alter table public.leads add constraint leads_email_unique UNIQUE (email);
alter table public.payments add constraint payments_stripe_checkout_session_id_key UNIQUE (stripe_checkout_session_id);
alter table public.payments add constraint payments_stripe_payment_intent_id_key UNIQUE (stripe_payment_intent_id);
alter table public.suppression_registry add constraint suppression_registry_email_key UNIQUE (email);

-- ── Foreign keys ────────────────────────────────────────────────────────────
alter table public.activity_log add constraint activity_log_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES leads(id) ON DELETE CASCADE;
alter table public.agents add constraint agents_team_id_fkey FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE SET NULL;
alter table public.bookings add constraint bookings_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES leads(id) ON DELETE CASCADE;
alter table public.chat_messages add constraint chat_messages_session_id_fkey FOREIGN KEY (session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE;
alter table public.clients add constraint clients_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES leads(id);
alter table public.clients add constraint clients_payment_id_fkey FOREIGN KEY (payment_id) REFERENCES payments(id);
alter table public.emails add constraint emails_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES leads(id) ON DELETE CASCADE;
alter table public.outreach_log add constraint outreach_log_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE;
alter table public.outreach_log add constraint outreach_log_team_id_fkey FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE;
alter table public.payments add constraint payments_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES leads(id);
alter table public.sequence_enrollments add constraint sequence_enrollments_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES leads(id) ON DELETE CASCADE;
alter table public.sequence_enrollments add constraint sequence_enrollments_sequence_id_fkey FOREIGN KEY (sequence_id) REFERENCES sequences(id) ON DELETE CASCADE;
alter table public.sequence_steps add constraint sequence_steps_sequence_id_fkey FOREIGN KEY (sequence_id) REFERENCES sequences(id) ON DELETE CASCADE;
alter table public.sms_messages add constraint sms_messages_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES leads(id) ON DELETE CASCADE;
alter table public.teams add constraint fk_teams_primary_agent FOREIGN KEY (primary_agent_id) REFERENCES agents(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED;

-- ── Check constraints ───────────────────────────────────────────────────────
alter table public.agents add constraint agents_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'sent'::text, 'replied'::text, 'qualified'::text, 'closed'::text, 'locked'::text])));
alter table public.apollo_prospect_history add constraint chk_outreach_status CHECK ((outreach_status = ANY (ARRAY['drafted'::text, 'sent'::text, 'replied'::text, 'opted_out'::text, 'bounced'::text, 'invalid'::text, 'skipped'::text])));
alter table public.chat_messages add constraint chat_messages_sender_check CHECK ((sender = ANY (ARRAY['visitor'::text, 'agent'::text])));
alter table public.chat_sessions add constraint chat_sessions_status_check CHECK ((status = ANY (ARRAY['open'::text, 'closed'::text])));
alter table public.outreach_log add constraint outreach_log_contact_method_check CHECK ((contact_method = ANY (ARRAY['sms'::text, 'email'::text, 'dm'::text, 'call'::text, 'other'::text])));
alter table public.outreach_log add constraint outreach_log_status_check CHECK ((status = ANY (ARRAY['sent'::text, 'replied'::text, 'qualified'::text, 'closed'::text, 'bounced'::text])));

-- ── Indexes ─────────────────────────────────────────────────────────────────
CREATE INDEX idx_agents_email ON public.agents USING btree (email);
CREATE INDEX idx_agents_phone ON public.agents USING btree (phone);
CREATE INDEX idx_agents_status ON public.agents USING btree (status);
CREATE INDEX idx_agents_team_id ON public.agents USING btree (team_id);
CREATE INDEX idx_aph_apollo_id ON public.apollo_prospect_history USING btree (apollo_contact_id) WHERE (apollo_contact_id IS NOT NULL);
CREATE INDEX idx_aph_campaign_id ON public.apollo_prospect_history USING btree (campaign_id);
CREATE UNIQUE INDEX idx_aph_email_lower ON public.apollo_prospect_history USING btree (lower(email));
CREATE INDEX idx_aph_market ON public.apollo_prospect_history USING btree (market);
CREATE INDEX idx_aph_status ON public.apollo_prospect_history USING btree (outreach_status);
CREATE INDEX idx_aph_suppressed ON public.apollo_prospect_history USING btree (suppressed) WHERE (suppressed = true);
CREATE INDEX idx_chat_messages_session_created ON public.chat_messages USING btree (session_id, created_at);
CREATE INDEX idx_chat_sessions_open_last ON public.chat_sessions USING btree (last_message_at DESC) WHERE (status = 'open'::text);
CREATE INDEX idx_outreach_agent ON public.outreach_log USING btree (agent_id);
CREATE INDEX idx_outreach_locked ON public.outreach_log USING btree (locked) WHERE (locked = true);
CREATE INDEX idx_outreach_team ON public.outreach_log USING btree (team_id);
CREATE INDEX idx_suppression_registry_email ON public.suppression_registry USING btree (email);

-- ── Functions ───────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN NEW.updated_at = NOW(); RETURN NEW; END;
$function$;

CREATE OR REPLACE FUNCTION public.set_aph_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.rls_auto_enable()
 RETURNS event_trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  cmd record;
BEGIN
  FOR cmd IN
    SELECT *
    FROM pg_event_trigger_ddl_commands()
    WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
      AND object_type IN ('table','partitioned table')
  LOOP
     IF cmd.schema_name IS NOT NULL AND cmd.schema_name IN ('public') AND cmd.schema_name NOT IN ('pg_catalog','information_schema') AND cmd.schema_name NOT LIKE 'pg_toast%' AND cmd.schema_name NOT LIKE 'pg_temp%' THEN
      BEGIN
        EXECUTE format('alter table if exists %s enable row level security', cmd.object_identity);
        RAISE LOG 'rls_auto_enable: enabled RLS on %', cmd.object_identity;
      EXCEPTION
        WHEN OTHERS THEN
          RAISE LOG 'rls_auto_enable: failed to enable RLS on %', cmd.object_identity;
      END;
     ELSE
        RAISE LOG 'rls_auto_enable: skip % (either system schema or not in enforced list: %.)', cmd.object_identity, cmd.schema_name;
     END IF;
  END LOOP;
END;
$function$;
revoke execute on function public.rls_auto_enable() from public;  -- live migration revoke_public_exec_rls_auto_enable

CREATE OR REPLACE FUNCTION public.sms_inbound_record(p_from text, p_body text, p_msg_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_digits text := right(regexp_replace(coalesce(p_from,''), '\D', '', 'g'), 10);
  v_kw text := upper(trim(regexp_replace(coalesce(p_body,''), '[^A-Za-z]', '', 'g')));
  v_action text := 'none';
  v_lead uuid;
  v_count int := 0;
begin
  if length(v_digits) <> 10 then
    return jsonb_build_object('ok', false, 'reason', 'bad_from');
  end if;

  if v_kw in ('STOP','STOPALL','UNSUBSCRIBE','CANCEL','END','QUIT','OPTOUT','REVOKE') then
    v_action := 'opt_out';
  elsif v_kw in ('START','UNSTOP','YES','OPTIN') then
    v_action := 'opt_in';
  end if;

  select id into v_lead from leads
   where right(regexp_replace(coalesce(phone,''), '\D', '', 'g'), 10) = v_digits
   order by created_at desc nulls last limit 1;

  if v_action = 'opt_out' then
    update leads set opted_out_sms = true
     where right(regexp_replace(coalesce(phone,''), '\D', '', 'g'), 10) = v_digits;
    get diagnostics v_count = row_count;
  elsif v_action = 'opt_in' then
    update leads set opted_out_sms = false
     where right(regexp_replace(coalesce(phone,''), '\D', '', 'g'), 10) = v_digits;
    get diagnostics v_count = row_count;
  end if;

  insert into sms_messages (lead_id, twilio_sid, direction, body, status, type, sent_at)
  values (v_lead, p_msg_id, 'inbound', coalesce(p_body,''), 'received',
          case v_action when 'opt_out' then 'opt_out' when 'opt_in' then 'opt_in' else 'inbound' end, now());

  if v_lead is not null and v_action <> 'none' then
    insert into activity_log (lead_id, type, description, metadata)
    values (v_lead, 'sms_' || v_action, 'SMS ' || v_action || ' via reply "' || left(coalesce(p_body,''),40) || '"',
            jsonb_build_object('from_last4', right(v_digits,4), 'message_id', p_msg_id));
  end if;

  return jsonb_build_object('ok', true, 'action', v_action, 'leads_updated', v_count, 'matched_lead', v_lead is not null);
end;
$function$;

-- ── Triggers ────────────────────────────────────────────────────────────────
CREATE TRIGGER trg_aph_updated_at BEFORE UPDATE ON public.apollo_prospect_history FOR EACH ROW EXECUTE FUNCTION set_aph_updated_at();
CREATE TRIGGER tr_bookings_updated BEFORE UPDATE ON public.bookings FOR EACH ROW EXECUTE FUNCTION fn_updated_at();
CREATE TRIGGER tr_clients_updated BEFORE UPDATE ON public.clients FOR EACH ROW EXECUTE FUNCTION fn_updated_at();
CREATE TRIGGER tr_daily_activity_updated BEFORE UPDATE ON public.daily_activity FOR EACH ROW EXECUTE FUNCTION fn_updated_at();
CREATE TRIGGER tr_leads_updated BEFORE UPDATE ON public.leads FOR EACH ROW EXECUTE FUNCTION fn_updated_at();
CREATE TRIGGER tr_payments_updated BEFORE UPDATE ON public.payments FOR EACH ROW EXECUTE FUNCTION fn_updated_at();

-- Event trigger (the others on the live project are Supabase's own and come with any new project)
CREATE EVENT TRIGGER ensure_rls ON ddl_command_end EXECUTE FUNCTION public.rls_auto_enable();

-- ── Views ───────────────────────────────────────────────────────────────────
create or replace view public.full_suppression_list with (security_invoker=on) as
 SELECT suppression_registry.email,
    'suppression_registry'::text AS source,
    suppression_registry.reason,
    suppression_registry.created_at
   FROM suppression_registry
UNION ALL
 SELECT apollo_prospect_history.email,
    'apollo_prospect_history'::text AS source,
    apollo_prospect_history.suppression_reason AS reason,
    apollo_prospect_history.suppressed_at AS created_at
   FROM apollo_prospect_history
  WHERE apollo_prospect_history.suppressed = true AND apollo_prospect_history.suppression_reason IS NOT NULL;

create or replace view public.pipeline_view with (security_invoker=on) as
 SELECT l.id,
    l.fname,
    l.lname,
    l.email,
    l.phone,
    l.source,
    l.stage,
    l.stage_name,
    l.tier,
    l.volume,
    l.sides,
    l.notes,
    l.created_at,
    b.slot_time,
    b.status AS booking_status,
    p.amount_cents,
    p.status AS payment_status,
    c.portal_token,
    c.onboarding_stage AS client_stage
   FROM leads l
     LEFT JOIN bookings b ON b.lead_id = l.id AND b.status <> 'cancelled'::text
     LEFT JOIN payments p ON p.lead_id = l.id AND p.status = 'succeeded'::text
     LEFT JOIN clients c ON c.lead_id = l.id;

-- ── Row level security (on for every public table) ──────────────────────────
alter table public.activity_log enable row level security;
alter table public.activity_snapshot enable row level security;
alter table public.agents enable row level security;
alter table public.apollo_prospect_history enable row level security;
alter table public.bookings enable row level security;
alter table public.chat_messages enable row level security;
alter table public.chat_sessions enable row level security;
alter table public.chat_settings enable row level security;
alter table public.clients enable row level security;
alter table public.current_facts enable row level security;
alter table public.daily_activity enable row level security;
alter table public.emails enable row level security;
alter table public.leads enable row level security;
alter table public.outreach_log enable row level security;
alter table public.payments enable row level security;
alter table public.sequence_enrollments enable row level security;
alter table public.sequence_steps enable row level security;
alter table public.sequences enable row level security;
alter table public.sms_messages enable row level security;
alter table public.suppression_registry enable row level security;
alter table public.teams enable row level security;

-- Policies. Tables with RLS on and no policy (agents, apollo_prospect_history, chat_*, outreach_log,
-- suppression_registry, teams) are reachable only with the service role, as on the live project.
create policy auth_activity on public.activity_log as PERMISSIVE for ALL to authenticated using (true) with check (true);
create policy "service role full access - snapshot" on public.activity_snapshot as PERMISSIVE for ALL to public using ((auth.role() = 'service_role'::text));
create policy auth_bookings on public.bookings as PERMISSIVE for ALL to authenticated using (true) with check (true);
create policy auth_clients on public.clients as PERMISSIVE for ALL to authenticated using (true) with check (true);
create policy "service role full access - facts" on public.current_facts as PERMISSIVE for ALL to public using ((auth.role() = 'service_role'::text));
create policy auth_daily on public.daily_activity as PERMISSIVE for ALL to authenticated using (true) with check (true);
create policy auth_emails on public.emails as PERMISSIVE for ALL to authenticated using (true) with check (true);
create policy anon_insert_leads on public.leads as PERMISSIVE for INSERT to anon with check (true);
create policy auth_leads on public.leads as PERMISSIVE for ALL to authenticated using (true) with check (true);
create policy auth_payments on public.payments as PERMISSIVE for ALL to authenticated using (true) with check (true);
create policy auth_seq_enroll on public.sequence_enrollments as PERMISSIVE for ALL to authenticated using (true) with check (true);
create policy auth_seq_steps on public.sequence_steps as PERMISSIVE for ALL to authenticated using (true) with check (true);
create policy auth_sequences on public.sequences as PERMISSIVE for ALL to authenticated using (true) with check (true);
create policy auth_sms on public.sms_messages as PERMISSIVE for ALL to authenticated using (true) with check (true);
-- Table grants on the live project are Supabase's defaults (anon/authenticated/service_role on all
-- public tables); RLS above is what limits them. A new Supabase project sets the same defaults.

-- ── Vault secrets (names only; values are NOT copied, re-create them by hand) ─
-- Service_Key             service-role key used by the cron jobs below
-- SMS_PROVIDER            'telnyx' (default) or 'smsgate'
-- SMSGATE_CLOUD_USERNAME  SMSGATE_CLOUD_PASSWORD
-- SMSGATE_LOCAL_USERNAME  SMSGATE_LOCAL_PASSWORD
-- e.g. select vault.create_secret('<value>', 'Service_Key');

-- ── Cron jobs (replace PROJECT_URL with the new project's URL) ──────────────
select cron.schedule('external-sync', '*/15 * * * *', $$select net.http_post(
    url := 'https://PROJECT_URL/functions/v1/external-sync',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'Service_Key')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 15000
  )$$);

select cron.schedule('monthly-report', '0 9 1 * *', $$select net.http_post(
    url := 'https://PROJECT_URL/functions/v1/monthly-report',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'Service_Key')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 15000
  )$$);

select cron.schedule('sequence-runner', '*/30 * * * *', $$select net.http_post(
    url := 'https://PROJECT_URL/functions/v1/sequence-runner',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'Service_Key')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 15000
  )$$);

select cron.schedule('sms-reminder', '*/5 * * * *', $$select net.http_post(
    url := 'https://PROJECT_URL/functions/v1/sms-reminder',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'Service_Key')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 15000
  )$$);

select cron.schedule('state-sync', '0 * * * *', $$select net.http_post(
    url := 'https://PROJECT_URL/functions/v1/state-sync',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'Service_Key')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 15000
  )$$);
