// external-sync v11 — RealtyFlow Systems
// 2026-11-07: Twilio job removed from the scheduled 'all' run (Twilio retired 2026-10-11; SMS now on Telnyx).
// Twilio code retained but only runs if explicitly called with ?job=twilio.
//
// Scheduled jobs:
//   1. Resend   → emails        (open/click/bounce events)
//   2. Stripe   → payments      (succeeded intents)

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL         = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const TWILIO_ACCOUNT_SID   = Deno.env.get("TWILIO_ACCOUNT_SID") ?? "";
const TWILIO_AUTH_TOKEN    = Deno.env.get("TWILIO_AUTH_TOKEN") ?? "";
const RESEND_API_KEY       = Deno.env.get("RESEND_API_KEY")!;
const STRIPE_SECRET_KEY    = Deno.env.get("STRIPE_SECRET_KEY")!;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function log(job: string, msg: string) {
  console.log(`[external-sync][${job}] ${msg}`);
}

async function logActivity(
  supabase: ReturnType<typeof createClient>,
  type: string,
  description: string,
  metadata: Record<string, unknown> = {}
) {
  await supabase.from("activity_log").insert({ type, description, metadata });
}

// JOB (manual only): TWILIO → sms_messages
async function syncTwilioToSupabase(supabase: ReturnType<typeof createClient>) {
  log("twilio→sms", "starting");

  const authHeader = "Basic " + btoa(`${TWILIO_ACCOUNT_SID}:${TWILIO_AUTH_TOKEN}`);
  const after = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString().split("T")[0];
  const twilioUrl = `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_ACCOUNT_SID}/Messages.json?DateSent>=${after}&PageSize=100`;

  const res = await fetch(twilioUrl, { headers: { Authorization: authHeader } });
  if (!res.ok) {
    const err = await res.text();
    log("twilio→sms", `fetch error: ${err}`);
    await logActivity(supabase, "sync_error", "Twilio fetch failed", { error: err });
    return { job: "twilio→sms", status: "error", error: err };
  }

  const json = await res.json();
  const messages: Array<Record<string, string>> = json.messages ?? [];

  let updated = 0;
  let inserted = 0;

  for (const msg of messages) {
    const sid = msg.sid;
    const status = msg.status;
    const direction = msg.direction;
    const body = msg.body;
    const sentAt = msg.date_sent ? new Date(msg.date_sent).toISOString() : null;
    const errorCode = msg.error_code ? String(msg.error_code) : null;
    const fromNumber = msg.from;

    if (direction?.startsWith("outbound")) {
      const { data: existing } = await supabase
        .from("sms_messages")
        .select("id, status")
        .eq("twilio_sid", sid)
        .maybeSingle();

      if (existing && existing.status !== status) {
        await supabase.from("sms_messages").update({ status, error: errorCode }).eq("twilio_sid", sid);
        updated++;
      }
    } else if (direction === "inbound") {
      const { data: existing } = await supabase
        .from("sms_messages").select("id").eq("twilio_sid", sid).maybeSingle();

      if (!existing) {
        const normalizedFrom = fromNumber?.replace(/\D/g, "");
        const { data: lead } = await supabase
          .from("leads").select("id")
          .filter("phone", "ilike", `%${normalizedFrom?.slice(-10)}%`)
          .maybeSingle();

        await supabase.from("sms_messages").insert({
          lead_id: lead?.id ?? null,
          twilio_sid: sid,
          direction: "inbound",
          body,
          status,
          type: "inbound_reply",
          sent_at: sentAt,
          error: errorCode,
        });

        if (lead?.id) {
          await supabase.from("activity_log").insert({
            lead_id: lead.id,
            type: "sms_inbound",
            description: `Inbound SMS from ${fromNumber}`,
            metadata: { twilio_sid: sid, body: body?.substring(0, 100) },
          });
        }
        inserted++;
      }
    }
  }

  log("twilio→sms", `done — updated: ${updated}, inserted: ${inserted}`);
  await logActivity(supabase, "sync_complete", "Twilio→sms_messages sync complete", { updated, inserted });
  return { job: "twilio→sms", status: "ok", updated, inserted };
}

