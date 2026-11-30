import React, { useState, useRef } from 'react';
import {
  View, Text, StyleSheet, TextInput, KeyboardAvoidingView,
  Platform, TouchableOpacity, ScrollView, ActivityIndicator,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { callAuthFunction } from '../../lib/authFunctions';
import { useAuth } from '../../context/AuthContext';
import Button from '../../components/common/Button';
import { COLORS } from '../../constants';

// ─────────────────────────────────────────────────────────────────────────────
// VERIFY MOBILE NUMBER — for a signed-in user who has no verified number yet, when the admin has
// turned on app_settings.require_phone_verification.
//
// Used three ways:
//   - daily prompt (onSkip given): the user may skip it; RootNavigator counts the skips (max 8)
//   - after 8 skips (no onSkip, signOutLink): no way past it except verifying or signing out
//   - from the dashboard link (onSkip = go back): opened on demand
//
// The verify-phone edge function sends an SMS, checks the code with MSG91 and saves the
// number on THIS user's profile (profiles.phone_number). Because the user is already
// signed in, the number is tied to the right account, so SMS login later opens the
// same account and data.
// ─────────────────────────────────────────────────────────────────────────────

const PHONE_RE = /^[6-9]\d{9}$/;

type Props = {
  onSkip?: () => void;          // shows the skip button
  skipLabel?: string;
  skipsLeft?: number;           // shown next to the skip button
  signOutLink?: boolean;        // shows "Sign out" (only on the full-screen prompt)
  onVerified?: () => void;
};

export default function VerifyPhoneScreen({ onSkip, skipLabel = 'Skip for now', skipsLeft, signOutLink = true, onVerified }: Props) {
  const insets = useSafeAreaInsets();
  const { refreshProfile, signOut } = useAuth();

  const [step,    setStep]    = useState<'phone' | 'code'>('phone');
  const [phone,   setPhone]   = useState('');
  const [otp,     setOtp]     = useState(['', '', '', '', '', '']);
  const [loading, setLoading] = useState(false);
  const [error,   setError]   = useState<string | null>(null);
  const inputs = useRef<(TextInput | null)[]>([]);

  const sendCode = async () => {
    setError(null);
    if (!PHONE_RE.test(phone)) { setError('Please enter a valid 10-digit mobile number.'); return; }
    setLoading(true);
    const { error: fnErr } = await callAuthFunction('verify-phone', { action: 'send', phone });
    setLoading(false);
    if (fnErr) { setError(fnErr); return; }
    setOtp(['', '', '', '', '', '']);
    setStep('code');
  };

  const verifyCode = async () => {
    const code = otp.join('');
    if (code.length < 6) { setError('Please enter all 6 digits.'); return; }
    setError(null);
    setLoading(true);
    const { error: fnErr } = await callAuthFunction('verify-phone', { action: 'verify', phone, otp: code });
    if (fnErr) { setLoading(false); setError(fnErr); return; }
    // Profile now has phone_number, so the prompt and the dashboard link both go away.
    await refreshProfile();
    setLoading(false);
    onVerified?.();
  };

  const handleChange = (text: string, index: number) => {
    setError(null);
    const next = [...otp];
    next[index] = text;
    setOtp(next);
    if (text && index < 5) inputs.current[index + 1]?.focus();
  };

  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[styles.banner, { paddingTop: insets.top + 20 }]}>
        <Text style={styles.bannerTitle}>Verify your mobile number</Text>
        <Text style={styles.bannerSub}>It lets you sign in with your mobile number and keeps all your data.</Text>
      </View>

      <ScrollView contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + 32 }]} keyboardShouldPersistTaps="handled">
        {error ? <View style={styles.errorBox}><Text style={styles.errorText}>⚠️ {error}</Text></View> : null}

        {step === 'phone' ? (
          <View>
            <Text style={styles.label}>Mobile number</Text>
            <View style={styles.phoneRow}>
              <View style={styles.countryCode}><Text style={styles.countryCodeText}>🇮🇳 +91</Text></View>
              <TextInput
                style={styles.phoneInput}
                placeholder="10-digit mobile number"
                placeholderTextColor={COLORS.muted}
                keyboardType="phone-pad" maxLength={10}
                returnKeyType="done" onSubmitEditing={sendCode}
                value={phone}
                onChangeText={(t) => { setPhone(t.replace(/\D/g, '')); setError(null); }}
              />
            </View>
            <Button title="Send OTP →" onPress={sendCode} loading={loading} style={{ marginTop: 20 }} />
          </View>
        ) : (
          <View>
            <Text style={styles.label}>Enter the 6-digit code sent to +91 {phone}</Text>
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
                    if (nativeEvent.key === 'Backspace' && !digit && i > 0) inputs.current[i - 1]?.focus();
                  }}
                />
              ))}
            </View>
            <Button title="Verify" onPress={verifyCode} loading={loading} style={{ marginTop: 24 }} />
            <TouchableOpacity style={styles.linkBtn} onPress={() => { setStep('phone'); setError(null); }} disabled={loading}>
              <Text style={styles.linkText}>Change number / resend</Text>
            </TouchableOpacity>
          </View>
        )}

        {onSkip ? (
          <TouchableOpacity style={styles.linkBtn} onPress={onSkip} disabled={loading}>
            <Text style={styles.signOutText}>
              {skipLabel}{skipsLeft !== undefined ? ` (${skipsLeft} skip${skipsLeft === 1 ? '' : 's'} left)` : ''}
            </Text>
          </TouchableOpacity>
        ) : null}

        {signOutLink ? (
          <TouchableOpacity style={styles.linkBtn} onPress={signOut} disabled={loading}>
            {loading ? <ActivityIndicator size="small" color={COLORS.muted} /> : <Text style={styles.signOutText}>Sign out</Text>}
          </TouchableOpacity>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex:            { flex: 1, backgroundColor: COLORS.white },
  banner:          { backgroundColor: COLORS.primaryDark, paddingHorizontal: 24, paddingBottom: 24 },
  bannerTitle:     { fontSize: 22, fontWeight: '800', color: '#FFFFFF' },
  bannerSub:       { fontSize: 13, color: 'rgba(255,255,255,0.78)', marginTop: 6, lineHeight: 18 },
  body:            { paddingHorizontal: 24, paddingTop: 28 },
  label:           { fontSize: 14, fontWeight: '600', color: COLORS.text, marginBottom: 12 },
  errorBox:        { backgroundColor: COLORS.dangerLight, padding: 12, borderRadius: 8, marginBottom: 16, borderWidth: 1, borderColor: '#FCA5A5' },
  errorText:       { color: COLORS.danger, fontSize: 13, fontWeight: '500', lineHeight: 18 },
  phoneRow:        { flexDirection: 'row', alignItems: 'center', borderWidth: 1.5, borderColor: COLORS.border, borderRadius: 10, backgroundColor: COLORS.white, overflow: 'hidden' },
  countryCode:     { paddingHorizontal: 12, paddingVertical: 14, backgroundColor: COLORS.surface, borderRightWidth: 1, borderRightColor: COLORS.border },
  countryCodeText: { fontSize: 15, fontWeight: '600', color: COLORS.text },
  phoneInput:      { flex: 1, padding: 14, fontSize: 18, fontWeight: '600', color: COLORS.text, letterSpacing: 2 },
  otpRow:          { flexDirection: 'row', gap: 8 },
  otpBox:          { flex: 1, height: 58, borderWidth: 1.5, borderColor: COLORS.border, borderRadius: 10, textAlign: 'center', fontSize: 24, fontWeight: '700', color: COLORS.text, backgroundColor: COLORS.surface },
  linkBtn:         { alignItems: 'center', marginTop: 20, paddingVertical: 8 },
  linkText:        { color: COLORS.primary, fontSize: 14, fontWeight: '600' },
  signOutText:     { color: COLORS.muted, fontSize: 14, fontWeight: '600' },
});
