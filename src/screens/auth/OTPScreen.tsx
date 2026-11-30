import React, { useState, useRef } from 'react';
import {
  View, Text, StyleSheet, TextInput, KeyboardAvoidingView,
  Platform, TouchableOpacity, ScrollView, ActivityIndicator,
} from 'react-native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RouteProp } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Session } from '@supabase/supabase-js';
import { AuthStackParamList } from '../../navigation/RootNavigator';
import { supabase } from '../../lib/supabase';
import { callAuthFunction } from '../../lib/authFunctions';
import { checkAdminSession } from '../../lib/adminSession';
import { useAuth } from '../../context/AuthContext';
import Button from '../../components/common/Button';
import { COLORS } from '../../constants';
import { showAlert } from '../../utils';
import { Ionicons } from '@expo/vector-icons';

// ─────────────────────────────────────────────────────────────────────────────
// OTP SCREEN — both codes are checked on the server, never in the app.
//
// Phone (route.params.phone):
//   verify-otp edge function checks the SMS code with MSG91, creates/finds the
//   account and the profile, and returns a session that we install here.
//
// Email (route.params.email):
//   supabase.auth.verifyOtp checks the code Supabase emailed. The profile row
//   is created here on first login (database triggers force role = 'client').
// ─────────────────────────────────────────────────────────────────────────────

const NEW_USER_VALID_DAYS = 30;

type Props = {
  navigation: NativeStackNavigationProp<AuthStackParamList, 'OTP'>;
  route:      RouteProp<AuthStackParamList, 'OTP'>;
};

