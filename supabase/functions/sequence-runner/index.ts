// sequence-runner — RealtyFlow Systems
// Handles ALL sequence steps (email + SMS): sequences → sequence_steps → sequence_enrollments → leads
// Runs every 30 minutes via pg_cron.
// 2026-10-17: FROM moved to erics@realtyflowsystems.com (verified in Resend); reply_to + unsubscribe on same.
// 2026-11-07: (1) Pre-send suppression check against public.full_suppression_list — a match cancels the
//   enrollment and logs it instead of sending. (2) List-Unsubscribe header added to every email.
// 2026-12-15: SMS sending now routed through sendSMS(), which checks the SMS_PROVIDER vault secret
//   ('telnyx' default, or 'smsgate') and dispatches to the matching backend. SMSGATE_* credentials
//   stored in Vault. No behavior change while SMS_PROVIDER stays 'telnyx'.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const FROM_ADDRESS = "Erics at RealtyFlow <erics@realtyflowsystems.com>";
const REPLY_TO = "erics@realtyflowsystems.com";
const LIST_UNSUBSCRIBE = "<mailto:erics@realtyflowsystems.com?subject=Unsubscribe>";

serve(async (req: Request) => {
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
  );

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

  const now = new Date().toISOString();

  const { data: enrollments, error } = await supabase
    .from("sequence_enrollments")
    .select(`
      id,
      lead_id,
      sequence_id,
      current_step,
      next_send_at,
      leads ( id, fname, lname, email, phone, opted_out_sms ),
      sequences ( id, name, active )
    `)
    .eq("paused", false)
    .eq("cancelled", false)
    .is("completed_at", null)
    .lte("next_send_at", now)
    .limit(100);

  if (error) {
    console.error("sequence_enrollments query:", error);
    return new Response(JSON.stringify({ error: error.message }), { status: 500 });
  }

  if (!enrollments?.length) {
    return new Response(JSON.stringify({ processed: 0, message: "Nothing due" }), { status: 200 });
  }

  const resendKey  = Deno.env.get("RESEND_API_KEY")!;
  const telnyxKey  = Deno.env.get("TELNYX_API_KEY")!;
  const fromPhone  = Deno.env.get("TELNYX_PHONE")!;

  // SMS provider switch — read once per run from Vault. Defaults to telnyx if unset or unreadable.
  const smsProvider = await getSmsProvider(supabase);
  const smsGateCreds = smsProvider === "smsgate" ? await getSmsGateCreds(supabase) : null;

  let sent = 0;
  let suppressed = 0;
  const errors: string[] = [];

  for (const enrollment of enrollments) {
    const lead     = enrollment.leads as Lead;
    const sequence = enrollment.sequences as Sequence;

    if (!sequence?.active) continue;

    const nextStepNumber = enrollment.current_step + 1;

    const { data: step } = await supabase
      .from("sequence_steps")
      .select("*")
      .eq("sequence_id", enrollment.sequence_id)
      .eq("step_number", nextStepNumber)
      .single();

    if (!step) {
      await supabase
        .from("sequence_enrollments")
        .update({ completed_at: now })
        .eq("id", enrollment.id);
      continue;
    }

    // Pre-send suppression check (email steps). A match cancels the whole enrollment.
    if (step.channel === "email") {
      const check = await isSuppressed(supabase, lead.email);
      if (check === null) {
        // Could not verify suppression status — fail closed, retry next run.
        errors.push(`enrollment ${enrollment.id} suppression check failed`);
        continue;
      }
      if (check) {
        await supabase
          .from("sequence_enrollments")
          .update({ cancelled: true, next_send_at: null })
          .eq("id", enrollment.id);
        await supabase.from("activity_log").insert({
          lead_id:     lead.id,
          type:        "sequence_suppressed",
          description: `${sequence.name} cancelled — email on suppression list`,
          metadata:    { sequence_id: enrollment.sequence_id, step: nextStepNumber },
        });
        suppressed++;
        continue;
      }
    }

    const fname   = lead.fname ?? "there";
    const body    = personalize(step.body_text ?? "", fname);
    const subject = step.subject ? personalize(step.subject, fname) : null;

    let sendOk = false;

    if (step.channel === "email") {
      sendOk = await sendEmail(resendKey, {
        to:      lead.email,
        subject: subject ?? "(no subject)",
        html:    wrapEmailHtml(fname, personalize(step.body_html ?? step.body_text ?? "", fname)),
      });

      if (sendOk) {
        await supabase.from("emails").insert({
          lead_id:       lead.id,
          subject:       subject,
          type:          "sequence",
          sequence_id:   enrollment.sequence_id,
          sequence_step: nextStepNumber,
          sent_at:       now,
        });
      }
    } else if (step.channel === "sms") {
      if (lead.opted_out_sms || !lead.phone) {
        sendOk = true;
      } else {
        sendOk = await sendSMS({
          provider:    smsProvider,
          telnyxKey,
          fromPhone,
          smsGateCreds,
          to:          lead.phone,
          body,
        });

        if (sendOk) {
          await supabase.from("sms_messages").insert({
            lead_id:   lead.id,
            body,
            type:      "reminder",
            direction: "outbound",
            status:    "queued",
            sent_at:   now,
            provider:  smsProvider,
          });
        }
      }
    }

    if (!sendOk) {
      errors.push(`enrollment ${enrollment.id} step ${nextStepNumber}`);
      continue;
    }

    const { data: futureStep } = await supabase
      .from("sequence_steps")
      .select("delay_hours")
      .eq("sequence_id", enrollment.sequence_id)
      .eq("step_number", nextStepNumber + 1)
      .single();

    const nextSendAt = futureStep
      ? new Date(Date.now() + futureStep.delay_hours * 3_600_000).toISOString()
      : null;

    await supabase
      .from("sequence_enrollments")
      .update({
        current_step: nextStepNumber,
        next_send_at: nextSendAt,
        ...(futureStep ? {} : { completed_at: now }),
      })
      .eq("id", enrollment.id);

    await supabase.from("activity_log").insert({
      lead_id:     lead.id,
      type:        `sequence_${step.channel}_sent`,
      description: `${sequence.name} step ${nextStepNumber} (${step.channel}) sent`,
      metadata:    { sequence_id: enrollment.sequence_id, step: nextStepNumber },
    });

    sent++;
  }

  return new Response(
    JSON.stringify({ processed: enrollments.length, sent, suppressed, errors: errors.length, smsProvider }),
    { headers: { "Content-Type": "application/json" } }
  );
});

