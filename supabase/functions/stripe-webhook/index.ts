// stripe-webhook — RealtyFlow Systems
// On checkout.session.completed: upsert lead → insert payment → insert client → send onboarding email
// Endpoint: https://qpuhzipouxictfnufuiu.supabase.co/functions/v1/stripe-webhook (event: checkout.session.completed)
// 2026-10-17: FROM moved to erics@realtyflowsystems.com (verified in Resend); links + contact on realtyflowsystems.com / (617) 501-1920.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const STAGE_CLIENT = 5;
const STAGE_NAME_CLIENT = "Client";
const SITE = "https://realtyflowsystems.com";
const CONTACT_EMAIL = "erics@realtyflowsystems.com";
const CONTACT_PHONE = "(617) 501-1920";
const MAX_AGE_SECONDS = 300; // Stripe's own default

serve(async (req: Request) => {
  const signature     = req.headers.get("stripe-signature");
  const body          = await req.text();
  const webhookSecret = Deno.env.get("STRIPE_WEBHOOK_SECRET") ?? "";

  if (!signature) return new Response("Missing stripe-signature", { status: 400 });

  const valid = await verifyStripeSignature(body, signature, webhookSecret);
  if (!valid) return new Response("Invalid signature", { status: 400 });

  const event = JSON.parse(body);

  if (event.type !== "checkout.session.completed") {
    return new Response(JSON.stringify({ received: true, skipped: true }), { status: 200 });
  }

  const session            = event.data.object;
  const customerEmail      = (session.customer_details?.email ?? session.receipt_email ?? "").toLowerCase();
  const customerName       = session.customer_details?.name ?? "";
  const amountCents        = session.amount_total ?? 0;
  const stripeCustomerId   = session.customer ?? null;
  const stripeSessionId    = session.id;
  const stripePaymentIntent = session.payment_intent ?? null;
  const tier               = session.metadata?.tier ?? session.metadata?.plan ?? null;
  const purchaseType       = session.metadata?.type ?? null;

  if (!customerEmail) {
    console.warn("No customer email in event", event.id);
    return new Response(JSON.stringify({ received: true }), { status: 200 });
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
  );

  // The activity entry is written last, so finding one means this payment is fully handled.
  const { data: done, error: doneErr } = await supabase
    .from("activity_log")
    .select("id")
    .eq("type", "payment_received")
    .eq("metadata->>stripe_session", stripeSessionId)
    .limit(1);

  if (doneErr) {
    console.error("repeat check:", doneErr);
    return new Response(JSON.stringify({ error: doneErr.message }), { status: 500 });
  }
  if (done?.length) return new Response(JSON.stringify({ received: true, repeat: true }), { status: 200 });

  const nameParts = customerName.trim().split(/\s+/);
  const fname     = nameParts[0] ?? "";
  const lname     = nameParts.slice(1).join(" ") || "";

  const { data: lead, error: leadErr } = await supabase
    .from("leads")
    .upsert(
      {
        fname,
        lname,
        email: customerEmail,
        stage: STAGE_CLIENT,
        stage_name: STAGE_NAME_CLIENT,
        tier: tier ?? undefined,
      },
      { onConflict: "email" }
    )
    .select()
    .single();

  if (leadErr) {
    console.error("lead upsert:", leadErr);
    return new Response(JSON.stringify({ error: leadErr.message }), { status: 500 });
  }

  // Upsert: an earlier attempt or external-sync may already have saved this payment.
  const { data: payment, error: paymentErr } = await supabase
    .from("payments")
    .upsert({
      lead_id:                    lead.id,
      stripe_payment_intent_id:   stripePaymentIntent,
      stripe_customer_id:         stripeCustomerId,
      stripe_checkout_session_id: stripeSessionId,
      amount_cents:               amountCents,
      currency:                   "usd",
      status:                     "succeeded",
      tier,
      description:                session.metadata?.description ?? tier ?? "RealtyFlow Systems",
    }, { onConflict: stripePaymentIntent ? "stripe_payment_intent_id" : "stripe_checkout_session_id" })
    .select()
    .single();

  if (paymentErr) {
    console.error("payment upsert:", paymentErr);
    return new Response(JSON.stringify({ error: paymentErr.message }), { status: 500 });
  }

  // One client per lead: a retry or a returning customer keeps their existing portal link.
  let { data: client, error: clientErr } = await supabase
    .from("clients")
    .select()
    .eq("lead_id", lead.id)
    .maybeSingle();

  if (!client && !clientErr) {
    ({ data: client, error: clientErr } = await supabase
      .from("clients")
      .insert({
        lead_id:    lead.id,
        payment_id: payment.id,
      })
      .select()
      .single());
  }

  if (clientErr) {
    console.error("client lookup or insert:", clientErr);
    return new Response(JSON.stringify({ error: clientErr.message }), { status: 500 });
  }

  const resendKey = Deno.env.get("RESEND_API_KEY");
  if (resendKey) {
    const isAudit   = purchaseType === "audit";
    const subject   = isAudit
      ? `Your Revenue Leak Audit is confirmed, ${fname}.`
      : `Your RealtyFlow portal is live, ${fname}.`;
    const emailHtml = isAudit
      ? auditEmail(fname, client.portal_token)
      : onboardingEmail(fname, client.portal_token, tier);

    await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resendKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `payment-email/${stripeSessionId}`, // Resend won't send the same one twice in 24h
      },
      body: JSON.stringify({
        from: "Erics at RealtyFlow <erics@realtyflowsystems.com>",
        reply_to: CONTACT_EMAIL,
        to:   [customerEmail],
        subject,
        html: emailHtml,
      }),
    });

    await supabase.from("emails").insert({
      lead_id:  lead.id,
      subject,
      type:     "transactional",
      sent_at:  new Date().toISOString(),
    });
  }

  await supabase.from("activity_log").insert({
    lead_id:     lead.id,
    type:        "payment_received",
    description: `Payment of $${(amountCents / 100).toFixed(2)} received — ${tier ?? "RFS"}`,
    metadata:    { payment_id: payment.id, client_id: client.id, stripe_session: stripeSessionId },
  });

  return new Response(JSON.stringify({ received: true, client_id: client.id }), {
    headers: { "Content-Type": "application/json" },
  });
});