export default function OTPScreen({ navigation, route }: Props) {
  const { phone, email } = route.params;
  const isPhoneFlow = !!phone;
  const insets = useSafeAreaInsets();
  const { refreshProfile } = useAuth();

  const target = isPhoneFlow
    ? `+91 ${phone!.slice(0, 5)} ${phone!.slice(5)}`
    : (email ?? '');

  const [otp,           setOtp]           = useState(['', '', '', '', '', '']);
  const [loading,       setLoading]       = useState(false);
  const [error,         setError]         = useState<string | null>(null);
  const [resendLoading, setResendLoading] = useState(false);
  const inputs = useRef<(TextInput | null)[]>([]);

  const handleChange = (text: string, index: number) => {
    setError(null);
    const next = [...otp];
    next[index] = text;
    setOtp(next);
    if (text && index < 5) inputs.current[index + 1]?.focus();
  };

  // Email flow: block deactivated / expired accounts, create the profile on first login.
  const finaliseEmailLogin = async (userId: string, userEmail: string): Promise<boolean> => {
    const { data: existing } = await supabase
      .from('profiles').select('id, is_active, valid_until').eq('id', userId).maybeSingle();

    if (existing?.is_active === false) {
      await supabase.auth.signOut();
      showAlert('Account Inactive', 'Your account has been deactivated. Contact the administrator.');
      return false;
    }
    if (existing?.valid_until && new Date(existing.valid_until) < new Date()) {
      await supabase.auth.signOut();
      showAlert('Subscription Expired', 'Your validity period has expired. Contact the administrator.');
      return false;
    }

    if (!existing) {
      const { error: insertErr } = await supabase.from('profiles').insert({
        id:          userId,
        email:       userEmail,
        role:        'client',
        is_active:   true,
        valid_until: new Date(Date.now() + NEW_USER_VALID_DAYS * 24 * 60 * 60 * 1000).toISOString(),
      });
      if (insertErr) {
        await supabase.auth.signOut();
        showAlert('Login failed', 'Could not set up your account. Please try again.');
        return false;
      }
    }
    await refreshProfile();
    return true;
  };

  const handleVerify = async () => {
    const token = otp.join('');
    if (token.length < 6) { setError('Please enter all 6 digits.'); return; }

    setLoading(true);
    setError(null);

    try {
      if (isPhoneFlow) {
        const { data, error: fnErr } = await callAuthFunction<{ session: Session }>(
          'verify-otp', { phone, otp: token },
        );
        if (fnErr || !data?.session) { setError(fnErr ?? 'Invalid OTP.'); return; }

        const { error: sessionErr } = await supabase.auth.setSession({
          access_token:  data.session.access_token,
          refresh_token: data.session.refresh_token,
        });
        if (sessionErr) { setError('Login failed. Please try again.'); return; }
        await refreshProfile();
        // RootNavigator detects the session and opens the app.
        return;
      }

      const { data, error: verifyErr } = await supabase.auth.verifyOtp({ email: email!, token, type: 'email' });
      if (verifyErr || !data?.user) { setError('Incorrect or expired code. Please try again.'); return; }
      // The admin email is recognised on the server: this session becomes the one admin session
      // and older ones are signed out. Everyone else passes through unchanged. Runs first so the
      // admin profile exists before finaliseEmailLogin would create an ordinary client one.
      const check = await checkAdminSession();
      if (!check.ok) {
        await supabase.auth.signOut();
        // This screen is already unmounted (the session just opened the app), so use an alert.
        showAlert('Login failed', check.error);
        return;
      }
      await finaliseEmailLogin(data.user.id, email!);
    } catch (e: any) {
      setError('Verification failed. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleResend = async () => {
    setResendLoading(true);
    setError(null);
    setOtp(['', '', '', '', '', '']);
    try {
      if (isPhoneFlow) {
        const { error: fnErr } = await callAuthFunction('send-otp', { phone });
        if (fnErr) setError(fnErr);
        else inputs.current[0]?.focus();
      } else {
        const { error: otpErr } = await supabase.auth.signInWithOtp({ email: email!, options: { shouldCreateUser: true } });
        if (otpErr) setError(otpErr.message);
        else inputs.current[0]?.focus();
      }
    } catch {
      setError('Failed to resend. Please try again.');
    }
    setResendLoading(false);
  };

  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[styles.banner, { paddingTop: insets.top + 16 }]}>
        <TouchableOpacity style={styles.backBtn} onPress={() => navigation.goBack()}>
          <Ionicons name="arrow-back" size={22} color="#fff" />
        </TouchableOpacity>
        <View style={{ flex: 1 }}>
          <Text style={styles.bannerTitle}>Enter OTP</Text>
          <Text style={styles.bannerSub} numberOfLines={1}>
            {isPhoneFlow ? '📱 Code for ' : '📧 Code for '}{target}
          </Text>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + 32 }]}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.hintBox}>
          <Ionicons
            name={isPhoneFlow ? 'chatbubble-outline' : 'mail-outline'}
            size={18} color={COLORS.primary}
          />
          <Text style={styles.hintText}>
            {isPhoneFlow
              ? <>Check your <Text style={styles.hintBold}>SMS messages</Text> for the 6-digit OTP.</>
              : <>Check your <Text style={styles.hintBold}>email</Text> for the 6-digit code.</>
            }
          </Text>
        </View>

        {error ? (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>⚠️ {error}</Text>
          </View>
        ) : null}

        <Text style={styles.label}>6-digit OTP</Text>
        <View style={styles.otpRow}>
          {otp.map((digit, i) => (
            <TextInput
              key={i}
              ref={(r) => { inputs.current[i] = r; }}
              style={styles.otpBox}
              maxLength={1}
              keyboardType="number-pad"
              value={digit}
              onChangeText={(t) => handleChange(t, i)}
              onKeyPress={({ nativeEvent }) => {
                if (nativeEvent.key === 'Backspace' && !digit && i > 0) {
                  inputs.current[i - 1]?.focus();
                }
              }}
            />
          ))}
        </View>

        <Button title="Verify & Continue" onPress={handleVerify} loading={loading} style={{ marginTop: 28 }} />

        <TouchableOpacity style={styles.resendBtn} onPress={handleResend} disabled={resendLoading}>
          {resendLoading
            ? <ActivityIndicator size="small" color={COLORS.primary} />
            : <Text style={styles.resendText}>🔄 Resend OTP</Text>
          }
        </TouchableOpacity>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex:      { flex: 1, backgroundColor: COLORS.white },
  banner:    { backgroundColor: COLORS.primaryDark, paddingHorizontal: 16, paddingBottom: 20, flexDirection: 'row', alignItems: 'center', gap: 12 },
  backBtn:   { width: 36, height: 36, borderRadius: 10, backgroundColor: 'rgba(255,255,255,0.18)', alignItems: 'center', justifyContent: 'center' },
  bannerTitle: { fontSize: 22, fontWeight: '800', color: '#fff' },
  bannerSub:   { fontSize: 13, color: 'rgba(255,255,255,0.78)', marginTop: 2 },
  body:      { paddingHorizontal: 24, paddingTop: 32 },
  hintBox:   { flexDirection: 'row', alignItems: 'flex-start', gap: 10, backgroundColor: COLORS.primaryLight, borderRadius: 10, padding: 14, marginBottom: 20 },
  hintText:  { flex: 1, fontSize: 14, color: COLORS.primary, lineHeight: 20 },
  hintBold:  { fontWeight: '800' },
  errorBox:  { backgroundColor: COLORS.dangerLight, padding: 12, borderRadius: 8, marginBottom: 16, borderWidth: 1, borderColor: '#FCA5A5' },
  errorText: { color: COLORS.danger, fontSize: 13, fontWeight: '500' },
  label:     { fontSize: 14, fontWeight: '600', color: COLORS.text, marginBottom: 12 },
  otpRow:    { flexDirection: 'row', gap: 8 },
  otpBox:    { flex: 1, height: 58, borderWidth: 1.5, borderColor: COLORS.border, borderRadius: 10, textAlign: 'center', fontSize: 24, fontWeight: '700', color: COLORS.text, backgroundColor: COLORS.surface },
  resendBtn: { alignItems: 'center', marginTop: 20, paddingVertical: 8 },
  resendText:{ color: COLORS.primary, fontSize: 14, fontWeight: '600' },
});
