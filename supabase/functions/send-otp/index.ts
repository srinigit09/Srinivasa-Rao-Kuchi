// supabase/functions/send-otp/index.ts
// Sends an SMS OTP through MSG91. Rate limited per phone number and globally.
//
// Secrets (set once, never commit them):
//   supabase secrets set MSG91_AUTH_KEY=...
//   supabase secrets set MSG91_TEMPLATE_ID=...
//
// Deploy:
//   supabase functions deploy send-otp

import {
  adminClient, CORS, json, normalisePhone, recentAttempts, recordAttempt,
} from '../_shared/common.ts';

const MAX_SENDS_PER_PHONE = 3;    // per 10 minutes
const MAX_SENDS_GLOBAL    = 100;  // per hour, caps SMS spend if someone floods random numbers

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);

  try {
    const body  = await req.json().catch(() => null);
    const phone = normalisePhone(body?.phone);
    if (!phone) return json({ error: 'Please enter a valid 10-digit mobile number.' }, 400);

    const authKey    = Deno.env.get('MSG91_AUTH_KEY');
    const templateId = Deno.env.get('MSG91_TEMPLATE_ID');
    if (!authKey || !templateId) {
      console.error('send-otp: MSG91 secrets are not configured');
      return json({ error: 'OTP service is unavailable. Please contact the administrator.' }, 503);
    }

    const admin = adminClient();
    const [perPhone, global] = await Promise.all([
      recentAttempts(admin, 'send', 10, phone),
      recentAttempts(admin, 'send', 60),
    ]);
    if (perPhone >= MAX_SENDS_PER_PHONE || global >= MAX_SENDS_GLOBAL) {
      return json({ error: 'Too many OTP requests. Please wait a few minutes and try again.' }, 429);
    }
    await recordAttempt(admin, 'send', phone);

    // Housekeeping: drop attempt rows older than a day.
    await admin.from('otp_attempts')
      .delete()
      .lt('created_at', new Date(Date.now() - 24 * 60 * 60_000).toISOString());

    // MSG91 Send OTP API v5. The auth key goes in a header, not in the URL.
    const url = new URL('https://control.msg91.com/api/v5/otp');
    url.searchParams.set('template_id', templateId);
    url.searchParams.set('mobile', `91${phone}`);

    const res = await fetch(url, {
      method: 'POST',
      headers: { authkey: authKey, 'Content-Type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(10_000),
    });
    const data = await res.json().catch(() => null);

    if (data?.type === 'success') return json({ success: true });

    console.error('send-otp: MSG91 rejected the request', res.status, data?.message);
    return json({ error: 'Could not send the OTP. Please try again.' }, 502);
  } catch (err) {
    console.error('send-otp: unexpected error', err);
    return json({ error: 'Something went wrong. Please try again.' }, 500);
  }
});