// JOB: RESEND → emails (parallelized)
async function syncResendToSupabase(supabase: ReturnType<typeof createClient>) {
  log("resend→emails", "starting");

  const { data: emailRows, error: emailErr } = await supabase
    .from("emails")
    .select("id, resend_id, opened_at, clicked_at, bounced_at")
    .not("resend_id", "is", null)
    .is("opened_at", null)
    .order("created_at", { ascending: false })
    .limit(50);

  if (emailErr || !emailRows?.length) {
    log("resend→emails", "no emails to check");
    return { job: "resend→emails", status: "ok", updated: 0 };
  }

  const resendResults = await Promise.all(
    emailRows.map(async (row) => {
      if (!row.resend_id) return { row, updates: {} };
      const res = await fetch(`https://api.resend.com/emails/${row.resend_id}`, {
        headers: { Authorization: `Bearer ${RESEND_API_KEY}` },
      });
      if (!res.ok) return { row, updates: {} };
      const data = await res.json();
      const events: Array<{ name: string; created_at: string }> = data.events ?? data.last_events ?? [];
      const updates: Record<string, string | null> = {};
      for (const event of events) {
        const ts = event.created_at ? new Date(event.created_at).toISOString() : null;
        if (!ts) continue;
        if (event.name === "email.opened"  && !row.opened_at)  updates.opened_at  = ts;
        if (event.name === "email.clicked" && !row.clicked_at) updates.clicked_at = ts;
        if (event.name === "email.bounced" && !row.bounced_at) updates.bounced_at = ts;
      }
      return { row, updates };
    })
  );

  let updated = 0;
  await Promise.all(
    resendResults
      .filter(({ updates }) => Object.keys(updates).length > 0)
      .map(async ({ row, updates }) => {
        await supabase.from("emails").update(updates).eq("id", row.id);
        updated++;
      })
  );

  log("resend→emails", `done — updated: ${updated}`);
  await logActivity(supabase, "sync_complete", "Resend→emails sync complete", { updated });
  return { job: "resend→emails", status: "ok", updated };
}

