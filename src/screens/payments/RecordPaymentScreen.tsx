import React, { useState, useEffect } from 'react';
import {
  View, Text, StyleSheet, ScrollView, KeyboardAvoidingView, Platform,
} from 'react-native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RouteProp } from '@react-navigation/native';
import { AppStackParamList } from '../../navigation/RootNavigator';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import Button from '../../components/common/Button';
import FormField from '../../components/common/FormField';
import SelectField from '../../components/common/SelectField';
import { COLORS, PAYMENT_MODES } from '../../constants';
import { formatCurrency, currentMonthDate, showAlert, formatUnitBed } from '../../utils';
import Card from '../../components/common/Card';
import BlueBannerHeader from '../../components/common/BlueBannerHeader';
import DatePickerField from '../../components/common/DatePickerField';

type Props = {
  navigation: NativeStackNavigationProp<AppStackParamList, 'RecordPayment'>;
  route: RouteProp<AppStackParamList, 'RecordPayment'>;
};

export default function RecordPaymentScreen({ navigation, route }: Props) {
  const { user, ownerId } = useAuth();
  const { tenantId, paymentId } = route.params;
  const [tenant, setTenant] = useState<any>(null);
  const [paymentMonth, setPaymentMonth] = useState(currentMonthDate());
  const [amountDue, setAmountDue] = useState('');
  const [amountPaid, setAmountPaid] = useState('');
  const [advancePaid, setAdvancePaid] = useState('');
  const [paymentDate, setPaymentDate] = useState(new Date().toISOString().split('T')[0]);
  const [paymentMode, setPaymentMode] = useState('Cash');
  const [maintenanceCharge, setMaintenanceCharge] = useState('');
  const [electricity, setElectricity] = useState('');
  const [water, setWater] = useState('');
  const [otherCharges, setOtherCharges] = useState('');
  const [otherLabel, setOtherLabel] = useState('');
  const [notes, setNotes] = useState('');
  const [loading, setLoading] = useState(false);
  const [savedId, setSavedId] = useState<string | null>(null);

  useEffect(() => {
    supabase.from('tenants')
      .select('full_name, resident_type, rent_override, bed_number, units(rent_per_bed, monthly_maintenance, unit_number, bed_labels, buildings(name, building_type, monthly_maintenance_charge))')
      .eq('id', tenantId).single()
      .then(({ data }) => {
        if (data) {
          setTenant(data);
          const isOwner = data.resident_type === 'owner_occupant';
          const rent = isOwner ? 0 : (data.rent_override ?? (data as any).units?.rent_per_bed ?? 0);
          const maint = (data as any).units?.monthly_maintenance ?? (data as any).units?.buildings?.monthly_maintenance_charge ?? 0;
          setAmountDue(String(rent));
          // PG payments have no maintenance line, so don't pre-fill one.
          if (maint > 0 && (data as any).units?.buildings?.building_type !== 'pg') setMaintenanceCharge(String(maint));
        }
      });
    if (paymentId) {
      supabase.from('payments').select('*').eq('id', paymentId).single().then(({ data }) => {
        if (data) {
          setPaymentMonth(data.payment_month);
          setAmountDue(String(data.amount_due));
          setAmountPaid(String(data.amount_paid));
          setAdvancePaid(String(data.advance_paid ?? ''));
          setPaymentDate(data.payment_date ?? '');
          setPaymentMode(data.payment_mode ?? 'Cash');
          setMaintenanceCharge(String(data.maintenance_charge ?? ''));
          setElectricity(String(data.electricity ?? ''));
          setWater(String(data.water ?? ''));
          setOtherCharges(String(data.other_charges ?? ''));
          setOtherLabel(data.other_label ?? '');
          setNotes(data.notes ?? '');
        }
      });
    }
  }, [tenantId, paymentId]);

  const rentTotal = (parseFloat(amountDue) || 0)
    + (parseFloat(maintenanceCharge) || 0)
    + (parseFloat(electricity) || 0)
    + (parseFloat(water) || 0)
    + (parseFloat(otherCharges) || 0);

  const totalPaying = (parseFloat(amountPaid) || 0) + (parseFloat(advancePaid) || 0);
  const balance = rentTotal - totalPaying;

  const save = async () => {
    if (!amountPaid && !advancePaid) {
      showAlert('Required', 'Please enter at least an amount paid or advance paid.');
      return;
    }
    setLoading(true);

    // A payment that already exists (opened for edit, or saved a moment ago) keeps its receipt number.
    const existingId = paymentId ?? savedId;
    let rcpNo: string | null = null;
    if (!existingId) {
      const { data, error: rcpError } = await supabase.rpc('next_receipt_number', { p_owner_id: ownerId });
      if (rcpError || !data) {
        setLoading(false);
        showAlert('Error', rcpError?.message ?? 'Could not generate a receipt number. Please try again.');
        return;
      }
      rcpNo = data;
    }

    const payload = {
      owner_id: ownerId,
      tenant_id: tenantId,
      // Payments are tracked per month, so always store the 1st of the chosen month.
      payment_month: paymentMonth.substring(0, 7) + '-01',
      amount_due: parseFloat(amountDue) || 0,
      amount_paid: parseFloat(amountPaid) || 0,
      advance_paid: parseFloat(advancePaid) || 0,
      payment_date: paymentDate || null,
      payment_mode: paymentMode,
      maintenance_charge: parseFloat(maintenanceCharge) || 0,
      electricity: parseFloat(electricity) || 0,
      water: parseFloat(water) || 0,
      other_charges: parseFloat(otherCharges) || 0,
      other_label: otherLabel || null,
      notes: notes || null,
      ...(rcpNo ? { receipt_number: rcpNo } : {}),
    };

    const { data: savedPayment, error } = existingId
      ? await supabase.from('payments').update(payload).eq('id', existingId).select().single()
      : await supabase.from('payments').insert(payload).select().single();

    setLoading(false);
    if (error || !savedPayment) { showAlert('Error', error?.message ?? 'Could not save the payment. Please try again.'); return; }
    setSavedId(savedPayment.id);
    showAlert(
      'Payment Saved',
      `Payment of ${formatCurrency(totalPaying)} was saved successfully. Your receipt is ready.`,
      [{ text: 'View Receipt', onPress: () => navigation.replace('Receipt', { paymentId: savedPayment.id }) }],
    );
  };

  const isOwner = tenant?.resident_type === 'owner_occupant';
  const isPG = (tenant as any)?.units?.buildings?.building_type === 'pg';
  const subtitle = tenant
    ? `${isOwner ? '👑 ' : '👤 '}${tenant.full_name}  ·  ${(tenant as any).units?.buildings?.name ?? ''} ${formatUnitBed((tenant as any).units?.unit_number, (tenant as any).bed_number, (tenant as any).units?.buildings?.building_type, (tenant as any).units?.bed_labels)}`
    : 'Loading…';

  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 64 : 20}
    >
      <BlueBannerHeader
        title={isOwner ? 'Record Maintenance Dues' : 'Record Rent & Dues'}
        subtitle={subtitle}
        onBack={() => navigation.goBack()}
      />
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <DatePickerField
          compact
          label="Payment Month"
          required
          value={paymentMonth}
          onChange={setPaymentMonth}
        />

        {!isOwner && (
          <FormField
            compact
            label="Base Rent Due (₹)"
            required
            placeholder="Amount due"
            keyboardType="decimal-pad"
            value={amountDue}
            onChangeText={setAmountDue}
          />
        )}

        {/* PG: only "Other Charges/Dues". Maintenance and electricity apply to the other property types. */}
        {(!isPG || parseFloat(maintenanceCharge) > 0 || parseFloat(electricity) > 0) && (
          <View style={styles.row}>
            <View style={styles.half}>
              <FormField
                compact
                label="Maintenance Charges (₹)"
                placeholder="0"
                keyboardType="decimal-pad"
                value={maintenanceCharge}
                onChangeText={setMaintenanceCharge}
              />
            </View>
            <View style={styles.half}>
              <FormField
                compact
                label="Electricity Charges (₹)"
                placeholder="0"
                keyboardType="decimal-pad"
                value={electricity}
                onChangeText={setElectricity}
              />
            </View>
          </View>
        )}

        {/* Water is no longer billed; only shown when an older payment already has an amount. */}
        {parseFloat(water) > 0 && (
          <FormField
            compact
            label="Water (₹) — older entry"
            placeholder="0"
            keyboardType="decimal-pad"
            value={water}
            onChangeText={setWater}
          />
        )}

        <FormField
          compact
          label="Other Charges/Dues (₹)"
          placeholder="0"
          keyboardType="decimal-pad"
          value={otherCharges}
          onChangeText={setOtherCharges}
        />
        {parseFloat(otherCharges) > 0 && (
          <FormField
            compact
            label="Other Charges Label"
            placeholder="e.g. Parking, Club House, Festival Contribution"
            value={otherLabel}
            onChangeText={setOtherLabel}
          />
        )}

        {/* Total bill summary */}
        <Card style={styles.card}>
          <View style={styles.billRow}>
            <Text style={styles.billLabel}>Total Bill / Total Dues</Text>
            <Text style={styles.billValue}>{formatCurrency(rentTotal)}</Text>
          </View>
        </Card>

        {/* Divider */}
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>💰 Payment Received</Text>
        </View>

        <View style={styles.row}>
          <View style={styles.half}>
            <FormField
              compact
              label="Amount Paid Now (₹)"
              required
              placeholder="Amount collected"
              keyboardType="decimal-pad"
              value={amountPaid}
              onChangeText={setAmountPaid}
            />
          </View>
          <View style={styles.half}>
            <FormField
              compact
              label="Advance Paid (₹)"
              placeholder="0"
              keyboardType="decimal-pad"
              value={advancePaid}
              onChangeText={setAdvancePaid}
            />
          </View>
        </View>

        {/* Running balance */}
        <Card style={styles.card}>
          <View style={styles.billRow}>
            <Text style={styles.billLabel}>Total Received</Text>
            <Text style={[styles.billValue, { color: COLORS.success }]}>{formatCurrency(totalPaying)}</Text>
          </View>
          <View style={[styles.billRow, { marginTop: 4 }]}>
            <Text style={styles.billLabel}>Balance Outstanding</Text>
            <Text style={[styles.billValue, { color: balance > 0 ? '#D97706' : COLORS.success }]}>
              {balance > 0 ? formatCurrency(balance) : '✓ Fully Paid'}
            </Text>
          </View>
        </Card>

        <SelectField compact label="Payment Mode" options={[...PAYMENT_MODES]} value={paymentMode} onChange={setPaymentMode} />
        <DatePickerField compact label="Payment Date" value={paymentDate} onChange={setPaymentDate} />
        <FormField compact label="Notes" placeholder="Optional notes e.g. Transaction ID / Cheque No." multiline numberOfLines={2} value={notes} onChangeText={setNotes} />

        <Button title="💾 Save & Generate Receipt" onPress={save} loading={loading} style={{ marginTop: 6 }} />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: COLORS.white },
  container: { padding: 14, paddingBottom: 120 },
  row: { flexDirection: 'row', gap: 10 },
  half: { flex: 1 },
  // Card has its own side margins; the page already has padding, so drop them here.
  card: { marginHorizontal: 0, marginVertical: 0, marginBottom: 10, padding: 12 },
  sectionHeader: {
    backgroundColor: COLORS.bg,
    borderRadius: 8,
    paddingVertical: 6,
    paddingHorizontal: 10,
    marginBottom: 8,
  },
  sectionTitle: { fontSize: 13, fontWeight: '700', color: COLORS.text },
  billRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  billLabel: { fontSize: 13, color: COLORS.muted },
  billValue: { fontSize: 18, fontWeight: '700', color: COLORS.text },
});
