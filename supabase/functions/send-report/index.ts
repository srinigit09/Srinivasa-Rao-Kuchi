// supabase/functions/send-report/index.ts
// Emails a Reports summary to the address the signed-in owner chose.
// Uses Resend (https://resend.com). Requires a signed-in user and is rate limited per user.
//
// Secrets (set once, never commit them):
//   supabase secrets set RESEND_API_KEY=...
//   supabase secrets set REPORT_FROM_EMAIL="RentEase <reports@your-verified-domain.com>"
//
// Deploy:
//   supabase functions deploy send-report
//
// Needs the report_email_log table from supabase_schema.sql.

import { adminClient, CORS, json } from '../_shared/common.ts';

const MAX_PER_HOUR = 10;
const MAX_MONTHS = 36;
const MAX_TRANSACTIONS = 25;

const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/;

const esc = (v: unknown): string =>
  String(v ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!
  ));

// Plain strings only, trimmed and capped, so nothing oversized or non-text gets into the email.
const text = (v: unknown, max = 120): string => String(v ?? '').slice(0, max);
const num = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0);
const inr = (v: unknown): string => `₹${num(v).toLocaleString('en-IN')}`;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);

  try {
    const apiKey = Deno.env.get('RESEND_API_KEY');
    const from = Deno.env.get('REPORT_FROM_EMAIL');
    if (!apiKey || !from) {
      console.error('send-report: mail secrets are not configured');
      return json({ error: 'Email service is unavailable. Please contact the administrator.' }, 503);
    }

    // Only signed-in users may send.
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const admin = adminClient();
    const { data: auth, error: authError } = await admin.auth.getUser(token);
    if (authError || !auth?.user) return json({ error: 'Please sign in again.' }, 401);
    const userId = auth.user.id;

    const body = await req.json().catch(() => null);
    const to = text(body?.email, 254).trim();
    if (!EMAIL_RE.test(to)) return json({ error: 'Please enter a valid email address.' }, 400);

    const months = (Array.isArray(body?.months) ? body.months : []).slice(0, MAX_MONTHS);
    const txs = (Array.isArray(body?.transactions) ? body.transactions : []).slice(0, MAX_TRANSACTIONS);

    // Rate limit per user
    const since = new Date(Date.now() - 60 * 60_000).toISOString();
    const { count, error: countError } = await admin
      .from('report_email_log')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .gte('created_at', since);
    if (countError) throw countError;
    if ((count ?? 0) >= MAX_PER_HOUR) {
      return json({ error: 'Too many reports sent. Please try again in a while.' }, 429);
    }
    const { error: logError } = await admin.from('report_email_log').insert({ user_id: userId });
    if (logError) throw logError;

    const k = body?.summary ?? {};
    const title = text(body?.title, 80) || 'RentEase Report';
    const range = text(body?.rangeLabel);
    const property = text(body?.propertyLabel);

    const monthRows = months.map((m: any) => `
      <tr>
        <td style="padding:6px 8px;border-bottom:1px solid #eee">${esc(text(m?.month, 40))}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:right">${esc(inr(m?.collected))}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:right">${esc(inr(m?.outstanding))}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:right">${esc(num(m?.paid))} paid / ${esc(num(m?.pending))} pending</td>
      </tr>`).join('');

    const txRows = txs.map((t: any) => `
      <tr>
        <td style="padding:6px 8px;border-bottom:1px solid #eee">${esc(text(t?.tenant, 80))}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #eee">${esc(text(t?.where, 120))}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:right">${esc(inr(t?.amount))}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #eee">${esc(text(t?.status, 20))}</td>
      </tr>`).join('');

    const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#1f2328;max-width:640px;margin:auto;padding:16px">
      <h2 style="margin:0 0 4px">${esc(title)}</h2>
      <p style="margin:0 0 16px;color:#57606a">${esc(property)}${property && range ? ' · ' : ''}${esc(range)}</p>
      <table style="width:100%;border-collapse:collapse;margin-bottom:20px"><tr>
        <td style="padding:10px;background:#f6f8fa;border-radius:6px"><div style="color:#57606a;font-size:12px">Collected</div><div style="font-size:18px;font-weight:bold">${esc(inr(k.collected))}</div></td>
        <td style="padding:10px;background:#f6f8fa"><div style="color:#57606a;font-size:12px">Outstanding</div><div style="font-size:18px;font-weight:bold">${esc(inr(k.outstanding))}</div></td>
        <td style="padding:10px;background:#f6f8fa"><div style="color:#57606a;font-size:12px">Collection rate</div><div style="font-size:18px;font-weight:bold">${esc(num(k.rate))}%</div></td>
      </tr></table>
      <h3 style="margin:0 0 6px">Monthly breakdown</h3>
      <table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:20px">
        <tr style="text-align:left;background:#f6f8fa"><th style="padding:6px 8px">Month</th><th style="padding:6px 8px;text-align:right">Collected</th><th style="padding:6px 8px;text-align:right">Outstanding</th><th style="padding:6px 8px;text-align:right">Status</th></tr>
        ${monthRows || '<tr><td colspan="4" style="padding:8px;color:#57606a">No data for this range.</td></tr>'}
      </table>
      <h3 style="margin:0 0 6px">Recent transactions</h3>
      <table style="width:100%;border-collapse:collapse;font-size:13px">
        <tr style="text-align:left;background:#f6f8fa"><th style="padding:6px 8px">Resident</th><th style="padding:6px 8px">Property / Unit</th><th style="padding:6px 8px;text-align:right">Amount</th><th style="padding:6px 8px">Status</th></tr>
        ${txRows || '<tr><td colspan="4" style="padding:8px;color:#57606a">No payments recorded.</td></tr>'}
      </table>
      <p style="margin-top:24px;color:#8b949e;font-size:11px">Sent from RentEase.</p>
    </body></html>`;

    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [to], subject: `${title}${range ? ` – ${range}` : ''}`, html }),
      signal: AbortSignal.timeout(10_000),
    });

    if (res.ok) return json({ success: true });

    console.error('send-report: mail provider rejected the request', res.status);
    return json({ error: 'Could not send the email. Please try again.' }, 502);
  } catch (err) {
    console.error('send-report: unexpected error', err);
    return json({ error: 'Something went wrong. Please try again.' }, 500);
  }
});
