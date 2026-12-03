import React, { useState, useEffect, useCallback } from 'react';
import TeamSection from './TeamSection';
import {
  View, Text, StyleSheet, ScrollView, Switch,
} from 'react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useNavigation } from '@react-navigation/native';
import { usePermissions } from '../../hooks/usePermissions';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import Button from '../../components/common/Button';
import FormField from '../../components/common/FormField';
import { COLORS } from '../../constants';
import Card from '../../components/common/Card';
import { showAlert, isValidUpiId, normalizeUpiPhone } from '../../utils';
import BlueBannerHeader from '../../components/common/BlueBannerHeader';
import { BIOMETRIC_KEY } from '../../lib/appLock';
import { useCloseOnBlur } from '../../hooks/useCloseOnBlur';

export default function SettingsScreen() {
  const navigation = useNavigation();
  const { profile, refreshProfile, team } = useAuth();
  const { canManageTeam } = usePermissions();
  const isAdmin = profile?.role === 'admin';
  const [upiId, setUpiId] = useState('');
  const [upiPhone, setUpiPhone] = useState('');
  const [loading, setLoading] = useState(false);

  // Biometric state
  const [biometricAvailable, setBiometricAvailable] = useState(false);
  const [biometricEnabled, setBiometricEnabled] = useState(false);

  // Put the saved profile values back into the fields (also used to drop unsaved edits).
  const resetFields = useCallback(() => {
    setUpiId(profile?.upi_id ?? '');
    setUpiPhone(profile?.upi_phone ?? '');
  }, [profile]);

  useEffect(() => {
    resetFields();
    checkBiometricSupport();
  }, [resetFields]);

  // Leaving the tab without saving discards what was typed.
  useCloseOnBlur(resetFields);

  const checkBiometricSupport = async () => {
    try {
      const compatible = await LocalAuthentication.hasHardwareAsync();
      const enrolled = await LocalAuthentication.isEnrolledAsync();
      setBiometricAvailable(compatible && enrolled);

      const saved = await AsyncStorage.getItem(BIOMETRIC_KEY);
      setBiometricEnabled(saved === 'true');
    } catch {
      // ignore
    }
  };

  const toggleBiometrics = async (val: boolean) => {
    if (val) {
      const auth = await LocalAuthentication.authenticateAsync({
        promptMessage: 'Enable Biometric Login',
      });
      if (auth.success) {
        await AsyncStorage.setItem(BIOMETRIC_KEY, 'true');
        setBiometricEnabled(true);
        showAlert('Success', 'Biometric login enabled.');
      }
    } else {
      await AsyncStorage.setItem(BIOMETRIC_KEY, 'false');
      setBiometricEnabled(false);
    }
  };

  const save = async () => {
    const upiIdClean = upiId.trim();
    if (upiIdClean && !isValidUpiId(upiIdClean)) {
      showAlert('Check UPI ID', 'A UPI ID looks like name@bank, for example 9876543210@ybl.');
      return;
    }
    const upiPhoneClean = upiPhone.trim() ? normalizeUpiPhone(upiPhone) : '';
    if (upiPhone.trim() && !upiPhoneClean) {
      showAlert('Check UPI number', 'Enter the 10-digit mobile number linked to your UPI.');
      return;
    }
    setLoading(true);
    try {
      const { error } = await supabase
        .from('profiles')
        .update({ upi_id: upiIdClean || null, upi_phone: upiPhoneClean || null })
        .eq('id', profile!.id);

      setLoading(false);
      if (error) {
        showAlert('Error', error.message);
        return;
      }
      await refreshProfile();
      showAlert('✅ Saved', 'Settings updated successfully.');
    } catch (e: any) {
      setLoading(false);
      showAlert('Error', e.message || 'Failed to save settings');
    }
  };

  // Signed in by email: a number verified here is what links an invite from an owner (see my_team_context).
  const needsPhone = !isAdmin && !profile?.phone_number;

  return (
    <View style={{ flex: 1, backgroundColor: COLORS.bg }}>
    <BlueBannerHeader
      title="Settings"
      subtitle="Profile & preferences"
      onBack={navigation.canGoBack() ? () => navigation.goBack() : undefined}
    />
    <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
      {needsPhone && (
        <Card title="Mobile number">
          <Text style={styles.switchSub}>
            Invited to a team? Verify the mobile number the owner sent the invite to. Your team's properties then appear here.
          </Text>
          <View style={{ marginTop: 10 }}>
            <Button title="Verify your mobile number" onPress={() => (navigation as any).navigate('VerifyPhone')} variant="ghost" />
          </View>
        </Card>
      )}

      {!team && (
        <Card title="UPI Payment Details">
          <Text style={styles.switchSub}>
            Sent with every rent reminder on WhatsApp, along with a pay link that opens the resident's UPI app with the amount filled in.
          </Text>
          <FormField
            label="UPI ID"
            value={upiId}
            onChangeText={setUpiId}
            placeholder="name@bank"
            autoCapitalize="none"
            autoCorrect={false}
          />
          <FormField
            label="UPI Phone Number"
            value={upiPhone}
            onChangeText={setUpiPhone}
            placeholder="10-digit mobile linked to UPI"
            keyboardType="phone-pad"
          />
          <Button title="💾 Save Changes" onPress={save} loading={loading} />
        </Card>
      )}

      {team && (
        <Card title="Team access">
          <Text style={styles.switchSub}>
            You are working on {team.owner_name || 'the owner'}'s properties as {team.role_name}.
          </Text>
        </Card>
      )}

      {canManageTeam && <TeamSection />}

      {biometricAvailable && (
        <Card title="Security & Biometrics">
          <View style={styles.switchRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.switchTitle}>Enable Fingerprint / FaceID</Text>
              <Text style={styles.switchSub}>Quickly unlock your app without entering credentials</Text>
            </View>
            <Switch
              value={biometricEnabled}
              onValueChange={toggleBiometrics}
              trackColor={{ false: COLORS.border, true: COLORS.primaryLight }}
              thumbColor={biometricEnabled ? COLORS.primary : '#f4f3f4'}
            />
          </View>
        </Card>
      )}

      <Text style={styles.version}>RentEase v1.0.0 · All rights reserved</Text>
    </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { backgroundColor: COLORS.bg, paddingBottom: 4, flexGrow: 1 },
  badgeRow: { marginTop: 4, marginBottom: 8 },
  adminRoleText: {
    color: '#D97706',
    fontWeight: '700',
    fontSize: 12,
    backgroundColor: '#FEF3C7',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    alignSelf: 'flex-start',
  },
  validityText: {
    fontSize: 12,
    color: COLORS.muted,
    marginTop: 4,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 6,
  },
  switchTitle: { fontSize: 14, fontWeight: '600', color: COLORS.text },
  switchSub: { fontSize: 12, color: COLORS.muted, marginTop: 2, paddingRight: 8 },
  version: { textAlign: 'center', fontSize: 12, color: COLORS.muted, marginTop: 0, marginBottom: 4 },
  loginModeDesc: { fontSize: 13, color: COLORS.muted, marginBottom: 12, lineHeight: 18 },
  modeOption: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.border,
    marginBottom: 8,
    backgroundColor: COLORS.bg,
  },
  modeOptionActive: {
    borderColor: COLORS.primary,
    backgroundColor: '#EEF2FF',
  },
  modeRadio: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 2,
    borderColor: COLORS.border,
    marginRight: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modeRadioActive: { borderColor: COLORS.primary },
  modeRadioDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: COLORS.primary,
  },
  modeTitle: { fontSize: 14, fontWeight: '600', color: COLORS.text },
  modeSub: { fontSize: 12, color: COLORS.muted, marginTop: 2 },
  modeSaving: { fontSize: 12, color: COLORS.muted, textAlign: 'center', marginTop: 4 },
  guideBox: {
    marginTop: 16,
    backgroundColor: '#F0F4FF',
    borderRadius: 10,
    padding: 12,
    borderWidth: 1,
    borderColor: '#C7D2FE',
  },
  guideTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.text,
    marginBottom: 12,
  },
  guideStep: {
    flexDirection: 'row',
    marginBottom: 14,
    gap: 10,
  },
  guideNum: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: COLORS.primary,
    color: '#fff',
    fontSize: 12,
    fontWeight: '700',
    textAlign: 'center',
    lineHeight: 22,
    overflow: 'hidden',
  },
  guideStepTitle: { fontSize: 13, fontWeight: '600', color: COLORS.text, marginBottom: 3 },
  guideStepSub: { fontSize: 12, color: COLORS.muted, lineHeight: 17, marginBottom: 5 },
  guideCode: { fontFamily: 'monospace', fontSize: 11, color: '#1e40af' },
  linkRow: { flexDirection: 'row', gap: 12, marginTop: 4, flexWrap: 'wrap' },
  link: { fontSize: 12, color: COLORS.primary, fontWeight: '600', textDecorationLine: 'underline' },
  codeBox: {
    backgroundColor: '#1e293b',
    borderRadius: 6,
    padding: 10,
    marginTop: 6,
  },
  codeText: { fontSize: 11, color: '#e2e8f0', fontFamily: 'monospace', lineHeight: 18 },
  subPricingDesc: { fontSize: 13, color: COLORS.muted, marginBottom: 12, lineHeight: 18 },
  subPricingRow: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 8,
    padding: 10,
    marginBottom: 8,
  },
  subPricingLabel: { fontSize: 13, fontWeight: '600', color: COLORS.text, marginBottom: 8 },
  subPricingInputs: { flexDirection: 'row', gap: 10 },
  subPricingField: { flex: 1 },
  subPricingFieldLabel: { fontSize: 11, color: COLORS.muted, marginBottom: 4 },
  subPricingInput: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 6,
    padding: 8,
    fontSize: 14,
    color: COLORS.text,
    backgroundColor: COLORS.white,
  },
});
