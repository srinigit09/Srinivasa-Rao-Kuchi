// supabase/functions/verify-phone/index.ts
// Lets a SIGNED-IN user prove they control a mobile number and saves it on their own profile
// (profiles.phone_number). Later, SMS login (verify-otp) signs that number in to this same account,
// so the user keeps all their data.
//
// Body: { action: 'send',   phone }          -> sends an SMS OTP through MSG91
//       { action: 'verify', phone, otp }     -> checks it and saves the number
//
// The user is identified by the session token in the Authorization header, never by anything the
// client sends. A number can belong to one account only; one already linked elsewhere is refused.
//
// Secrets (same as send-otp / verify-otp):
//   MSG91_AUTH_KEY, MSG91_TEMPLATE_ID
//
// Deploy:
//   supabase functions deploy verify-phone

import {
  adminClient, CORS, json, normalisePhone, recentAttempts, recordAttempt,
} from '../_shared/common.ts';

const MAX_SENDS_PER_PHONE  = 3;     // per 10 minutes
const MAX_SENDS_GLOBAL     = 100;   // per hour, caps SMS spend
const MAX_VERIFY_ATTEMPTS  = 5;     // wrong guesses per phone per 10 minutes

const CLAIMED = 'This number is already linked to another account. Please contact the administrator.';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);

  try {
    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    if (!jwt) return json({ error: 'Please sign in again.' }, 401);

    const admin = adminClient();
    const { data: userData, error: userErr } = await admin.auth.getUser(jwt);
    const user = userData?.user;
    if (userErr || !user) return json({ error: 'Please sign in again.' }, 401);

    const body   = await req.json().catch(() => null);
    const action = String(body?.action ?? '');
    const phone  = normalisePhone(body?.phone);
    if (!phone) return json({ error: 'Please enter a valid 10-digit mobile number.' }, 400);

    const authKey = Deno.env.get('MSG91_AUTH_KEY');
    if (!authKey) {
      console.error('verify-phone: MSG91_AUTH_KEY is not configured');
      return json({ error: 'OTP service is unavailable. Please contact the administrator.' }, 503);
    }

    // This account must exist and must not already have a verified number.
    const { data: profile } = await admin
      .from('profiles').select('id, phone_number').eq('id', user.id).maybeSingle();
    if (!profile) return json({ error: 'Profile not found. Please sign in again.' }, 404);
    if (profile.phone_number) {
      return json({ error: 'Your mobile number is already verified. Contact the administrator to change it.' }, 409);
    }

    // The number must not belong to a different account.
    const { data: owner } = await admin
      .from('profiles').select('id').eq('phone_number', phone).neq('id', user.id).maybeSingle();
    if (owner) return json({ error: CLAIMED }, 409);

    // ── send ────────────────────────────────────────────────────────────────
    if (action === 'send') {
      const templateId = Deno.env.get('MSG91_TEMPLATE_ID');
      if (!templateId) {
        console.error('verify-phone: MSG91_TEMPLATE_ID is not configured');
        return json({ error: 'OTP service is unavailable. Please contact the administrator.' }, 503);
      }

      const [perPhone, global] = await Promise.all([
        recentAttempts(admin, 'send', 10, phone),
        recentAttempts(admin, 'send', 60),
      ]);
      if (perPhone >= MAX_SENDS_PER_PHONE || global >= MAX_SENDS_GLOBAL) {
        return json({ error: 'Too many OTP requests. Please wait a few minutes and try again.' }, 429);
      }
      await recordAttempt(admin, 'send', phone);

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

      console.error('verify-phone: MSG91 rejected the send', res.status, data?.message);
      return json({ error: 'Could not send the OTP. Please try again.' }, 502);
    }

    // ── verify ──────────────────────────────────────────────────────────────
    if (action === 'verify') {
      const otp = String(body?.otp ?? '');
      if (!/^\d{4,8}$/.test(otp)) return json({ error: 'Please enter the OTP.' }, 400);

      if (await recentAttempts(admin, 'verify', 10, phone) >= MAX_VERIFY_ATTEMPTS) {
        return json({ error: 'Too many attempts. Please wait a few minutes and request a new OTP.' }, 429);
      }
      await recordAttempt(admin, 'verify', phone);

      const verifyUrl = new URL('https://control.msg91.com/api/v5/otp/verify');
      verifyUrl.searchParams.set('mobile', `91${phone}`);
      verifyUrl.searchParams.set('otp', otp);

      const res = await fetch(verifyUrl, {
        method: 'GET',
        headers: { authkey: authKey, accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      });
      const data = await res.json().catch(() => null);
      if (data?.type !== 'success') {
        return json({ error: 'Incorrect or expired OTP. Please try again.' }, 401);
      }
      await admin.from('otp_attempts').delete().eq('kind', 'verify').eq('phone', phone);

      // The unique index on phone_number makes this safe even if two accounts race for one number.
      const { error: saveErr } = await admin
        .from('profiles')
        .update({ phone_number: phone, phone })
        .eq('id', user.id)
        .is('phone_number', null);
      if (saveErr) {
        if (saveErr.code === '23505') return json({ error: CLAIMED }, 409);
        console.error('verify-phone: could not save the number', saveErr.message);
        return json({ error: 'Something went wrong. Please try again.' }, 500);
      }
      return json({ success: true, phone });
    }

    return json({ error: 'Unknown request.' }, 400);
  } catch (err) {
    console.error('verify-phone: unexpected error', err);
    return json({ error: 'Something went wrong. Please try again.' }, 500);
  }
});
