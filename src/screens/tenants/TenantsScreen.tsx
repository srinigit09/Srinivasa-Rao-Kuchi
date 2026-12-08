import React, { useState, useCallback, useRef } from 'react';
import LoadingState from '../../components/common/LoadingState';
import { getScreenCache, setScreenCache } from '../../lib/screenCache';
import {
  View, Text, StyleSheet, FlatList, TouchableOpacity, TextInput, RefreshControl,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RouteProp } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { useSelectedBuilding } from '../../context/SelectedBuildingContext';
import { COLORS, statusLabel, propertyWithType } from '../../constants';
import { Tenant, BuildingType } from '../../types';
import { AppStackParamList } from '../../navigation/RootNavigator';
import { formatMoveIn, showAlert, openWhatsApp, buildReminderMessage, formatUnitBed, ownerUpiDetails } from '../../utils';
import BlueBannerHeader from '../../components/common/BlueBannerHeader';
import { DropdownBackdrop, DROPDOWN_Z, dropdownArrow, PropertyLabel } from '../../components/common/DropdownHelpers';
import { SelectCheckbox, SelectAllRow, SelectionActionBar, listBottomPad } from '../../components/common/SelectionBar';
import { useWriteGuard } from '../../components/common/SubscribeGuard';
import { usePermissions } from '../../hooks/usePermissions';
import { useCloseOnBlur } from '../../hooks/useCloseOnBlur';
import { useMultiSelect } from '../../hooks/useMultiSelect';
import { deleteTenants } from '../../lib/bulkDelete';

type Props = {
  navigation: NativeStackNavigationProp<AppStackParamList>;
  route: RouteProp<AppStackParamList, 'Tenants'>;
};

interface BuildingSummary {
  id: string;
  name: string;
  building_type: BuildingType;
}

