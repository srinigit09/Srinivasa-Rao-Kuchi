import AsyncStorage from '@react-native-async-storage/async-storage';

// The Home page keeps its last known figures here, so the cards under the banner show them the moment
// the app opens instead of a placeholder. A fresh fetch replaces them a moment later. Per owner account.
const PREFIX = 'rentease_home_cache_v1_';
const key = (ownerId: string) => `${PREFIX}${ownerId}`;

// Kept in memory as well, so a screen that is rebuilt within the same session starts with the figures at once.
const memory = new Map<string, unknown>();

export function readHomeCacheSync<T>(ownerId: string): T | null {
  return (memory.get(ownerId) as T | undefined) ?? null;
}

export async function readHomeCache<T>(ownerId: string): Promise<T | null> {
  const fromMemory = readHomeCacheSync<T>(ownerId);
  if (fromMemory) return fromMemory;
  try {
    const raw = await AsyncStorage.getItem(key(ownerId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as T;
    memory.set(ownerId, parsed);
    return parsed;
  } catch {
    return null;
  }
}

export async function writeHomeCache<T>(ownerId: string, value: T): Promise<void> {
  memory.set(ownerId, value);
  try { await AsyncStorage.setItem(key(ownerId), JSON.stringify(value)); } catch { /* cache only: ignore */ }
}

/** Forgets everything remembered for Home (memory and device). Called on sign-out, so the next person to sign in on this phone never sees it. */
export async function clearHomeCache(): Promise<void> {
  memory.clear();
  try {
    const keys = (await AsyncStorage.getAllKeys()).filter(k => k.startsWith(PREFIX));
    if (keys.length) await AsyncStorage.multiRemove(keys);
  } catch { /* cache only: ignore */ }
}
