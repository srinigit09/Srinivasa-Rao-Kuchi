import React, { useState, useCallback, useEffect } from 'react';
import LoadingState from '../../components/common/LoadingState';
import {
  View, Text, StyleSheet, FlatList, TouchableOpacity, RefreshControl,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { useSelectedBuilding } from '../../context/SelectedBuildingContext';
import { COLORS, PROPERTY_TYPES } from '../../constants';
import { Building, BuildingType } from '../../types';
import { AppStackParamList } from '../../navigation/RootNavigator';
import BlueBannerHeader from '../../components/common/BlueBannerHeader';
import { useWriteGuard } from '../../components/common/SubscribeGuard';
import { usePermissions } from '../../hooks/usePermissions';
import { showAlert } from '../../utils';
import { SelectCheckbox, SelectAllRow, DeleteButton, listBottomPad } from '../../components/common/SelectionBar';
import { useCloseOnBlur } from '../../hooks/useCloseOnBlur';
import { useMultiSelect } from '../../hooks/useMultiSelect';
import { deleteBuildings } from '../../lib/bulkDelete';

type Props = { navigation: NativeStackNavigationProp<AppStackParamList> };

const getPropertyMeta = (type: BuildingType) => {
  return PROPERTY_TYPES.find(p => p.id === type) ?? {
    id: type,
    label: type,
    icon: 'business',
    badge: '🏢 Property',
  };
};

export default function BuildingsScreen({ navigation }: Props) {
  const { user, ownerId } = useAuth();
  const guard = useWriteGuard();
  const { canManageProperty } = usePermissions();
  const { setBuildings: setSharedBuildings } = useSelectedBuilding();
  const [buildings, setBuildings] = useState<Building[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [loading, setLoading] = useState(true);
  const multi = useMultiSelect();
  const [deleting, setDeleting] = useState(false);


  const load = useCallback(async () => {
    if (!user) return;
    const { data } = await supabase
      .from('buildings')
      .select(`id, name, address, building_type, society_name, monthly_maintenance_charge, created_at, units(id, is_vacant, total_beds, tenants(id, is_active))`)
      .eq('owner_id', ownerId)
      .order('created_at', { ascending: true });

    const enriched = (data ?? []).map((b: any) => {
      const units = b.units ?? [];
      const isPG = b.building_type === 'pg';
      let totalCapacity = 0;
      let occupiedCount = 0;
      if (isPG) {
        // For PG: capacity = sum of total_beds, occupied = active tenants across all units
        units.forEach((u: any) => {
          totalCapacity += u.total_beds ?? 1;
          occupiedCount += (u.tenants ?? []).filter((t: any) => t.is_active).length;
        });
      } else {
        totalCapacity = units.length;
        occupiedCount = units.filter((u: any) => !u.is_vacant).length;
      }
      return {
        ...b,
        total_units: units.length,
        vacant_units: Math.max(0, totalCapacity - occupiedCount),
        _totalCapacity: totalCapacity,
        _occupiedCount: occupiedCount,
      };
    });
    setBuildings(enriched);
    setSharedBuildings(enriched.map((b: any) => ({ id: b.id, name: b.name, building_type: b.building_type })));
    setLoading(false);
  }, [user]);

  // Fetch once as soon as the tab is built (while another tab is showing), so the counts are already
  // there the first time this tab is opened. Each later visit still refreshes quietly.
  useEffect(() => { load(); }, [load]);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  // Leaving the tab ends selection mode
  useCloseOnBlur(() => multi.clear());
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const confirmDeleteSelected = () => {
    const ids = Array.from(multi.selected);
    if (ids.length === 0) return;
    showAlert(
      `Delete ${ids.length} propert${ids.length > 1 ? 'ies' : 'y'}?`,
      'All rooms / flats, residents and payment records of the selected properties are deleted too. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete', style: 'destructive',
          onPress: async () => {
            setDeleting(true);
            const err = await deleteBuildings(ids);
            setDeleting(false);
            if (err) { showAlert('Error', err); return; }
            multi.clear();
            load();
          },
        },
      ],
    );
  };

  const deleteBuilding = (id: string) => guard(() => confirmDeleteBuilding(id));
  const confirmDeleteBuilding = async (id: string) => {
    showAlert('Delete Property', 'This will also delete all rooms / flats and occupant data. Are you sure?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete', style: 'destructive',
        onPress: async () => {
          const err = await deleteBuildings([id]);
          if (err) { showAlert('Error', err); return; }
          load();
        },
      },
    ]);
  };

  const totalUnits  = buildings.reduce((s, b) => s + (b.total_units  ?? 0), 0);
  const totalVacant = buildings.reduce((s, b) => s + (b.vacant_units ?? 0), 0);

  return (
    <View style={styles.container}>
      <BlueBannerHeader
        title="Properties & Societies"
        subtitle={loading ? '' : `${buildings.length} propert${buildings.length !== 1 ? 'ies' : 'y'}  ·  ${totalUnits} rooms / flats  ·  ${totalVacant} vacant`}
        onBack={navigation.canGoBack() ? () => navigation.goBack() : undefined}
      />

      <FlatList
        data={buildings}
        keyExtractor={b => b.id}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        contentContainerStyle={[styles.list, listBottomPad(multi.count)]}
        extraData={multi.selected}
        ListHeaderComponent={
          <View>
            {canManageProperty && (
              <TouchableOpacity
                style={styles.addBtn}
                onPress={() => navigation.navigate('AddEditBuilding', {})}
              >
                <Ionicons name="add-circle" size={22} color={COLORS.primary} />
                <Text style={styles.addText}>Add New Property / Society</Text>
              </TouchableOpacity>
            )}
            {canManageProperty && <SelectAllRow
              count={multi.count}
              total={buildings.length}
              onSelectAll={() => multi.selectAll(buildings.map(b => b.id))}
              onClear={multi.clear}
            />}
          </View>
        }
        ListEmptyComponent={loading ? <LoadingState /> :
          <View style={styles.empty}>
            <Text style={styles.emptyIcon}>🏡</Text>
            <Text style={styles.emptyTitle}>No properties added yet</Text>
            <Text style={styles.emptyText}>Add PG/Hostels, Standalone Apartments, Gated Communities, Houses or Commercial Properties.</Text>
          </View>
        }
        renderItem={({ item }) => {
          const meta = getPropertyMeta(item.building_type);
          const isSelected = multi.selected.has(item.id);
          return (
            <TouchableOpacity
              style={[styles.card, isSelected && styles.cardSelected]}
              onPress={() => navigation.navigate('BuildingDetail', { buildingId: item.id })}
            >
              <View style={styles.cardHeader}>
                <View style={styles.cardLeft}>
                  {/* Name on its own full-width line, badge underneath, so the name is never squeezed out */}
                  <Text style={styles.cardName}>{item.name}</Text>
                  <View style={styles.badgeRow}><Tag label={meta.badge} color={COLORS.primary} /></View>
                  {item.society_name ? (
                    <Text style={styles.societyName}>🏛️ {item.society_name}</Text>
                  ) : null}
                  {item.address ? <Text style={styles.cardAddress}>{item.address}</Text> : null}

                  <View style={styles.tags}>
                    <Tag label={`${item.total_units ?? 0} rooms / flats`} />
                    {(item.total_units ?? 0) === 0 ? (
                        <Tag label="No Rooms / Flats Added" color={COLORS.muted} />
                      ) : ((item as any)._totalCapacity ?? 0) === 0 ? (
                        <Tag label="No Capacity" color={COLORS.muted} />
                      ) : (item.vacant_units ?? 0) > 0 ? (
                        <Tag label={`${item.vacant_units} vacant`} color={COLORS.warning} />
                      ) : (
                        <Tag label="Fully Occupied" color={COLORS.success} />
                      )}
                    {item.monthly_maintenance_charge && item.monthly_maintenance_charge > 0 ? (
                      <Tag label={`₹${item.monthly_maintenance_charge}/mo Maint`} color={COLORS.accent} />
                    ) : null}
                  </View>
                </View>

                {canManageProperty && <View style={styles.cardRight}>
                  <TouchableOpacity
                    onPress={() => navigation.navigate('AddEditBuilding', { buildingId: item.id })}
                    style={styles.iconBtn}
                  >
                    <Ionicons name="pencil-outline" size={18} color={COLORS.primary} />
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => deleteBuilding(item.id)} style={styles.iconBtn}>
                    <Ionicons name="trash-outline" size={18} color={COLORS.danger} />
                  </TouchableOpacity>
                  <View style={styles.checkWrap}>
                    <SelectCheckbox checked={isSelected} onPress={() => multi.toggle(item.id)} />
                  </View>
                </View>}
              </View>
            </TouchableOpacity>
          );
        }}
      />

      <DeleteButton count={multi.count} onPress={() => guard(confirmDeleteSelected)} busy={deleting} />
    </View>
  );
}

