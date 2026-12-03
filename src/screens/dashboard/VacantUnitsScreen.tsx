import React, { useState, useCallback } from 'react';
import LoadingState from '../../components/common/LoadingState';
import {
  View, Text, StyleSheet, FlatList, TouchableOpacity, RefreshControl,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { COLORS, propertyWithType } from '../../constants';
import { VacantUnit } from '../../types';
import { formatCurrency } from '../../utils';
import { AppStackParamList } from '../../navigation/RootNavigator';
import BlueBannerHeader from '../../components/common/BlueBannerHeader';

type Props = NativeStackScreenProps<AppStackParamList, 'VacantUnits'>;

export default function VacantUnitsScreen({ navigation, route }: Props) {
  const { user, ownerId } = useAuth();
  const { buildingId, buildingName } = route.params ?? {};
  const [units, setUnits] = useState<VacantUnit[]>([]);
  const [totalUnitsCount, setTotalUnitsCount] = useState<number>(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    if (!user) return;

    let query = supabase
      .from('v_vacant_units')
      .select('*')
      .eq('owner_id', ownerId)
      .order('building_name');
    if (buildingId) query = query.eq('building_id', buildingId);

    let totalQuery = supabase
      .from('units')
      .select('id', { count: 'exact', head: true })
      .eq('owner_id', ownerId);
    if (buildingId) totalQuery = totalQuery.eq('building_id', buildingId);

    const [{ data }, { count }] = await Promise.all([query, totalQuery]);

    setUnits((data ?? []) as VacantUnit[]);
    setTotalUnitsCount(count ?? 0);
    setLoading(false);
  }, [user, buildingId]);

  useFocusEffect(useCallback(() => {
    load();
  }, [load]));
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const bannerSubtitle = loading ? '' : buildingName
    ? `${buildingName}  ·  ${units.length} room${units.length !== 1 ? "s" : ""} / flat${units.length !== 1 ? "s" : ""} available`
    : `${units.length} room${units.length !== 1 ? "s" : ""} / flat${units.length !== 1 ? "s" : ""} available`;

  return (
    <View style={styles.container}>
      <BlueBannerHeader
        title="Vacant Rooms / Flats"
        subtitle={bannerSubtitle}
        onBack={() => navigation.goBack()}
      />
      <FlatList
        data={units}
        keyExtractor={u => u.id}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        contentContainerStyle={styles.list}
        ListEmptyComponent={loading ? <LoadingState /> : (
          <View style={styles.empty}>
            <Text style={styles.emptyIcon}>{totalUnitsCount === 0 ? '🏢' : '🎉'}</Text>
            <Text style={styles.emptyTitle}>
              {totalUnitsCount === 0 ? 'No Rooms / Flats Added Yet' : 'All Rooms / Flats Occupied!'}
            </Text>
            <Text style={styles.emptyText}>
              {totalUnitsCount === 0
                ? 'Add rooms / flats to your properties to see vacancies here.'
                : 'All your rooms / flats are currently assigned to active residents.'}
            </Text>
          </View>
        )}
        renderItem={({ item }) => {
          const rentLabel = item.building_type !== 'pg'
            ? `${formatCurrency(item.rent_per_bed)} / room`
            : `${formatCurrency(item.rent_per_bed)} / bed · ${item.total_beds} bed${item.total_beds > 1 ? 's' : ''}`;
          return (
            <View style={styles.card}>
              <View style={{ flex: 1 }}>
                <Text style={styles.unitNum}>{item.unit_number}</Text>
                <Text style={styles.unitType}>{item.unit_type}{item.furnishing ? ` · ${item.furnishing}` : ''}</Text>
                <Text style={styles.building}>{propertyWithType(item.building_name, item.building_type)}</Text>
                <Text style={styles.rent}>{rentLabel}</Text>
              </View>
              <TouchableOpacity
                style={styles.addTenantBtn}
                onPress={() => navigation.navigate('AddNewTenant')}
              >
                <Ionicons name="person-add-outline" size={16} color={COLORS.primary} />
                <Text style={styles.addTenantText}>Add Resident</Text>
              </TouchableOpacity>
            </View>
          );
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.bg },
  list: { padding: 16, gap: 10, paddingBottom: 32 },
  card: {
    backgroundColor: COLORS.white, borderRadius: 12, padding: 14,
    flexDirection: 'row', alignItems: 'center',
    shadowColor: '#000', shadowOpacity: 0.05, shadowRadius: 4, elevation: 2,
    borderLeftWidth: 3, borderLeftColor: COLORS.warning,
  },
  unitNum: { fontSize: 16, fontWeight: '700', color: COLORS.text },
  unitType: { fontSize: 12, color: COLORS.muted, marginTop: 2 },
  building: { fontSize: 13, color: COLORS.text, marginTop: 4 },
  rent: { fontSize: 13, color: COLORS.primary, fontWeight: '600', marginTop: 4 },
  addTenantBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    backgroundColor: COLORS.primaryLight, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8,
  },
  addTenantText: { color: COLORS.primary, fontSize: 12, fontWeight: '600' },
  empty: { alignItems: 'center', paddingTop: 80, gap: 8 },
  emptyIcon: { fontSize: 48 },
  emptyTitle: { fontSize: 18, fontWeight: '700', color: COLORS.text },
  emptyText: { fontSize: 14, color: COLORS.muted },
});
