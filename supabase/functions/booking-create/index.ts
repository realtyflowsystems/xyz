// booking-create v18 — RealtyFlow Systems
// Handles submissions from the native booking page (realtyflowsystems.com/booking). No Cal.com dependency.
// v18 (2026-10-23): SMS consent gating for 10DLC. The booking form sends sms_consent (unchecked by default).
//   - No consent  -> lead.opted_out_sms = true, so sequence-runner skips every SMS step for this lead.
//   - Consent     -> opted_out_sms is left untouched (a prior STOP is never overridden by a re-booking).
//   - Consent evidence (value, timestamp, disclosure version, IP, user agent) is stored in activity_log.
// v17 (2026-10-17): realtyflowsystems.com verified in Resend; FROM moved to erics@realtyflowsystems.com.
// v16: FROM on realtyflow.xyz + reply_to; Resend failures logged.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const STAGE_BOOKED = 2;
const STAGE_NAME_BOOKED = "Booked";
const FROM_ADDRESS = "RealtyFlow Systems <erics@realtyflowsystems.com>";
const REPLY_TO = "erics@realtyflowsystems.com";
const SMS_CONSENT_TEXT_VERSION = "booking-2026-10-23";

serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  try {
    const body = await req.json();
    const { name, email, phone, slot_time, source } = body;
    const smsConsent = body.sms_consent === true;

    if (!name?.trim() || !email?.trim() || !phone?.trim()) {
      return json({ error: "name, email, and phone are required" }, 400);
    }

    const nameParts = name.trim().split(/\s+/);
    const fname = nameParts[0] ?? name.trim();
    const lname = nameParts.slice(1).join(" ") || "";

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    const leadRow: Record<string, unknown> = {
      fname,
      lname,
      email: email.trim().toLowerCase(),
      phone: normalizePhone(phone),
      source: source ?? "Booking Page",
      stage: STAGE_BOOKED,
      stage_name: STAGE_NAME_BOOKED,
    };
    // No SMS consent on this booking -> suppress all SMS for this lead.
    if (!smsConsent) leadRow.opted_out_sms = true;

    const { data: lead, error: leadErr } = await supabase
      .from("leads")
      .upsert(leadRow, { onConflict: "email" })
      .select()
      .single();

    if (leadErr) throw leadErr;

    const { data: booking, error: bookingErr } = await supabase
      .from("bookings")
      .insert({
        lead_id: lead.id,
        slot_time: slot_time ?? null,
        status: "confirmed",
        confirmation_sent: true,
      })
      .select()
      .single();

    if (bookingErr) throw bookingErr;

    const resendKey = Deno.env.get("RESEND_API_KEY");
    if (resendKey) {
      const slotDisplay = slot_time
        ? new Date(slot_time).toLocaleString("en-US", {
            timeZone: "America/New_York",
            weekday: "long",
            month: "long",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
          }) + " ET"
        : null;

      const emailRes = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${resendKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: FROM_ADDRESS,
          reply_to: REPLY_TO,
          to: [email.trim()],
          subject: "Your Revenue Audit is Confirmed — RealtyFlow Systems",
          html: confirmationEmail(fname, slotDisplay),
        }),
      });

      const emailData = await emailRes.json();
      if (!emailRes.ok) console.error("booking-create resend error:", JSON.stringify(emailData));

      await supabase.from("emails").insert({
        lead_id: lead.id,
        resend_id: emailData.id ?? null,
        subject: "Your Revenue Audit is Confirmed",
        type: "transactional",
        sent_at: new Date().toISOString(),
      });
    }

    const { data: sequence } = await supabase
      .from("sequences")
      .select("id")
      .eq("name", "Post-Booking Nurture")
      .eq("active", true)
      .single();

    if (sequence) {
      const { data: step2 } = await supabase
        .from("sequence_steps")
        .select("delay_hours")
        .eq("sequence_id", sequence.id)
        .eq("step_number", 2)
        .single();

      await supabase.from("sequence_enrollments").insert({
        lead_id: lead.id,
        sequence_id: sequence.id,
        current_step: 1,
        next_send_at: step2
          ? new Date(Date.now() + step2.delay_hours * 3_600_000).toISOString()
          : null,
        started_at: new Date().toISOString(),
      });
    }

    await supabase.from("activity_log").insert({
      lead_id: lead.id,
      type: "booking_created",
      description: `Revenue Audit booked${slot_time ? " for " + slot_time : ""}`,
      metadata: {
        booking_id: booking.id,
        source: source ?? "Booking Page",
        sms_consent: smsConsent,
        sms_consent_at: smsConsent ? new Date().toISOString() : null,
        sms_consent_text_version: SMS_CONSENT_TEXT_VERSION,
        ip: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
        user_agent: req.headers.get("user-agent") ?? null,
      },
    });

    return json({ success: true, booking_id: booking.id, lead_id: lead.id });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("booking-create error:", msg);
    return json({ error: "Booking failed", detail: msg }, 500);
  }
});

