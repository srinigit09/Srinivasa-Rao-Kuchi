import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import AsyncStorage from '@react-native-async-storage/async-storage';

// Storage for the Supabase login session.
//
// On a phone the session lives in the system keystore (Android Keystore / iOS Keychain) instead of the
// plain AsyncStorage file, so it cannot be read from a rooted device or a device backup. It is also
// bound to this device only. On web there is no secure store, so AsyncStorage (browser storage) is used.
//
// A session can be larger than one secure-store value is meant to hold, so it is split into chunks.

const CHUNK_SIZE = 1500;
const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

const countKey = (key: string) => `${key}.n`;
const chunkKey = (key: string, i: number) => `${key}.${i}`;

async function readCount(key: string): Promise<number> {
  const raw = await SecureStore.getItemAsync(countKey(key), OPTIONS);
  const n = raw ? parseInt(raw, 10) : 0;
  return Number.isFinite(n) && n > 0 ? n : 0;
}

async function removeChunks(key: string): Promise<void> {
  const n = await readCount(key);
  for (let i = 0; i < n; i++) await SecureStore.deleteItemAsync(chunkKey(key, i), OPTIONS);
  await SecureStore.deleteItemAsync(countKey(key), OPTIONS);
}

const secureStorage = {
  async getItem(key: string): Promise<string | null> {
    const n = await readCount(key);
    if (n === 0) {
      // Signed in before this change: move the old plain-text session into the secure store once.
      const legacy = await AsyncStorage.getItem(key);
      if (legacy == null) return null;
      await secureStorage.setItem(key, legacy);
      await AsyncStorage.removeItem(key);
      return legacy;
    }
    let value = '';
    for (let i = 0; i < n; i++) {
      const part = await SecureStore.getItemAsync(chunkKey(key, i), OPTIONS);
      if (part == null) return null;   // incomplete write: treat as signed out rather than use a broken session
      value += part;
    }
    return value;
  },

  async setItem(key: string, value: string): Promise<void> {
    await removeChunks(key);
    const parts = value.match(new RegExp(`[\\s\\S]{1,${CHUNK_SIZE}}`, 'g')) ?? [];
    for (let i = 0; i < parts.length; i++) await SecureStore.setItemAsync(chunkKey(key, i), parts[i], OPTIONS);
    await SecureStore.setItemAsync(countKey(key), String(parts.length), OPTIONS);   // written last
  },

  async removeItem(key: string): Promise<void> {
    await removeChunks(key);
    await AsyncStorage.removeItem(key);
  },
};

export const sessionStorage = Platform.OS === 'web' ? AsyncStorage : secureStorage;
