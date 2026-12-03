import React, { useState, useEffect } from 'react';
import {
  View, Text, StyleSheet, ScrollView, Alert, KeyboardAvoidingView, Platform, TouchableOpacity,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RouteProp } from '@react-navigation/native';
import { AppStackParamList } from '../../navigation/RootNavigator';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { useSelectedBuilding } from '../../context/SelectedBuildingContext';
import Button from '../../components/common/Button';
import FormField from '../../components/common/FormField';
import SelectField from '../../components/common/SelectField';
import { DropdownBackdrop, DROPDOWN_Z, dropdownArrow, PropertyLabel } from '../../components/common/DropdownHelpers';
import { COLORS, RESIDENTIAL_UNIT_TYPES, COMMERCIAL_UNIT_TYPES, PG_UNIT_TYPES } from '../../constants';
import { BuildingType } from '../../types';

type Props = {
  navigation: NativeStackNavigationProp<AppStackParamList, 'AddEditUnit'>;
  route: RouteProp<AppStackParamList, 'AddEditUnit'>;
};

export default function AddEditUnitScreen({ navigation, route }: Props) {
  const { ownerId } = useAuth();
  const { buildings: sharedBuildings, setBuildings: setSharedBuildings } = useSelectedBuilding();
  const { unitId } = route.params;
  // The property can be picked here (opened from the Home page); an existing room keeps its property
  const [buildingId, setBuildingId] = useState(route.params.buildingId ?? '');
  const [buildings, setBuildings] = useState<{ id: string; name: string; building_type: BuildingType }[]>(sharedBuildings);
  const [propertyOpen, setPropertyOpen] = useState(false);
  // Start from the property list loaded at app start-up, so the dropdown and the room fields are right on the first frame
  const [buildingType, setBuildingType] = useState<BuildingType>(
    sharedBuildings.find(b => b.id === (route.params.buildingId ?? ''))?.building_type ?? 'pg',
  );
  const [unitNumber, setUnitNumber] = useState('');
  const [unitType, setUnitType] = useState('');
  const [floorNumber, setFloorNumber] = useState('');
  const [totalBeds, setTotalBeds] = useState('1');
  const [rentPerBed, setRentPerBed] = useState('');
  const [monthlyMaintenance, setMonthlyMaintenance] = useState('');
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    supabase.from('buildings').select('id, name, building_type').eq('owner_id', ownerId).order('name')
      .then(({ data }) => {
        const list = (data ?? []) as any[];
        setBuildings(list as any);
        setSharedBuildings(list as any);
      });
  }, [ownerId]);

  useEffect(() => {
    if (!buildingId) return;
    supabase.from('buildings').select('building_type, monthly_maintenance_charge').eq('id', buildingId).single()
      .then(({ data }) => {
        if (data) {
          setBuildingType(data.building_type as any);
          if (!unitId) {
            setMonthlyMaintenance(data.monthly_maintenance_charge ? String(data.monthly_maintenance_charge) : '');
          }
        }
      });
    if (unitId) {
      supabase.from('units').select('*').eq('id', unitId).single().then(({ data }) => {
        if (data) {
          setUnitNumber(data.unit_number);
          setUnitType(data.unit_type);
          setFloorNumber(data.floor_number ?? '');
          setTotalBeds(String(data.total_beds ?? 1));
          setRentPerBed(String(data.rent_per_bed));
          setMonthlyMaintenance(data.monthly_maintenance ? String(data.monthly_maintenance) : '');
        }
      });
    }
  }, [buildingId, unitId]);

  const isPG = buildingType === 'pg';
  const isCommercial = buildingType === 'commercial';
  const maxBeds = PG_UNIT_TYPES.length;   // Single .. 5-Sharing

  // "Sharing type" and "Total beds" always describe the same thing: 1 = Single, N = N-Sharing.
  const sharingTypeForBeds = (n: number): string => (n <= 1 ? 'Single' : `${n}-Sharing`);
  const bedsForSharingType = (type: string): number => (type === 'Single' ? 1 : parseInt(type, 10) || 1);

  // Typing a bed count updates the sharing type; anything above the largest room type is capped.
  const onBedsChange = (text: string) => {
    const digits = text.replace(/\D/g, '');
    if (digits === '') { setTotalBeds(''); return; }
    const n = Math.min(parseInt(digits, 10), maxBeds);
    if (n < 1) { setTotalBeds(''); return; }
    setTotalBeds(String(n));
    setUnitType(sharingTypeForBeds(n));
  };
  const typeOptions = isPG
    ? [...PG_UNIT_TYPES]
    : isCommercial
    ? [...COMMERCIAL_UNIT_TYPES]
    : [...RESIDENTIAL_UNIT_TYPES];

  const selectedBuilding = buildings.find(b => b.id === buildingId);

  // Room types differ per property type, so a new choice of property starts the room details afresh
  const selectBuilding = (id: string) => {
    setPropertyOpen(false);
    if (id === buildingId) return;
    setBuildingId(id);
    setUnitType('');
    setTotalBeds('1');
    setFloorNumber('');
    setErrors({});
  };

  const validate = () => {
    const e: Record<string, string> = {};
    if (!buildingId) e.building = 'Please select a property';
    if (!unitNumber.trim()) e.unitNumber = isCommercial ? 'Shop / Office / Room number is required' : 'Room / Flat number is required';
    if (!unitType) e.unitType = 'Please select a room / flat type';
    if (isPG) {
      const beds = parseInt(totalBeds, 10);
      if (!beds || beds < 1 || beds > maxBeds) e.totalBeds = `Enter a number of beds from 1 to ${maxBeds}`;
    }
    if (!rentPerBed || isNaN(Number(rentPerBed))) e.rentPerBed = 'Enter valid monthly rent amount';
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const save = async () => {
    if (!validate()) return;
    setLoading(true);
    const trimmedUnitNumber = unitNumber.trim();

    // Duplicate unit number check within the same building — skip for edits of the same record
    const dupQuery = supabase
      .from('units')
      .select('id')
      .eq('building_id', buildingId)
      .eq('unit_number', trimmedUnitNumber);
    if (unitId) dupQuery.neq('id', unitId);
    const { data: dupData } = await dupQuery.limit(1);
    if (dupData && dupData.length > 0) {
      setLoading(false);
      Alert.alert('Duplicate Room / Flat', `Room / Flat "${trimmedUnitNumber}" already exists in this property. Please use a different number.`);
      return;
    }

    const payload: Record<string, any> = {
      building_id: buildingId,
      owner_id: ownerId,
      unit_number: trimmedUnitNumber,
      unit_type: unitType,
      floor_number: floorNumber.trim() || null,
      total_beds: isPG ? (parseInt(totalBeds) || 1) : 1,
      rent_per_bed: parseFloat(rentPerBed) || 0,
      monthly_maintenance: monthlyMaintenance ? parseFloat(monthlyMaintenance) : 0,
    };
    // On new unit creation always mark vacant; on edit preserve existing vacancy status
    if (!unitId) { payload.is_vacant = true; }
    const { error } = unitId
      ? await supabase.from('units').update(payload).eq('id', unitId)
      : await supabase.from('units').insert(payload);
    setLoading(false);
    if (error) { Alert.alert('Error', error.message); return; }
    navigation.goBack();
  };

  const unitLabel =
    buildingType === 'individual_house'
      ? 'House / Villa / Floor No.'
      : isCommercial
      ? 'Shop / Office / Room Number'
      : isPG
      ? 'Room Number'
      : 'Flat / Room Number';

  const unitTypeLabel =
    isPG
      ? 'Room Sharing Type'
      : isCommercial
      ? 'Commercial Space Type'
      : 'Room / Flat Type';

  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 64 : 20}
    >
      <DropdownBackdrop visible={propertyOpen} onPress={() => setPropertyOpen(false)} />
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        {/* Property selector — same box as on the other pages */}
        <View style={[styles.propertyBox, { zIndex: DROPDOWN_Z }, errors.building ? { borderColor: COLORS.danger } : null]}>
          <TouchableOpacity
            style={styles.propertyTrigger}
            onPress={() => { if (!unitId && buildings.length > 0) setPropertyOpen(v => !v); }}
            activeOpacity={0.8}
          >
            <Ionicons name="business" size={16} color={COLORS.primary} />
            <PropertyLabel
              name={selectedBuilding?.name ?? 'Select Property / Community'}
              type={selectedBuilding?.building_type}
              nameStyle={styles.propertyLabel}
            />
            {!unitId && <Ionicons name={dropdownArrow(propertyOpen, buildings.length > 0)} size={16} color={COLORS.muted} />}
          </TouchableOpacity>
          {propertyOpen && (
            <View style={styles.propertyList}>
              {buildings.map(b => (
                <TouchableOpacity
                  key={b.id}
                  style={[styles.propertyItem, buildingId === b.id && styles.propertyItemActive]}
                  onPress={() => selectBuilding(b.id)}
                >
                  <Ionicons name="business-outline" size={16} color={buildingId === b.id ? COLORS.primary : COLORS.muted} />
                  <PropertyLabel
                    name={b.name}
                    type={b.building_type}
                    nameStyle={[styles.propertyItemText, buildingId === b.id && { color: COLORS.primary, fontWeight: '700' }]}
                  />
                  {buildingId === b.id && <Ionicons name="checkmark-circle" size={16} color={COLORS.primary} />}
                </TouchableOpacity>
              ))}
            </View>
          )}
        </View>
        {errors.building ? <Text style={styles.propertyError}>{errors.building}</Text> : null}

        <FormField
          label={unitLabel}
          required
          placeholder={
            isCommercial
              ? 'e.g. Shop 12, Office 404, Bay B-1'
              : isPG
              ? 'e.g. Room 101, A-1'
              : 'e.g. 101, Flat 3B, Villa-5'
          }
          value={unitNumber}
          onChangeText={setUnitNumber}
          error={errors.unitNumber}
        />

        {!isPG && (
          <FormField
            label="Floor Number (Optional)"
            placeholder="e.g. Ground, 1st, 2nd, Penthouse"
            value={floorNumber}
            onChangeText={setFloorNumber}
          />
        )}

        <SelectField
          label={unitTypeLabel}
          required
          options={typeOptions}
          value={unitType}
          onChange={(val) => {
            setUnitType(val);
            if (isPG) setTotalBeds(String(bedsForSharingType(val)));
          }}
          error={errors.unitType}
        />

        {isPG && (
          <FormField
            label={`Total Beds in this Room (1 to ${maxBeds})`}
            placeholder="e.g. 2"
            keyboardType="number-pad"
            maxLength={1}
            value={totalBeds}
            onChangeText={onBedsChange}
            error={errors.totalBeds}
          />
        )}

        <FormField
          label={isPG ? 'Rent per Bed (₹)' : 'Monthly Expected Rent (₹)'}
          required
          placeholder="e.g. 12000"
          keyboardType="decimal-pad"
          value={rentPerBed}
          onChangeText={setRentPerBed}
          error={errors.rentPerBed}
        />

        <FormField
          label="Monthly Maintenance / Society Dues (₹, Optional)"
          placeholder="e.g. 2000"
          keyboardType="decimal-pad"
          value={monthlyMaintenance}
          onChangeText={setMonthlyMaintenance}
        />

        <Button
          title={unitId ? 'Update Room / Flat' : 'Save Room / Flat'}
          onPress={save}
          loading={loading}
          style={{ marginTop: 24 }}
        />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: COLORS.white },
  container: { padding: 20, paddingBottom: 160 },
  propertyBox: {
    backgroundColor: COLORS.white, borderWidth: 1, borderColor: COLORS.border,
    borderRadius: 10, marginBottom: 16, overflow: 'hidden',
  },
  propertyTrigger: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 12 },
  propertyLabel: { flex: 1, fontSize: 14, fontWeight: '700', color: COLORS.text },
  propertyList: { borderTopWidth: 1, borderTopColor: COLORS.border },
  propertyItem: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    paddingHorizontal: 14, paddingVertical: 12,
    borderBottomWidth: 1, borderBottomColor: COLORS.border,
  },
  propertyItemActive: { backgroundColor: '#EFF6FF' },
  propertyItemText: { flex: 1, fontSize: 14, fontWeight: '600', color: COLORS.text },
  propertyError: { color: COLORS.danger, fontSize: 12, marginTop: -10, marginBottom: 12 },
});
