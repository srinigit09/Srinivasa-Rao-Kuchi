import { FunctionsHttpError } from '@supabase/supabase-js';
import { supabase } from './supabase';

type FnResult<T> = { data: T | null; error: string | null };

// Calls an edge function and always returns a readable error string instead of throwing.
// Non-2xx responses carry { error: "..." } in the body; this unwraps it.
export async function callAuthFunction<T = Record<string, unknown>>(
  name: 'send-otp' | 'verify-otp' | 'verify-phone' | 'send-report',
  body: Record<string, unknown>,
): Promise<FnResult<T>> {
  const { data, error } = await supabase.functions.invoke(name, { body });

  if (error) {
    if (error instanceof FunctionsHttpError) {
      try {
        const payload = await error.context.json();
        if (payload?.error) return { data: null, error: String(payload.error) };
      } catch { /* fall through to generic message */ }
      return { data: null, error: 'Something went wrong. Please try again.' };
    }
    return { data: null, error: 'Could not reach the server. Please check your connection and try again.' };
  }

  if (data?.error) return { data: null, error: String(data.error) };
  return { data: data as T, error: null };
}
