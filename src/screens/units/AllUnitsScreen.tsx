import React, { useState, useCallback } from 'react';
import LoadingState from '../../components/common/LoadingState';
import {
  View, Text, StyleSheet, FlatList, TouchableOpacity, RefreshControl, Modal, TextInput,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { useSelectedBuilding } from '../../context/SelectedBuildingContext';
import { COLORS, propertyWithType } from '../../constants';
import { BuildingType } from '../../types';
import { formatCurrency, showAlert, bedLabel } from '../../utils';
import { AppStackParamList } from '../../navigation/RootNavigator';
import BlueBannerHeader from '../../components/common/BlueBannerHeader';
import { DropdownBackdrop, DROPDOWN_Z, dropdownArrow, PropertyLabel } from '../../components/common/DropdownHelpers';
import { SelectCheckbox, SelectAllRow, DeleteButton, listBottomPad } from '../../components/common/SelectionBar';
import { useCloseOnBlur } from '../../hooks/useCloseOnBlur';
import { useMultiSelect } from '../../hooks/useMultiSelect';
import { useWriteGuard } from '../../components/common/SubscribeGuard';
import { usePermissions } from '../../hooks/usePermissions';
import { deleteUnits } from '../../lib/bulkDelete';

type Props = NativeStackScreenProps<AppStackParamList, 'AllUnits'>;

interface ActiveTenant { id: string; full_name: string; bed_number?: number | null; }

interface UnitRow {
  id: string;
  unit_number: string;
  unit_type: string;
  furnishing: string;
  is_vacant: boolean;
  rent_per_bed: number;
  total_beds: number;
  bed_labels: (string | null)[];
  building_type: BuildingType;
  building_id: string;
  building_name: string;
  active_count: number;
  tenant_id: string | null;       // first tenant (for non-PG quick-nav)
  tenant_name: string | null;     // first tenant name
  active_tenants: ActiveTenant[]; // all active tenants (important for PG)
}

interface BuildingSummary {
  id: string;
  name: string;
  building_type: BuildingType;
}

export default function AllUnitsScreen({ navigation }: Props) {
  const { user, ownerId } = useAuth();
  const { selectedBuildingId: contextBuildingId, buildings: sharedBuildings } = useSelectedBuilding();

  const [buildings, setBuildings] = useState<BuildingSummary[]>(sharedBuildings as BuildingSummary[]);
  const [selectedBuildingId, setSelectedBuildingId] = useState<string>(contextBuildingId || sharedBuildings[0]?.id || '');
  const [dropdownOpen, setDropdownOpen] = useState(false);

  const [units, setUnits] = useState<UnitRow[]>([]);
  const [filtered, setFiltered] = useState<UnitRow[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [vacantSheet, setVacantSheet] = useState<UnitRow | null>(null);
  const multi = useMultiSelect();
  const [deleting, setDeleting] = useState(false);
  const guard = useWriteGuard();
  const { canManageProperty, canAddResidents } = usePermissions();

  const load = useCallback(async () => {
    if (!user) return;

    // Load buildings list for dropdown
    const { data: bldData } = await supabase
      .from('buildings')
      .select('id, name, building_type')
      .eq('owner_id', ownerId)
      .order('name');

    const blds: BuildingSummary[] = (bldData ?? []).map((b: any) => ({
      id: b.id,
      name: b.name,
      building_type: b.building_type,
    }));
    setBuildings(blds);

    // Auto-select first building if none selected
    const effectiveBuildingId = selectedBuildingId || blds[0]?.id || '';
    if (!selectedBuildingId && blds[0]?.id) {
      setSelectedBuildingId(blds[0].id);
    }

    if (!effectiveBuildingId) {
      setUnits([]);
      setFiltered([]);
      setLoading(false);
      return;
    }

    const { data } = await supabase
      .from('units')
      .select(`
        id, unit_number, unit_type, furnishing, is_vacant, rent_per_bed, total_beds, bed_labels,
        buildings(id, name, building_type),
        tenants(id, full_name, is_active, bed_number)
      `)
      .eq('owner_id', ownerId)
      .eq('building_id', effectiveBuildingId)
      .order('unit_number');

    const rows: UnitRow[] = (data ?? []).map((u: any) => {
      const activeTenants = (u.tenants ?? []).filter((t: any) => t.is_active);
      return {
        id: u.id,
        unit_number: u.unit_number,
        unit_type: u.unit_type,
        furnishing: u.furnishing ?? 'Unfurnished',
        is_vacant: u.is_vacant,
        rent_per_bed: u.rent_per_bed,
        total_beds: u.total_beds,
        bed_labels: u.bed_labels ?? [],
        building_type: u.buildings?.building_type ?? 'pg',
        building_id: u.buildings?.id ?? '',
        building_name: u.buildings?.name ?? '',
        active_count: activeTenants.length,
        tenant_id: activeTenants[0]?.id ?? null,
        tenant_name: activeTenants[0]?.full_name ?? null,
        active_tenants: activeTenants.map((t: any) => ({ id: t.id, full_name: t.full_name, bed_number: t.bed_number })),
      };
    });
    setUnits(rows);
    setFiltered(rows);
    setSearch('');
    setLoading(false);
  }, [user, selectedBuildingId]);

  // Apply context building only on the very first focus — after that the user's
  // own selection in this screen takes precedence.
  const appliedContextRef = React.useRef(false);
  useFocusEffect(useCallback(() => {
    if (!appliedContextRef.current && contextBuildingId && contextBuildingId !== selectedBuildingId) {
      appliedContextRef.current = true;
      setSelectedBuildingId(contextBuildingId);
    }
    load();
  }, [load]));
  // Leaving the screen closes the dropdown and ends selection mode
  useCloseOnBlur(() => { setDropdownOpen(false); multi.clear(); });

  const confirmDelete = () => {
    const ids = Array.from(multi.selected);
    if (ids.length === 0) return;
    showAlert(
      `Delete ${ids.length} room${ids.length > 1 ? 's' : ''} / flat${ids.length > 1 ? 's' : ''}?`,
      'Residents, payments and records of these rooms / flats are deleted too. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete', style: 'destructive',
          onPress: async () => {
            setDeleting(true);
            const err = await deleteUnits(ids);
            setDeleting(false);
            if (err) { showAlert('Error', err); return; }
            multi.clear();
            load();
          },
        },
      ],
    );
  };

  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const handleSearch = (q: string) => {
    setSearch(q);
    const lower = q.toLowerCase();
    setFiltered(units.filter(u =>
      u.unit_number.toLowerCase().includes(lower) ||
      u.unit_type.toLowerCase().includes(lower) ||
      u.furnishing.toLowerCase().includes(lower) ||
      (u.tenant_name ?? '').toLowerCase().includes(lower)
    ));
  };

  const totalUnits = units.length;
  const vacantCount = units.filter(u => u.is_vacant).length;
  const occupiedCount = totalUnits - vacantCount;

  const selectedBuilding = buildings.find(b => b.id === selectedBuildingId);
  const dropdownLabel = selectedBuilding?.name ?? 'Select Property';

  const bannerSubtitle = loading ? '' : selectedBuilding
    ? `${selectedBuilding.name}  ·  ${totalUnits} room${totalUnits !== 1 ? 's' : ''} / flat${totalUnits !== 1 ? 's' : ''} · ${occupiedCount} occupied · ${vacantCount} vacant`
    : 'Select a property';

  return (
    <View style={styles.container}>
      <DropdownBackdrop visible={dropdownOpen} onPress={() => setDropdownOpen(false)} />
      <BlueBannerHeader
        title="All Rooms / Flats"
        subtitle={bannerSubtitle}
        onBack={() => navigation.goBack()}
      />

      {/* Building selector — single box, expands in-place */}
      <View style={[styles.dropdownBox, { zIndex: DROPDOWN_Z }]}>
        <TouchableOpacity style={styles.dropdownTriggerRow} onPress={() => { if (buildings.length > 0) setDropdownOpen(v => !v); }} activeOpacity={0.8}>
          <Ionicons name="business-outline" size={16} color={COLORS.primary} />
          <PropertyLabel name={dropdownLabel} type={selectedBuilding?.building_type} nameStyle={styles.dropdownLabel} />
          <Ionicons name={dropdownArrow(dropdownOpen, buildings.length > 0)} size={16} color={COLORS.muted} />
        </TouchableOpacity>
        {dropdownOpen && (
          <View style={styles.dropdownList}>
            {buildings.map(b => (
              <TouchableOpacity
                key={b.id}
                style={[styles.dropdownListItem, selectedBuildingId === b.id && styles.dropdownListItemActive]}
                onPress={() => { if (b.id !== selectedBuildingId) setLoading(true); setSelectedBuildingId(b.id); setDropdownOpen(false); }}
              >
                <Ionicons name={b.building_type === 'pg' ? 'bed-outline' : 'business-outline'} size={16} color={selectedBuildingId === b.id ? COLORS.primary : COLORS.muted} />
                <PropertyLabel
                  name={b.name}
                  type={b.building_type}
                  nameStyle={[styles.dropdownListItemText, selectedBuildingId === b.id && styles.dropdownListItemTextActive]}
                />
                {selectedBuildingId === b.id && <Ionicons name="checkmark-circle" size={16} color={COLORS.primary} />}
              </TouchableOpacity>
            ))}
          </View>
        )}
      </View>

      <FlatList
        data={filtered}
        keyExtractor={u => u.id}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#fff" />}
        contentContainerStyle={[styles.list, listBottomPad(multi.count)]}
        extraData={multi.selected}
        ListHeaderComponent={
          <View>
            <View style={styles.searchRow}>
              <Ionicons name="search" size={16} color={COLORS.muted} />
              <TextInput
                style={styles.searchInput}
                placeholder="Search room / flat, tenant..."
                placeholderTextColor={COLORS.muted}
                value={search}
                onChangeText={handleSearch}
              />
              {search.length > 0 && (
                <TouchableOpacity onPress={() => { setSearch(''); setFiltered(units); }}>
                  <Ionicons name="close-circle" size={16} color={COLORS.muted} />
                </TouchableOpacity>
              )}
            </View>
            {canManageProperty && <TouchableOpacity
              style={styles.addBtn}
              onPress={() => {
                if (selectedBuildingId) {
                  navigation.navigate('AddEditUnit', { buildingId: selectedBuildingId });
                } else {
                  navigation.navigate('Buildings' as any);
                }
              }}
            >
              <Ionicons name="add-circle" size={22} color={COLORS.primary} />
              <Text style={styles.addText}>
                {selectedBuildingId ? 'Add Room / Flat' : 'Select a property first'}
              </Text>
            </TouchableOpacity>}
            {canManageProperty && <SelectAllRow
              count={multi.count}
              total={filtered.length}
              onSelectAll={() => multi.selectAll(filtered.map(u => u.id))}
              onClear={multi.clear}
            />}
          </View>
        }
        ListEmptyComponent={loading ? <LoadingState /> : (
          <View style={styles.empty}>
            <Ionicons name="home-outline" size={48} color={COLORS.border} />
            <Text style={styles.emptyTitle}>{selectedBuildingId ? 'No rooms / flats yet' : 'Select a property'}</Text>
            <Text style={styles.emptyText}>{selectedBuildingId ? 'Add rooms / flats to this property.' : 'Use the dropdown above.'}</Text>
          </View>
        )}
        renderItem={({ item }) => {
          const isPG = item.building_type === 'pg';
          const isVacant = item.is_vacant;
          const rentLabel = isPG
            ? `${formatCurrency(item.rent_per_bed)} / bed · ${item.total_beds} bed${item.total_beds !== 1 ? 's' : ''}`
            : `${formatCurrency(item.rent_per_bed)} / month`;
          const bedsLabel = isPG ? `${item.active_count}/${item.total_beds} beds occupied` : null;

          // PG: always show sheet (need bed detail + add more tenant)
          // Residential fully occupied: navigate directly to tenant profile
          const handlePress = () => {
            if (isPG || isVacant) {
              setVacantSheet(item);
            } else if (item.tenant_id) {
              navigation.navigate('TenantProfile', { tenantId: item.tenant_id });
            } else {
              setVacantSheet(item);
            }
          };

          return (
            <TouchableOpacity
              style={[styles.card, multi.selected.has(item.id) && styles.cardSelected]}
              onPress={handlePress}
            >
              <View style={{ flex: 1 }}>
                <Text style={styles.unitNum}>{item.unit_number}</Text>
                <Text style={styles.unitType}>{item.unit_type} · {item.furnishing}</Text>
                <Text style={styles.rent}>{rentLabel}</Text>
                {bedsLabel && <Text style={styles.beds}>{bedsLabel}</Text>}
                {isPG && item.active_tenants.map(t => (
                  <Text key={t.id} style={styles.tenantName}>👤 {t.full_name}{t.bed_number ? ` · Bed ${bedLabel(item.bed_labels, t.bed_number)}` : ''}</Text>
                ))}
                {!isPG && !isVacant && item.tenant_name && (
                  <Text style={styles.tenantName}>👤 {item.tenant_name}</Text>
                )}
              </View>

              <View style={styles.right}>
                <View style={[
                  styles.badge,
                  { backgroundColor: isVacant ? COLORS.successLight : COLORS.primaryLight },
                ]}>
                  <Text style={[styles.badgeText, { color: isVacant ? COLORS.success : COLORS.primary }]}>
                    {isVacant
                      ? (isPG && item.total_beds > item.active_count
                          ? `${item.total_beds - item.active_count} bed${item.total_beds - item.active_count > 1 ? 's' : ''} free`
                          : 'Vacant')
                      : (isPG ? `${item.active_count}/${item.total_beds} beds` : 'Occupied')}
                  </Text>
                </View>
                {canManageProperty && <SelectCheckbox checked={multi.selected.has(item.id)} onPress={() => multi.toggle(item.id)} />}
              </View>
            </TouchableOpacity>
          );
        }}
      />

      <DeleteButton count={multi.count} onPress={() => guard(confirmDelete)} busy={deleting} />

      {/* ── Vacant Room / Flat Detail Sheet ── */}
      <Modal
        visible={!!vacantSheet}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setVacantSheet(null)}
      >
        <TouchableOpacity style={styles.sheetOverlay} activeOpacity={1} onPress={() => setVacantSheet(null)}>
          <TouchableOpacity activeOpacity={1} style={styles.sheet}>
            {vacantSheet && (
              <>
                <View style={styles.sheetHandle} />
                <Text style={styles.sheetTitle}>{vacantSheet.unit_number}</Text>
                <Text style={styles.sheetSub}>{vacantSheet.unit_type} · {vacantSheet.furnishing} · {propertyWithType(vacantSheet.building_name, vacantSheet.building_type)}</Text>

                <View style={styles.sheetDivider} />

                {/* Beds / Status row */}
                {vacantSheet.building_type === 'pg' ? (
                  <>
                    <View style={styles.sheetRow}>
                      <Text style={styles.sheetLabel}>Beds</Text>
                      <Text style={styles.sheetValue}>
                        {vacantSheet.total_beds} total · {vacantSheet.active_count} occupied · {vacantSheet.total_beds - vacantSheet.active_count} free
                      </Text>
                    </View>
                    <View style={styles.sheetRow}>
                      <Text style={styles.sheetLabel}>Rent / Bed</Text>
                      <Text style={styles.sheetValue}>{formatCurrency(vacantSheet.rent_per_bed)}</Text>
                    </View>
                    {/* Tenant list for PG */}
                    {vacantSheet.active_tenants.length > 0 && (
                      <View style={{ marginTop: 4 }}>
                        <Text style={[styles.sheetLabel, { marginBottom: 6 }]}>Current Tenants</Text>
                        {vacantSheet.active_tenants.map(t => (
                          <TouchableOpacity
                            key={t.id}
                            style={styles.sheetTenantRow}
                            onPress={() => { setVacantSheet(null); navigation.navigate('TenantProfile', { tenantId: t.id }); }}
                          >
                            <Ionicons name="person-circle-outline" size={18} color={COLORS.primary} />
                            <Text style={styles.sheetTenantName}>{t.full_name}{t.bed_number ? ` · Bed ${bedLabel(vacantSheet.bed_labels, t.bed_number)}` : ''}</Text>
                            <Ionicons name="chevron-forward" size={14} color={COLORS.muted} />
                          </TouchableOpacity>
                        ))}
                      </View>
                    )}
                  </>
                ) : (
                  <>
                    <View style={styles.sheetRow}>
                      <Text style={styles.sheetLabel}>Status</Text>
                      <View style={[styles.badge, { backgroundColor: COLORS.successLight }]}>
                        <Text style={[styles.badgeText, { color: COLORS.success }]}>Vacant</Text>
                      </View>
                    </View>
                    <View style={styles.sheetRow}>
                      <Text style={styles.sheetLabel}>Monthly Rent</Text>
                      <Text style={styles.sheetValue}>{formatCurrency(vacantSheet.rent_per_bed)}</Text>
                    </View>
                  </>
                )}

                <View style={styles.sheetDivider} />

                {/* Add tenant button — only when capacity available */}
                {canAddResidents && (vacantSheet.building_type !== 'pg' || vacantSheet.active_count < vacantSheet.total_beds) && (
                  <TouchableOpacity
                    style={styles.sheetAddBtn}
                    onPress={() => {
                      setVacantSheet(null);
                      navigation.navigate('AddNewTenant', {
                        preselectedBuildingId: vacantSheet.building_id,
                        preselectedUnitId: vacantSheet.id,
                      });
                    }}
                  >
                    <Ionicons name="person-add-outline" size={20} color="#fff" />
                    <Text style={styles.sheetAddText}>
                      {vacantSheet.building_type === 'pg' ? 'Add Bed Resident' : 'Add Resident'}
                    </Text>
                  </TouchableOpacity>
                )}

                <TouchableOpacity style={styles.sheetCancelBtn} onPress={() => setVacantSheet(null)}>
                  <Text style={styles.sheetCancelText}>Close</Text>
                </TouchableOpacity>
              </>
            )}
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>

    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.bg },

  dropdownLabel: { flex: 1, fontSize: 15, fontWeight: '700', color: COLORS.text },

  list: { padding: 16, gap: 10, paddingBottom: 32 },
  searchRow: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    backgroundColor: COLORS.white, borderRadius: 10,
    borderWidth: 1, borderColor: COLORS.border,
    paddingHorizontal: 12, paddingVertical: 10, marginBottom: 8,
  },
  searchInput: { flex: 1, fontSize: 14, color: COLORS.text },
  addBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    backgroundColor: COLORS.primaryLight, padding: 15, borderRadius: 12, marginBottom: 6,
  },
  addText: { color: COLORS.primary, fontWeight: '700', fontSize: 15 },
  card: {
    backgroundColor: COLORS.white, borderRadius: 12, padding: 14,
    flexDirection: 'row', alignItems: 'flex-start', gap: 12,
    shadowColor: '#000', shadowOpacity: 0.05, shadowRadius: 4, elevation: 2,
  },
  cardSelected: { backgroundColor: COLORS.primaryLight },
  unitNum: { fontSize: 16, fontWeight: '700', color: COLORS.text },
  unitType: { fontSize: 12, color: COLORS.muted, marginTop: 2 },
  rent: { fontSize: 13, color: COLORS.primary, fontWeight: '600', marginTop: 4 },
  beds: { fontSize: 11, color: COLORS.muted, marginTop: 2 },
  tenantName: { fontSize: 13, color: COLORS.text, marginTop: 4, fontWeight: '500' },
  right: { alignItems: 'flex-end', gap: 8, marginLeft: 8 },
  badge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 },
  badgeText: { fontSize: 11, fontWeight: '700' },
  empty: { alignItems: 'center', paddingTop: 80, gap: 8 },
  emptyTitle: { fontSize: 18, fontWeight: '700', color: COLORS.text },
  emptyText: { fontSize: 14, color: COLORS.muted },

  // Vacant unit sheet
  sheetOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: COLORS.white, borderTopLeftRadius: 24, borderTopRightRadius: 24,
    padding: 24, paddingBottom: 36,
    shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 16, elevation: 16,
  },
  sheetHandle: { width: 40, height: 4, borderRadius: 2, backgroundColor: COLORS.border, alignSelf: 'center', marginBottom: 20 },
  sheetTitle: { fontSize: 22, fontWeight: '800', color: COLORS.text },
  sheetSub: { fontSize: 14, color: COLORS.muted, marginTop: 4, marginBottom: 16 },
  sheetDivider: { height: 1, backgroundColor: COLORS.border, marginVertical: 12 },
  sheetRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 8 },
  sheetLabel: { fontSize: 14, color: COLORS.muted, fontWeight: '500' },
  sheetValue: { fontSize: 14, fontWeight: '700', color: COLORS.text },
  sheetAddBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10,
    backgroundColor: COLORS.primary, borderRadius: 12, paddingVertical: 15, marginTop: 8,
  },
  sheetAddText: { color: '#fff', fontWeight: '700', fontSize: 16 },
  sheetCancelBtn: { alignItems: 'center', paddingVertical: 14 },
  sheetCancelText: { color: COLORS.muted, fontSize: 15, fontWeight: '600' },
  sheetTenantRow: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    paddingVertical: 9, borderTopWidth: 1, borderTopColor: COLORS.border,
  },
  sheetTenantName: { flex: 1, fontSize: 14, color: COLORS.text, fontWeight: '500' },

  dropdownBox: {
    backgroundColor: COLORS.white,
    borderBottomWidth: 1, borderBottomColor: COLORS.border,
    overflow: 'hidden',
  },
  dropdownTriggerRow: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    paddingHorizontal: 16, paddingVertical: 12,
  },
  dropdownList: { borderTopWidth: 1, borderTopColor: COLORS.border },
  dropdownListItem: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    paddingHorizontal: 16, paddingVertical: 13,
    borderBottomWidth: 1, borderBottomColor: COLORS.border,
  },
  dropdownListItemActive: { backgroundColor: '#EFF6FF' },
  dropdownListItemText: { flex: 1, fontSize: 15, fontWeight: '600', color: COLORS.text },
  dropdownListItemTextActive: { color: COLORS.primary },
});
