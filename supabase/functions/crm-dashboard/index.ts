// crm-dashboard — RealtyFlow Systems
// Self-hosted CRM view reading directly from the leads table.
// Password-protected via CRM_DASHBOARD_SECRET env var.
// No Google Sheets dependency — Supabase is the source of truth.
//
// v3 (2026-10-08 remediation): removed the hardcoded fallback password ([redacted in this backup copy]).
// If CRM_DASHBOARD_SECRET is not set, the dashboard now denies all access instead of
// accepting a default that was visible in source. Also HTML-escapes all lead fields and
// the search/token values echoed into the page. Rendering is otherwise unchanged.

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const DASHBOARD_SECRET = Deno.env.get('CRM_DASHBOARD_SECRET') ?? '';

function esc(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });

  const url = new URL(req.url);

  // — Auth gate (fails closed when the secret is not configured) —
  const token = url.searchParams.get('token') ?? '';
  if (!DASHBOARD_SECRET || token !== DASHBOARD_SECRET) {
    return new Response(authPage(), {
      status: 401,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  );

  const stage = url.searchParams.get('stage');
  const search = url.searchParams.get('q')?.toLowerCase() ?? '';

  let query = supabase
    .from('leads')
    .select('id,fname,lname,email,phone,source,stage,stage_name,tier,volume,sides,market,notes,opted_out_sms,created_at')
    .order('created_at', { ascending: false });

  if (stage && stage !== 'all') query = query.eq('stage', parseInt(stage));

  const { data: leads, error } = await query;
  if (error) return new Response(JSON.stringify({ error: error.message }), { status: 500 });

  const filtered = search
    ? (leads ?? []).filter(l =>
        `${l.fname} ${l.lname} ${l.email} ${l.phone} ${l.market} ${l.source}`.toLowerCase().includes(search)
      )
    : (leads ?? []);

  const all = leads ?? [];
  const counts: Record<string, number> = { all: all.length };
  for (const l of all) {
    const k = String(l.stage ?? 0);
    counts[k] = (counts[k] ?? 0) + 1;
  }

  return new Response(dashboardPage(filtered, counts, stage ?? 'all', search, token), {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
});

function authPage(): string {
  return `<!DOCTYPE html><html lang="en">
<head>
<meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>RFS CRM</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{background:#0A0A0A;color:#fff;font-family:'Helvetica Neue',Arial,sans-serif;
    display:flex;align-items:center;justify-content:center;min-height:100vh;}
  .card{background:#111;border:1px solid rgba(201,168,76,.2);padding:48px 40px;width:360px;}
  .logo{font-size:10px;color:#C9A84C;letter-spacing:.3em;text-transform:uppercase;margin-bottom:24px;}
  h1{font-size:22px;font-weight:300;margin-bottom:32px;}
  input{width:100%;background:#0A0A0A;border:1px solid rgba(255,255,255,.1);color:#fff;
    padding:12px 14px;font-size:14px;outline:none;margin-bottom:16px;
    transition:border .2s;}
  input:focus{border-color:#C9A84C;}
  button{width:100%;background:#C9A84C;color:#0A0A0A;border:none;padding:13px;
    font-size:13px;font-weight:600;letter-spacing:.05em;cursor:pointer;
    text-transform:uppercase;transition:opacity .2s;}
  button:hover{opacity:.85;}
</style>
</head>
<body>
<div class="card">
  <p class="logo">RealtyFlow Systems</p>
  <h1>CRM Access</h1>
  <form method="GET" id="f">
    <input type="password" name="token" placeholder="Access key" autocomplete="current-password" required/>
    <button type="submit">Enter</button>
  </form>
</div>
</body></html>`;
}

const STAGES: Record<string, { label: string; color: string }> = {
  '1': { label: 'New',           color: '#4A9EFF' },
  '2': { label: 'Booked',        color: '#C9A84C' },
  '3': { label: 'Proposal Sent', color: '#A78BFA' },
  '4': { label: 'In Onboarding', color: '#34D399' },
  '5': { label: 'Client Active', color: '#10B981' },
};

function stageBadge(stage: number | null): string {
  const s = STAGES[String(stage ?? '')] ?? { label: stage ? String(stage) : 'Unknown', color: '#555' };
  return `<span style="background:${s.color}22;color:${s.color};border:1px solid ${s.color}44;
    font-size:10px;letter-spacing:.08em;text-transform:uppercase;padding:3px 8px;white-space:nowrap;">${esc(s.label)}</span>`;
}

function tierBadge(tier: string | null): string {
  if (!tier) return '';
  const colors: Record<string, string> = { 'Tier 1': '#60A5FA', 'Tier 2': '#C9A84C', 'Tier 3': '#A78BFA' };
  const c = colors[tier] ?? '#888';
  return `<span style="background:${c}22;color:${c};border:1px solid ${c}44;
    font-size:10px;letter-spacing:.08em;text-transform:uppercase;padding:3px 8px;margin-left:6px;">${esc(tier)}</span>`;
}

function dashboardPage(
  leads: Record<string, unknown>[],
  counts: Record<string, number>,
  activeStage: string,
  search: string,
  token: string
): string {
  const stageFilters = [
    { key: 'all', label: 'All Leads' },
    { key: '1',   label: 'New' },
    { key: '2',   label: 'Booked' },
    { key: '3',   label: 'Proposal' },
    { key: '4',   label: 'Onboarding' },
    { key: '5',   label: 'Active' },
  ];

  const filterPills = stageFilters.map(f => {
    const active = f.key === activeStage;
    const count = counts[f.key] ?? 0;
    return `<a href="?token=${encodeURIComponent(token)}&stage=${f.key}${search ? '&q=' + encodeURIComponent(search) : ''}"
      style="display:inline-flex;align-items:center;gap:6px;padding:6px 14px;
        background:${active ? '#C9A84C' : 'transparent'};
        color:${active ? '#0A0A0A' : '#888'};
        border:1px solid ${active ? '#C9A84C' : 'rgba(255,255,255,.08)'};
        font-size:12px;letter-spacing:.06em;text-transform:uppercase;
        text-decoration:none;transition:all .15s;
        font-weight:${active ? '600' : '400'}">
      ${f.label}
      <span style="background:${active ? 'rgba(0,0,0,.2)' : 'rgba(255,255,255,.08)'};
        padding:1px 7px;font-size:10px;">${count}</span>
    </a>`;
  }).join('');

  const rows = leads.length === 0
    ? `<tr><td colspan="8" style="text-align:center;padding:48px;color:#444;font-size:13px;">No leads match this filter.</td></tr>`
    : leads.map(l => {
        const name = `${l.fname ?? ''} ${l.lname ?? ''}`.trim() || '—';
        const date = l.created_at
          ? new Date(l.created_at as string).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
          : '—';
        const smsStatus = l.opted_out_sms
          ? `<span style="color:#EF4444;font-size:10px;">SMS OPT-OUT</span>`
          : `<span style="color:#34D399;font-size:10px;">SMS OK</span>`;
        return `<tr style="border-bottom:1px solid rgba(255,255,255,.04);transition:background .1s;"
            onmouseover="this.style.background='rgba(201,168,76,.04)'"
            onmouseout="this.style.background='transparent'">
          <td style="padding:14px 16px;">
            <div style="font-size:14px;color:#E0E0E0;font-weight:400;">${esc(name)}</div>
            <div style="font-size:11px;color:#555;margin-top:2px;">${esc(l.source ?? '—')}</div>
          </td>
          <td style="padding:14px 16px;font-size:12px;color:#888;">
            <a href="mailto:${esc(l.email)}" style="color:#888;text-decoration:none;" onmouseover="this.style.color='#C9A84C'" onmouseout="this.style.color='#888'">${esc(l.email)}</a>
          </td>
          <td style="padding:14px 16px;font-size:12px;color:#888;">${esc(l.phone ?? '—')}</td>
          <td style="padding:14px 16px;">${stageBadge(l.stage as number | null)}${tierBadge(l.tier as string | null)}</td>
          <td style="padding:14px 16px;font-size:12px;color:#888;">${esc(l.market ?? '—')}</td>
          <td style="padding:14px 16px;font-size:12px;color:#888;">${esc(l.volume ?? '—')} ${l.sides ? '/ ' + esc(l.sides) + ' sides' : ''}</td>
          <td style="padding:14px 16px;">${smsStatus}</td>
          <td style="padding:14px 16px;font-size:11px;color:#555;">${date}</td>
        </tr>`;
      }).join('');

  const totalRevenue = leads
    .filter(l => l.stage === 5)
    .reduce((acc, l) => {
      const t = l.tier as string | null;
      if (t === 'Tier 3') return acc + 7500;
      if (t === 'Tier 2') return acc + 4000;
      if (t === 'Tier 1') return acc + 2497;
      return acc;
    }, 0);

  const statCards = [
    { label: 'Total Leads',    value: String(counts.all ?? 0),    sub: 'in pipeline' },
    { label: 'Booked',         value: String(counts['2'] ?? 0),   sub: 'revenue audits' },
    { label: 'Active Clients', value: String(counts['5'] ?? 0),   sub: 'paying clients' },
    { label: 'Est. Revenue',   value: `$${totalRevenue.toLocaleString()}`, sub: 'from active clients' },
  ].map(s => `
    <div style="background:#111;border:1px solid rgba(201,168,76,.12);padding:20px 24px;flex:1;min-width:160px;">
      <div style="font-size:10px;color:#C9A84C;letter-spacing:.25em;text-transform:uppercase;margin-bottom:8px;">${s.label}</div>
      <div style="font-size:28px;font-weight:300;color:#fff;letter-spacing:-.02em;">${s.value}</div>
      <div style="font-size:11px;color:#444;margin-top:4px;">${s.sub}</div>
    </div>`).join('');

  return `<!DOCTYPE html><html lang="en">
<head>
<meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>RFS CRM</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{background:#0A0A0A;color:#fff;font-family:'Helvetica Neue',Arial,sans-serif;min-height:100vh;}
  ::-webkit-scrollbar{width:4px;height:4px;} ::-webkit-scrollbar-track{background:#0A0A0A;} ::-webkit-scrollbar-thumb{background:#333;}
  table{width:100%;border-collapse:collapse;}
  th{padding:10px 16px;text-align:left;font-size:10px;color:#444;letter-spacing:.12em;text-transform:uppercase;
    border-bottom:1px solid rgba(255,255,255,.06);font-weight:400;}
  input[type=search]{background:#111;border:1px solid rgba(255,255,255,.08);color:#fff;
    padding:8px 14px;font-size:13px;outline:none;width:260px;transition:border .2s;}
  input[type=search]:focus{border-color:#C9A84C;}
  input[type=search]::placeholder{color:#444;}
  a.filter-pill:hover{border-color:rgba(201,168,76,.4) !important;color:#C9A84C !important;}
</style>
</head>
<body>

<div style="border-bottom:1px solid rgba(255,255,255,.06);padding:18px 32px;display:flex;align-items:center;justify-content:space-between;">
  <div style="display:flex;align-items:center;gap:24px;">
    <span style="font-size:10px;color:#C9A84C;letter-spacing:.3em;text-transform:uppercase;">RealtyFlow Systems</span>
    <span style="color:#222;">|</span>
    <span style="font-size:13px;color:#555;">CRM</span>
  </div>
  <div style="font-size:11px;color:#333;">realtyflowsystems.com</div>
</div>

<div style="padding:28px 32px 0;display:flex;gap:16px;flex-wrap:wrap;">
  ${statCards}
</div>

<div style="padding:24px 32px 0;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;">
  <div style="display:flex;gap:8px;flex-wrap:wrap;">${filterPills}</div>
  <form method="GET" style="display:flex;gap:0;">
    <input type="hidden" name="token" value="${esc(token)}"/>
    <input type="hidden" name="stage" value="${esc(activeStage)}"/>
    <input type="search" name="q" value="${esc(search)}" placeholder="Search leads…" autocomplete="off"/>
  </form>
</div>

<div style="padding:20px 32px 48px;overflow-x:auto;">
  <table>
    <thead>
      <tr>
        <th>Lead</th>
        <th>Email</th>
        <th>Phone</th>
        <th>Stage / Tier</th>
        <th>Market</th>
        <th>Volume</th>
        <th>SMS</th>
        <th>Added</th>
      </tr>
    </thead>
    <tbody>${rows}</tbody>
  </table>
  <div style="margin-top:20px;font-size:11px;color:#333;">
    Showing ${leads.length} of ${counts.all ?? 0} leads · Last updated live from Supabase
  </div>
</div>

</body></html>`;
}
