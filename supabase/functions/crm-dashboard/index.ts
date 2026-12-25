// crm-dashboard — RealtyFlow Systems
// Retired 2026-12-25. It took its password in the web address, which leaves copies in
// browser history and logs. Supabase also delivers function pages opened in a browser as
// plain text, so it could not be used as a page. The Command Center shows leads after sign-in.
// This stub stays so the old address gives out nothing.

Deno.serve(() =>
  new Response("This page has been retired. Please use https://realtyflowsystems.com/command-center instead.", {
    status: 410,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  })
);
