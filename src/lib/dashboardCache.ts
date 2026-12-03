import AsyncStorage from '@react-native-async-storage/async-storage';

// The Home page keeps its last known figures here, so the cards under the banner show them the moment
// the app opens instead of a placeholder. A fresh fetch replaces them a moment later. Per owner account.
const key = (ownerId: string) => `rentease_home_cache_v1_${ownerId}`;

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
