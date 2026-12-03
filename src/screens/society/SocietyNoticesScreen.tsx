import React, { useState, useCallback } from 'react';
import LoadingState from '../../components/common/LoadingState';
import { getScreenCache, setScreenCache } from '../../lib/screenCache';
import {
  View, Text, StyleSheet, FlatList, TouchableOpacity, RefreshControl,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RouteProp } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { COLORS, propertyWithType } from '../../constants';
import { SocietyNotice } from '../../types';
import { AppStackParamList } from '../../navigation/RootNavigator';
import BlueBannerHeader from '../../components/common/BlueBannerHeader';
import { useWriteGuard } from '../../components/common/SubscribeGuard';
import { usePermissions } from '../../hooks/usePermissions';
import { showAlert } from '../../utils';
import { SelectCheckbox, SelectAllRow, DeleteButton, listBottomPad } from '../../components/common/SelectionBar';
import { useCloseOnBlur } from '../../hooks/useCloseOnBlur';
import { useMultiSelect } from '../../hooks/useMultiSelect';
import { deleteNotices } from '../../lib/bulkDelete';

type Props = {
  navigation: NativeStackNavigationProp<AppStackParamList, any>;
  route: RouteProp<AppStackParamList, any>;
};

export default function SocietyNoticesScreen({ navigation, route }: Props) {
  const { user, ownerId } = useAuth();
  const guard = useWriteGuard();
  const { canManageProperty } = usePermissions();

  const filterBuildingId = (route.params as any)?.buildingId;
  const buildingName = (route.params as any)?.buildingName;

  // Reopening the page starts from what it showed last time, so the list is never blank while it refreshes
  const cacheKey = `notices:${ownerId}:${filterBuildingId ?? ''}`;
  const cached = getScreenCache<SocietyNotice[]>(cacheKey);
  const [notices, setNotices] = useState<SocietyNotice[]>(cached ?? []);
  const [refreshing, setRefreshing] = useState(false);
  const [loading, setLoading] = useState(!cached);
  const multi = useMultiSelect();
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    if (!user) return;
    let query = supabase
      .from('society_notices')
      .select('*, buildings(name, building_type)')
      .eq('owner_id', ownerId)
      .order('publish_date', { ascending: false });

    if (filterBuildingId) {
      query = query.eq('building_id', filterBuildingId);
    }

    const { data } = await query;
    const enriched = (data ?? []).map((n: any) => ({
      ...n,
      building_name: n.buildings?.name ?? 'Property / Society',
      building_type: n.buildings?.building_type,
    }));
    setNotices(enriched);
    setScreenCache(cacheKey, enriched);
    setLoading(false);
  }, [user, filterBuildingId]);

  useFocusEffect(useCallback(() => { load(); }, [load]));
  useCloseOnBlur(() => multi.clear());

  const confirmDeleteSelected = () => {
    const ids = Array.from(multi.selected);
    if (ids.length === 0) return;
    showAlert(
      `Delete ${ids.length} notice${ids.length > 1 ? 's' : ''}?`,
      'This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete', style: 'destructive',
          onPress: async () => {
            setDeleting(true);
            const err = await deleteNotices(ids);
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

  const deleteNotice = (id: string) => guard(() => confirmDeleteNotice(id));
  const confirmDeleteNotice = async (id: string) => {
    showAlert('Delete Notice', 'Are you sure you want to remove this announcement?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          const { error } = await supabase.from('society_notices').delete().eq('id', id);
          if (error) { showAlert('Error', error.message); return; }
          load();
        },
      },
    ]);
  };

  const getPriorityColor = (priority: string) => {
    if (priority === 'Urgent') return COLORS.danger;
    if (priority === 'Important') return COLORS.warning;
    return COLORS.primary;
  };

  return (
    <View style={styles.container}>
      <BlueBannerHeader
        title={buildingName ? `${buildingName} Notices` : 'Society Notices & Circulars'}
        subtitle={loading ? '' : `${notices.length} active announcement${notices.length !== 1 ? 's' : ''}`}
        onBack={navigation.canGoBack() ? () => navigation.goBack() : undefined}
      />

      <FlatList
        data={notices}
        keyExtractor={item => item.id}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        contentContainerStyle={[styles.list, listBottomPad(multi.count)]}
        extraData={multi.selected}
        ListHeaderComponent={
          <View>
            {canManageProperty && <TouchableOpacity
              style={styles.addBtn}
              onPress={() => navigation.navigate('AddEditNotice' as any, { buildingId: filterBuildingId })}
            >
              <Ionicons name="megaphone" size={18} color={COLORS.secondary} />
              <Text style={styles.addText}>Post New Society Notice / Circular</Text>
            </TouchableOpacity>}
            {canManageProperty && <SelectAllRow
              count={multi.count}
              total={notices.length}
              onSelectAll={() => multi.selectAll(notices.map(n => n.id))}
              onClear={multi.clear}
            />}
          </View>
        }
        ListEmptyComponent={loading ? <LoadingState /> :
          <View style={styles.empty}>
            <Text style={styles.emptyIcon}>📢</Text>
            <Text style={styles.emptyTitle}>No notices published</Text>
            <Text style={styles.emptyText}>Broadcast water supply timings, maintenance schedules, AGM meetings, festival events, or community guidelines.</Text>
          </View>
        }
        renderItem={({ item }) => {
          const pColor = getPriorityColor(item.priority);
          return (
            <View style={[styles.card, multi.selected.has(item.id) && styles.cardSelected]}>
              <View style={styles.cardHeader}>
                <View style={styles.categoryBadge}>
                  <Text style={styles.categoryText}>{item.category}</Text>
                </View>
                {item.priority !== 'Normal' && (
                  <View style={[styles.priorityBadge, { backgroundColor: pColor + '20' }]}>
                    <Text style={[styles.priorityText, { color: pColor }]}>⚠️ {item.priority}</Text>
                  </View>
                )}
              </View>

              <Text style={styles.noticeTitle}>{item.title}</Text>
              <Text style={styles.societySub}>🏛️ {item.building_type ? propertyWithType(item.building_name, item.building_type) : item.building_name}</Text>

              <Text style={styles.noticeContent}>{item.content}</Text>

              <View style={styles.cardFooter}>
                <Text style={styles.dateText}>
                  Published: {new Date(item.publish_date).toLocaleDateString()}
                  {item.expiry_date ? ` · Valid till: ${new Date(item.expiry_date).toLocaleDateString()}` : ''}
                </Text>
                {canManageProperty && <View style={styles.footerActions}>
                  <TouchableOpacity onPress={() => deleteNotice(item.id)} style={styles.deleteBtn}>
                    <Ionicons name="trash-outline" size={16} color={COLORS.danger} />
                  </TouchableOpacity>
                  <SelectCheckbox checked={multi.selected.has(item.id)} onPress={() => multi.toggle(item.id)} />
                </View>}
              </View>
            </View>
          );
        }}
      />

      <DeleteButton count={multi.count} onPress={() => guard(confirmDeleteSelected)} busy={deleting} />
    </View>
  );
}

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
    borderColor: COLORS.secondary,
    borderStyle: 'dashed',
    marginBottom: 16,
    gap: 8,
  },
  addText: { fontSize: 14, fontWeight: '600', color: COLORS.secondary },
  card: {
    backgroundColor: COLORS.white,
    borderRadius: 12,
    padding: 16,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  cardHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 },
  categoryBadge: {
    backgroundColor: COLORS.primaryLight,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  categoryText: { fontSize: 11, fontWeight: '700', color: COLORS.primary },
  priorityBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  priorityText: { fontSize: 11, fontWeight: '700' },
  noticeTitle: { fontSize: 16, fontWeight: '700', color: COLORS.text, marginBottom: 2 },
  societySub: { fontSize: 12, fontWeight: '500', color: COLORS.secondary, marginBottom: 8 },
  noticeContent: { fontSize: 13, color: COLORS.text, lineHeight: 19 },
  cardFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 12,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  dateText: { fontSize: 11, color: COLORS.muted },
  deleteBtn: { padding: 4 },
  footerActions: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  cardSelected: { backgroundColor: COLORS.primaryLight, borderColor: COLORS.primary },
  empty: { alignItems: 'center', paddingVertical: 48, paddingHorizontal: 20 },
  emptyIcon: { fontSize: 44, marginBottom: 12 },
  emptyTitle: { fontSize: 18, fontWeight: '700', color: COLORS.text, marginBottom: 6 },
  emptyText: { fontSize: 13, color: COLORS.muted, textAlign: 'center', lineHeight: 18 },
});
