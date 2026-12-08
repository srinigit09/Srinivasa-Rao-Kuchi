import React, { useState, useCallback } from 'react';
import LoadingState from '../../components/common/LoadingState';
import { getScreenCache, setScreenCache } from '../../lib/screenCache';
import {
  View, Text, StyleSheet, FlatList, TouchableOpacity, RefreshControl, TextInput,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { useSelectedBuilding } from '../../context/SelectedBuildingContext';
import { COLORS, propertyWithType } from '../../constants';
import { BuildingType } from '../../types';
import { formatMoveIn, formatUnitBed } from '../../utils';
import { AppStackParamList } from '../../navigation/RootNavigator';
import BlueBannerHeader from '../../components/common/BlueBannerHeader';
import { DropdownBackdrop, DROPDOWN_Z, dropdownArrow, PropertyLabel } from '../../components/common/DropdownHelpers';
import { useCloseOnBlur } from '../../hooks/useCloseOnBlur';

type Props = NativeStackScreenProps<AppStackParamList, 'OccupiedTenants'>;

interface OccupiedRow {
  id: string;
  full_name: string;
  phone: string;
  move_in_date: string;
  unit_number: string;
  building_name: string;
  building_type: BuildingType;
  building_id: string;
}

interface BuildingSummary {
  id: string;
  name: string;
  building_type: BuildingType;
}

export default function OccupiedTenantsScreen({ navigation, route }: Props) {
  // Opened from "Move Out / Vacate" on Home: the same resident list, but a tap starts the move-out
  const isMoveOut = route.params?.mode === 'moveout';
  const { user, ownerId } = useAuth();
  const { selectedBuildingId: contextBuildingId, buildings: sharedBuildings } = useSelectedBuilding();

  // Reopening the page starts from what it showed last time, so the list is never blank while it refreshes
  const startBuildingId = contextBuildingId || sharedBuildings[0]?.id || '';
  const cached = getScreenCache<{ rows: OccupiedRow[] }>(`occupied:${ownerId}:${startBuildingId}`);
  const [buildings, setBuildings] = useState<BuildingSummary[]>(sharedBuildings as BuildingSummary[]);
  const [selectedBuildingId, setSelectedBuildingId] = useState<string>(contextBuildingId || sharedBuildings[0]?.id || '');
  const [dropdownOpen, setDropdownOpen] = useState(false);

  const [tenants, setTenants] = useState<OccupiedRow[]>(cached?.rows ?? []);
  const [filtered, setFiltered] = useState<OccupiedRow[]>(cached?.rows ?? []);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(!cached);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    if (!user) return;

    // Load buildings for dropdown
    const { data: bldData } = await supabase
      .from('buildings')
      .select('id, name, building_type')
      .eq('owner_id', ownerId)
      .order('name');

    const blds: BuildingSummary[] = (bldData ?? []).map((b: any) => ({
      id: b.id, name: b.name, building_type: b.building_type,
    }));
    setBuildings(blds);

    const effectiveBuildingId = selectedBuildingId || blds[0]?.id || '';
    if (!selectedBuildingId && blds[0]?.id) {
      setSelectedBuildingId(blds[0].id);
    }

    // The selected property is filtered in the query, so the server's 1,000-row cap applies per property
    const query = supabase
      .from('tenants')
      .select('id, full_name, phone, move_in_date, bed_number, units!inner(unit_number, bed_labels, building_id, buildings(name, building_type))')
      .eq('owner_id', ownerId)
      .eq('is_active', true)
      .match(effectiveBuildingId ? { 'units.building_id': effectiveBuildingId } : {})
      .order('full_name');

    const { data } = await query;

    let rows = (data ?? []).map((t: any) => ({
      id: t.id,
      full_name: t.full_name,
      phone: t.phone,
      move_in_date: t.move_in_date,
      unit_number: formatUnitBed(t.units?.unit_number, t.bed_number, t.units?.buildings?.building_type, t.units?.bed_labels),
      building_name: t.units?.buildings?.name ?? '—',
      building_type: t.units?.buildings?.building_type ?? 'pg',
      building_id: t.units?.building_id ?? '',
    }));

    if (effectiveBuildingId) rows = rows.filter((r: OccupiedRow) => r.building_id === effectiveBuildingId);
    setTenants(rows);
    setFiltered(rows);
    setScreenCache(`occupied:${ownerId}:${effectiveBuildingId}`, { rows });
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
  useCloseOnBlur(() => setDropdownOpen(false));
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const handleSearch = (q: string) => {
    setSearch(q);
    const lower = q.toLowerCase();
    setFiltered(tenants.filter(t =>
      t.full_name.toLowerCase().includes(lower) ||
      t.building_name.toLowerCase().includes(lower) ||
      t.unit_number.toLowerCase().includes(lower) ||
      (t.phone ?? '').includes(q)
    ));
  };

  const selectedBuilding = buildings.find(b => b.id === selectedBuildingId);
  const dropdownLabel = selectedBuilding?.name ?? 'Select Property';

  const bannerSubtitle = loading ? '' : selectedBuilding
    ? `${selectedBuilding.name}  ·  ${tenants.length} active tenant${tenants.length !== 1 ? 's' : ''}`
    : `${tenants.length} active tenant${tenants.length !== 1 ? 's' : ''}`;

  return (
    <View style={styles.container}>
      <DropdownBackdrop visible={dropdownOpen} onPress={() => setDropdownOpen(false)} />
      <BlueBannerHeader
        title={isMoveOut ? 'Move Out / Vacate' : 'Record Payment'}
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
        keyExtractor={t => t.id}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={COLORS.primary} />}
        contentContainerStyle={styles.list}
        ListHeaderComponent={
          <View style={styles.searchRow}>
            <Ionicons name="search" size={16} color={COLORS.muted} />
            <TextInput
              style={styles.searchInput}
              placeholder="Search tenant, room..."
              placeholderTextColor={COLORS.muted}
              value={search}
              onChangeText={handleSearch}
            />
            {search.length > 0 && (
              <TouchableOpacity onPress={() => { setSearch(''); setFiltered(tenants); }}>
                <Ionicons name="close-circle" size={16} color={COLORS.muted} />
              </TouchableOpacity>
            )}
          </View>
        }
        ListEmptyComponent={loading ? <LoadingState /> : (
          <View style={styles.empty}>
            <Ionicons name="people-outline" size={48} color={COLORS.border} />
            <Text style={styles.emptyTitle}>No active tenants</Text>
            <Text style={styles.emptyText}>Add tenants to occupied rooms / flats.</Text>
          </View>
        )}
        renderItem={({ item }) => (
          <TouchableOpacity
            style={styles.card}
            onPress={() => (isMoveOut
              ? navigation.navigate('MoveOut', { tenantId: item.id })
              : navigation.navigate('RecordPayment', { tenantId: item.id }))}
          >
            <View style={styles.avatar}>
              <Text style={styles.avatarText}>{item.full_name[0].toUpperCase()}</Text>
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.name}>{item.full_name}</Text>
              <Text style={styles.meta}>
                {item.building_type === 'pg' ? '🏨' : '🏠'} {propertyWithType(item.building_name, item.building_type)} · {item.unit_number}
              </Text>
              <Text style={styles.meta}>📞 {item.phone}</Text>
              <Text style={styles.meta}>{formatMoveIn(item.move_in_date)}</Text>
            </View>
            {!isMoveOut && (
              <TouchableOpacity
                style={styles.historyBtn}
                onPress={() => navigation.navigate('PaymentHistory', { tenantId: item.id })}
              >
                <Ionicons name="time-outline" size={14} color={COLORS.primary} />
                <Text style={styles.historyText}>History</Text>
              </TouchableOpacity>
            )}
            <Ionicons name="chevron-forward" size={18} color={COLORS.muted} />
          </TouchableOpacity>
        )}
      />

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
  card: {
    backgroundColor: COLORS.white, borderRadius: 12, padding: 14,
    flexDirection: 'row', alignItems: 'center', gap: 12,
    shadowColor: '#000', shadowOpacity: 0.05, shadowRadius: 4, elevation: 2,
    borderLeftWidth: 3, borderLeftColor: COLORS.success,
  },
  avatar: {
    width: 44, height: 44, borderRadius: 22,
    backgroundColor: COLORS.primaryLight, alignItems: 'center', justifyContent: 'center',
  },
  avatarText: { fontSize: 18, fontWeight: '700', color: COLORS.primary },
  name: { fontSize: 15, fontWeight: '700', color: COLORS.text },
  meta: { fontSize: 12, color: COLORS.muted, marginTop: 2 },
  historyBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    backgroundColor: COLORS.primaryLight, paddingHorizontal: 8, paddingVertical: 6, borderRadius: 8,
  },
  historyText: { color: COLORS.primary, fontSize: 12, fontWeight: '600' },
  empty: { alignItems: 'center', paddingTop: 80, gap: 8 },
  emptyTitle: { fontSize: 18, fontWeight: '700', color: COLORS.text },
  emptyText: { fontSize: 14, color: COLORS.muted },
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
