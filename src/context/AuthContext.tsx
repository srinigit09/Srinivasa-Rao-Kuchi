import React, { createContext, useContext, useEffect, useState } from 'react';
import { Session, User } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';
import { Profile } from '../types';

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
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType>({
  session: null, user: null, profile: null, settings: DEFAULT_SETTINGS, loading: true,
  signOut: async () => {}, refreshProfile: async () => {},
});

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [session,  setSession]  = useState<Session | null>(null);
  const [profile,  setProfile]  = useState<Profile | null>(null);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  // loading stays true until BOTH session check AND profile fetch are done
  const [loading,  setLoading]  = useState(true);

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

  const signOut = async () => {
    await supabase.auth.signOut();
    setProfile(null);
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
    <AuthContext.Provider value={{ session, user: session?.user ?? null, profile, settings, loading, signOut, refreshProfile }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