// JOB: STRIPE → payments (parallelized customer lookups)
async function syncStripeToSupabase(supabase: ReturnType<typeof createClient>) {
  log("stripe→payments", "starting");

  const created_gte = Math.floor((Date.now() - 30 * 24 * 60 * 60 * 1000) / 1000);

  const [piRes, sessRes] = await Promise.all([
    fetch(`https://api.stripe.com/v1/payment_intents?limit=100&created[gte]=${created_gte}`, {
      headers: { Authorization: `Bearer ${STRIPE_SECRET_KEY}` },
    }),
    fetch(`https://api.stripe.com/v1/checkout/sessions?limit=100&created[gte]=${created_gte}`, {
      headers: { Authorization: `Bearer ${STRIPE_SECRET_KEY}` },
    }),
  ]);

  if (!piRes.ok) {
    const err = await piRes.text();
    await logActivity(supabase, "sync_error", "Stripe fetch failed", { error: err });
    return { job: "stripe→payments", status: "error", error: err };
  }

  const { data: intents } = await piRes.json();
  const sessionsMap = new Map<string, Record<string, unknown>>();
  if (sessRes.ok) {
    const { data: sessions } = await sessRes.json();
    for (const s of (sessions ?? [])) {
      if (s.payment_intent) sessionsMap.set(s.payment_intent, s);
    }
  }

  const succeeded = (intents ?? []).filter((i: Record<string,unknown>) => i.status === "succeeded");
  const uniqueCustomerIds = [...new Set(
    succeeded.map((i: Record<string,unknown>) => i.customer as string | null).filter((id): id is string => !!id)
  )];

  const customerEmailMap = new Map<string, string>();
  await Promise.all(uniqueCustomerIds.map(async (id) => {
    const r = await fetch(`https://api.stripe.com/v1/customers/${id}`, {
      headers: { Authorization: `Bearer ${STRIPE_SECRET_KEY}` },
    });
    if (r.ok) {
      const c = await r.json();
      if (c.email) customerEmailMap.set(id, c.email.toLowerCase());
    }
  }));

  const customerEmails = [...customerEmailMap.values()];
  const leadEmailMap = new Map<string, string>();
  if (customerEmails.length > 0) {
    const { data: matchedLeads } = await supabase.from("leads").select("id, email").in("email", customerEmails);
    for (const lead of matchedLeads ?? []) leadEmailMap.set(lead.email.toLowerCase(), lead.id);
  }

  let upserted = 0; let skipped = 0;

  for (const intent of (intents ?? [])) {
    if (intent.status !== "succeeded") { skipped++; continue; }
    const session = sessionsMap.get(intent.id);
    const meta = (session?.metadata ?? intent.metadata ?? {}) as Record<string, string>;
    let tier: string | null = meta.tier ?? null;
    if (!tier) {
      const desc = ((intent.description ?? "") as string).toLowerCase();
      if (desc.includes("tier 3") || desc.includes("7500")) tier = "Tier 3";
      else if (desc.includes("tier 2") || desc.includes("4000")) tier = "Tier 2";
      else if (desc.includes("tier 1") || desc.includes("2497")) tier = "Tier 1";
    }
    const custEmail = intent.customer ? customerEmailMap.get(intent.customer) : undefined;
    const leadId = custEmail ? leadEmailMap.get(custEmail) ?? null : null;

    const { error } = await supabase.from("payments").upsert({
      stripe_payment_intent_id: intent.id,
      stripe_customer_id: intent.customer ?? null,
      stripe_checkout_session_id: session?.id ?? null,
      lead_id: leadId,
      amount_cents: intent.amount,
      currency: intent.currency,
      status: intent.status,
      tier,
      description: intent.description ?? null,
      created_at: new Date((intent.created as number) * 1000).toISOString(),
      updated_at: new Date().toISOString(),
    }, { onConflict: "stripe_payment_intent_id", ignoreDuplicates: false });

    if (!error) {
      upserted++;
      if (leadId && tier) {
        await supabase.from("leads").update({ stage: 5, stage_name: "Client Active", tier }).eq("id", leadId);
      }
    }
  }

  log("stripe→payments", `done — upserted: ${upserted}, skipped: ${skipped}`);
  await logActivity(supabase, "sync_complete", "Stripe→payments sync complete", { upserted, skipped });
  return { job: "stripe→payments", status: "ok", upserted, skipped };
}

// MAIN
serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

  // Only our own scheduled jobs know this secret. Any failure means no.
  const { data: allowed, error: secretErr } = await supabase.rpc("check_job_secret", {
    p_secret: req.headers.get("x-job-secret") ?? "",
  });
  if (secretErr) console.error("job secret check:", secretErr);
  if (allowed !== true) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }

  const url = new URL(req.url);
  const jobParam = url.searchParams.get("job") ?? "all";
  const results: Record<string, unknown>[] = [];

  try {
    if (jobParam === "twilio")                        results.push(await syncTwilioToSupabase(supabase));
    if (jobParam === "all" || jobParam === "resend")  results.push(await syncResendToSupabase(supabase));
    if (jobParam === "all" || jobParam === "stripe")  results.push(await syncStripeToSupabase(supabase));
  } catch (err) {
    console.error("[external-sync] unhandled error:", err);
    await logActivity(supabase, "sync_error", "external-sync unhandled exception", { error: String(err) });
  }

  await supabase.from("current_facts").upsert({
    key: "external_sync_last_run",
    value: JSON.stringify({
      ran_at: new Date().toISOString(),
      job: jobParam,
      results: results.map(r => ({ job: r.job, status: r.status })),
    }),
    updated_at: new Date().toISOString(),
  }, { onConflict: "key" });

  return new Response(JSON.stringify({ ok: true, results }), {
    status: 200,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
});
