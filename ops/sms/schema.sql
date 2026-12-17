-- RFS SMS consent + audit schema (Postgres on rfs-pi)
-- Run once: psql -U <user> -d <db> -f schema.sql

CREATE TABLE IF NOT EXISTS sms_consent (
  id             BIGSERIAL PRIMARY KEY,
  phone_e164     TEXT UNIQUE NOT NULL CHECK (phone_e164 ~ '^\+1[0-9]{10}$'),
  status         TEXT NOT NULL CHECK (status IN ('opted_in','opted_out')),
  consent_source TEXT,
  consent_text   TEXT,          -- exact wording shown at opt-in
  consent_at     TIMESTAMPTZ,   -- NULL if the row exists only because of an inbound STOP
  consent_ip     TEXT,
  opted_out_at   TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sms_events (
  id          BIGSERIAL PRIMARY KEY,
  phone_e164  TEXT NOT NULL,
  direction   TEXT NOT NULL CHECK (direction IN ('in','out')),
  event_type  TEXT NOT NULL,    -- stop | start | help | other | consent | send
  body        TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sms_events_phone_idx ON sms_events (phone_e164, created_at DESC);

-- Gate every outbound send through this. Returns true only if the contact is
-- opted in AND it is 8am-8pm Eastern. Adjust the zone if you text other states.
CREATE OR REPLACE FUNCTION sms_can_send(p TEXT) RETURNS BOOLEAN AS $$
  SELECT EXISTS (
           SELECT 1 FROM sms_consent
           WHERE phone_e164 = p AND status = 'opted_in' AND consent_at IS NOT NULL
         )
     AND extract(hour FROM now() AT TIME ZONE 'America/New_York') >= 8
     AND extract(hour FROM now() AT TIME ZONE 'America/New_York') < 20;
$$ LANGUAGE sql STABLE;