export default function TenantsScreen({ navigation, route }: Props) {
  const { user, profile, ownerId, team } = useAuth();
  const { canManageResidents, canRecordPayments } = usePermissions();
  const { selectedBuildingId: contextBuildingId, buildings: sharedBuildings } = useSelectedBuilding();

  // Reopening the page starts from what it showed last time, so the list is never blank while it refreshes
  const startBuildingId = contextBuildingId || sharedBuildings[0]?.id || '';
  const cached = getScreenCache<{ tenants: Tenant[]; rentState: Record<string, { label: 'Paid' | 'Partial' | 'Due'; outstanding: number }> }>(`tenants:${ownerId}:${startBuildingId}`);
  const [buildings, setBuildings] = useState<BuildingSummary[]>(sharedBuildings as BuildingSummary[]);
  const [selectedBuildingId, setSelectedBuildingId] = useState<string>(contextBuildingId || sharedBuildings[0]?.id || '');
  const [dropdownOpen, setDropdownOpen] = useState(false);
  // Track the last preselectedBuildingId we applied — only re-apply when it changes
  const appliedPreselectedRef = useRef<string>('');
  const [filterType, setFilterType] = useState<'ALL' | 'tenant' | 'owner_occupant' | 'guest'>('ALL');

  const [tenants, setTenants] = useState<Tenant[]>(cached?.tenants ?? []);
  const [filtered, setFiltered] = useState<Tenant[]>(cached?.tenants ?? []);
  const [search, setSearch] = useState('');
  // load() is memoised on the property only, so it reads the live search / filter through refs
  const searchRef = useRef('');
  searchRef.current = search;
  const filterTypeRef = useRef<'ALL' | 'tenant' | 'owner_occupant' | 'guest'>('ALL');
  filterTypeRef.current = filterType;
  const [loading, setLoading] = useState(!cached);
  const [refreshing, setRefreshing] = useState(false);
  const multi = useMultiSelect();
  const [deleting, setDeleting] = useState(false);
  const guard = useWriteGuard();
  // This month's rent state per resident: Paid / Partial / Due (no record yet = Due)
  const [rentState, setRentState] = useState<Record<string, { label: 'Paid' | 'Partial' | 'Due'; outstanding: number }>>(cached?.rentState ?? {});

  const load = useCallback(async (forceBuildingId?: string) => {
    if (!user) return;

    // Load buildings for filter dropdown
    const { data: bldData } = await supabase
      .from('buildings')
      .select('id, name, building_type')
      .eq('owner_id', ownerId)
      .order('name');

    const blds: BuildingSummary[] = (bldData ?? []).map((b: any) => ({
      id: b.id, name: b.name, building_type: b.building_type,
    }));
    setBuildings(blds);

    // Determine which building to show:
    // 1. forceBuildingId (from route params when screen is focused)
    // 2. existing selectedBuildingId if still valid
    // 3. first building
    let activeBuildingId = forceBuildingId ?? '';
    if (!activeBuildingId) {
      activeBuildingId = selectedBuildingId && blds.find(b => b.id === selectedBuildingId)
        ? selectedBuildingId
        : (blds[0]?.id ?? '');
    }

    if (activeBuildingId !== selectedBuildingId) {
      setSelectedBuildingId(activeBuildingId);
    }

    // The selected property is filtered in the query, so the server's 1,000-row cap applies per property
    const { data } = await supabase
      .from('tenants')
      .select(`*, units!inner(unit_number, bed_labels, rent_per_bed, monthly_maintenance, building_id, buildings(name, building_type, monthly_maintenance_charge))`)
      .eq('owner_id', ownerId)
      .eq('is_active', true)
      .match(activeBuildingId ? { 'units.building_id': activeBuildingId } : {})
      .order('full_name');

    let enriched = (data ?? []).map((t: any) => ({
      ...t,
      unit_number: t.units?.unit_number ?? '—',
      building_name: t.units?.buildings?.name ?? '—',
      building_id: t.units?.building_id,
      building_type: t.units?.buildings?.building_type,
      bed_labels: t.units?.bed_labels,
      rent_per_bed: t.units?.rent_per_bed,
      monthly_maintenance: t.units?.monthly_maintenance,
      building_maintenance: t.units?.buildings?.monthly_maintenance_charge,
    }));

    if (activeBuildingId) {
      enriched = enriched.filter((t: any) => t.building_id === activeBuildingId);
    }

    // This month's payment records -> status chip. Months are stored as the 1st; a range also catches older rows.
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const first = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-01`;
    const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    const nextFirst = `${next.getFullYear()}-${pad(next.getMonth() + 1)}-01`;
    // Filtered to the selected property through the resident's room, so a long id list is not sent
    const { data: payData } = await supabase
      .from('payments')
      .select('tenant_id, amount_paid, advance_paid, outstanding, tenants!inner(units!inner(building_id))')
      .eq('owner_id', ownerId)
      .match(activeBuildingId ? { 'tenants.units.building_id': activeBuildingId } : {})
      .gte('payment_month', first)
      .lt('payment_month', nextFirst);
    const agg: Record<string, { paid: number; outstanding: number }> = {};
    (payData ?? []).forEach((p: any) => {
      const a = agg[p.tenant_id] ?? { paid: 0, outstanding: 0 };
      a.paid += (p.amount_paid ?? 0) + (p.advance_paid ?? 0);
      a.outstanding += p.outstanding ?? 0;
      agg[p.tenant_id] = a;
    });
    const state: Record<string, { label: 'Paid' | 'Partial' | 'Due'; outstanding: number }> = {};
    enriched.forEach((t: any) => {
      const a = agg[t.id];
      state[t.id] = !a ? { label: 'Due', outstanding: 0 }
        : a.outstanding <= 0 ? { label: 'Paid', outstanding: 0 }
        : a.paid > 0 ? { label: 'Partial', outstanding: a.outstanding }
        : { label: 'Due', outstanding: a.outstanding };
    });
    setRentState(state);
    setScreenCache(`tenants:${ownerId}:${activeBuildingId}`, { tenants: enriched, rentState: state });

    setTenants(enriched);
    applyFilters(enriched, searchRef.current, filterTypeRef.current);
    setLoading(false);
  }, [user, selectedBuildingId]);

  const applyFilters = (list: Tenant[], q: string, fType: 'ALL' | 'tenant' | 'owner_occupant' | 'guest') => {
    let result = list;
    if (fType !== 'ALL') {
      result = result.filter(t => (t.resident_type ?? 'tenant') === fType);
    }
    if (q.trim()) {
      const lower = q.toLowerCase();
      result = result.filter(t =>
        t.full_name.toLowerCase().includes(lower) ||
        (t.phone ?? '').includes(q) ||
        (t.unit_number ?? '').toLowerCase().includes(lower) ||
        (t.building_name ?? '').toLowerCase().includes(lower)
      );
    }
    setFiltered(result);
  };

  // Apply context building only on the very first focus (unless a fresh preselected
  // building is passed from Dashboard). After first apply, the user's own selection
  // in this screen takes precedence — Dashboard refreshes must not override it.
  const appliedContextRef = React.useRef(false);
  useFocusEffect(useCallback(() => {
    const preselected = (route.params as any)?.preselectedBuildingId;
    if (preselected && appliedPreselectedRef.current !== preselected) {
      // Fresh navigation from Dashboard with a specific building
      appliedPreselectedRef.current = preselected;
      load(preselected);
    } else if (!appliedContextRef.current && contextBuildingId && contextBuildingId !== selectedBuildingId) {
      // First-time sync with Dashboard context
      appliedContextRef.current = true;
      setSelectedBuildingId(contextBuildingId);
      load(contextBuildingId);
    } else {
      load();
    }
  }, [load, route.params]));
  // Leaving the screen closes the dropdown and ends selection mode
  // Also clears the search box and type filter, so the list is fresh next time
  useCloseOnBlur(() => {
    setDropdownOpen(false);
    multi.clear();
    searchRef.current = '';
    filterTypeRef.current = 'ALL';
    setSearch('');
    setFilterType('ALL');
    setFiltered(tenants);
  });

  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const confirmDelete = () => {
    const ids = Array.from(multi.selected);
    if (ids.length === 0) return;
    showAlert(
      `Delete ${ids.length} resident${ids.length > 1 ? 's' : ''}?`,
      'Their payment records are deleted too, and their rooms / flats are freed. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete', style: 'destructive',
          onPress: async () => {
            setDeleting(true);
            const err = await deleteTenants(ids);
            setDeleting(false);
            if (err) { showAlert('Error', err); return; }
            multi.clear();
            load();
          },
        },
      ],
    );
  };

  // Delete a single resident from its card
  const deleteOne = (item: { id: string; full_name: string }) => guard(() => {
    showAlert(
      `Delete ${item.full_name}?`,
      'Their payment records are deleted too, and their room / flat is freed. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete', style: 'destructive',
          onPress: async () => {
            const err = await deleteTenants([item.id]);
            if (err) { showAlert('Error', err); return; }
            load();
          },
        },
      ],
    );
  });


  // WhatsApp rent / maintenance reminder for one resident
  const sendReminder = (t: any) => {
    const now = new Date();
    const baseDue = t.resident_type === 'owner_occupant'
      ? (t.monthly_maintenance ?? t.building_maintenance ?? 0)
      : (t.rent_override ?? t.rent_per_bed ?? 0);
    // a partly paid month asks only for what is still due
    const due = rentState[t.id]?.outstanding > 0 ? rentState[t.id].outstanding : baseDue;
    openWhatsApp(t.phone, buildReminderMessage({
      tenantName: t.full_name,
      buildingName: t.building_name ?? '',
      unitNumber: t.unit_number ?? '',
      month: `${now.toLocaleString('default', { month: 'long' })} ${now.getFullYear()}`,
      amountDue: due,
      ...ownerUpiDetails(profile, team),
    }));
  };

  const selectedIds = Array.from(multi.selected);

  // One ticked: open that reminder. Several: WhatsApp can only open one chat at a time,
  // so step through them with a "Next" prompt.
  const remindSelected = () => {
    const list = filtered.filter(t => multi.selected.has(t.id));
    const step = (i: number) => {
      sendReminder(list[i]);
      if (i + 1 < list.length) {
        showAlert(
          `Reminder opened for ${list[i].full_name}`,
          `Next: ${list[i + 1].full_name} (${i + 2} of ${list.length})`,
          [
            { text: 'Stop', style: 'cancel' },
            { text: 'Next', onPress: () => step(i + 1) },
          ],
        );
      }
    };
    if (list.length > 0) step(0);
  };

  const handleSearch = (q: string) => {
    setSearch(q);
    applyFilters(tenants, q, filterType);
  };

  const handleTypeFilter = (type: 'ALL' | 'tenant' | 'owner_occupant' | 'guest') => {
    setFilterType(type);
    applyFilters(tenants, search, type);
  };

  const handleBuildingSelect = (id: string) => {
    if (id !== selectedBuildingId) setLoading(true);
    setSelectedBuildingId(id);
    setDropdownOpen(false);
    // Reload for newly selected building
    load(id);
  };

  const selectedBuilding = buildings.find(b => b.id === selectedBuildingId);
  const dropdownLabel = selectedBuilding?.name ?? 'Select Property / Community';

  const bannerSubtitle = loading ? '' : `${filtered.length} active resident${filtered.length !== 1 ? 's' : ''}`;

  return (
    <View style={styles.container}>
      <DropdownBackdrop visible={dropdownOpen} onPress={() => setDropdownOpen(false)} />
      <BlueBannerHeader
        title="Residents"
        subtitle={bannerSubtitle}
        onBack={() => navigation.navigate('Tabs' as any)}
      />

      {/* Property selector — single box, expands in-place */}
      <View style={[styles.dropdownBox, { zIndex: DROPDOWN_Z }]}>
        <TouchableOpacity style={styles.dropdownTriggerRow} onPress={() => { if (buildings.length > 0) setDropdownOpen(v => !v); }} activeOpacity={0.8}>
          <Ionicons name="business" size={16} color={COLORS.primary} />
          <PropertyLabel name={dropdownLabel} type={selectedBuilding?.building_type} nameStyle={styles.dropdownLabel} />
          <Ionicons name={dropdownArrow(dropdownOpen, buildings.length > 0)} size={16} color={COLORS.muted} />
        </TouchableOpacity>
        {dropdownOpen && (
          <View style={styles.dropdownList}>
            {buildings.map(b => (
              <TouchableOpacity
                key={b.id}
                style={[styles.dropdownListItem, selectedBuildingId === b.id && styles.dropdownListItemActive]}
                onPress={() => handleBuildingSelect(b.id)}
              >
                <Ionicons name="business-outline" size={16} color={selectedBuildingId === b.id ? COLORS.primary : COLORS.muted} />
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

      {/* Resident Type Segmented Filter (All, Tenants, Owners, Guests) */}
      <View style={styles.segmentRow}>
        <TouchableOpacity
          style={[styles.segmentBtn, filterType === 'ALL' && styles.segmentBtnActive]}
          onPress={() => handleTypeFilter('ALL')}
        >
          <Text style={[styles.segmentText, filterType === 'ALL' && styles.segmentTextActive]}>
            All ({tenants.length})
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.segmentBtn, filterType === 'tenant' && styles.segmentBtnActive]}
          onPress={() => handleTypeFilter('tenant')}
        >
          <Text style={[styles.segmentText, filterType === 'tenant' && styles.segmentTextActive]}>
            👤 Tenants
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.segmentBtn, filterType === 'owner_occupant' && styles.segmentBtnActive]}
          onPress={() => handleTypeFilter('owner_occupant')}
        >
          <Text style={[styles.segmentText, filterType === 'owner_occupant' && styles.segmentTextActive]}>
            👑 Owners
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.segmentBtn, filterType === 'guest' && styles.segmentBtnActive]}
          onPress={() => handleTypeFilter('guest')}
        >
          <Text style={[styles.segmentText, filterType === 'guest' && styles.segmentTextActive]}>
            🏖️ Guests
          </Text>
        </TouchableOpacity>
      </View>

      <FlatList
        data={filtered}
        keyExtractor={t => t.id}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        contentContainerStyle={[styles.list, listBottomPad(multi.count)]}
        extraData={multi.selected}
        ListHeaderComponent={
          <View>
            <View style={styles.searchRow}>
              <Ionicons name="search" size={18} color={COLORS.muted} style={styles.searchIcon} />
              <TextInput
                style={styles.searchInput}
                placeholder="Search resident name, room, phone..."
                placeholderTextColor={COLORS.muted}
                value={search}
                onChangeText={handleSearch}
              />
              {search.length > 0 && (
                <TouchableOpacity onPress={() => handleSearch('')} style={{ paddingRight: 10 }}>
                  <Ionicons name="close-circle" size={16} color={COLORS.muted} />
                </TouchableOpacity>
              )}
            </View>
            <TouchableOpacity
              style={styles.addBtn}
              onPress={() => navigation.navigate('AddNewTenant', { preselectedBuildingId: selectedBuildingId })}
            >
              <Ionicons name="person-add" size={18} color={COLORS.primary} />
              <Text style={styles.addText}>Add New Resident / Tenant</Text>
            </TouchableOpacity>
            <SelectAllRow
              count={multi.count}
              total={filtered.length}
              onSelectAll={() => multi.selectAll(filtered.map(t => t.id))}
              onClear={multi.clear}
            />
          </View>
        }
        ListEmptyComponent={loading ? <LoadingState /> : (
          <View style={styles.empty}>
            <Text style={styles.emptyIcon}>👤</Text>
            <Text style={styles.emptyTitle}>No residents found</Text>
            <Text style={styles.emptyText}>{search ? 'Try a different search query.' : 'Add your first tenant or resident.'}</Text>
          </View>
        )}
        renderItem={({ item }) => {
          const isOwner = item.resident_type === 'owner_occupant';
          const isGuest = item.resident_type === 'guest';
          const isSelected = multi.selected.has(item.id);
          return (
            <View style={[styles.card, isSelected && styles.cardSelected]}>
              {/* Tapping the resident opens the resident's details */}
              <View style={styles.cardTop}>
                <TouchableOpacity
                  style={styles.cardMain}
                  onPress={() => navigation.navigate('TenantProfile', { tenantId: item.id })}
                  activeOpacity={0.7}
                >
                  <View style={[styles.avatar, isOwner ? styles.avatarOwner : isGuest ? styles.avatarGuest : null]}>
                    <Text style={[styles.avatarText, isOwner ? styles.avatarTextOwner : isGuest ? styles.avatarTextGuest : null]}>
                      {item.full_name ? item.full_name[0].toUpperCase() : 'U'}
                    </Text>
                  </View>
                  <View style={styles.cardBody}>
                    <View style={styles.nameRow}>
                      <Text style={styles.name}>{item.full_name}</Text>
                      <View style={[styles.typeBadge, isOwner ? styles.ownerBadge : isGuest ? styles.guestBadge : styles.tenantBadge]}>
                        <Text style={isOwner ? styles.ownerBadgeText : isGuest ? styles.guestBadgeText : styles.tenantBadgeText}>
                          {isOwner ? '👑 Owner' : isGuest ? '🏖️ Guest' : 'Tenant'}
                        </Text>
                      </View>
                    </View>
                    <Text style={styles.meta}>
                      📍 {propertyWithType(item.building_name, item.building_type)} · Room / Flat {formatUnitBed(item.unit_number, item.bed_number, item.building_type, (item as any).bed_labels)}
                    </Text>
                    <Text style={styles.meta}>📞 {item.phone} · {formatMoveIn(item.move_in_date)}</Text>
                  </View>
                </TouchableOpacity>
                <View style={styles.cardActions}>
                  {/* This month's rent: Paid / Partially Paid / Due, just before the edit icon */}
                  {(() => {
                    const label = rentState[item.id]?.label ?? 'Due';
                    const c = label === 'Paid' ? COLORS.success : label === 'Partial' ? COLORS.warning : COLORS.danger;
                    const chipStyle = [styles.statusChip, { backgroundColor: c + '1A', borderColor: c + '55' }];
                    // Due / Partial link to Record Payment (for roles that may record payments); Paid is just a label
                    if (label !== 'Paid' && canRecordPayments) {
                      return (
                        <TouchableOpacity
                          style={chipStyle}
                          hitSlop={4}
                          onPress={() => guard(() => navigation.navigate('RecordPayment', { tenantId: item.id }))}
                          accessibilityRole="link"
                          accessibilityLabel={`Record payment for ${item.full_name}`}
                        >
                          <Text style={[styles.statusChipText, { color: c, textDecorationLine: 'underline' }]}>{statusLabel(label)}</Text>
                        </TouchableOpacity>
                      );
                    }
                    return (
                      <View style={chipStyle}>
                        <Text style={[styles.statusChipText, { color: c }]}>{statusLabel(label)}</Text>
                      </View>
                    );
                  })()}
                  {canManageResidents && (
                    <>
                      <TouchableOpacity
                        style={styles.iconBtn}
                        onPress={() => guard(() => navigation.navigate('EditTenant', { tenantId: item.id }))}
                        hitSlop={4}
                      >
                        <Ionicons name="pencil-outline" size={18} color={COLORS.primary} />
                      </TouchableOpacity>
                      <TouchableOpacity style={styles.iconBtn} onPress={() => deleteOne(item)} hitSlop={4}>
                        <Ionicons name="trash-outline" size={18} color={COLORS.danger} />
                      </TouchableOpacity>
                    </>
                  )}
                  <SelectCheckbox checked={isSelected} onPress={() => multi.toggle(item.id)} />
                </View>
              </View>

            </View>
          );
        }}
      />

      <SelectionActionBar
        count={multi.count}
        busy={deleting}
        onDelete={() => guard(confirmDelete)}
        canDelete={canManageResidents}
        actions={[
          { key: 'history', icon: 'time-outline', label: 'History', disabled: multi.count !== 1, onPress: () => navigation.navigate('PaymentHistory', { tenantId: selectedIds[0] }) },
          { key: 'reminder', icon: 'logo-whatsapp', label: 'Reminder', color: '#25D366', onPress: remindSelected },
          { key: 'moveout', icon: 'exit-outline', label: 'Move Out', color: COLORS.danger, disabled: multi.count !== 1 || !canManageResidents, onPress: () => guard(() => navigation.navigate('MoveOut', { tenantId: selectedIds[0] })) },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.bg },
  dropdownLabel: { flex: 1, fontSize: 14, fontWeight: '700', color: COLORS.text },
  segmentRow: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: COLORS.white,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    gap: 8,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: COLORS.surface,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  segmentBtnActive: {
    backgroundColor: COLORS.primaryLight,
    borderColor: COLORS.primary,
  },
  segmentText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.muted,
  },
  segmentTextActive: {
    color: COLORS.primary,
    fontWeight: '700',
  },
  list: { padding: 16, gap: 10, paddingBottom: 32 },
  searchRow: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: COLORS.white,
    borderRadius: 10, borderWidth: 1, borderColor: COLORS.border, marginBottom: 10,
  },
  searchIcon: { paddingLeft: 12 },
  searchInput: { flex: 1, padding: 12, fontSize: 14, color: COLORS.text },
  addBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    backgroundColor: COLORS.white, padding: 14, borderRadius: 10, marginBottom: 6,
    borderWidth: 1.5, borderColor: COLORS.primary, borderStyle: 'dashed',
  },
  addText: { color: COLORS.primary, fontWeight: '700', fontSize: 14 },
  card: {
    backgroundColor: COLORS.white, borderRadius: 12, padding: 12,
    borderWidth: 1, borderColor: COLORS.border,
  },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  cardMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12 },
  cardSelected: { backgroundColor: COLORS.primaryLight, borderColor: COLORS.primary },
  avatar: {
    width: 44, height: 44, borderRadius: 22,
    backgroundColor: COLORS.primaryLight, alignItems: 'center', justifyContent: 'center',
  },
  avatarOwner: {
    backgroundColor: '#FEF3C7',
  },
  avatarText: { fontSize: 18, fontWeight: '700', color: COLORS.primary },
  avatarTextOwner: { color: '#B45309' },
  cardBody: { flex: 1 },
  cardActions: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  iconBtn: { padding: 8, borderRadius: 8, backgroundColor: COLORS.surface },
  statusChip: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 10, borderWidth: 1 },
  statusChipText: { fontSize: 11, fontWeight: '700' },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  name: { fontSize: 15, fontWeight: '700', color: COLORS.text },
  typeBadge: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 },
  tenantBadge: { backgroundColor: COLORS.primaryLight },
  tenantBadgeText: { fontSize: 10, fontWeight: '700', color: COLORS.primary },
  ownerBadge: { backgroundColor: '#FEF3C7' },
  ownerBadgeText: { fontSize: 10, fontWeight: '700', color: '#B45309' },
  avatarGuest: { backgroundColor: '#E0E7FF' },
  avatarTextGuest: { color: '#4338CA' },
  guestBadge: { backgroundColor: '#E0E7FF' },
  guestBadgeText: { fontSize: 10, fontWeight: '700', color: '#4338CA' },
  meta: { fontSize: 12, color: COLORS.muted, marginTop: 2 },
  empty: { alignItems: 'center', paddingTop: 60, gap: 8 },
  emptyIcon: { fontSize: 44 },
  emptyTitle: { fontSize: 16, fontWeight: '700', color: COLORS.text },
  emptyText: { fontSize: 13, color: COLORS.muted },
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
  dropdownListItemText: { flex: 1, fontSize: 14, fontWeight: '600', color: COLORS.text },
  dropdownListItemTextActive: { color: COLORS.primary },
});
