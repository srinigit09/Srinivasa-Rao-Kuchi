import { FunctionsHttpError } from '@supabase/supabase-js';
import { supabase } from './supabase';

export type AdminCheck = { ok: true; admin: boolean } | { ok: false; error: string };

// Call with a signed-in session right after an email OTP login. Safe for every user:
// non-admins get { ok: true, admin: false }. For the admin email the server makes this the one
// active admin session and signs out the others.
export async function checkAdminSession(): Promise<AdminCheck> {
  try {
    const { data, error } = await supabase.functions.invoke('admin-session');

    if (error) {
      if (error instanceof FunctionsHttpError) {
        const payload = await error.context.json().catch(() => null);
        return { ok: false, error: payload?.error ?? 'Could not verify your account. Please try again.' };
      }
      return { ok: false, error: 'Could not reach the server. Please check your connection and try again.' };
    }
    return { ok: true, admin: data?.admin === true };
  } catch {
    return { ok: false, error: 'Could not verify your account. Please try again.' };
  }
}
