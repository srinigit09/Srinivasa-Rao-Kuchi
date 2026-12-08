import React, { useEffect, useState, useCallback } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity, RefreshControl,
  StatusBar,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { useSelectedBuilding } from '../../context/SelectedBuildingContext';
import { useSubscription } from '../../hooks/useSubscription';
import { usePermissions } from '../../hooks/usePermissions';
import { shouldShowExpiryReminder } from '../../lib/expiryReminder';
import { COLORS, propertyWithType } from '../../constants';
import { formatCurrency, showAlert } from '../../utils';
import SubscriptionBanner from '../../components/common/SubscriptionBanner';
import { SubscribeLink } from '../../components/common/SubscribeGuard';
import { AppStackParamList } from '../../navigation/RootNavigator';
import { BuildingType } from '../../types';
import { DropdownBackdrop, DROPDOWN_Z, dropdownArrow } from '../../components/common/DropdownHelpers';
import { useCloseOnBlur } from '../../hooks/useCloseOnBlur';
import { readHomeCache, readHomeCacheSync, writeHomeCache } from '../../lib/dashboardCache';


type Props = { navigation: NativeStackNavigationProp<AppStackParamList> };

interface BuildingSummary {
  id: string;
  name: string;
  building_type: BuildingType;
  society_name?: string;
  total_units: number;
  vacant_units: number;
}

interface PaymentRow {
  amount_paid: number;
  advance_paid: number;
  outstanding: number;
  status: string;
  payment_month: string;
  tenant_id: string;
  tenants: any;
}

interface DashboardData {
  buildings: BuildingSummary[];
  totalBuildings: number;
  allUnits: { id: string; is_vacant: boolean; building_id: string; total_beds?: number }[];
  allPayments: PaymentRow[];
  allTenants: { id: string; is_active: boolean; unit_id: string; building_id: string; expected_vacate_date?: string | null; full_name: string; unit_number?: string }[];
  openMaintenanceCount: number;
  activeNoticesCount: number;
}


type MonthTotals = Record<string, { collected: number; pending: number }>;

// What is remembered between visits: counts and ids only, never names or phone numbers.
interface HomeCache {
  data: DashboardData;
  totals: MonthTotals;
  selectedBuildingId: string;
}

