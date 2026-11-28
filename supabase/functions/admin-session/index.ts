// supabase/functions/admin-session/index.ts
// Server-side admin check: one admin email, one active admin session.
//
// The app calls this right after every email OTP sign-in, with the user's session token.
//
//   * Not the admin email -> { admin: false }   (nothing else happens)
//   * Admin email         -> this session becomes THE admin session and every other session of
//                            the admin account is signed out. Signing in again with a fresh email
//                            OTP, on the same phone after a reinstall or on a new phone, simply
//                            takes over.
//
// Admin powers are tied to that one session: public.get_my_role() only returns 'admin' when the
// caller's JWT session_id equals admin_session.session_id. Any other session is an ordinary client.
//
// Secrets (set once, never commit them):
//   supabase secrets set ADMIN_EMAIL=you@example.com
//
// Deploy:
//   supabase functions deploy admin-session

import { adminClient, CORS, json } from '../_shared/common.ts';

// The JWT was already validated by auth.getUser(); this only reads the session_id claim.
const sessionIdOf = (jwt: string): string | null => {
  try {
    const payload = JSON.parse(atob(jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return typeof payload.session_id === 'string' ? payload.session_id : null;
  } catch {
    return null;
  }
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);

  try {
    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    if (!jwt) return json({ error: 'Not signed in.' }, 401);

    const admin = adminClient();
    const { data: userData, error: userErr } = await admin.auth.getUser(jwt);
    const user = userData?.user;
    if (userErr || !user) return json({ error: 'Not signed in.' }, 401);

    const adminEmail = (Deno.env.get('ADMIN_EMAIL') ?? '').trim().toLowerCase();
    if (!adminEmail) {
      console.error('admin-session: ADMIN_EMAIL secret is not configured');
      return json({ admin: false });
    }
    if ((user.email ?? '').toLowerCase() !== adminEmail) return json({ admin: false });

    // ── From here on the caller is the admin account ────────────────────────
    const sessionId = sessionIdOf(jwt);
    if (!sessionId) return json({ error: 'Not signed in.' }, 401);

    // This session becomes the admin session; the previous one stops being admin immediately.
    const { error: sessionErr } = await admin
      .from('admin_session').upsert({ id: 1, user_id: user.id, session_id: sessionId });
    if (sessionErr) {
      console.error('admin-session: could not store the admin session', sessionErr.message);
      return json({ error: 'Something went wrong. Please try again.' }, 500);
    }

    // Sign out every other session of the admin account (the old phone, a stale install).
    const { error: signOutErr } = await admin.auth.admin.signOut(jwt, 'others');
    if (signOutErr) console.error('admin-session: could not revoke older sessions', signOutErr.message);

    const { data: profile } = await admin
      .from('profiles').select('id').eq('id', user.id).maybeSingle();

    const fields = { role: 'admin', is_active: true, valid_until: null, email: user.email };
    const { error: profileErr } = profile
      ? await admin.from('profiles').update(fields).eq('id', user.id)
      : await admin.from('profiles').insert({ id: user.id, ...fields });
    if (profileErr) {
      console.error('admin-session: profile update failed', profileErr.message);
      return json({ error: 'Something went wrong. Please try again.' }, 500);
    }

    return json({ admin: true });
  } catch (err) {
    console.error('admin-session: unexpected error', err);
    return json({ error: 'Something went wrong. Please try again.' }, 500);
  }
});
