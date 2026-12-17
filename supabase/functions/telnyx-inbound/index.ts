// telnyx-inbound — RealtyFlow Systems (2026-10-11)
// Receives Telnyx messaging webhooks. Records inbound texts and applies
// STOP / START keywords to leads.opted_out_sms via public.sms_inbound_record().
// Auth: Telnyx ed25519 webhook signature (secret TELNYX_PUBLIC_KEY). Fails closed if unset.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const MAX_SKEW_SECONDS = 300;

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64.trim());
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function verify(raw: string, sig: string | null, ts: string | null, pubKeyB64: string): Promise<boolean> {
  if (!sig || !ts) return false;
  const t = Number(ts);
  if (!Number.isFinite(t) || Math.abs(Date.now() / 1000 - t) > MAX_SKEW_SECONDS) return false;
  try {
    const key = await crypto.subtle.importKey("raw", b64ToBytes(pubKeyB64), { name: "Ed25519" }, false, ["verify"]);
    const data = new TextEncoder().encode(`${ts}|${raw}`);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, b64ToBytes(sig), data);
  } catch (e) {
    console.error("signature verify error:", e instanceof Error ? e.message : String(e));
    return false;
  }
}

function reply(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return reply(405, { error: "Method not allowed" });

  const pubKey = Deno.env.get("TELNYX_PUBLIC_KEY");
  if (!pubKey) {
    console.error("TELNYX_PUBLIC_KEY not set; rejecting webhook");
    return reply(503, { error: "Not configured" });
  }

  const raw = await req.text();
  const ok = await verify(raw, req.headers.get("telnyx-signature-ed25519"), req.headers.get("telnyx-timestamp"), pubKey);
  if (!ok) return reply(401, { error: "Invalid signature" });

  let evt: any;
  try { evt = JSON.parse(raw); } catch { return reply(400, { error: "Bad JSON" }); }

  const eventType = evt?.data?.event_type;
  if (eventType !== "message.received") {
    return reply(200, { ignored: eventType ?? "unknown" });
  }

  const p = evt?.data?.payload ?? {};
  const from = p?.from?.phone_number ?? null;
  const text = p?.text ?? "";
  const msgId = p?.id ?? evt?.data?.id ?? null;

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data, error } = await supabase.rpc("sms_inbound_record", { p_from: from, p_body: text, p_msg_id: msgId });
  if (error) {
    console.error("sms_inbound_record error:", error.message);
    return reply(500, { error: "Record failed" });
  }
  return reply(200, data);
});
