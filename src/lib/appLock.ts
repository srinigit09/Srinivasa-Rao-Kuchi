import AsyncStorage from '@react-native-async-storage/async-storage';

// Fingerprint / Face ID login.
//
// A real sign-out revokes the session on the server, so there would be nothing left for the
// fingerprint to unlock. When the user has turned fingerprint login on, "Logout" therefore only
// LOCKS the app: the session is kept and the login screen is shown. The fingerprint (or a fresh
// email / mobile OTP) unlocks it again. "Sign out completely" on the login screen does a real
// sign-out.

export const BIOMETRIC_KEY = 'rentease_biometric_enabled';
const LOCK_KEY = 'rentease_app_locked';

export async function isBiometricEnabled(): Promise<boolean> {
  try { return (await AsyncStorage.getItem(BIOMETRIC_KEY)) === 'true'; } catch { return false; }
}

export async function readLocked(): Promise<boolean> {
  try { return (await AsyncStorage.getItem(LOCK_KEY)) === 'true'; } catch { return false; }
}

export async function writeLocked(locked: boolean): Promise<void> {
  try {
    if (locked) await AsyncStorage.setItem(LOCK_KEY, 'true');
    else await AsyncStorage.removeItem(LOCK_KEY);
  } catch { /* ignore */ }
}
