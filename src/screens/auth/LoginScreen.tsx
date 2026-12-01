import React, { useState, useEffect } from 'react';
import {
  View, Text, StyleSheet, KeyboardAvoidingView, Platform,
  ScrollView, TouchableOpacity, TextInput, StatusBar, ActivityIndicator,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import * as LocalAuthentication from 'expo-local-authentication';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Ionicons } from '@expo/vector-icons';
import { AuthStackParamList } from '../../navigation/RootNavigator';
import { supabase } from '../../lib/supabase';
import { callAuthFunction } from '../../lib/authFunctions';
import { useAuth } from '../../context/AuthContext';
import { BIOMETRIC_KEY } from '../../lib/appLock';
import Button from '../../components/common/Button';
import FormField from '../../components/common/FormField';
import { COLORS } from '../../constants';
import { showAlert } from '../../utils';

// ─────────────────────────────────────────────────────────────────────────────
// LOGIN — OTP only, verified on the server.
//
//   phone — send-otp edge function sends an SMS (MSG91); OTPScreen calls
//           verify-otp, which checks the code and returns a session.
//   email — Supabase sends a one-time code to the address; OTPScreen verifies it
//           with supabase.auth.verifyOtp.
//
// app_settings.login_mode ('phone' | 'email') is set by the admin and decides the one
// method every user sees. Users cannot switch. The admin signs in by email, so when the
// mode is 'phone' a long-press on the logo opens the email form for the admin.
// There is no password and no default OTP anywhere in the app.
// ─────────────────────────────────────────────────────────────────────────────

const PHONE_RE      = /^[6-9]\d{9}$/;
const EMAIL_RE      = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type LoginMethod = 'phone' | 'email';

const friendlyError = (msg: string): string => {
  const m = msg.toLowerCase();
  if (m.includes('fetch') || m.includes('network') || m.includes('networkerror') || m.includes('timeout') || m.includes('abort'))
    return 'Could not reach the server. Please check your connection and try again.';
  if (m.includes('too many requests') || m.includes('rate limit'))
    return 'Too many attempts. Please wait a moment and try again.';
  return msg;
};

type Props = { navigation: NativeStackNavigationProp<AuthStackParamList, 'Login'> };

