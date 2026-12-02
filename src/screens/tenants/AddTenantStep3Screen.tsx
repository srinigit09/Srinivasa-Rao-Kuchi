import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity, KeyboardAvoidingView, Platform,
} from 'react-native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RouteProp } from '@react-navigation/native';
import { AppStackParamList } from '../../navigation/RootNavigator';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import Button from '../../components/common/Button';
import FormField from '../../components/common/FormField';
import DatePickerField from '../../components/common/DatePickerField';
import { COLORS, RESIDENT_TYPES } from '../../constants';
import { formatCurrency, formatDate, showAlert, openWhatsApp, buildReminderMessage, ownerUpiDetails } from '../../utils';

type Props = {
  navigation: NativeStackNavigationProp<AppStackParamList, 'AddTenantStep3'>;
  route: RouteProp<AppStackParamList, 'AddTenantStep3'>;
};

export default function AddTenantStep3Screen({ navigation, route }: Props) {
  const { profile, team, ownerId } = useAuth();
  const { buildingId, unitId, buildingType, tenantData } = route.params;
  const isPG = buildingType === 'pg';

  const [unitRent, setUnitRent] = useState(0);
  const [rentOverride, setRentOverride] = useState('');
  const [deposit, setDeposit] = useState('');
  const [moveInDate, setMoveInDate] = useState(new Date().toISOString().split('T')[0]);
  const [emergencyName, setEmergencyName] = useState('');
  const [emergencyPhone, setEmergencyPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  // Prevent double-submit: true while the insert is in-flight
  const submitting = useRef(false);

  // Cancel button in header — exits the whole Add Resident flow back to the Tabs
  useLayoutEffect(() => {
    navigation.setOptions({
      headerRight: () => (
        <TouchableOpacity
          onPress={() => navigation.reset({ index: 0, routes: [{ name: 'Tabs' }] })}
          style={{ paddingHorizontal: 4 }}
        >
          <Text style={{ color: COLORS.danger, fontWeight: '600', fontSize: 15 }}>Cancel</Text>
        </TouchableOpacity>
      ),
    });
  }, [navigation]);

  useEffect(() => {
    supabase.from('units').select('rent_per_bed').eq('id', unitId).single()
      .then(({ data }) => { if (data) setUnitRent(data.rent_per_bed); });
  }, [unitId]);

  const resetForm = () => {
    setRentOverride('');
    setDeposit('');
    setMoveInDate(new Date().toISOString().split('T')[0]);
    setEmergencyName('');
    setEmergencyPhone('');
    setNotes('');
  };

  const effectiveRent = rentOverride ? parseFloat(rentOverride) || 0 : unitRent;

  const save = async () => {
    if (submitting.current) return;   // block duplicate taps
    if (!moveInDate) { showAlert('Required', 'Please enter move-in date.'); return; }

    if (emergencyPhone.trim()) {
      const cleanEmerg = emergencyPhone.replace(/\D/g, '');
      if (cleanEmerg.length < 10) {
        setErrors({ emergencyPhone: 'Enter a valid 10-digit phone number' });
        return;
      }
    }
    setErrors({});

    submitting.current = true;  // stays true until navigation — prevents any re-tap
    setLoading(true);

    // Server-side capacity guard — re-check just before insert to prevent race conditions.
    // Only a PG room can hold several residents (one per bed); every other unit holds exactly one.
    const { data: unitData } = await supabase
      .from('units')
      .select('unit_number, total_beds, building_id, buildings(name, building_type)')
      .eq('id', unitId)
      .single();
    const buildingTypeCheck = (unitData as any)?.buildings?.building_type ?? buildingType;
    const isPGUnit = buildingTypeCheck === 'pg';
    const { count: activeTenantCount } = await supabase
      .from('tenants')
      .select('id', { count: 'exact', head: true })
      .eq('unit_id', unitId)
      .eq('is_active', true);
    const totalBeds = unitData?.total_beds ?? 1;
    const td = tenantData as any;
    const bedNumber: number | null = isPGUnit && td.bedNumber ? Number(td.bedNumber) : null;
    // The chosen bed may have been taken by someone else since the Add Resident page was opened
    let bedTaken = false;
    if (bedNumber) {
      const { count } = await supabase
        .from('tenants')
        .select('id', { count: 'exact', head: true })
        .eq('unit_id', unitId)
        .eq('bed_number', bedNumber)
        .eq('is_active', true);
      bedTaken = (count ?? 0) > 0;
    }
    const isFull = bedTaken || (isPGUnit
      ? (activeTenantCount ?? 0) >= totalBeds
      : (activeTenantCount ?? 0) > 0);

    if (isFull) {
      setLoading(false);
      submitting.current = false;
      showAlert(
        'Room / Flat No Longer Available',
        isPGUnit
          ? 'This bed is no longer free. Please go back and select a different bed or room.'
          : 'This room / flat already has a resident. Please go back and select a different room / flat.',
        [{ text: 'Go Back', onPress: () => navigation.goBack() }],
      );
      return;
    }

    const { error } = await supabase.from('tenants').insert({
      owner_id: ownerId,
      unit_id: unitId,
      // only sent for PG beds, so non-PG adds keep working before the bed_number column exists
      ...(bedNumber ? { bed_number: bedNumber } : {}),
      full_name: td.fullName,
      phone: td.phone,
      email: td.email || null,
      id_type: td.idType || null,
      id_number: td.idNumber || null,
      resident_type: td.residentType || 'tenant',
      stay_type: td.stayType || 'month',
      move_in_date: moveInDate,
      rent_override: rentOverride ? parseFloat(rentOverride) : null,
      deposit_amount: deposit ? parseFloat(deposit) : 0,
      emergency_name: emergencyName || null,
      emergency_phone: emergencyPhone || null,
      notes: notes || null,
    });

    if (!error) {
      // Recheck capacity after insert: only mark is_vacant: false when all beds / capacity is full
      const newActiveCount = (activeTenantCount ?? 0) + 1;
      const isNowFull = isPGUnit
        ? newActiveCount >= totalBeds
        : true;
      if (isNowFull) {
        await supabase.from('units').update({ is_vacant: false }).eq('id', unitId);
      }
    }

    setLoading(false);

    if (error) {
      submitting.current = false;  // only reset on error so user can retry
      showAlert('Error', error.message);
      return;
    }

    resetForm();

    // Success popup with the resident's details; OK returns to the Add Resident page
    const typeLabel = RESIDENT_TYPES.find(r => r.id === (td.residentType || 'tenant'))?.label ?? 'Tenant';
    const unitLabel = (unitData as any)?.unit_number ?? '';
    const buildingName = (unitData as any)?.buildings?.name ?? '';
    const details = [
      `Name: ${td.fullName}`,
      `Type: ${typeLabel}`,
      `Mobile: ${td.phone}`,
      `Room / Flat: ${unitLabel}${buildingName ? ` — ${buildingName}` : ''}`,
      ...(bedNumber ? [`Bed: ${bedNumber}`] : []),
      `Rent: ${formatCurrency(effectiveRent)}${isPG ? ' / bed' : ' / month'}`,
      `Deposit: ${formatCurrency(deposit ? parseFloat(deposit) || 0 : 0)}`,
      `Move-in: ${formatDate(moveInDate)}`,
    ].join('\n');
    // OK goes back to the Add Resident page with the same room still selected (it is reloaded, so a
    // bed that was just taken shows as taken, and a room that is now full is dropped from the list)
    const backToAdd = () => navigation.popTo('AddNewTenant', {
      preselectedBuildingId: buildingId,
      preselectedUnitId: unitId,
      saved: Date.now(),
    });
    // Second button opens WhatsApp with the payment notice for the new resident (the app cannot send
    // WhatsApp messages by itself; this opens the chat with the message filled in, ready to send).
    const sendNotice = () => {
      const now = new Date();
      openWhatsApp(td.phone, buildReminderMessage({
        tenantName: td.fullName,
        buildingName,
        unitNumber: unitLabel,
        month: `${now.toLocaleString('default', { month: 'long' })} ${now.getFullYear()}`,
        amountDue: effectiveRent,
        ...ownerUpiDetails(profile, team),
      }));
      backToAdd();
    };
    showAlert('Tenant Added Successfully', `${details}\n\nSend the payment notice on WhatsApp now?`, [
      { text: 'Not now', style: 'cancel', onPress: backToAdd },
      { text: 'Send on WhatsApp', onPress: sendNotice },
    ]);
  };

  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior='padding'
      keyboardVerticalOffset={Platform.OS === 'ios' ? 64 : 20}
    >
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <View style={styles.rentInfo}>
          <Text style={styles.rentInfoText}>
            {isPG ? 'Default rent from room / flat:' : 'Monthly rent from room / flat:'}{' '}
            {formatCurrency(unitRent)}{isPG ? ' / bed' : ' / month'}
          </Text>
        </View>

        <FormField
          label={isPG ? 'Rent Override (₹) per bed — leave blank to use room / flat rent' : 'Rent Override (₹) — leave blank to use room / flat rent'}
          placeholder={`Default: ${unitRent}`}
          keyboardType="decimal-pad"
          value={rentOverride}
          onChangeText={setRentOverride}
        />
        <Text style={styles.effectiveRent}>
          Effective Rent: {formatCurrency(effectiveRent)}{isPG ? ' / bed' : ' / month'}
        </Text>

        <FormField
          label="Security Deposit (₹)"
          placeholder="e.g. 16000"
          keyboardType="decimal-pad"
          value={deposit}
          onChangeText={setDeposit}
        />
        <DatePickerField
          label="Move-in Date"
          required
          value={moveInDate}
          onChange={setMoveInDate}
        />
        <FormField
          label="Emergency Contact Name"
          placeholder="Family member name"
          value={emergencyName}
          onChangeText={setEmergencyName}
        />
        <FormField
          label="Emergency Contact Phone"
          placeholder="Phone number"
          keyboardType="phone-pad"
          maxLength={10}
          value={emergencyPhone}
          onChangeText={setEmergencyPhone}
          error={errors.emergencyPhone}
        />
        <FormField
          label="Notes"
          placeholder="Any additional notes"
          multiline
          numberOfLines={3}
          value={notes}
          onChangeText={setNotes}
        />

        <Button
          title="✅ Add Resident"
          onPress={save}
          loading={loading}
          style={{ marginTop: 16 }}
        />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: COLORS.white },
  container: { padding: 20, paddingBottom: 160 },
  rentInfo: {
    backgroundColor: COLORS.primaryLight,
    borderRadius: 8,
    padding: 12,
    marginBottom: 16,
  },
  rentInfoText: { color: COLORS.primary, fontSize: 13, fontWeight: '500' },
  effectiveRent: {
    color: COLORS.success,
    fontWeight: '600',
    marginTop: -10,
    marginBottom: 16,
    fontSize: 13,
  },
});
