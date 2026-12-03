// In-memory only (never written to disk, because these lists hold resident names and phone numbers).
// A page that was opened before starts from what it last showed and refreshes quietly, so reopening it
// never begins with a blank body. Cleared on sign-out.
const store = new Map<string, unknown>();

export const getScreenCache = <T>(key: string): T | undefined => store.get(key) as T | undefined;
export const setScreenCache = (key: string, value: unknown): void => { store.set(key, value); };
export const clearScreenCache = (): void => { store.clear(); };
