import React, { useState, useCallback } from 'react';
import LoadingState from '../../components/common/LoadingState';
import {
  View, Text, StyleSheet, FlatList, TouchableOpacity, RefreshControl, ActivityIndicator,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { COLORS, propertyWithType } from '../../constants';
import { Payment } from '../../types';
import { formatCurrency, formatMonth, formatUnitBed, openWhatsApp, buildReminderMessage, ownerUpiDetails } from '../../utils';
import { AppStackParamList } from '../../navigation/RootNavigator';
import StatusBadge from '../../components/common/StatusBadge';
import BlueBannerHeader from '../../components/common/BlueBannerHeader';

type Tab = 'thisMonth' | 'allTime';
type Props = NativeStackScreenProps<AppStackParamList, 'Outstanding'>;

interface OutstandingRow extends Payment {
  phone?: string;
}

// The list loads this many records at a time as it is scrolled, so a large history never has to
// come down in one go.
const PAGE_SIZE = 20;
const EMPTY_SUMMARY = { count: 0, total: 0 };

export default function OutstandingScreen({ navigation, route }: Props) {
  const { user, ownerId, profile, team } = useAuth();
  const { buildingId, buildingName } = route.params ?? {};
  const [activeTab, setActiveTab] = useState<Tab>('thisMonth');
  const [rows, setRows] = useState<Record<Tab, OutstandingRow[]>>({ thisMonth: [], allTime: [] });
  // Record count and unpaid total for the whole tab, not just the rows loaded so far
  const [summary, setSummary] = useState<Record<Tab, { count: number; total: number }>>({ thisMonth: EMPTY_SUMMARY, allTime: EMPTY_SUMMARY });
  // A page that came back full means there may be more to load
  const [hasMore, setHasMore] = useState<Record<Tab, boolean>>({ thisMonth: false, allTime: false });
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  // First day of this month and of the next, for the "This Month" tab
  const monthRange = () => {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    return {
      from: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-01`,
      to: `${next.getFullYear()}-${pad(next.getMonth() + 1)}-01`,
    };
  };

  const mapPayments = (arr: any[]): OutstandingRow[] =>
    arr.map((x: any) => ({
      ...x,
      tenant_name: x.tenants?.full_name,
      unit_number: formatUnitBed(x.tenants?.units?.unit_number, x.tenants?.bed_number, x.tenants?.units?.buildings?.building_type, x.tenants?.units?.bed_labels),
      building_name: x.tenants?.units?.buildings?.name,
      building_type: x.tenants?.units?.buildings?.building_type,
      phone: x.tenants?.phone,
    }));

  const PAGE_COLUMNS = '*, tenants!inner(full_name, phone, bed_number, units!inner(unit_number, bed_labels, building_id, buildings(name, building_type)))';

  // One page of unpaid payments for a tab, narrowed to the property in the query itself
  const fetchPage = useCallback(async (tab: Tab, from: number) => {
    let q = supabase
      .from('payments')
      .select(PAGE_COLUMNS)
      .eq('owner_id', ownerId)
      .neq('status', 'Paid');
    if (tab === 'thisMonth') {
      const m = monthRange();
      q = q.gte('payment_month', m.from).lt('payment_month', m.to);
    }
    if (buildingId) q = q.match({ 'tenants.units.building_id': buildingId });
    const { data } = await q
      .order('payment_month', { ascending: false })
      .order('id')
      .range(from, from + PAGE_SIZE - 1);
    return mapPayments(data ?? []);
  }, [ownerId, buildingId]);

  // Record count and unpaid total for a whole tab, worked out in the database (see outstanding_summary)
  const fetchSummary = useCallback(async (tab: Tab) => {
    const m = tab === 'thisMonth' ? monthRange() : null;
    const { data } = await supabase.rpc('outstanding_summary', {
      p_owner: ownerId,
      p_building: buildingId ?? null,
      p_from: m?.from ?? null,
      p_to: m?.to ?? null,
    });
    const r = Array.isArray(data) ? data[0] : data;
    return { count: Number(r?.record_count ?? 0), total: Number(r?.total ?? 0) };
  }, [ownerId, buildingId]);

  const load = useCallback(async () => {
    if (!user) return;
    const [tm, at, tmSum, atSum] = await Promise.all([
      fetchPage('thisMonth', 0), fetchPage('allTime', 0), fetchSummary('thisMonth'), fetchSummary('allTime'),
    ]);
    setRows({ thisMonth: tm, allTime: at });
    setHasMore({ thisMonth: tm.length === PAGE_SIZE, allTime: at.length === PAGE_SIZE });
    setSummary({ thisMonth: tmSum, allTime: atSum });
    setLoading(false);
  }, [user, fetchPage, fetchSummary]);

  useFocusEffect(useCallback(() => { load(); }, [load]));
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const payments = rows[activeTab];
  const { count: totalCount, total: totalOutstanding } = summary[activeTab];

  const loadMore = async () => {
    if (loading || loadingMore || !hasMore[activeTab]) return;
    setLoadingMore(true);
    const list = await fetchPage(activeTab, payments.length);
    setRows(r => ({ ...r, [activeTab]: [...r[activeTab], ...list] }));
    setHasMore(h => ({ ...h, [activeTab]: list.length === PAGE_SIZE }));
    setLoadingMore(false);
  };

  const bannerSubtitle = loading ? '' : buildingName
    ? `${buildingName}  ·  ${formatCurrency(totalOutstanding)} unpaid · ${totalCount} record${totalCount !== 1 ? 's' : ''}`
    : `${formatCurrency(totalOutstanding)} unpaid · ${totalCount} record${totalCount !== 1 ? 's' : ''}`;

  const sendReminder = (item: OutstandingRow) => {
    if (!item.phone) return;
    const msg = buildReminderMessage({
      tenantName: item.tenant_name ?? '',
      buildingName: item.building_name ?? '',
      unitNumber: item.unit_number ?? '',
      month: formatMonth(item.payment_month),
      amountDue: item.outstanding ?? 0,
      ...ownerUpiDetails(profile, team),
    });
    openWhatsApp(item.phone, msg);
  };

  return (
    <View style={styles.container}>
      <BlueBannerHeader
        title="Outstanding Payments"
        subtitle={bannerSubtitle}
        onBack={() => navigation.goBack()}
      />

      {/* Tab Bar */}
      <View style={styles.tabBar}>
        <TouchableOpacity
          style={[styles.tab, activeTab === 'thisMonth' && styles.tabActive]}
          onPress={() => setActiveTab('thisMonth')}
        >
          <Text style={[styles.tabText, activeTab === 'thisMonth' && styles.tabTextActive]}>
            This Month
          </Text>
          {summary.thisMonth.count > 0 && (
            <View style={styles.badge}>
              <Text style={styles.badgeText}>{summary.thisMonth.count}</Text>
            </View>
          )}
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.tab, activeTab === 'allTime' && styles.tabActive]}
          onPress={() => setActiveTab('allTime')}
        >
          <Text style={[styles.tabText, activeTab === 'allTime' && styles.tabTextActive]}>
            All Time
          </Text>
          {summary.allTime.count > 0 && (
            <View style={styles.badge}>
              <Text style={styles.badgeText}>{summary.allTime.count}</Text>
            </View>
          )}
        </TouchableOpacity>
      </View>

      <FlatList
        data={payments}
        keyExtractor={p => p.id}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={COLORS.primary} />}
        contentContainerStyle={styles.list}
        onEndReached={loadMore}
        onEndReachedThreshold={0.5}
        ListFooterComponent={loadingMore ? <ActivityIndicator color={COLORS.primary} style={{ marginVertical: 12 }} /> : null}
        ListEmptyComponent={loading ? <LoadingState /> : (
          <View style={styles.empty}>
            <Ionicons name="checkmark-circle-outline" size={48} color={COLORS.success} />
            <Text style={styles.emptyTitle}>All clear!</Text>
            <Text style={styles.emptyText}>No outstanding payments.</Text>
          </View>
        )}
        renderItem={({ item }) => (
          <View style={styles.card}>
            <TouchableOpacity
              style={{ flex: 1 }}
              onPress={() => navigation.navigate('TenantProfile', { tenantId: item.tenant_id })}
            >
              <Text style={styles.tenantName}>{item.tenant_name}</Text>
              <Text style={styles.meta}>{propertyWithType(item.building_name, item.building_type)} · {item.unit_number}</Text>
              <Text style={styles.period}>{formatMonth(item.payment_month)}</Text>
              <Text style={styles.dueRow}>
                Due: {formatCurrency(item.amount_due)} · Rent Paid: {formatCurrency(item.amount_paid)}
              </Text>
              {(item.advance_paid ?? 0) > 0 && (
                <Text style={styles.advanceRow}>
                  Advance: {formatCurrency(item.advance_paid)} applied
                </Text>
              )}
            </TouchableOpacity>
            <View style={{ alignItems: 'flex-end', gap: 6 }}>
              {item.outstanding > 0 && (
                <Text style={styles.outstanding}>{formatCurrency(item.outstanding)}</Text>
              )}
              <StatusBadge status={item.status} />
              <TouchableOpacity
                style={styles.editBtn}
                onPress={() => navigation.navigate('RecordPayment', { tenantId: item.tenant_id, paymentId: item.id })}
              >
                <Text style={styles.editBtnText}>✏️ Pay</Text>
              </TouchableOpacity>
              {item.phone && (
                <TouchableOpacity
                  style={styles.reminderBtn}
                  onPress={() => sendReminder(item)}
                >
                  <Ionicons name="logo-whatsapp" size={13} color="#25D366" />
                  <Text style={styles.reminderText}>Remind</Text>
                </TouchableOpacity>
              )}
            </View>
          </View>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.bg },
  tabBar: {
    flexDirection: 'row',
    backgroundColor: COLORS.white,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  tab: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 13,
    gap: 6,
    borderBottomWidth: 2,
    borderBottomColor: 'transparent',
  },
  tabActive: {
    borderBottomColor: COLORS.warning,
  },
  tabText: { fontSize: 14, fontWeight: '600', color: COLORS.muted },
  tabTextActive: { color: COLORS.warning },
  badge: {
    backgroundColor: COLORS.warning,
    borderRadius: 10,
    minWidth: 20,
    height: 20,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 5,
  },
  badgeText: { fontSize: 11, fontWeight: '700', color: '#FFFFFF' },
  list: { padding: 16, gap: 10, paddingBottom: 32 },
  card: {
    backgroundColor: COLORS.white, borderRadius: 12, padding: 14,
    flexDirection: 'row', alignItems: 'center', gap: 12,
    shadowColor: '#000', shadowOpacity: 0.05, shadowRadius: 4, elevation: 2,
    borderLeftWidth: 3, borderLeftColor: COLORS.warning,
  },
  tenantName: { fontSize: 15, fontWeight: '700', color: COLORS.text },
  meta: { fontSize: 12, color: COLORS.muted, marginTop: 2 },
  period: { fontSize: 12, color: COLORS.muted, marginTop: 2 },
  dueRow: { fontSize: 11, color: COLORS.muted, marginTop: 3 },
  advanceRow: { fontSize: 11, color: '#7C3AED', fontWeight: '600', marginTop: 2 },
  outstanding: { fontSize: 17, fontWeight: '700', color: COLORS.warning },
  editBtn: {
    paddingHorizontal: 8, paddingVertical: 3,
    backgroundColor: '#EFF6FF', borderRadius: 6,
    borderWidth: 1, borderColor: '#BFDBFE',
  },
  editBtnText: { fontSize: 11, fontWeight: '700', color: COLORS.primary },
  reminderBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    backgroundColor: '#E8FFF0', paddingHorizontal: 8, paddingVertical: 5,
    borderRadius: 7, borderWidth: 1, borderColor: '#25D366',
  },
  reminderText: { fontSize: 11, color: '#25D366', fontWeight: '700' },
  empty: { alignItems: 'center', paddingTop: 80, gap: 8 },
  emptyTitle: { fontSize: 18, fontWeight: '700', color: COLORS.text },
  emptyText: { fontSize: 14, color: COLORS.muted },
});