export default function LoginScreen({ navigation }: Props) {
  const insets = useSafeAreaInsets();
  const { session, unlock, fullSignOut } = useAuth();


  const [mode,         setMode]         = useState<LoginMethod>('email');   // set by the admin
  const [adminEntry,   setAdminEntry]   = useState(false);                  // long-press on the logo
  const method: LoginMethod = adminEntry ? 'email' : mode;
  const [modeLoaded,   setModeLoaded]   = useState(false);

  // Email OTP fields
  const [email,        setEmail]        = useState('');
  const [emailLoading, setEmailLoading] = useState(false);
  const [emailError,   setEmailError]   = useState<string | null>(null);

  // Phone OTP fields
  const [phone,        setPhone]        = useState('');
  const [phoneLoading, setPhoneLoading] = useState(false);
  const [phoneError,   setPhoneError]   = useState<string | null>(null);

  const [hasBiometrics, setHasBiometrics] = useState(false);

  useEffect(() => {
    checkBiometrics();
    loadLoginMode();
  }, []);

  const loadLoginMode = async () => {
    const { data } = await supabase
      .from('app_settings').select('value').eq('key', 'login_mode').maybeSingle();
    if ((data as any)?.value === 'phone') setMode('phone');
    setModeLoaded(true);
  };

  const checkBiometrics = async () => {
    try {
      const compatible = await LocalAuthentication.hasHardwareAsync();
      const enrolled   = await LocalAuthentication.isEnrolledAsync();
      const enabled    = await AsyncStorage.getItem(BIOMETRIC_KEY);
      if (compatible && enrolled && enabled === 'true') setHasBiometrics(true);
    } catch { /* ignore */ }
  };

  // Logging out with fingerprint login on only locks the app (the session is kept), so a
  // successful fingerprint just unlocks it. If the saved session is no longer valid (e.g. the
  // admin signed in somewhere else) getSession() can't refresh it and the user logs in with OTP.
  const handleBiometricAuth = async () => {
    try {
      const res = await LocalAuthentication.authenticateAsync({
        promptMessage: 'Unlock RentEase with Biometrics',
        fallbackLabel: 'Use Email / Phone',
      });
      if (!res.success) return;
      const { data: { session: saved } } = await supabase.auth.getSession();
      if (saved?.user) unlock();
      else showAlert('Session Expired', 'Please log in with an OTP once. Fingerprint login works again after that.');
    } catch (e: any) { showAlert('Biometric Error', e.message); }
  };

  // ── PHONE OTP ────────────────────────────────────────────────────────────────
  const handlePhoneOtp = async () => {
    setPhoneError(null);
    const clean = phone.replace(/\D/g, '');
    if (!PHONE_RE.test(clean)) { setPhoneError('Please enter a valid 10-digit mobile number.'); return; }

    setPhoneLoading(true);
    const { error } = await callAuthFunction('send-otp', { phone: clean });
    setPhoneLoading(false);
    if (error) { setPhoneError(friendlyError(error)); return; }
    navigation.navigate('OTP', { phone: clean });
  };

  // ── EMAIL OTP ────────────────────────────────────────────────────────────────
  const handleEmailOtp = async () => {
    setEmailError(null);
    const clean = email.trim().toLowerCase();
    if (!EMAIL_RE.test(clean)) { setEmailError('Please enter a valid email address.'); return; }

    setEmailLoading(true);
    try {
      const { error } = await supabase.auth.signInWithOtp({ email: clean, options: { shouldCreateUser: true } });
      setEmailLoading(false);
      if (error) { setEmailError(friendlyError(error.message)); return; }
      navigation.navigate('OTP', { email: clean });
    } catch (e: any) {
      setEmailLoading(false);
      setEmailError(friendlyError(e.message ?? 'Failed to send the code.'));
    }
  };

  if (!modeLoaded) {
    return (
      <View style={[styles.flex, { justifyContent: 'center', alignItems: 'center', backgroundColor: COLORS.primaryDark }]}>
        <ActivityIndicator color="#fff" size="large" />
      </View>
    );
  }

  // Only offered while a saved session exists to unlock.
  const biometricButton = hasBiometrics && session ? (
    <View>
      <TouchableOpacity style={styles.biometricBtn} onPress={handleBiometricAuth}>
        <Ionicons name="finger-print" size={24} color={COLORS.primary} />
        <Text style={styles.biometricText}>Login with Fingerprint / FaceID</Text>
      </TouchableOpacity>
      <TouchableOpacity style={styles.switchBtn} onPress={fullSignOut}>
        <Text style={styles.switchText}>Sign out completely</Text>
      </TouchableOpacity>
    </View>
  ) : null;

  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <StatusBar barStyle="light-content" backgroundColor={COLORS.primaryDark} />
      <View style={[styles.banner, { paddingTop: insets.top + 20 }]}>
        <Text
          style={styles.bannerLogo}
          onLongPress={() => { if (mode === 'phone') setAdminEntry(true); }}
          suppressHighlighting
        >🏠</Text>
        <Text style={styles.bannerAppName}>RentEase</Text>
        <Text style={styles.bannerTagline}>Property & Tenant Management</Text>
      </View>

      <ScrollView contentContainerStyle={[styles.container, { paddingBottom: insets.bottom + 32 }]} keyboardShouldPersistTaps="handled">

        {/* ── EMAIL OTP ── */}
        {method === 'email' && (
          <View>
            <Text style={styles.sectionTitle}>Login with Email OTP</Text>
            <Text style={styles.sectionSub}>Enter your email address to receive an OTP.</Text>
            {emailError ? <View style={styles.errorBox}><Text style={styles.errorText}>⚠️ {emailError}</Text></View> : null}
            <FormField
              label="Email Address" required placeholder="your@email.com"
              keyboardType="email-address" autoCapitalize="none"
              value={email} onChangeText={(t) => { setEmail(t); setEmailError(null); }}
            />
            <Button title="Get OTP →" onPress={handleEmailOtp} loading={emailLoading} style={{ marginTop: 4 }} />
            {biometricButton}
            {adminEntry && (
              <TouchableOpacity style={styles.switchBtn} onPress={() => setAdminEntry(false)}>
                <Text style={styles.switchText}>Back to mobile login</Text>
              </TouchableOpacity>
            )}
          </View>
        )}

        {/* ── PHONE OTP ── */}
        {method === 'phone' && (
          <View>
            <Text style={styles.sectionTitle}>Login with Mobile OTP</Text>
            <Text style={styles.sectionSub}>Enter your mobile number to receive an OTP.</Text>
            {phoneError ? <View style={styles.errorBox}><Text style={styles.errorText}>⚠️ {phoneError}</Text></View> : null}
            <View style={styles.phoneRow}>
              <View style={styles.countryCode}><Text style={styles.countryCodeText}>🇮🇳 +91</Text></View>
              <TextInput
                style={styles.phoneInput}
                placeholder="10-digit mobile number"
                placeholderTextColor={COLORS.muted}
                keyboardType="phone-pad" maxLength={10}
                returnKeyType="done" onSubmitEditing={handlePhoneOtp}
                value={phone}
                onChangeText={(t) => { setPhone(t.replace(/\D/g, '')); setPhoneError(null); }}
              />
            </View>
            <Button title="Send OTP →" onPress={handlePhoneOtp} loading={phoneLoading} style={{ marginTop: 12 }} />
            {biometricButton}
          </View>
        )}

      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex:            { flex: 1, backgroundColor: COLORS.white },
  banner:          { backgroundColor: COLORS.primaryDark, alignItems: 'center', paddingBottom: 28, paddingHorizontal: 24 },
  bannerLogo:      { fontSize: 48, marginBottom: 8 },
  bannerAppName:   { fontSize: 32, fontWeight: '800', color: '#FFFFFF', letterSpacing: 0.5 },
  bannerTagline:   { fontSize: 14, color: 'rgba(255,255,255,0.78)', marginTop: 4 },
  container:       { paddingHorizontal: 24, paddingTop: 12 },
  sectionTitle:    { fontSize: 20, fontWeight: '700', color: COLORS.text, marginBottom: 6 },
  sectionSub:      { fontSize: 13, color: COLORS.muted, marginBottom: 20, lineHeight: 18 },
  errorBox:        { backgroundColor: COLORS.dangerLight, padding: 12, borderRadius: 8, marginBottom: 16, borderWidth: 1, borderColor: '#FCA5A5' },
  errorText:       { color: COLORS.danger, fontSize: 13, fontWeight: '500', lineHeight: 18 },
  phoneRow:        { flexDirection: 'row', alignItems: 'center', borderWidth: 1.5, borderColor: COLORS.border, borderRadius: 10, backgroundColor: COLORS.white, overflow: 'hidden' },
  countryCode:     { paddingHorizontal: 12, paddingVertical: 14, backgroundColor: COLORS.surface, borderRightWidth: 1, borderRightColor: COLORS.border },
  countryCodeText: { fontSize: 15, fontWeight: '600', color: COLORS.text },
  phoneInput:      { flex: 1, padding: 14, fontSize: 18, fontWeight: '600', color: COLORS.text, letterSpacing: 2 },
  biometricBtn:    { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 16, paddingVertical: 12, borderWidth: 1, borderColor: COLORS.primaryLight, borderRadius: 10, backgroundColor: COLORS.surface },
  biometricText:   { color: COLORS.primary, fontSize: 14, fontWeight: '600' },
  switchBtn:       { alignItems: 'center', marginTop: 20, paddingVertical: 8 },
  switchText:      { color: COLORS.primary, fontSize: 14, fontWeight: '600' },
});
