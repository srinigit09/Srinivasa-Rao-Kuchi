import React, { createContext, useContext, useEffect, useState } from 'react';
import { Session, User } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';
import { Profile } from '../types';
import { isBiometricEnabled, readLocked, writeLocked } from '../lib/appLock';

// Global switches the admin controls (app_settings). Read after login and on every refreshProfile().
export interface AppSettings {
  subscriptionModel: 'free' | 'paid';   // 'free' = nothing is ever restricted
  requirePhone: boolean;                // ask users to verify a mobile number
}

const DEFAULT_SETTINGS: AppSettings = { subscriptionModel: 'free', requirePhone: false };

interface AuthContextType {
  session: Session | null;
  user: User | null;
  profile: Profile | null;
  settings: AppSettings;
  loading: boolean;        // true while session + profile are being loaded
  locked: boolean;         // logged out with fingerprint login on: session kept, login screen shown
  signOut: () => Promise<void>;       // locks when fingerprint login is on, otherwise signs out
  fullSignOut: () => Promise<void>;   // always ends the session
  unlock: () => void;                 // after a fingerprint or OTP login succeeded
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType>({
  session: null, user: null, profile: null, settings: DEFAULT_SETTINGS, loading: true, locked: false,
  signOut: async () => {}, fullSignOut: async () => {}, unlock: () => {}, refreshProfile: async () => {},
});

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [session,  setSession]  = useState<Session | null>(null);
  const [profile,  setProfile]  = useState<Profile | null>(null);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  // loading stays true until BOTH session check AND profile fetch are done
  const [loading,  setLoading]  = useState(true);
  const [locked,   setLocked]   = useState(false);

  const fetchProfile = async (userId: string) => {
    const [profileRes, settingsRes] = await Promise.all([
      supabase.from('profiles').select('*').eq('id', userId).single(),
      supabase.from('app_settings').select('key, value')
        .in('key', ['subscription_model', 'require_phone_verification']),
    ]);
    setProfile(profileRes.data ? (profileRes.data as Profile) : null);
    // If the settings can't be read, keep the previous values (default: free, no prompts).
    if (settingsRes.data) {
      const map: Record<string, string> = {};
      settingsRes.data.forEach((r: { key: string; value: string }) => { map[r.key] = r.value; });
      setSettings({
        subscriptionModel: map['subscription_model'] === 'paid' ? 'paid' : 'free',
        requirePhone: map['require_phone_verification'] === 'true',
      });
    }
  };

  useEffect(() => {
    // On mount: restore persisted session, then fetch profile, then stop loading
    supabase.auth.getSession().then(async ({ data: { session } }) => {
      setLocked(session ? await readLocked() : false);
      setSession(session);
      if (session?.user) await fetchProfile(session.user.id);
      setLoading(false);
    });

    // React to auth state changes (sign-in / sign-out / token refresh)
    const { data: listener } = supabase.auth.onAuthStateChange(async (_event, session) => {
      setSession(session);
      if (session?.user) await fetchProfile(session.user.id);
      else setProfile(null);
      setLoading(false);
    });

    return () => listener.subscription.unsubscribe();
  }, []);

  const fullSignOut = async () => {
    await writeLocked(false);
    setLocked(false);
    await supabase.auth.signOut();
    setProfile(null);
  };

  // With fingerprint login on, a real sign-out would revoke the session and leave nothing for the
  // fingerprint to unlock - so logging out only locks the app.
  const signOut = async () => {
    if (await isBiometricEnabled()) {
      await writeLocked(true);
      setLocked(true);
      return;
    }
    await fullSignOut();
  };

  const unlock = () => {
    writeLocked(false);
    setLocked(false);
  };

  const refreshProfile = async () => {
    // Re-read the session from Supabase directly to avoid stale closure state.
    // This matters when onAuthStateChange hasn't fired yet (e.g. test bypass).
    const { data: { session: currentSession } } = await supabase.auth.getSession();
    // Sync session state in case onAuthStateChange hasn't fired yet
    if (currentSession && !session) setSession(currentSession);
    const userId = currentSession?.user?.id ?? session?.user?.id;
    if (userId) await fetchProfile(userId);
  };

  return (
    <AuthContext.Provider value={{ session, user: session?.user ?? null, profile, settings, loading, locked, signOut, fullSignOut, unlock, refreshProfile }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
