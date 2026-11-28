// supabase/functions/verify-otp/index.ts
// Verifies the SMS OTP with MSG91, then returns a Supabase session for that phone number.
//
// The session is issued server-side from a one-time magic-link token. Accounts get a
// random password nobody knows, so the OTP is the only way in. Phone logins are always
// ordinary "client" accounts; the admin signs in by email (see admin-session).
//
// Secrets (set once, never commit them):
//   supabase secrets set MSG91_AUTH_KEY=...
//   (SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are injected by Supabase)
//
// Deploy:
//   supabase functions deploy verify-otp

import {
  adminClient, CORS, json, normalisePhone, randomPassword, recentAttempts, recordAttempt,
} from '../_shared/common.ts';

const MAX_VERIFY_ATTEMPTS = 5;      // wrong guesses allowed per phone per 10 minutes
const NEW_USER_VALID_DAYS = 30;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);

  try {
    const body  = await req.json().catch(() => null);
    const phone = normalisePhone(body?.phone);
    const otp   = String(body?.otp ?? '');
    if (!phone || !/^\d{4,8}$/.test(otp)) {
      return json({ error: 'Phone number and OTP are required.' }, 400);
    }

    const authKey = Deno.env.get('MSG91_AUTH_KEY');
    if (!authKey) {
      console.error('verify-otp: MSG91_AUTH_KEY is not configured');
      return json({ error: 'OTP service is unavailable. Please contact the administrator.' }, 503);
    }

    const admin = adminClient();

    // ── 1. Brute-force guard ────────────────────────────────────────────────
    if (await recentAttempts(admin, 'verify', 10, phone) >= MAX_VERIFY_ATTEMPTS) {
      return json({ error: 'Too many attempts. Please wait a few minutes and request a new OTP.' }, 429);
    }
    await recordAttempt(admin, 'verify', phone);

    // ── 2. Check the OTP with MSG91 ─────────────────────────────────────────
    const verifyUrl = new URL('https://control.msg91.com/api/v5/otp/verify');
    verifyUrl.searchParams.set('mobile', `91${phone}`);
    verifyUrl.searchParams.set('otp', otp);

    const verifyRes  = await fetch(verifyUrl, {
      method: 'GET',
      headers: { authkey: authKey, accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });
    const verifyData = await verifyRes.json().catch(() => null);

    if (verifyData?.type !== 'success') {
      return json({ error: 'Incorrect or expired OTP. Please try again.' }, 401);
    }
    await admin.from('otp_attempts').delete().eq('kind', 'verify').eq('phone', phone);

    // ── 3. Find the account for this number ─────────────────────────────────
    // A number already verified inside the app (verify-phone) belongs to that user's existing
    // account, so they sign in to it and keep their data. Only an unknown number gets a new
    // "<phone>@rentease.app" account (random password, never used).
    let email = `${phone}@rentease.app`;

    const { data: owner } = await admin
      .from('profiles').select('id').eq('phone_number', phone).maybeSingle();

    if (owner) {
      const { data: ownerUser, error: ownerErr } = await admin.auth.admin.getUserById(owner.id);
      if (ownerErr || !ownerUser?.user?.email) {
        console.error('verify-otp: linked account has no usable email', ownerErr?.message);
        return json({ error: 'Login failed. Please contact the administrator.' }, 500);
      }
      email = ownerUser.user.email;
    } else {
      const { error: createErr } = await admin.auth.admin.createUser({
        email,
        password: randomPassword(),
        email_confirm: true,
        user_metadata: { phone },
      });
      const alreadyExists = createErr && (createErr.code === 'email_exists' || createErr.status === 422);
      if (createErr && !alreadyExists) {
        console.error('verify-otp: createUser failed', createErr.message);
        return json({ error: 'Login failed. Please try again.' }, 500);
      }
    }

    // ── 4. Mint a session from a one-time token ─────────────────────────────
    const { data: link, error: linkErr } = await admin.auth.admin.generateLink({
      type: 'magiclink',
      email,
    });
    const tokenHash = link?.properties?.hashed_token;
    if (linkErr || !tokenHash) {
      console.error('verify-otp: generateLink failed', linkErr?.message);
      return json({ error: 'Login failed. Please try again.' }, 500);
    }

    // Separate client: verifyOtp stores the new session on the client it is called on, and
    // `admin` must keep using the service key for the profile reads/writes below.
    const { data: sessionData, error: sessionErr } = await adminClient().auth.verifyOtp({
      token_hash: tokenHash,
      type: 'magiclink',
    });
    if (sessionErr || !sessionData?.session || !sessionData.user) {
      console.error('verify-otp: session creation failed', sessionErr?.message);
      return json({ error: 'Login failed. Please try again.' }, 500);
    }
    const userId = sessionData.user.id;

    // Rotate the password on every login. Sign-up is open on the public API, so someone could
    // have pre-registered "<phone>@rentease.app" with a password of their own; this makes that useless.
    const { error: rotateErr } = await admin.auth.admin.updateUserById(userId, {
      password: randomPassword(),
    });
    if (rotateErr) console.error('verify-otp: password rotation failed', rotateErr.message);

    // ── 5. Profile: create on first login, enforce deactivation / expiry ────
    const { data: profile } = await admin
      .from('profiles')
      .select('id, is_active, valid_until, phone_number')
      .eq('id', userId)
      .maybeSingle();

    if (profile) {
      if (profile.is_active === false) {
        return json({ error: 'Your account has been deactivated. Contact the administrator.' }, 403);
      }
      if (profile.valid_until && new Date(profile.valid_until) < new Date()) {
        return json({ error: 'Your validity period has expired. Contact the administrator.' }, 403);
      }

      if (!profile.phone_number) {
        const { error } = await admin.from('profiles').update({ phone_number: phone }).eq('id', userId);
        if (error) console.error('verify-otp: profile update failed', error.message);
      }
    } else {
      const { error } = await admin.from('profiles').insert({
        id: userId,
        phone,
        phone_number: phone,
        role: 'client',
        is_active: true,
        valid_until: new Date(Date.now() + NEW_USER_VALID_DAYS * 24 * 60 * 60_000).toISOString(),
      });
      if (error) console.error('verify-otp: profile insert failed', error.message);
    }

    return json({ success: true, session: sessionData.session });
  } catch (err) {
    console.error('verify-otp: unexpected error', err);
    return json({ error: 'Something went wrong. Please try again.' }, 500);
  }
});
