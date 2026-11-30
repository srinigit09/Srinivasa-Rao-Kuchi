import AsyncStorage from '@react-native-async-storage/async-storage';

// "Validity ending soon" alert: at most twice a day, at least 4 hours apart.
const MAX_PER_DAY = 2;
const MIN_GAP_MS = 4 * 60 * 60 * 1000;

const dayKey = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Returns true when the reminder may be shown now, and records that it was shown. */
export async function shouldShowExpiryReminder(userId: string): Promise<boolean> {
  const key = `expiry_reminder_${userId}`;
  const now = new Date();
  const today = dayKey(now);
  try {
    const raw = await AsyncStorage.getItem(key);
    let count = 0;
    let lastAt = 0;
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.day === today) {
        count = Number(parsed.count) || 0;
        lastAt = Number(parsed.lastAt) || 0;
      }
    }
    if (count >= MAX_PER_DAY) return false;
    if (lastAt && now.getTime() - lastAt < MIN_GAP_MS) return false;
    await AsyncStorage.setItem(key, JSON.stringify({ day: today, count: count + 1, lastAt: now.getTime() }));
    return true;
  } catch {
    return false;   // never nag when storage is unavailable
  }
}
