// admin-session — paste this whole file into the Supabase dashboard editor.
// (Same logic as supabase/functions/admin-session/index.ts, with the shared helpers inlined so it is one file.)
//
// One admin email, one active admin session. The app calls this right after every email OTP login.
//   * Not the admin email -> { admin: false }
//   * Admin email         -> this session becomes THE admin session; all other sessions are signed out.
//
// Secret needed (Edge Functions -> Secrets):  ADMIN_EMAIL = your admin address

import { createClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });

const adminClient = () =>
  createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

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

    const { error: sessionErr } = await admin
      .from('admin_session').upsert({ id: 1, user_id: user.id, session_id: sessionId });
    if (sessionErr) {
      console.error('admin-session: could not store the admin session', sessionErr.message);
      return json({ error: 'Something went wrong. Please try again.' }, 500);
    }

    // Sign out every other session of the admin account (an old phone, a stale install).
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
