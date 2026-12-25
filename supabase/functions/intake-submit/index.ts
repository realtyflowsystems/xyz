// intake-submit v8 — RealtyFlow Systems
// v8 (2026-11-07): Enroll at current_step 0. sequence-runner treats current_step as the LAST step sent
//   and sends current_step + 1, so enrolling at 1 skipped Post-Intake email 1 entirely.
// v7 (2026-10-23): SMS consent gating for 10DLC. The intake form sends sms_consent (unchecked by default).
//   - No consent  -> lead.opted_out_sms = true, so sequence-runner skips the Post-Intake SMS step.
//   - Consent     -> opted_out_sms is left untouched (a prior STOP is never overridden).
//   - Consent evidence (value, timestamp, disclosure version, IP, user agent) is stored in activity_log.
// v6 (2026-10-17): realtyflowsystems.com verified in Resend; internal notification FROM erics@realtyflowsystems.com.
// v5: notification from verified domain + reply_to submitter; rejection logged.
// v4: Insert into sequence_enrollments after activity_log (Post-Intake Nurture, 1hr delay, 24h idempotency guard)

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

function esc(v: unknown): string {
  return String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

const POST_INTAKE_SEQUENCE_ID = "4772664f-b930-4f71-b4b0-fb726fdb46ee";
const STEP_1_DELAY_HOURS = 1;
const SMS_CONSENT_TEXT_VERSION = "intake-2026-10-23";

serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
    });
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON body" }), {
      status: 400,
      headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
    });
  }

  const {
    token,
    name,
    email,
    phone,
    market,
    brokerage,
    monthly_leads,
    lead_sources,
    response_time,
    closings_90d,
    avg_commission,
    current_crm,
    after_hours_flow,
    cold_follow_up,
    biggest_challenge,
  } = body as {
    token?: string;
    name?: string;
    email?: string;
    phone?: string;
    market?: string;
    brokerage?: string;
    monthly_leads?: number | null;
    lead_sources?: string[];
    response_time?: string;
    closings_90d?: number | null;
    avg_commission?: number | null;
    current_crm?: string;
    after_hours_flow?: string;
    cold_follow_up?: string;
    biggest_challenge?: string;
  };
  const smsConsent = body.sms_consent === true;

  if (!name || !name.trim()) {
    return new Response(JSON.stringify({ error: "Full name is required." }), {
      status: 400,
      headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
    });
  }
  if (!email || !email.trim()) {
    return new Response(JSON.stringify({ error: "Email address is required." }), {
      status: 400,
      headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
    });
  }

  const normalizedEmail = email.trim().toLowerCase();
  const nameParts = name.trim().split(/\s+/);
  const fname = nameParts[0] ?? "";
  const lname = nameParts.slice(1).join(" ") || "";

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
  );

  let lead_id: string | null = null;

  if (token && token.trim()) {
    const { data: payment } = await supabase
      .from("payments")
      .select("lead_id")
      .eq("stripe_checkout_session_id", token.trim())
      .maybeSingle();
    if (payment?.lead_id) lead_id = payment.lead_id;
  }

  const upsertPayload: Record<string, unknown> = {
    email: normalizedEmail,
    fname,
    lname,
  };
  if (phone)  upsertPayload.phone  = (phone as string).trim();
  if (market) upsertPayload.market = (market as string).trim();
  if (monthly_leads != null) upsertPayload.volume   = String(monthly_leads);
  if (response_time)         upsertPayload.sides    = response_time;
  if (closings_90d != null)  upsertPayload.market   = upsertPayload.market ?? String(closings_90d);
  // No SMS consent on this intake -> suppress all SMS for this lead.
  if (!smsConsent) upsertPayload.opted_out_sms = true;

  const { data: lead, error: leadErr } = await supabase
    .from("leads")
    .upsert(upsertPayload, { onConflict: "email" })
    .select()
    .single();

  if (leadErr) {
    console.error("lead upsert error:", leadErr);
    return new Response(JSON.stringify({ error: "Failed to save lead." }), {
      status: 500,
      headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
    });
  }

  if (!lead_id) lead_id = lead.id;

  // If the payment record points at a different lead row than the email upsert,
  // apply the same SMS suppression there too so the enrolled lead is covered.
  if (!smsConsent && lead_id !== lead.id) {
    await supabase.from("leads").update({ opted_out_sms: true }).eq("id", lead_id);
  }

  const metadata = {
    token:             token || null,
    name:              name.trim(),
    email:             normalizedEmail,
    phone:             phone || null,
    market:            market || null,
    brokerage:         brokerage || null,
    monthly_leads:     monthly_leads ?? null,
    lead_sources:      lead_sources || [],
    response_time:     response_time || null,
    closings_90d:      closings_90d ?? null,
    avg_commission:    avg_commission ?? null,
    current_crm:       current_crm || null,
    after_hours_flow:  after_hours_flow || null,
    cold_follow_up:    cold_follow_up || null,
    biggest_challenge: biggest_challenge || null,
    sms_consent:              smsConsent,
    sms_consent_at:           smsConsent ? new Date().toISOString() : null,
    sms_consent_text_version: SMS_CONSENT_TEXT_VERSION,
    ip:                       req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
    user_agent:               req.headers.get("user-agent") ?? null,
  };

  const { error: logErr } = await supabase.from("activity_log").insert({
    lead_id,
    type:        "intake_submitted",
    description: "Audit intake form submitted",
    metadata,
  });

  if (logErr) console.error("activity_log insert error:", logErr);

  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  const { data: existingEnrollment } = await supabase
    .from("sequence_enrollments")
    .select("id")
    .eq("lead_id", lead_id)
    .eq("sequence_id", POST_INTAKE_SEQUENCE_ID)
    .gte("started_at", cutoff)
    .maybeSingle();

  if (!existingEnrollment) {
    const nextSendAt = new Date(
      Date.now() + STEP_1_DELAY_HOURS * 60 * 60 * 1000
    ).toISOString();

    const { error: enrollError } = await supabase
      .from("sequence_enrollments")
      .insert({
        lead_id,
        sequence_id:  POST_INTAKE_SEQUENCE_ID,
        current_step: 0, // last step sent; runner sends step 1 next
        next_send_at: nextSendAt,
        started_at:   new Date().toISOString(),
        paused:       false,
        cancelled:    false,
      });

    if (enrollError) {
      console.error("sequence enrollment error:", enrollError);
      await supabase.from("activity_log").insert({
        lead_id,
        type:        "enrollment_error",
        description: "Failed to enroll in Post-Intake Nurture",
        metadata:    { error: enrollError.message },
      });
    } else {
      await supabase.from("activity_log").insert({
        lead_id,
        type:        "sequence_enrolled",
        description: "Enrolled in Post-Intake Nurture",
        metadata:    { sequence_id: POST_INTAKE_SEQUENCE_ID, next_send_at: nextSendAt },
      });
    }
  } else {
    console.log(`Lead ${lead_id} already enrolled — skipping duplicate enrollment`);
  }

  const resendKey = Deno.env.get("RESEND_API_KEY");
  if (resendKey) {
    const subject = `Audit Intake Received — ${name.trim()}`;

    const formatRow = (label: string, value: unknown): string => {
      const display = Array.isArray(value)
        ? (value as string[]).join(", ") || "—"
        : value != null && value !== ""
        ? String(value)
        : "—";
      return `<tr>
        <td style="padding:8px 12px;font-size:12px;color:#AAAAAA;font-family:Arial,sans-serif;
                   white-space:nowrap;border-bottom:1px solid rgba(255,255,255,.05);
                   vertical-align:top;">${label}</td>
        <td style="padding:8px 12px;font-size:12px;color:#E0E0E0;font-family:Arial,sans-serif;
                   border-bottom:1px solid rgba(255,255,255,.05);
                   vertical-align:top;">${esc(display)}</td>
      </tr>`;
    };

    const tableRows = [
      formatRow("Name",              name.trim()),
      formatRow("Email",             normalizedEmail),
      formatRow("Phone",             phone),
      formatRow("SMS Consent",       smsConsent ? "Yes" : "No"),
      formatRow("Market",            market),
      formatRow("Brokerage",         brokerage),
      formatRow("Monthly Leads",     monthly_leads),
      formatRow("Lead Sources",      lead_sources),
      formatRow("Response Time",     response_time),
      formatRow("Closings (90d)",    closings_90d),
      formatRow("Avg Commission",    avg_commission != null ? `$${avg_commission.toLocaleString()}` : null),
      formatRow("CRM / Follow-Up",   current_crm),
      formatRow("After-Hours Flow",  after_hours_flow),
      formatRow("Cold Follow-Up",    cold_follow_up),
      formatRow("Biggest Challenge", biggest_challenge),
    ].join("");

    const emailHtml = `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"/></head>
<body style="margin:0;padding:0;background:#0A0A0A;">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#0A0A0A;">
<tr><td align="center" style="padding:40px 20px;">
<table width="560" cellpadding="0" cellspacing="0"
       style="max-width:560px;width:100%;background:#0A0A0A;border:1px solid rgba(201,168,76,.15);">
<tr><td style="padding:32px 40px 20px;border-bottom:1px solid rgba(201,168,76,.15);">
  <p style="margin:0 0 8px;font-size:10px;color:#C9A84C;letter-spacing:.3em;
            text-transform:uppercase;font-family:Arial,sans-serif;">RealtyFlow Systems — Internal</p>
  <h1 style="margin:0;font-size:24px;font-weight:300;color:#FFFFFF;
             font-family:Georgia,serif;line-height:1.2;">
    Audit Intake Received<br/>
    <em style="font-style:italic;color:#C9A84C;">${esc(name.trim())}</em>
  </h1>
</td></tr>
<tr><td style="padding:28px 40px;">
  <table width="100%" cellpadding="0" cellspacing="0"
         style="background:#111111;border:1px solid rgba(255,255,255,.06);">
    <tr>
      <th style="padding:10px 12px;font-size:10px;color:#C9A84C;letter-spacing:.2em;
                 text-transform:uppercase;font-family:Arial,sans-serif;text-align:left;
                 border-bottom:1px solid rgba(201,168,76,.2);">Field</th>
      <th style="padding:10px 12px;font-size:10px;color:#C9A84C;letter-spacing:.2em;
                 text-transform:uppercase;font-family:Arial,sans-serif;text-align:left;
                 border-bottom:1px solid rgba(201,168,76,.2);">Answer</th>
    </tr>
    ${tableRows}
  </table>
</td></tr>
<tr><td style="padding:0 40px 32px;">
  <p style="margin:0;font-size:12px;color:#555555;font-family:Arial,sans-serif;line-height:1.6;">
    Token: ${esc(token || "none")}<br/>Lead ID: ${lead_id}
  </p>
</td></tr>
<tr><td style="padding:20px 40px;border-top:1px solid rgba(255,255,255,.05);">
  <p style="margin:0;font-size:11px;color:#333;font-family:Arial,sans-serif;line-height:1.6;">
    RealtyFlow Systems &middot; 820 Massachusetts Ave, Cambridge, MA 02139
  </p>
</td></tr>
</table>
</td></tr>
</table>
</body></html>`;

    try {
      const notifyRes = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${resendKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from:     "RealtyFlow Systems <erics@realtyflowsystems.com>",
          reply_to: normalizedEmail,
          to:       ["erics@realtyflowsystems.com"],
          subject,
          html:     emailHtml,
        }),
      });
      if (!notifyRes.ok) console.error("Resend notification rejected:", await notifyRes.text());
    } catch (err) {
      console.error("Resend notification failed:", err);
    }
  }

  return new Response(JSON.stringify({ success: true }), {
    status: 200,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
});
