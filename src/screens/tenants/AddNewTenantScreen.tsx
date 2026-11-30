import React, { useState, useCallback, useRef } from 'react';
import {
  View, Text, StyleSheet, TouchableOpacity, RefreshControl,
  TextInput, FlatList,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { COLORS } from '../../constants';
import { formatCurrency } from '../../utils';
import { BuildingType } from '../../types';
import { AppStackParamList } from '../../navigation/RootNavigator';
import BlueBannerHeader from '../../components/common/BlueBannerHeader';

type Props = NativeStackScreenProps<AppStackParamList, 'AddNewTenant'>;

interface VacantUnit {
  id: string;
  unit_number: string;
  unit_type: string;
  rent_per_bed: number;
  total_beds: number;
  active_count: number;
  building_id: string;
  building_name: string;
  building_type: BuildingType;
}

interface BuildingSummary {
  id: string;
  name: string;
  building_type: BuildingType;
}

export default function AddNewTenantScreen({ navigation, route }: Props) {
  const { user } = useAuth();
  const preselectedBuildingId = route.params?.preselectedBuildingId ?? '';

  // Track current user-chosen building separately from the route param
  const [allUnits, setAllUnits] = useState<VacantUnit[]>([]);
  const [units, setUnits] = useState<VacantUnit[]>([]);
  const [buildings, setBuildings] = useState<BuildingSummary[]>([]);
  const [selectedBuildingId, setSelectedBuildingId] = useState<string>(preselectedBuildingId);
  const [buildingDropdownOpen, setBuildingDropdownOpen] = useState(false);
  const [totalUnitsCount, setTotalUnitsCount] = useState<number>(0);
  const [filtered, setFiltered] = useState<VacantUnit[]>([]);
  const [selected, setSelected] = useState<VacantUnit | null>(null);
  const [search, setSearch] = useState('');
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // currentBuildingRef holds the building the user has chosen on THIS screen
  // so re-focus (e.g. returning from AddTenantStep2) preserves the user's choice
  const currentBuildingRef = useRef<string>(preselectedBuildingId);
  // Track the last preselectedBuildingId we applied — only re-apply when it changes
  const appliedPreselectedRef = useRef<string>('');

  const load = useCallback(async (silent = false, forceBuildingId?: string) => {
    if (!user) return;
    if (!silent) setLoading(true);

    // Fetch buildings list
    const { data: bldData } = await supabase
      .from('buildings')
      .select('id, name, building_type')
      .eq('owner_id', user.id)
      .order('name');
    const blds: BuildingSummary[] = (bldData ?? []).map((b: any) => ({
      id: b.id, name: b.name, building_type: b.building_type,
    }));
    setBuildings(blds);

    // Fetch all units with building info
    const { data: unitData } = await supabase
      .from('units')
      .select('id, unit_number, unit_type, is_vacant, rent_per_bed, total_beds, buildings(id, name, building_type)')
      .eq('owner_id', user.id)
      .order('unit_number');

    if (!unitData) { setLoading(false); return; }
    setTotalUnitsCount(unitData.length);

    // Fetch active occupant counts
    const allIds = unitData.map((u: any) => u.id);
    let countMap: Record<string, number> = {};
    if (allIds.length > 0) {
      const { data: rows } = await supabase
        .from('tenants').select('unit_id').in('unit_id', allIds).eq('is_active', true);
      (rows ?? []).forEach((r: any) => {
        countMap[r.unit_id] = (countMap[r.unit_id] ?? 0) + 1;
      });
    }

    // Keep only units that have capacity for an occupant
    const vacantUnits: VacantUnit[] = (unitData ?? [])
      .map((u: any) => ({
        id: u.id,
        unit_number: u.unit_number,
        unit_type: u.unit_type,
        rent_per_bed: u.rent_per_bed,
        total_beds: u.total_beds,
        active_count: countMap[u.id] ?? 0,
        building_id: u.buildings?.id ?? '',
        building_name: u.buildings?.name ?? '',
        building_type: u.buildings?.building_type ?? 'residential',
      }))
      .filter((u: VacantUnit) =>
        u.building_type === 'pg'
          ? u.active_count < u.total_beds
          : u.active_count === 0
      );

    setAllUnits(vacantUnits);

    // Priority: forced (from focus) → user's last choice → first building
    const buildingId = forceBuildingId ?? (currentBuildingRef.current || blds[0]?.id || '');
    if (buildingId !== currentBuildingRef.current) {
      currentBuildingRef.current = buildingId;
    }
    setSelectedBuildingId(buildingId);
    const newFiltered = buildingId
      ? vacantUnits.filter(u => u.building_id === buildingId)
      : vacantUnits;
    setUnits(newFiltered);
    setFiltered(newFiltered);
    setLoading(false);
  }, [user]);

  useFocusEffect(useCallback(() => {
    // Always reset the selected unit when the screen gains focus so stale
    // selections from a previous session don't carry over
    setSelected(null);
    setSearch('');
    setDropdownOpen(false);

    if (preselectedBuildingId && appliedPreselectedRef.current !== preselectedBuildingId) {
      appliedPreselectedRef.current = preselectedBuildingId;
      currentBuildingRef.current = preselectedBuildingId;
      load(false, preselectedBuildingId);
    } else {
      load(false, currentBuildingRef.current || undefined);
    }
  }, [load, preselectedBuildingId]));

  const onRefresh = async () => { setRefreshing(true); await load(true, currentBuildingRef.current || undefined); setRefreshing(false); };

  const handleSearch = (q: string) => {
    setSearch(q);
    const lower = q.toLowerCase();
    setFiltered(units.filter(u =>
      u.unit_number.toLowerCase().includes(lower) ||
      u.building_name.toLowerCase().includes(lower) ||
      u.unit_type.toLowerCase().includes(lower)
    ));
  };

  const selectUnit = (unit: VacantUnit) => {
    setSelected(unit);
    setSearch(`${unit.unit_number} — ${unit.building_name}`);
    setDropdownOpen(false);
  };

  const handleBuildingSelect = (id: string) => {
    // Persist the user's manual choice so focus-restore keeps it
    currentBuildingRef.current = id;
    setSelectedBuildingId(id);
    setSelected(null);
    setSearch('');
    setBuildingDropdownOpen(false);
    const newUnits = allUnits.filter(u => u.building_id === id);
    setUnits(newUnits);
    setFiltered(newUnits);
  };

  const proceed = () => {
    if (!selected) return;
    navigation.navigate('AddTenantStep2', {
      buildingId: selected.building_id,
      unitId: selected.id,
      buildingType: selected.building_type,
    });
  };

  const selectedBuilding = buildings.find(b => b.id === selectedBuildingId);
  const bannerSubtitle = loading
    ? 'Loading...'
    : `${units.length} vacant unit${units.length !== 1 ? 's' : ''} available`;

  return (
    <View style={styles.container}>
      <BlueBannerHeader
        title="Add Resident"
        subtitle={bannerSubtitle}
        onBack={() => navigation.goBack()}
      />

      {/* Property selector — single box, expands in-place */}
      <View style={styles.buildingDropdownBox}>
        <TouchableOpacity
          style={styles.buildingDropdownTrigger}
          onPress={() => { setBuildingDropdownOpen(v => !v); setDropdownOpen(false); }}
          activeOpacity={0.8}
        >
          <Ionicons name="business" size={16} color={COLORS.primary} />
          <Text style={styles.buildingDropdownLabel} numberOfLines={1}>
            {selectedBuilding?.name ?? 'Select Property / Community'}
          </Text>
          <Ionicons name={buildingDropdownOpen ? 'chevron-up' : 'chevron-down'} size={16} color={COLORS.muted} />
        </TouchableOpacity>
        {buildingDropdownOpen && (
          <View style={styles.buildingDropdownList}>
            {buildings.map(b => (
              <TouchableOpacity
                key={b.id}
                style={[styles.buildingDropdownItem, selectedBuildingId === b.id && styles.buildingDropdownItemActive]}
                onPress={() => { handleBuildingSelect(b.id); setBuildingDropdownOpen(false); }}
              >
                <Ionicons name="business-outline" size={16} color={selectedBuildingId === b.id ? COLORS.primary : COLORS.muted} />
                <Text style={[styles.buildingDropdownItemText, selectedBuildingId === b.id && { color: COLORS.primary, fontWeight: '700' }]}>
                  {b.name}
                </Text>
                {selectedBuildingId === b.id && <Ionicons name="checkmark-circle" size={16} color={COLORS.primary} />}
              </TouchableOpacity>
            ))}
          </View>
        )}
      </View>

      <FlatList
        data={[]}
        keyExtractor={() => 'dummy'}
        renderItem={null}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={COLORS.primary} />}
        ListHeaderComponent={
          <View style={styles.body}>
            <Text style={styles.sectionLabel}>Select Vacant Unit</Text>

            {/* Unit selector — single box, expands in-place when open */}
            <View style={styles.unitDropdownBox}>
              {/* Trigger row */}
              <TouchableOpacity
                style={styles.unitDropdownTrigger}
                onPress={() => {
                  // Nothing to choose from: don't open an empty box (the "No vacant units" card below explains why).
                  if (units.length === 0) return;
                  setDropdownOpen(v => !v); setBuildingDropdownOpen(false);
                  if (!dropdownOpen) { setSearch(''); setFiltered(units); }
                }}
                activeOpacity={0.8}
              >
                <Ionicons name="home-outline" size={18} color={selected ? COLORS.primary : COLORS.muted} />
                <Text style={[styles.unitDropdownTriggerText, !selected && { color: COLORS.muted }]} numberOfLines={1}>
                  {selected ? `${selected.unit_number} — ${selected.building_name}` : 'Tap to select a unit...'}
                </Text>
                <Ionicons name={dropdownOpen ? 'chevron-up' : 'chevron-down'} size={16} color={COLORS.muted} />
              </TouchableOpacity>

              {/* List — opens inside the same box */}
              {dropdownOpen && units.length > 0 && (
                <View style={styles.unitDropdownList}>
                  <View style={styles.unitSearchRow}>
                    <Ionicons name="search" size={15} color={COLORS.muted} />
                    <TextInput
                      style={styles.unitSearchInput}
                      placeholder="Search unit, property..."
                      placeholderTextColor={COLORS.muted}
                      value={search}
                      onChangeText={handleSearch}
                    />
                    {search.length > 0 && (
                      <TouchableOpacity onPress={() => { setSearch(''); setFiltered(units); }}>
                        <Ionicons name="close-circle" size={15} color={COLORS.muted} />
                      </TouchableOpacity>
                    )}
                  </View>
                  {filtered.length === 0 ? (
                    <Text style={styles.unitDropdownEmpty}>No matching vacant units</Text>
                  ) : (
                    filtered.map(item => {
                      const isSelected = selected?.id === item.id;
                      const bedsFree = item.building_type === 'pg' ? item.total_beds - item.active_count : null;
                      return (
                        <TouchableOpacity
                          key={item.id}
                          style={[styles.unitDropdownItem, isSelected && styles.unitDropdownItemActive]}
                          onPress={() => { selectUnit(item); setDropdownOpen(false); }}
                        >
                          <Ionicons
                            name={item.building_type === 'pg' ? 'bed-outline' : 'home-outline'}
                            size={16}
                            color={isSelected ? COLORS.primary : COLORS.muted}
                          />
                          <View style={{ flex: 1 }}>
                            <Text style={[styles.unitDropdownItemText, isSelected && { color: COLORS.primary, fontWeight: '700' }]}>
                              {item.unit_number} — {item.unit_type}
                            </Text>
                            <Text style={styles.unitDropdownItemSub}>
                              {item.building_name} · {formatCurrency(item.rent_per_bed)}
                              {item.building_type === 'pg' ? ` / bed · ${bedsFree} free` : ' / month'}
                            </Text>
                          </View>
                          {isSelected && <Ionicons name="checkmark-circle" size={16} color={COLORS.primary} />}
                        </TouchableOpacity>
                      );
                    })
                  )}
                </View>
              )}
            </View>

            {/* Selected unit detail card */}
            {selected && (
              <View style={styles.selectedCard}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.selectedTitle}>{selected.unit_number} · {selected.unit_type}</Text>
                  <Text style={styles.selectedSub}>
                    {selected.building_type === 'pg' ? '🏨' : '🏠'} {selected.building_name}
                  </Text>
                  <Text style={styles.selectedRent}>
                    {formatCurrency(selected.rent_per_bed)}
                    {selected.building_type === 'pg' ? ' / bed' : ' / month'}
                  </Text>
                  {selected.building_type === 'pg' && (
                    <Text style={styles.selectedBeds}>
                      {selected.total_beds - selected.active_count} bed{selected.total_beds - selected.active_count !== 1 ? 's' : ''} free
                    </Text>
                  )}
                </View>
                <View style={[styles.badge, { backgroundColor: COLORS.successLight }]}>
                  <Text style={[styles.badgeText, { color: COLORS.success }]}>Vacant</Text>
                </View>
              </View>
            )}

            {/* Proceed button */}
            <TouchableOpacity
              style={[styles.proceedBtn, !selected && styles.proceedBtnDisabled]}
              onPress={proceed}
              disabled={!selected}
            >
              <Ionicons name="person-add-outline" size={20} color="#fff" />
              <Text style={styles.proceedText}>Continue to Resident Details →</Text>
            </TouchableOpacity>

            {units.length === 0 && !loading && (
              <View style={styles.empty}>
                <Ionicons
                  name={totalUnitsCount === 0 ? "business-outline" : "home-outline"}
                  size={48}
                  color={totalUnitsCount === 0 ? COLORS.primary : COLORS.warning}
                />
                <Text style={styles.emptyTitle}>
                  {totalUnitsCount === 0
                    ? 'No Units Added Yet'
                    : 'No Vacant Units in this Property'}
                </Text>
                <Text style={styles.emptyText}>
                  {totalUnitsCount === 0
                    ? 'Add properties and units before assigning residents.'
                    : 'All units in this property are currently occupied. Add a new unit to continue.'}
                </Text>
                <TouchableOpacity
                  style={styles.addUnitBtn}
                  onPress={() => {
                    if (selectedBuildingId) {
                      navigation.navigate('AddEditUnit', { buildingId: selectedBuildingId });
                    } else {
                      navigation.navigate('AddEditBuilding', {});
                    }
                  }}
                >
                  <Ionicons name="add-circle-outline" size={18} color="#fff" />
                  <Text style={styles.addUnitBtnText}>
                    {totalUnitsCount === 0 ? 'Add New Property' : 'Add New Unit / Flat'}
                  </Text>
                </TouchableOpacity>
              </View>
            )}
          </View>
        }
      />

    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.bg },
  buildingDropdownBox: {
    backgroundColor: COLORS.white,
    borderBottomWidth: 1, borderBottomColor: COLORS.border,
    overflow: 'hidden',
  },
  buildingDropdownTrigger: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    paddingHorizontal: 16, paddingVertical: 12,
  },
  buildingDropdownLabel: { flex: 1, fontSize: 14, fontWeight: '700', color: COLORS.text },
  buildingDropdownList: { borderTopWidth: 1, borderTopColor: COLORS.border },
  buildingDropdownItem: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    paddingHorizontal: 16, paddingVertical: 12,
    borderBottomWidth: 1, borderBottomColor: COLORS.border,
  },
  buildingDropdownItemActive: { backgroundColor: '#EFF6FF' },
  buildingDropdownItemText: { flex: 1, fontSize: 14, fontWeight: '600', color: COLORS.text },
  body: { padding: 20, gap: 16 },
  sectionLabel: { fontSize: 13, fontWeight: '700', color: COLORS.muted, textTransform: 'uppercase', letterSpacing: 0.5 },

  unitDropdownBox: {
    backgroundColor: COLORS.white,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    overflow: 'hidden',
  },
  unitDropdownTrigger: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    padding: 14,
  },
  unitDropdownTriggerText: { flex: 1, fontSize: 15, fontWeight: '600', color: COLORS.text },
  unitDropdownList: {
    borderTopWidth: 1, borderTopColor: COLORS.border,
  },
  unitSearchRow: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    paddingHorizontal: 12, paddingVertical: 10,
    borderBottomWidth: 1, borderBottomColor: COLORS.border,
    backgroundColor: COLORS.surface,
  },
  unitSearchInput: { flex: 1, fontSize: 14, color: COLORS.text },
  unitDropdownItem: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    paddingHorizontal: 14, paddingVertical: 12,
    borderBottomWidth: 1, borderBottomColor: COLORS.border,
  },
  unitDropdownItemActive: { backgroundColor: COLORS.primaryLight },
  unitDropdownItemText: { flex: 1, fontSize: 14, fontWeight: '600', color: COLORS.text },
  unitDropdownItemSub: { fontSize: 11, color: COLORS.muted, marginTop: 1 },
  unitDropdownEmpty: { fontSize: 13, color: COLORS.muted, textAlign: 'center', paddingVertical: 16 },

  selectedCard: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: COLORS.white, borderRadius: 12, padding: 16,
    borderLeftWidth: 4, borderLeftColor: COLORS.success,
    shadowColor: '#000', shadowOpacity: 0.05, shadowRadius: 4, elevation: 2,
    gap: 12,
  },
  selectedTitle: { fontSize: 16, fontWeight: '700', color: COLORS.text },
  selectedSub: { fontSize: 13, color: COLORS.muted, marginTop: 2 },
  selectedRent: { fontSize: 14, color: COLORS.primary, fontWeight: '600', marginTop: 4 },
  selectedBeds: { fontSize: 12, color: COLORS.success, fontWeight: '600', marginTop: 2 },
  badge: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8 },
  badgeText: { fontSize: 12, fontWeight: '700' },

  proceedBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10,
    backgroundColor: COLORS.primary, borderRadius: 12, paddingVertical: 16,
  },
  proceedBtnDisabled: { backgroundColor: COLORS.muted, opacity: 0.5 },
  proceedText: { color: '#fff', fontWeight: '700', fontSize: 17 },

  empty: { alignItems: 'center', paddingTop: 60, gap: 8 },
  emptyTitle: { fontSize: 18, fontWeight: '700', color: COLORS.text },
  emptyText: { fontSize: 14, color: COLORS.muted, textAlign: 'center', paddingHorizontal: 16 },
  addUnitBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    backgroundColor: COLORS.primary, borderRadius: 10,
    paddingHorizontal: 20, paddingVertical: 12, marginTop: 8,
  },
  addUnitBtnText: { color: '#fff', fontWeight: '700', fontSize: 15 },

});