export default function DashboardScreen({ navigation }: Props) {
  const { user, profile, settings, signOut, ownerId } = useAuth();
  const { isReadOnly, showSubscribe, isWarning, daysLeft } = useSubscription();
  const { canViewRevenue, canAddResidents, canRecordPayments, canManageProperty, canManageResidents } = usePermissions();
  // "Verify your mobile number" link: while the admin switch is on and this user has no verified number.
  const showVerifyPhone = settings.requirePhone && profile?.role !== 'admin' && !profile?.phone_number;
  const { selectedBuildingId, setSelectedBuildingId, buildings: sharedBuildings, setBuildings: setSharedBuildings } = useSelectedBuilding();
  // Start from the figures remembered from the last visit, so the cards show numbers on the first frame
  const cachedStart = readHomeCacheSync<HomeCache>(ownerId);
  const [data, setData] = useState<DashboardData | null>(cachedStart?.data ?? null);
  const [monthTotals, setMonthTotals] = useState<MonthTotals | null>(cachedStart?.totals ?? null);
  const [loading, setLoading] = useState(!cachedStart);
  // The payment amounts come from a heavier query, so they load after the cards under the banner
  const [paymentsLoading, setPaymentsLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const insets = useSafeAreaInsets();

  // Ref so load() can read the latest selectedBuildingId without it being a dep
  const selectedBuildingIdRef = React.useRef(selectedBuildingId);
  React.useEffect(() => { selectedBuildingIdRef.current = selectedBuildingId; }, [selectedBuildingId]);
  // The skeleton is only for the very first load. Coming back to this page refreshes quietly in the
  // background, so the counts never blink back to a placeholder.
  const hasLoadedRef = React.useRef(!!cachedStart);

  // Cold start: the remembered figures come from the device storage (usually already warmed up while
  // signing in). Live data that arrived first is never overwritten.
  useEffect(() => {
    if (!ownerId) return;
    let cancelled = false;
    readHomeCache<HomeCache>(ownerId).then(c => {
      if (!c || cancelled) return;
      setData(prev => prev ?? c.data);
      setMonthTotals(prev => prev ?? c.totals);
      if (!selectedBuildingIdRef.current) setSelectedBuildingId(c.selectedBuildingId || c.data.buildings[0]?.id || '');
      hasLoadedRef.current = true;
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [ownerId]);

  const load = useCallback(async (silent = false) => {
    if (!user) return;
    if (!silent && !hasLoadedRef.current) setLoading(true);

    // Payments are the slow part. Start them now, but do not wait for them before showing the cards
    // under the banner. Only this month is asked for: the cards show nothing else, and an
    // all-time list would hit the server's 1,000-row cap once there are enough payments.
    const nowDate = new Date();
    const pad2 = (n: number) => String(n).padStart(2, '0');
    const monthStart = `${nowDate.getFullYear()}-${pad2(nowDate.getMonth() + 1)}-01`;
    const nextDate = new Date(nowDate.getFullYear(), nowDate.getMonth() + 1, 1);
    const monthEnd = `${nextDate.getFullYear()}-${pad2(nextDate.getMonth() + 1)}-01`;
    const paymentsPromise = supabase
      .from('payments')
      .select('amount_paid, advance_paid, outstanding, status, payment_month, tenant_id, tenants(full_name, is_active, units(unit_number, building_id, buildings(name, id)))')
      .eq('owner_id', ownerId)
      .gte('payment_month', monthStart)
      .lt('payment_month', monthEnd);

    const [bldRes, unitRes, tenantRes, maintRes, noticeRes] = await Promise.all([
      supabase
        .from('buildings')
        .select('id, name, building_type, society_name, units(id, is_vacant)')
        .eq('owner_id', ownerId)
        .order('name'),
      supabase
        .from('units')
        .select('id, is_vacant, building_id, total_beds')
        .eq('owner_id', ownerId),
      supabase
        .from('tenants')
        .select('id, full_name, is_active, unit_id, expected_vacate_date, units(building_id, unit_number)')
        .eq('owner_id', ownerId)
        .eq('is_active', true),
      supabase
        .from('maintenance_requests')
        .select('id', { count: 'exact', head: true })
        .eq('owner_id', ownerId)
        .neq('status', 'Resolved')
        .neq('status', 'Cancelled'),
      supabase
        .from('society_notices')
        .select('id', { count: 'exact', head: true })
        .eq('owner_id', ownerId),
    ]);

    const allBuildings: BuildingSummary[] = (bldRes.data ?? []).map((b: any) => ({
      id: b.id,
      name: b.name,
      building_type: b.building_type,
      society_name: b.society_name,
      total_units: b.units?.length ?? 0,
      vacant_units: b.units?.filter((u: any) => u.is_vacant).length ?? 0,
    }));

    setSharedBuildings(allBuildings.map(b => ({ id: b.id, name: b.name, building_type: b.building_type })));
    setData(prev => ({
      buildings: allBuildings,
      totalBuildings: allBuildings.length,
      allUnits: (unitRes.data ?? []) as any,
      allPayments: prev?.allPayments ?? [],
      allTenants: (tenantRes.data ?? []).map((t: any) => ({
        id: t.id,
        full_name: t.full_name,
        is_active: t.is_active,
        unit_id: t.unit_id,
        building_id: t.units?.building_id,
        unit_number: t.units?.unit_number,
        expected_vacate_date: t.expected_vacate_date,
      })),
      openMaintenanceCount: maintRes.count ?? 0,
      activeNoticesCount: noticeRes.count ?? 0,
    }));

    // Only update context selection when current value is missing or no longer valid.
    // This prevents silent refreshes from overwriting a selection the user made
    // in a sub-screen while the Dashboard was running in the background.
    const current = selectedBuildingIdRef.current;
    if (!current || !allBuildings.find(b => b.id === current)) {
      setSelectedBuildingId(allBuildings[0]?.id ?? '');
    }

    hasLoadedRef.current = true;
    setLoading(false);

    // Payment amounts arrive after the cards; the old amounts stay on screen while refreshing
    const payRes = await paymentsPromise;
    const payments = (payRes.data ?? []) as any[];
    setData(prev => prev ? { ...prev, allPayments: payments } : prev);
    setPaymentsLoading(false);

    // Remember this month's totals per property, plus the counts, for the next visit
    const monthKey = new Date().toISOString().substring(0, 7);
    const totals: MonthTotals = {};
    payments.forEach(p => {
      const bid = p.tenants?.units?.buildings?.id;
      if (!bid || p.payment_month?.substring(0, 7) !== monthKey) return;
      const t = (totals[bid] ??= { collected: 0, pending: 0 });
      t.collected += (p.amount_paid ?? 0) + (p.advance_paid ?? 0);
      if (p.tenants?.is_active !== false) t.pending += p.outstanding ?? 0;
    });
    setMonthTotals(totals);
    writeHomeCache<HomeCache>(ownerId, {
      data: {
        buildings: allBuildings,
        totalBuildings: allBuildings.length,
        allUnits: (unitRes.data ?? []) as any,
        allPayments: [],
        allTenants: (tenantRes.data ?? []).map((t: any) => ({
          id: t.id, full_name: '', is_active: t.is_active, unit_id: t.unit_id,
          building_id: t.units?.building_id, expected_vacate_date: t.expected_vacate_date,
        })),
        openMaintenanceCount: maintRes.count ?? 0,
        activeNoticesCount: noticeRes.count ?? 0,
      },
      totals,
      selectedBuildingId: selectedBuildingIdRef.current,
    });
  }, [user]);

  useFocusEffect(useCallback(() => { load(); }, [load]));
  // Close the dropdown when the screen is left (tab switch / another screen opened). The hook only
  // fires on blur, so a data refresh while the dropdown is open does not snap it shut.
  useCloseOnBlur(() => setDropdownOpen(false));
  const onRefresh = async () => { setRefreshing(true); await load(true); setRefreshing(false); };

  // "Validity ending soon" alert: from 7 days before expiry, at most twice a day.
  useEffect(() => {
    if (!isWarning || !user) return;
    let cancelled = false;
    shouldShowExpiryReminder(user.id).then(show => {
      if (!show || cancelled) return;
      showAlert(
        'Your validity is ending soon',
        `Your validity ends in ${daysLeft} day${daysLeft === 1 ? '' : 's'}. Please subscribe to continue the services without interruption.`,
        [
          { text: 'Later', style: 'cancel' },
          { text: 'Subscribe', onPress: () => navigation.navigate('Activate') },
        ],
      );
    });
    return () => { cancelled = true; };
  }, [isWarning, daysLeft, user?.id]);

  // ── derived stats — always filtered by selected building ─────────────────
  // Until Home's own data arrives, the property list loaded at start-up fills the dropdown
  const selectedBuilding = data?.buildings.find(b => b.id === selectedBuildingId)
    ?? (sharedBuildings.find(b => b.id === selectedBuildingId) as any);

  const isPGBuilding = selectedBuilding?.building_type === 'pg';
  const filteredUnits = (data?.allUnits ?? []).filter(u => u.building_id === selectedBuildingId);
  const buildingTenants = (data?.allTenants ?? []).filter(t => t.building_id === selectedBuildingId);

  const noticePeriodTenants = buildingTenants.filter(t => {
    if (!t.expected_vacate_date) return false;
    const today = new Date().toISOString().split('T')[0];
    return t.expected_vacate_date >= today;
  });

  const displayUnits = isPGBuilding
    ? filteredUnits.reduce((sum, u) => sum + (u.total_beds || 1), 0)
    : filteredUnits.length;

  // Counted from the active residents themselves (not the units' is_vacant flag, which can lag
  // behind after deletes or edits): a PG bed is taken per resident, any other unit per occupied unit.
  const takenCount = isPGBuilding
    ? buildingTenants.length
    : new Set(buildingTenants.map(t => t.unit_id)).size;

  // Occupied = taken MINUS those on notice period (shown in their own card)
  const displayOccupied = takenCount - noticePeriodTenants.length;

  const displayVacant = Math.max(0, displayUnits - takenCount);

  const now = new Date();
  const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;

  const filteredPayments = (data?.allPayments ?? []).filter(p => {
    const bid = (p.tenants as any)?.units?.buildings?.id;
    return bid === selectedBuildingId;
  });

  // Compare year-month only, so a payment dated any day of this month still counts.
  const thisMonthPayments = filteredPayments.filter(p => p.payment_month?.substring(0, 7) === thisMonth.substring(0, 7));
  // Collected this month includes all payments (including moved-out tenants)
  const collectedThisMonth = thisMonthPayments.reduce((s, p) => s + (p.amount_paid ?? 0) + (p.advance_paid ?? 0), 0);
  // Outstanding only for active tenants (exclude moved-out tenants from pending)
  const pendingThisMonth = thisMonthPayments
    .filter(p => (p.tenants as any)?.is_active !== false)
    .reduce((s, p) => s + (p.outstanding ?? 0), 0);

  // Until this visit's payments arrive, the amounts remembered from the last visit are shown instead
  const shownCollected: number | null = !paymentsLoading
    ? collectedThisMonth
    : (monthTotals ? (monthTotals[selectedBuildingId]?.collected ?? 0) : null);
  const shownPending: number | null = !paymentsLoading
    ? pendingThisMonth
    : (monthTotals ? (monthTotals[selectedBuildingId]?.pending ?? 0) : null);

  const dropdownBuildings: any[] = data?.buildings ?? sharedBuildings;
  const dropdownLabel = selectedBuilding?.name ?? (loading ? 'Loading…' : 'Select Property / Community');

  // Navigation helpers
  const buildingParam = { buildingId: selectedBuildingId, buildingName: selectedBuilding?.name };

  // The shortcuts shown as tiles at the top of the page (Add Room/Flat only for people who manage the property)
  const quickActions = [
    { label: 'Properties', icon: 'business', onPress: () => navigation.navigate('Buildings' as any) },
    ...(canManageProperty ? [{ label: 'Add Room / Flat', icon: 'bed', disabled: isReadOnly, onPress: () => navigation.navigate('AddEditUnit', { buildingId: selectedBuildingId || undefined }) }] : []),
    { label: 'Residents', icon: 'people', onPress: () => navigation.navigate('Tenants' as any, { preselectedBuildingId: selectedBuildingId }) },
    { label: 'Add Resident', icon: 'person-add', disabled: isReadOnly || !canAddResidents, onPress: () => navigation.navigate('AddNewTenant', { preselectedBuildingId: selectedBuildingId }) },
    { label: 'Record Payment', icon: 'cash', disabled: isReadOnly || !canRecordPayments, onPress: () => navigation.navigate('OccupiedTenants', {}) },
    { label: 'Payment Reminder', icon: 'notifications', disabled: !canViewRevenue, onPress: () => navigation.navigate('Outstanding', buildingParam) },
    { label: 'Move Out / Vacate', icon: 'exit', disabled: isReadOnly || !canManageResidents, onPress: () => navigation.navigate('OccupiedTenants', { mode: 'moveout' }) },
    { label: 'Notices', icon: 'megaphone', onPress: () => navigation.navigate('SocietyNotices' as any, buildingParam) },
  ];

  const navToUnits    = () => navigation.navigate('AllUnits', buildingParam);
  const navToOccupied = () => navigation.navigate('OccupiedTenants', buildingParam);

  return (
    <View style={{ flex: 1, backgroundColor: COLORS.primaryDark }}>
      <StatusBar barStyle="light-content" backgroundColor={COLORS.primaryDark} />

      {/* Tap anywhere outside the open dropdown to close it */}
      <DropdownBackdrop visible={dropdownOpen} onPress={() => setDropdownOpen(false)} />

      {/* ── Blue Header ── */}
      <View style={[styles.headerPanel, { paddingTop: insets.top + 8, zIndex: DROPDOWN_Z }]}>
        <View style={styles.appNameRow}>
          <View style={styles.appIconCircle}>
            <Ionicons name="business" size={16} color={COLORS.primaryDark} />
          </View>
          <Text style={styles.appName}>RentEase</Text>
          <TouchableOpacity
            style={styles.logoutBtn}
            onPress={() => {
              const { showAlert } = require('../../utils');
              showAlert('Sign Out', 'Do you want to log out?', [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Log Out', style: 'destructive', onPress: signOut },
              ]);
            }}
          >
            <Ionicons name="log-out-outline" size={15} color="rgba(255,255,255,0.9)" />
            <Text style={styles.logoutText}>Logout</Text>
          </TouchableOpacity>
        </View>

        {/* Property selector — single box, expands in-place when open */}
        <View style={[styles.dropdownBox, dropdownOpen && styles.dropdownBoxOpen]}>
          {/* Trigger row — always visible */}
          <TouchableOpacity
            style={styles.dropdownTriggerRow}
            onPress={() => { if (dropdownBuildings.length > 0) setDropdownOpen(v => !v); }}
            activeOpacity={0.8}
          >
            <Ionicons name="business-outline" size={16} color="#fff" />
            <View style={{ flex: 1 }}>
              <Text style={styles.dropdownLabel} numberOfLines={1}>
                {selectedBuilding ? propertyWithType(selectedBuilding.name, selectedBuilding.building_type) : dropdownLabel}
              </Text>
              {selectedBuilding?.society_name ? (
                <Text style={styles.dropdownSubLabel} numberOfLines={1}>{selectedBuilding.society_name}</Text>
              ) : null}
            </View>
            <Ionicons name={dropdownArrow(dropdownOpen, dropdownBuildings.length > 0)} size={16} color="rgba(255,255,255,0.8)" />
          </TouchableOpacity>

          {/* List — appears inside the same box below the trigger row */}
          {dropdownOpen && dropdownBuildings.length > 0 && (
            <View style={styles.dropdownList}>
              {dropdownBuildings.map((item: any) => {
                const isSelected = selectedBuildingId === item.id;
                return (
                  <TouchableOpacity
                    key={item.id}
                    style={[styles.dropdownListItem, isSelected && styles.dropdownListItemActive]}
                    onPress={() => { setSelectedBuildingId(item.id); setDropdownOpen(false); }}
                  >
                    <Ionicons name="business-outline" size={16} color={isSelected ? COLORS.primary : 'rgba(255,255,255,0.7)'} />
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.dropdownListItemText, isSelected && styles.dropdownListItemTextActive]}>
                        {propertyWithType(item.name, item.building_type)}
                      </Text>
                      {item.total_units != null ? (
                        <Text style={styles.dropdownListItemSub}>
                          {item.total_units} rooms / flats · {item.vacant_units} vacant
                        </Text>
                      ) : null}
                    </View>
                    {isSelected && <Ionicons name="checkmark-circle" size={18} color={COLORS.primary} />}
                  </TouchableOpacity>
                );
              })}
            </View>
          )}
        </View>
      </View>

      {/* Validity ended: the add / edit buttons below are switched off, the way to continue is right here */}
      {isReadOnly && (
        <View style={styles.disabledNote}>
          <SubscribeLink light />
        </View>
      )}

      {/* ── Subscription Banner ── */}
      <SubscriptionBanner />

      {/* ── Scrollable body ── */}
      <ScrollView
        style={styles.body}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={COLORS.primary} />}
        contentContainerStyle={{ paddingBottom: 40 }}
      >
        {/* ── Quick Actions — separate tiles, four to a row (two rows) ── */}
        <Text style={styles.sectionTitle}>Quick Actions</Text>
        <View style={styles.qaGrid}>
          {chunk(quickActions, 4).map((row, i) => (
            <View key={i} style={styles.qaRow}>
              {row.map(a => <QuickActionBtn key={a.label} {...a} />)}
              {/* an empty slot keeps a short last row the same tile width */}
              {Array.from({ length: 4 - row.length }, (_, k) => <View key={`pad${k}`} style={{ flex: 1 }} />)}
            </View>
          ))}
        </View>

        {/* ── Overview — 2 x 2 coloured cards ── */}
        <Text style={styles.sectionTitle}>Overview</Text>
        <View style={styles.statGrid}>
          <View style={styles.statRow}>
            <StatCard
              label={isPGBuilding ? 'Total Beds' : 'Total Rooms / Flats'}
              value={displayUnits}
              icon="home"
              onPress={navToUnits}
              loading={loading}
            />
            <StatCard
              label={isPGBuilding ? 'Beds Occupied' : 'Occupied'}
              value={Math.max(0, displayOccupied)}
              icon="person"
              onPress={navToOccupied}
              loading={loading}
            />
          </View>
          <View style={styles.statRow}>
            <StatCard
              label={isPGBuilding ? 'Beds Vacant' : 'Vacant'}
              value={Math.max(0, displayVacant)}
              icon="key"
              onPress={() => navigation.navigate('VacantUnits', buildingParam)}
              loading={loading}
            />
            <StatCard
              label="Notice Period"
              value={noticePeriodTenants.length}
              icon="time"
              onPress={() => navigation.navigate('NoticePeriodTenants' as any, buildingParam)}
              loading={loading}
            />
          </View>
        </View>

        {/* ── Payment Summary of the Month ── */}
        {canViewRevenue && (
          <>
            <Text style={styles.sectionTitle}>Payment Summary of the Month</Text>
            <View style={styles.amtRow}>
              <TouchableOpacity style={styles.amtCard} onPress={() => navigation.navigate('CollectedPayments', buildingParam)} activeOpacity={0.8}>
                <Text style={styles.amtLabel}>Received (Rent + Dues)</Text>
                <Text style={[styles.amtValue, { color: COLORS.success }]}>{shownCollected == null ? '—' : formatCurrency(shownCollected)}</Text>
                <Text style={styles.tapHint}>Tap for details ›</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.amtCard} onPress={() => navigation.navigate('Outstanding', buildingParam)} activeOpacity={0.8}>
                <Text style={styles.amtLabel}>Outstanding</Text>
                <Text style={[styles.amtValue, { color: COLORS.warning }]}>{shownPending == null ? '—' : formatCurrency(shownPending)}</Text>
                <Text style={styles.tapHint}>Tap for details ›</Text>
              </TouchableOpacity>
            </View>
          </>
        )}

        {/* ── Service Requests Link Box ── */}
        <TouchableOpacity
          style={styles.serviceBox}
          onPress={() => navigation.navigate('Maintenance' as any, buildingParam)}
          activeOpacity={0.8}
        >
          <View style={styles.serviceIconWrap}>
            <Ionicons name="construct" size={20} color={COLORS.primary} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.serviceTitle}>Service Requests</Text>
            <Text style={styles.serviceCount}>{loading ? '—' : (data?.openMaintenanceCount ?? 0)} Pending / In Progress</Text>
          </View>
          <Ionicons name="chevron-forward" size={16} color={COLORS.primary} />
        </TouchableOpacity>

        {/* ── Bottom links ── */}
        {showSubscribe && (
          <View style={styles.bottomLink}>
            <SubscribeLink />
          </View>
        )}
        {showVerifyPhone && (
          <TouchableOpacity
            style={styles.bottomLink}
            onPress={() => navigation.navigate('VerifyPhone')}
            activeOpacity={0.8}
          >
            <Ionicons name="phone-portrait-outline" size={15} color={COLORS.primary} />
            <Text style={styles.verifyLinkText}>Verify your mobile number</Text>
          </TouchableOpacity>
        )}
      </ScrollView>

    </View>
  );
}

