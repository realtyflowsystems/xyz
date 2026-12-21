// admin-patch v3 — 2026-10-08: enforce the shared-secret gate described in v2's header.
// v2 declared PATCH_SECRET but never checked it, and ran with verify_jwt=false, so anyone with the URL
// could trigger Resend broadcast edits and receive Twilio account details. v3 requires BOTH a valid JWT
// (gateway) AND header x-patch-secret === SUPABASE_SERVICE_ROLE_KEY. Logic is otherwise unchanged.
// Patches erics@realtyflow.xyz -> erics@realtyflowsystems.com in all Resend broadcasts
// Also checks Twilio account + phone number status

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';

const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY')!;
const TWILIO_SID     = Deno.env.get('TWILIO_ACCOUNT_SID')!;
const TWILIO_TOKEN   = Deno.env.get('TWILIO_AUTH_TOKEN')!;
const PATCH_SECRET   = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!; // reuse existing secret as gate

const OLD_EMAIL = 'erics@realtyflow.xyz';
const NEW_EMAIL = 'erics@realtyflowsystems.com';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-patch-secret',
};

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  if (!PATCH_SECRET || req.headers.get('x-patch-secret') !== PATCH_SECRET) {
    return new Response(JSON.stringify({ ok: false, error: 'unauthorized' }), {
      status: 401,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  const results: Record<string, unknown> = {};

  const broadcastsRes = await fetch('https://api.resend.com/broadcasts', {
    headers: { Authorization: `Bearer ${RESEND_API_KEY}` },
  });
  const broadcastsData = broadcastsRes.ok ? await broadcastsRes.json() : { error: await broadcastsRes.text() };
  results.resend_broadcasts_raw = broadcastsData;

  const broadcasts: Array<Record<string,unknown>> = broadcastsData?.data ?? [];
  const patchLog: unknown[] = [];

  for (const b of broadcasts) {
    const id = b.id as string;
    const detailRes = await fetch(`https://api.resend.com/broadcasts/${id}`, {
      headers: { Authorization: `Bearer ${RESEND_API_KEY}` },
    });
    if (!detailRes.ok) {
      patchLog.push({ id, error: 'detail fetch failed', status: detailRes.status });
      continue;
    }
    const detail = await detailRes.json();
    const html: string = detail.html ?? '';
    const text: string = detail.text ?? '';
    const hasOld = html.includes(OLD_EMAIL) || text.includes(OLD_EMAIL);

    if (hasOld) {
      const patchedHtml = html.replaceAll(OLD_EMAIL, NEW_EMAIL);
      const patchedText = text.replaceAll(OLD_EMAIL, NEW_EMAIL);
      const patchRes = await fetch(`https://api.resend.com/broadcasts/${id}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${RESEND_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ html: patchedHtml, ...(patchedText ? { text: patchedText } : {}) }),
      });
      patchLog.push({ id, name: detail.name ?? b.name, patched: patchRes.ok, http: patchRes.status });
    } else {
      patchLog.push({ id, name: detail.name ?? b.name, patched: false, note: 'old email not present' });
    }
  }
  results.patch_log = patchLog;

  const auth = 'Basic ' + btoa(`${TWILIO_SID}:${TWILIO_TOKEN}`);

  const [acctRes, numsRes] = await Promise.all([
    fetch(`https://api.twilio.com/2010-04-01/Accounts/${TWILIO_SID}.json`, { headers: { Authorization: auth } }),
    fetch(`https://api.twilio.com/2010-04-01/Accounts/${TWILIO_SID}/IncomingPhoneNumbers.json`, { headers: { Authorization: auth } }),
  ]);

  const acct  = acctRes.ok  ? await acctRes.json()  : { error: await acctRes.text() };
  const nums  = numsRes.ok  ? await numsRes.json()  : { error: await numsRes.text() };

  results.twilio_account = {
    status:        acct.status,
    friendly_name: acct.friendly_name,
    type:          acct.type,
    owner_account_sid: acct.owner_account_sid,
    date_updated:  acct.date_updated,
  };

  results.twilio_numbers = (nums.incoming_phone_numbers ?? []).map((n: Record<string,unknown>) => ({
    phone_number:  n.phone_number,
    friendly_name: n.friendly_name,
    capabilities:  n.capabilities,
    date_updated:  n.date_updated,
  }));

  return new Response(JSON.stringify({ ok: true, results }, null, 2), {
    status: 200,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
});
