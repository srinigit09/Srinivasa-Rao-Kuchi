import React, { createContext, useContext, useEffect, useState } from 'react';
import { clearScreenCache } from '../lib/screenCache';
import { clearHomeCache } from '../lib/dashboardCache';
import { Session, User } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';
import { Profile } from '../types';
import { isBiometricEnabled, readLocked, writeLocked } from '../lib/appLock';

// Global switches the admin controls (app_settings). Read after login and on every refreshProfile().
interface AppSettings {
  subscriptionModel: 'free' | 'paid';   // 'free' = nothing is ever restricted
  requirePhone: boolean;                // ask users to verify a mobile number
}

const DEFAULT_SETTINGS: AppSettings = { subscriptionModel: 'free', requirePhone: false };

// A team the signed-in user was invited to (from the my_team_context() database function).
interface TeamMembership {
  owner_id: string;
  owner_name: string | null;
  owner_upi: string | null;
  owner_upi_phone?: string | null;
  role_name: string;
  all_properties: boolean;
  building_ids: string[];
  can_add_residents: boolean;
  can_record_payments: boolean;
  can_manage_residents: boolean;
  can_manage_property?: boolean;   // Co-owner level
  can_view_revenue?: boolean;
}

interface AuthContextType {
  session: Session | null;
  user: User | null;
  profile: Profile | null;
  team: TeamMembership | null;   // set when this user is a team member; null for owners
  ownerId: string;               // whose data the screens read / write: the owner's id (own id for owners)
  isMember: boolean;             // true = invited team member (no property / unit changes, no reports)
  settings: AppSettings;
  loading: boolean;        // true while session + profile are being loaded
  locked: boolean;         // logged out with fingerprint login on: session kept, login screen shown
  signOut: () => Promise<void>;       // locks when fingerprint login is on, otherwise signs out
  fullSignOut: () => Promise<void>;   // always ends the session
  unlock: () => void;                 // after a fingerprint or OTP login succeeded
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType>({
  session: null, user: null, profile: null, team: null, ownerId: '', isMember: false,
  settings: DEFAULT_SETTINGS, loading: true, locked: false,
  signOut: async () => {}, fullSignOut: async () => {}, unlock: () => {}, refreshProfile: async () => {},
});

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [session,  setSession]  = useState<Session | null>(null);
  const [profile,  setProfile]  = useState<Profile | null>(null);
  const [team,     setTeam]     = useState<TeamMembership | null>(null);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  // loading stays true until BOTH session check AND profile fetch are done
  const [loading,  setLoading]  = useState(true);
  const [locked,   setLocked]   = useState(false);

  const fetchProfile = async (userId: string) => {
    const [profileRes, settingsRes, teamRes] = await Promise.all([
      supabase.from('profiles').select('*').eq('id', userId).single(),
      supabase.from('app_settings').select('key, value')
        .in('key', ['subscription_model', 'require_phone_verification']),
      supabase.rpc('my_team_context'),   // also links an invite sent to this user's verified number
    ]);
    setProfile(profileRes.data ? (profileRes.data as Profile) : null);
    // No team data (or the function is not installed yet) = an ordinary owner account.
    const teams = Array.isArray(teamRes.data) ? (teamRes.data as TeamMembership[]) : [];
    setTeam(teams[0] ?? null);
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
      else { setProfile(null); setTeam(null); }
      setLoading(false);
    });

    return () => listener.subscription.unsubscribe();
  }, []);

  const fullSignOut = async () => {
    clearScreenCache();
    clearHomeCache();
    await writeLocked(false);
    setLocked(false);
    await supabase.auth.signOut();
    setProfile(null);
    setTeam(null);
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
    <AuthContext.Provider value={{
      session, user: session?.user ?? null, profile, team,
      ownerId: team?.owner_id ?? session?.user?.id ?? '', isMember: !!team,
      settings, loading, locked, signOut, fullSignOut, unlock, refreshProfile,
    }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