// ── Sub-components ───────────────────────────────────────────────────────────

const StatCard = ({ label, value, icon, onPress, loading, disabled }: any) => (
  <TouchableOpacity style={[styles.statCard, disabled && { opacity: 0.45 }]} onPress={onPress} activeOpacity={0.75} disabled={disabled}>
    <View style={styles.statIconWrap}>
      <Ionicons name={icon} size={18} color={COLORS.primary} />
    </View>
    <View style={{ flex: 1 }}>
      {loading
        ? <View style={styles.statSkeleton} />
        : <Text style={styles.statValue}>{value}</Text>
      }
      <Text style={styles.statLabel} numberOfLines={1}>{label}</Text>
    </View>
  </TouchableOpacity>
);

const chunk = <T,>(items: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, i * size + size));

const QuickActionBtn = ({ label, icon, onPress, disabled }: any) => (
  <TouchableOpacity style={[styles.qaBtn, disabled && { opacity: 0.4 }]} onPress={onPress} activeOpacity={0.75} disabled={disabled}>
    <View style={styles.qaIconWrap}>
      <Ionicons name={icon} size={22} color={COLORS.primary} />
    </View>
    <Text style={styles.qaLabel} numberOfLines={2}>{label}</Text>
  </TouchableOpacity>
);

const styles = StyleSheet.create({
  headerPanel: {
    backgroundColor: COLORS.primaryDark,
    paddingHorizontal: 16,
    paddingBottom: 14,
  },
  appNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 10,
  },
  appIconCircle: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 8,
  },
  appName: {
    fontSize: 18,
    fontWeight: '800',
    color: '#fff',
    flex: 1,
  },
  logoutBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: 'rgba(255,255,255,0.15)',
  },
  logoutText: {
    fontSize: 12,
    color: '#fff',
    fontWeight: '600',
  },
  dropdownBox: {
    backgroundColor: 'rgba(255,255,255,0.15)',
    borderRadius: 10,
    overflow: 'hidden',
  },
  dropdownBoxOpen: {
    backgroundColor: 'rgba(255,255,255,0.15)',
  },
  dropdownTriggerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
  },
  dropdownLabel: {
    fontSize: 14,
    fontWeight: '700',
    color: '#fff',
  },
  dropdownSubLabel: {
    fontSize: 11,
    color: 'rgba(255,255,255,0.8)',
    marginTop: 1,
  },
  dropdownList: {
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.2)',
  },
  dropdownListItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 12,
    gap: 10,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(255,255,255,0.1)',
  },
  dropdownListItemActive: {
    backgroundColor: 'rgba(255,255,255,0.25)',
  },
  dropdownListItemText: {
    fontSize: 14,
    fontWeight: '600',
    color: 'rgba(255,255,255,0.9)',
  },
  dropdownListItemTextActive: {
    color: '#fff',
    fontWeight: '700',
  },
  dropdownListItemSub: {
    fontSize: 11,
    color: 'rgba(255,255,255,0.6)',
    marginTop: 2,
  },
  disabledNote: {
    backgroundColor: COLORS.primaryDark,
    paddingBottom: 10,
    alignItems: 'center',
  },
  bottomLink: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
  },
  verifyLinkText: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.primary,
    textDecorationLine: 'underline',
  },
  sectionTitle: {
    fontSize: 12,
    fontWeight: '800',
    color: COLORS.muted,
    textTransform: 'uppercase',
    letterSpacing: 0.8,
    marginBottom: 8,
    marginLeft: 2,
  },
  qaGrid: {
    gap: 6,
    marginBottom: 20,
  },
  qaRow: {
    flexDirection: 'row',
    gap: 3,
  },
  qaBtn: {
    flex: 1,
    alignItems: 'center',
    gap: 4,
    paddingVertical: 8,
    paddingHorizontal: 0,
    borderRadius: 14,
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  qaIconWrap: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: COLORS.primaryLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qaLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.text,
    textAlign: 'center',
    minHeight: 30,
  },
  body: {
    flex: 1,
    backgroundColor: COLORS.bg,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    paddingTop: 16,
    paddingHorizontal: 14,
  },
  statGrid: {
    gap: 10,
    marginBottom: 20,
  },
  statRow: {
    flexDirection: 'row',
    gap: 10,
  },
  statCard: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: 14,
    paddingVertical: 14,
    paddingHorizontal: 12,
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  statIconWrap: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: COLORS.primaryLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  statValue: {
    fontSize: 24,
    fontWeight: '800',
    color: COLORS.text,
  },
  statLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.text,
    marginTop: 1,
  },
  statSkeleton: {
    height: 24,
    width: 34,
    backgroundColor: COLORS.border,
    borderRadius: 6,
  },
  serviceBox: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 14,
    gap: 12,
  },
  serviceIconWrap: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: COLORS.primaryLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  serviceTitle: { fontSize: 14, fontWeight: '700', color: COLORS.text },
  serviceCount: { fontSize: 12, color: COLORS.muted, marginTop: 1 },
  amtRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 20,
  },
  amtCard: {
    flex: 1,
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 14,
    paddingVertical: 14,
    paddingHorizontal: 12,
  },
  amtLabel: {
    fontSize: 12,
    color: COLORS.text,
    fontWeight: '600',
  },
  amtValue: {
    fontSize: 20,
    fontWeight: '800',
    marginTop: 6,
  },
  tapHint: {
    fontSize: 11,
    color: COLORS.muted,
    marginTop: 4,
  },
});