const Tag = ({ label, color = COLORS.primary }: { label: string; color?: string }) => (
  <View style={[styles.tag, { backgroundColor: color + '15', borderColor: color + '30', borderWidth: 0.5 }]}>
    <Text style={[styles.tagText, { color }]}>{label}</Text>
  </View>
);

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.bg },
  list: { padding: 16, paddingBottom: 32 },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.white,
    padding: 14,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: COLORS.primary,
    borderStyle: 'dashed',
    marginBottom: 16,
    gap: 8,
  },
  addText: { fontSize: 15, fontWeight: '600', color: COLORS.primary },
  card: {
    backgroundColor: COLORS.white,
    borderRadius: 12,
    padding: 16,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  cardSelected: { backgroundColor: COLORS.primaryLight, borderColor: COLORS.primary },
  cardHeader: { flexDirection: 'row', justifyContent: 'space-between' },
  checkWrap: { marginLeft: 6, paddingTop: 8, paddingHorizontal: 4 },
  cardLeft: { flex: 1, marginRight: 8 },
  badgeRow: { flexDirection: 'row', marginBottom: 6 },
  cardName: { fontSize: 16, fontWeight: '700', color: COLORS.text, marginBottom: 4 },
  societyName: { fontSize: 13, fontWeight: '500', color: COLORS.secondary, marginBottom: 4 },
  cardAddress: { fontSize: 12, color: COLORS.muted, marginBottom: 8 },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 },
  tag: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  tagText: { fontSize: 11, fontWeight: '600' },
  cardRight: { flexDirection: 'row', alignItems: 'flex-start', gap: 4 },
  iconBtn: { padding: 8, borderRadius: 8, backgroundColor: COLORS.surface },
  empty: { alignItems: 'center', paddingVertical: 48, paddingHorizontal: 20 },
  emptyIcon: { fontSize: 44, marginBottom: 12 },
  emptyTitle: { fontSize: 18, fontWeight: '700', color: COLORS.text, marginBottom: 6 },
  emptyText: { fontSize: 13, color: COLORS.muted, textAlign: 'center', lineHeight: 18 },
});
