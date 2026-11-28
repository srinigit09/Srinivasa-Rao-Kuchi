// Shared helpers for the send-otp / verify-otp edge functions.

import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';

export const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

export const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });

// Accepts "9876543210", "+91 98765 43210", "919876543210" or "09876543210".
// Returns the 10-digit Indian mobile number, or null if it is not valid.
export const normalisePhone = (raw: unknown): string | null => {
  let digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  return /^[6-9]\d{9}$/.test(digits) ? digits : null;
};

// Service-role client. SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are injected by Supabase.
export const adminClient = (): SupabaseClient =>
  createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

// Unguessable password for accounts that only ever sign in through OTP.
export const randomPassword = (): string => {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
};

export type AttemptKind = 'send' | 'verify';

// Number of recorded attempts in the last `windowMinutes` (optionally for one phone).
export async function recentAttempts(
  admin: SupabaseClient,
  kind: AttemptKind,
  windowMinutes: number,
  phone?: string,
): Promise<number> {
  const since = new Date(Date.now() - windowMinutes * 60_000).toISOString();
  let query = admin
    .from('otp_attempts')
    .select('id', { count: 'exact', head: true })
    .eq('kind', kind)
    .gte('created_at', since);
  if (phone) query = query.eq('phone', phone);
  const { count, error } = await query;
  if (error) throw error;
  return count ?? 0;
}

export async function recordAttempt(
  admin: SupabaseClient,
  kind: AttemptKind,
  phone: string,
): Promise<void> {
  const { error } = await admin.from('otp_attempts').insert({ kind, phone });
  if (error) throw error;
}
