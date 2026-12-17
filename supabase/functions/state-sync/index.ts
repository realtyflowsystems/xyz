import { createClient } from "jsr:@supabase/supabase-js@2";

const TEST_AGENTS = ["Anthony Willmott", "James Whitmore"];

Deno.serve(async (_req: Request) => {
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  const since = new Date(Date.now() - 70 * 60 * 1000).toISOString();

  const [leadsRes, bookingsRes, paymentsRes] = await Promise.all([
    supabase.from("leads").select("*").gte("created_at", since),
    supabase.from("bookings").select("*").gte("created_at", since),
    supabase.from("payments").select("*").gte("created_at", since),
  ]);

  const newLeads = leadsRes.data ?? [];
  const newBookings = bookingsRes.data ?? [];
  const newPayments = paymentsRes.data ?? [];

  const realBookings = newBookings.filter((b: Record<string, unknown>) => {
    const name = String(b.name ?? b.agent_name ?? "");
    return !TEST_AGENTS.includes(name);
  });
  const flaggedReal = realBookings.length > 0;

  const notesParts: string[] = [];
  if (newLeads.length) notesParts.push(`${newLeads.length} new lead(s)`);
  if (newBookings.length) notesParts.push(`${newBookings.length} new booking(s)`);
  if (newPayments.length) notesParts.push(`${newPayments.length} new payment(s)`);
  if (flaggedReal) notesParts.push(`\uD83D\uDD34 REAL BOOKING (non-test-agent) detected`);
  const notes = notesParts.length ? notesParts.join(", ") : "no activity this run";

  const { error } = await supabase.from("activity_snapshot").insert({
    new_leads: newLeads,
    new_bookings: newBookings,
    new_payments: newPayments,
    flagged_real_booking: flaggedReal,
    notes,
  });

  if (error) {
    return new Response(JSON.stringify({ ok: false, error: error.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }

  return new Response(
    JSON.stringify({ ok: true, notes, newLeads: newLeads.length, newBookings: newBookings.length, newPayments: newPayments.length, flaggedReal }),
    { headers: { "Content-Type": "application/json" } },
  );
});
