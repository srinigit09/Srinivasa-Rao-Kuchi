import { useCallback, useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

// Mobile-number verification is a nudge, not a wall:
//   - the prompt appears at most once a day,
//   - it can be skipped MAX_SKIPS times,
//   - after that it can no longer be skipped.
// The counter lives on this device (AsyncStorage). The prompt only runs while the admin has turned
// the verification switch on, for non-admin users that have no verified number yet.

export const MAX_SKIPS = 8;
const KEY_PREFIX = 'phone_prompt_';

export type PhonePromptMode = 'none' | 'skippable' | 'forced';

const dayKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

async function read(key: string): Promise<{ skips: number; last: string }> {
  try {
    const raw = await AsyncStorage.getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw);
      return { skips: Number(parsed.skips) || 0, last: String(parsed.last ?? '') };
    }
  } catch { /* unreadable storage counts as a fresh start */ }
  return { skips: 0, last: '' };
}

async function write(key: string, value: { skips: number; last: string }) {
  try { await AsyncStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ }
}

type State = { forUser: string | null; mode: PhonePromptMode; skips: number };
const INITIAL: State = { forUser: null, mode: 'none', skips: 0 };

/** active = the admin switch is on, the user is not the admin and has no verified number yet. */
export function usePhonePrompt(userId: string | undefined, active: boolean) {
  const [state, setState] = useState<State>(INITIAL);

  useEffect(() => {
    if (!userId || !active) {
      setState(s => (s.forUser === null ? s : INITIAL));
      return;
    }
    let cancelled = false;
    (async () => {
      const key = `${KEY_PREFIX}${userId}`;
      const { skips, last } = await read(key);
      const today = dayKey();
      let mode: PhonePromptMode;
      if (skips >= MAX_SKIPS) mode = 'forced';          // skips used up: every launch
      else if (last === today) mode = 'none';           // already shown today
      else { mode = 'skippable'; await write(key, { skips, last: today }); }
      if (!cancelled) setState({ forUser: userId, mode, skips });
    })();
    return () => { cancelled = true; };
  }, [userId, active]);

  const skip = useCallback(async () => {
    if (!userId) return;
    const key = `${KEY_PREFIX}${userId}`;
    const { skips, last } = await read(key);
    await write(key, { skips: skips + 1, last: last || dayKey() });
    setState(s => ({ ...s, mode: 'none', skips: skips + 1 }));
  }, [userId]);

  const ready = !active || state.forUser === userId;
  return {
    ready,
    mode: (active && ready ? state.mode : 'none') as PhonePromptMode,
    skipsLeft: Math.max(0, MAX_SKIPS - state.skips),
    skip,
  };
}