// Returns true if suppressed, false if clear, null if the check itself failed.
async function isSuppressed(
  supabase: ReturnType<typeof createClient>,
  email: string | null
): Promise<boolean | null> {
  if (!email) return false;
  const escaped = email.trim().replace(/[\\%_]/g, (c) => "\\" + c);
  const { data, error } = await supabase
    .from("full_suppression_list")
    .select("email")
    .ilike("email", escaped)
    .limit(1);
  if (error) {
    console.error("suppression check error:", error);
    return null;
  }
  return (data?.length ?? 0) > 0;
}

function personalize(template: string, fname: string): string {
  return template.replace(/\{\{fname\}\}/g, fname).replace(/\{\{name\}\}/g, fname);
}

async function sendEmail(
  apiKey: string,
  opts: { to: string; subject: string; html: string }
): Promise<boolean> {
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: FROM_ADDRESS,
        reply_to: REPLY_TO,
        to:   [opts.to],
        subject: opts.subject,
        html: opts.html,
        headers: { "List-Unsubscribe": LIST_UNSUBSCRIBE },
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

// Reads the SMS_PROVIDER vault secret. Defaults to "telnyx" on any error or missing value.
async function getSmsProvider(supabase: ReturnType<typeof createClient>): Promise<"telnyx" | "smsgate"> {
  try {
    const { data, error } = await supabase
      .schema("vault")
      .from("decrypted_secrets")
      .select("decrypted_secret")
      .eq("name", "SMS_PROVIDER")
      .single();
    if (error || !data) return "telnyx";
    const value = (data.decrypted_secret ?? "").trim().toLowerCase();
    return value === "smsgate" ? "smsgate" : "telnyx";
  } catch {
    return "telnyx";
  }
}

interface SmsGateCreds {
  username: string;
  password: string;
}

// Reads SMS Gateway cloud credentials from Vault. Returns null if unavailable so callers fail closed.
async function getSmsGateCreds(supabase: ReturnType<typeof createClient>): Promise<SmsGateCreds | null> {
  try {
    const { data, error } = await supabase
      .schema("vault")
      .from("decrypted_secrets")
      .select("name, decrypted_secret")
      .in("name", ["SMSGATE_CLOUD_USERNAME", "SMSGATE_CLOUD_PASSWORD"]);
    if (error || !data || data.length < 2) return null;
    const username = data.find((r) => r.name === "SMSGATE_CLOUD_USERNAME")?.decrypted_secret;
    const password = data.find((r) => r.name === "SMSGATE_CLOUD_PASSWORD")?.decrypted_secret;
    if (!username || !password) return null;
    return { username, password };
  } catch {
    return null;
  }
}

async function sendSMS(opts: {
  provider: "telnyx" | "smsgate";
  telnyxKey: string;
  fromPhone: string;
  smsGateCreds: SmsGateCreds | null;
  to: string;
  body: string;
}): Promise<boolean> {
  if (opts.provider === "smsgate") {
    if (!opts.smsGateCreds) {
      console.error("SMS_PROVIDER=smsgate but credentials unavailable; message not sent");
      return false;
    }
    return sendSMSViaSmsGate(opts.smsGateCreds, opts.to, opts.body);
  }
  return sendSMSViaTelnyx(opts.telnyxKey, opts.fromPhone, opts.to, opts.body);
}

async function sendSMSViaTelnyx(
  apiKey: string,
  from: string,
  to: string,
  body: string
): Promise<boolean> {
  try {
    const res = await fetch("https://api.telnyx.com/v2/messages", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ from, to, text: body }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

// Sends via SMS Gateway's cloud server REST API using Basic Auth.
async function sendSMSViaSmsGate(
  creds: SmsGateCreds,
  to: string,
  body: string
): Promise<boolean> {
  try {
    const auth = btoa(`${creds.username}:${creds.password}`);
    const res = await fetch("https://api.sms-gate.app/3rdparty/v1/messages", {
      method: "POST",
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        textMessage: { text: body },
        phoneNumbers: [to],
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

function wrapEmailHtml(fname: string, content: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"/></head>
<body style="background:#0A0A0A;color:#fff;font-family:'Helvetica Neue',Arial,sans-serif;max-width:560px;margin:0 auto;padding:32px 40px;">
  <p style="font-size:10px;color:#C9A84C;letter-spacing:.3em;text-transform:uppercase;margin:0 0 24px;">RealtyFlow Systems</p>
  <div style="font-size:14px;color:#E0E0E0;line-height:1.8;">${content}</div>
  <div style="margin-top:40px;padding-top:20px;border-top:1px solid rgba(255,255,255,.06);">
    <p style="font-size:11px;color:#444;margin:0;line-height:1.7;">
      RealtyFlow Systems · 820 Massachusetts Ave, Cambridge, MA 02139<br>
      <a href="mailto:erics@realtyflowsystems.com?subject=Unsubscribe" style="color:#555;">Unsubscribe</a>
    </p>
  </div>
</body>
</html>`;
}

interface Lead {
  id: string;
  fname: string;
  lname: string;
  email: string;
  phone: string | null;
  opted_out_sms: boolean;
}

interface Sequence {
  id: string;
  name: string;
  active: boolean;
}