function normalizePhone(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return `+${digits}`;
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

function confirmationEmail(fname: string, slotDisplay: string | null): string {
  const timeBlock = slotDisplay
    ? `<div style="background:#111;border-left:3px solid #C9A84C;padding:16px 20px;margin:24px 0;">
         <p style="font-size:10px;color:#C9A84C;letter-spacing:.25em;text-transform:uppercase;margin:0 0 6px;">Your Scheduled Time</p>
         <p style="font-size:18px;color:#fff;font-weight:300;margin:0;">${slotDisplay}</p>
       </div>`
    : `<p style="color:#888;font-size:13px;line-height:1.7;margin:16px 0;">We'll reach out within 24 hours to lock in your time.</p>`;

  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"/></head>
<body style="background:#0A0A0A;color:#fff;font-family:'Helvetica Neue',Arial,sans-serif;max-width:560px;margin:0 auto;padding:0;">
  <div style="padding:32px 40px;border-bottom:1px solid rgba(201,168,76,.2);">
    <p style="font-size:10px;color:#C9A84C;letter-spacing:.3em;text-transform:uppercase;margin:0 0 8px;">RealtyFlow Systems</p>
    <h1 style="font-size:30px;font-weight:300;margin:0;line-height:1.2;">Revenue Audit<br><em style="font-style:italic;color:#C9A84C;">Confirmed</em></h1>
  </div>
  <div style="padding:32px 40px;">
    <p style="font-size:15px;color:#E0E0E0;margin:0 0 12px;">Hi ${fname},</p>
    <p style="font-size:14px;color:#AAA;line-height:1.75;margin:0 0 16px;">
      You've secured your Revenue Audit. This call will show you exactly how much revenue is slipping through your lead flow — and what recovery looks like in your market.
    </p>
    ${timeBlock}
    <div style="background:#111;border:1px solid rgba(201,168,76,.15);padding:24px;margin:24px 0;">
      <p style="font-size:10px;color:#C9A84C;letter-spacing:.25em;text-transform:uppercase;margin:0 0 14px;">Come Prepared With</p>
      <ul style="color:#AAA;font-size:13px;line-height:2;padding-left:18px;margin:0;">
        <li>Monthly lead volume (Zillow, referral, organic)</li>
        <li>Current average response time to new leads</li>
        <li>Closings per month over the last 90 days</li>
      </ul>
    </div>
    <p style="font-size:13px;color:#AAA;line-height:1.75;">
      Questions? Reply here or reach me at
      <a href="mailto:erics@realtyflowsystems.com" style="color:#C9A84C;text-decoration:none;">erics@realtyflowsystems.com</a>
    </p>
  </div>
  <div style="padding:20px 40px;border-top:1px solid rgba(255,255,255,.06);">
    <p style="font-size:11px;color:#444;margin:0;line-height:1.7;">
      RealtyFlow Systems · 820 Massachusetts Ave, Cambridge, MA 02139<br>
      MA TCPA Compliant · <a href="mailto:erics@realtyflowsystems.com?subject=Unsubscribe" style="color:#555;">Unsubscribe</a>
    </p>
  </div>
</body>
</html>`;
}