async function verifyStripeSignature(payload: string, header: string, secret: string): Promise<boolean> {
  if (!secret) {
    console.error("STRIPE_WEBHOOK_SECRET is not set; refusing everything");
    return false;
  }
  try {
    const parts     = header.split(",").map(p => p.trim().split("="));
    const timestamp = parts.find(([k]) => k === "t")?.[1] ?? "";
    const sigs      = parts.filter(([k]) => k === "v1").map(([, v]) => v ?? ""); // two while a secret is being changed
    if (!/^\d+$/.test(timestamp)) return false;
    if (Math.abs(Date.now() / 1000 - Number(timestamp)) > MAX_AGE_SECONDS) return false;
    const signed    = `${timestamp}.${payload}`;
    const key       = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );
    const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signed));
    const hex = Array.from(new Uint8Array(mac)).map(b => b.toString(16).padStart(2, "0")).join("");
    return sigs.some(sig => sameText(hex, sig));
  } catch {
    return false;
  }
}

// Compares every character, so timing doesn't hint at how much of a guess was right.
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const TIER_NAMES: Record<string, string> = {
  "Core":                  "Core Speed System",
  "Revenue Acceleration":  "Revenue Acceleration System",
  "Team Infrastructure":   "Team Infrastructure System",
};

function emailShell(body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/></head>
<body style="margin:0;padding:0;background:#0A0A0A;">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#0A0A0A;">
<tr><td align="center" style="padding:40px 20px;">
<table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#0A0A0A;border:1px solid rgba(201,168,76,.15);">
${body}
<tr><td style="padding:20px 40px;border-top:1px solid rgba(255,255,255,.05);">
  <p style="margin:0;font-size:11px;color:#333;font-family:Arial,sans-serif;line-height:1.6;">
    RealtyFlow Systems &middot; 820 Massachusetts Ave, Cambridge, MA 02139<br/>
    <a href="mailto:${CONTACT_EMAIL}" style="color:#555;text-decoration:none;">${CONTACT_EMAIL}</a> &middot; ${CONTACT_PHONE}
  </p>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

function onboardingEmail(fname: string, portalToken: string, tier: string | null): string {
  const portalUrl  = `${SITE}/portal/?token=${portalToken}`;
  const tierLabel  = (tier && TIER_NAMES[tier]) ? TIER_NAMES[tier] : (tier ?? "RealtyFlow Systems");

  return emailShell(`
<tr><td style="padding:36px 40px 24px;border-bottom:1px solid rgba(201,168,76,.15);">
  <p style="margin:0 0 10px;font-size:10px;color:#C9A84C;letter-spacing:.3em;text-transform:uppercase;font-family:Arial,sans-serif;">RealtyFlow Systems</p>
  <h1 style="margin:0;font-size:32px;font-weight:300;color:#FFFFFF;line-height:1.15;font-family:Georgia,serif;">
    Welcome, <em style="font-style:italic;color:#C9A84C;">${fname}.</em>
  </h1>
</td></tr>

<tr><td style="padding:28px 40px 8px;">
  <p style="margin:0 0 6px;font-size:12px;color:#C9A84C;letter-spacing:.2em;text-transform:uppercase;font-family:Arial,sans-serif;">Your Investment</p>
  <p style="margin:0;font-size:16px;font-weight:600;color:#E0E0E0;font-family:Arial,sans-serif;">${tierLabel}</p>
</td></tr>

<tr><td style="padding:8px 40px 28px;">
  <p style="margin:0;font-size:14px;color:#AAAAAA;line-height:1.8;font-family:Arial,sans-serif;">
    Payment confirmed. Your client portal is live — that's where you'll track your build, access your onboarding checklist, and stay in direct contact with your implementation team.
  </p>
</td></tr>

<tr><td style="padding:0 40px 32px;">
  <a href="${portalUrl}"
     style="display:inline-block;padding:16px 32px;background:#C9A84C;color:#0A0A0A;
            font-size:11px;font-weight:700;letter-spacing:.15em;text-transform:uppercase;
            text-decoration:none;font-family:Arial,sans-serif;">
    ACCESS YOUR PORTAL →
  </a>
  <p style="margin:12px 0 0;font-size:11px;color:#555;font-family:Arial,sans-serif;">
    Keep this email — your portal link is unique to your account.
  </p>
</td></tr>

<tr><td style="padding:0 40px 32px;">
  <table width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid rgba(255,255,255,.06);padding-top:28px;">
    <tr><td>
      <p style="margin:0 0 20px;font-size:10px;color:#C9A84C;letter-spacing:.25em;text-transform:uppercase;font-family:Arial,sans-serif;">What Happens Next</p>
    </td></tr>
    <tr><td style="padding:0 0 16px;">
      <p style="margin:0 0 4px;font-size:13px;font-weight:600;color:#E0E0E0;font-family:Arial,sans-serif;">1 &nbsp;&middot;&nbsp; Kickoff call within 24 hours</p>
      <p style="margin:0;font-size:13px;color:#888;line-height:1.65;font-family:Arial,sans-serif;">I'll reach out personally to schedule your onboarding call. We'll lock in your database details, Zillow credentials, and script preferences.</p>
    </td></tr>
    <tr><td style="padding:0 0 16px;">
      <p style="margin:0 0 4px;font-size:13px;font-weight:600;color:#E0E0E0;font-family:Arial,sans-serif;">2 &nbsp;&middot;&nbsp; Get three things ready</p>
      <p style="margin:0;font-size:13px;color:#888;line-height:1.65;font-family:Arial,sans-serif;">Your contact database as a CSV &nbsp;&bull;&nbsp; Zillow account access &nbsp;&bull;&nbsp; 15 minutes for the call. That's everything we need from you. The rest is on us.</p>
    </td></tr>
    <tr><td>
      <p style="margin:0 0 4px;font-size:13px;font-weight:600;color:#E0E0E0;font-family:Arial,sans-serif;">3 &nbsp;&middot;&nbsp; System goes live in 5–7 business days</p>
      <p style="margin:0;font-size:13px;color:#888;line-height:1.65;font-family:Arial,sans-serif;">Sub-60 second lead response active. Database reactivation running. You close deals — the infrastructure runs.</p>
    </td></tr>
  </table>
</td></tr>

<tr><td style="padding:0 40px 32px;border-top:1px solid rgba(255,255,255,.06);">
  <p style="margin:24px 0 6px;font-size:13px;color:#AAAAAA;line-height:1.7;font-family:Arial,sans-serif;">
    Questions before your kickoff call? Reply here or email me directly.
  </p>
  <p style="margin:0;font-size:13px;color:#AAAAAA;font-family:Arial,sans-serif;">
    — Erics<br/>
    <a href="mailto:${CONTACT_EMAIL}" style="color:#C9A84C;text-decoration:none;">${CONTACT_EMAIL}</a> &nbsp;&middot;&nbsp; ${CONTACT_PHONE}
  </p>
</td></tr>
`);
}

function auditEmail(fname: string, portalToken: string): string {
  const portalUrl = `${SITE}/portal/?token=${portalToken}`;

  return emailShell(`
<tr><td style="padding:36px 40px 24px;border-bottom:1px solid rgba(201,168,76,.15);">
  <p style="margin:0 0 10px;font-size:10px;color:#C9A84C;letter-spacing:.3em;text-transform:uppercase;font-family:Arial,sans-serif;">RealtyFlow Systems</p>
  <h1 style="margin:0;font-size:32px;font-weight:300;color:#FFFFFF;line-height:1.15;font-family:Georgia,serif;">
    Got it, <em style="font-style:italic;color:#C9A84C;">${fname}.</em>
  </h1>
</td></tr>

<tr><td style="padding:28px 40px 8px;">
  <p style="margin:0 0 6px;font-size:12px;color:#C9A84C;letter-spacing:.2em;text-transform:uppercase;font-family:Arial,sans-serif;">Revenue Leak Audit — $497</p>
  <p style="margin:0;font-size:14px;color:#AAAAAA;line-height:1.8;font-family:Arial,sans-serif;">
    Payment confirmed. I'll be reviewing your business personally and delivering your full audit report within 48 hours.
  </p>
</td></tr>

<tr><td style="padding:8px 40px 32px;">
  <table width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid rgba(255,255,255,.06);padding-top:24px;">
    <tr><td>
      <p style="margin:0 0 20px;font-size:10px;color:#C9A84C;letter-spacing:.25em;text-transform:uppercase;font-family:Arial,sans-serif;">What Happens Next</p>
    </td></tr>
    <tr><td style="padding:0 0 16px;">
      <p style="margin:0 0 4px;font-size:13px;font-weight:600;color:#E0E0E0;font-family:Arial,sans-serif;">1 &nbsp;&middot;&nbsp; Intake questionnaire — within a few hours</p>
      <p style="margin:0;font-size:13px;color:#888;line-height:1.65;font-family:Arial,sans-serif;">I'll send a short intake form — 5 to 10 minutes. It covers your lead sources, current tools, and follow-up habits. That's what the audit is built from.</p>
    </td></tr>
    <tr><td style="padding:0 0 16px;">
      <p style="margin:0 0 4px;font-size:13px;font-weight:600;color:#E0E0E0;font-family:Arial,sans-serif;">2 &nbsp;&middot;&nbsp; Audit delivered within 48 hours</p>
      <p style="margin:0;font-size:13px;color:#888;line-height:1.65;font-family:Arial,sans-serif;">You'll receive four things: a lead flow breakdown, follow-up gap analysis, conversion rate scorecard, and a custom 90-day action plan. Delivered by email.</p>
    </td></tr>
    <tr><td>
      <p style="margin:0 0 4px;font-size:13px;font-weight:600;color:#E0E0E0;font-family:Arial,sans-serif;">3 &nbsp;&middot;&nbsp; Optional: apply it with us</p>
      <p style="margin:0;font-size:13px;color:#888;line-height:1.65;font-family:Arial,sans-serif;">If the audit reveals gaps that our done-for-you system is built to close, your $497 applies as a credit toward any setup package.</p>
    </td></tr>
  </table>
</td></tr>

<tr><td style="padding:0 40px 32px;">
  <a href="${portalUrl}"
     style="display:inline-block;padding:14px 28px;border:1px solid rgba(201,168,76,.4);color:#C9A84C;
            font-size:11px;font-weight:600;letter-spacing:.12em;text-transform:uppercase;
            text-decoration:none;font-family:Arial,sans-serif;">
    VIEW YOUR CLIENT PORTAL →
  </a>
</td></tr>

<tr><td style="padding:0 40px 32px;border-top:1px solid rgba(255,255,255,.06);">
  <a href="${SITE}/intake/?token=${portalToken}"
     style="display:inline-block;padding:14px 28px;background:#C9A84C;color:#0A0A0A;
            font-size:11px;font-weight:700;letter-spacing:.15em;text-transform:uppercase;
            text-decoration:none;font-family:Arial,sans-serif;margin-bottom:16px;">
    COMPLETE YOUR INTAKE FORM &rarr;
  </a>
  <p style="margin:8px 0 0;font-size:11px;color:#555;font-family:Arial,sans-serif;">
    Takes 5–7 minutes. Your audit starts as soon as we receive it.
  </p>
  <p style="margin:24px 0 6px;font-size:13px;color:#AAAAAA;line-height:1.7;font-family:Arial,sans-serif;">
    Watch for the intake form — it'll come from the same address. Reply here if you have questions in the meantime.
  </p>
  <p style="margin:0;font-size:13px;color:#AAAAAA;font-family:Arial,sans-serif;">
    — Erics<br/>
    <a href="mailto:${CONTACT_EMAIL}" style="color:#C9A84C;text-decoration:none;">${CONTACT_EMAIL}</a> &nbsp;&middot;&nbsp; ${CONTACT_PHONE}
  </p>
</td></tr>
`);}
