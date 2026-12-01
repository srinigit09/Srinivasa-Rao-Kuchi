import React, { useState, useEffect, useCallback } from 'react';
import {
  View, Text, StyleSheet, TouchableOpacity, Modal, ScrollView, RefreshControl, TextInput,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import { useFocusEffect } from '@react-navigation/native';
import { supabase } from '../../lib/supabase';
import { Profile } from '../../types';
import { COLORS } from '../../constants';
import Button from '../../components/common/Button';
import FormField from '../../components/common/FormField';
import Card from '../../components/common/Card';
import BlueBannerHeader from '../../components/common/BlueBannerHeader';
import { formatDate, showAlert } from '../../utils';
import { useCloseOnBlur } from '../../hooks/useCloseOnBlur';

import { PlanName, planProfileFields } from '../../lib/plans';

// ── Types ────────────────────────────────────────────────────────────────────
type SubscriptionPlan = {
  id: string;
  name: string;
  label: string;
  days: number | null;
  price_per_tenant: number;
  price_per_property: number;
};

type ClientWithSub = Profile;

type BillingModel = 'free' | 'paid';

const PLAN_OPTIONS: PlanName[] = ['unlimited', '30days', '1year', 'custom'];

// Plans offered under each billing model, and how they are labelled.
const MODEL_PLANS: Record<BillingModel, PlanName[]> = {
  free: ['unlimited', '30days', '1year', 'custom'],
  paid: ['30days', '1year', 'custom'],
};
const PLAN_CHOICE_LABEL: Record<BillingModel, Record<PlanName, string>> = {
  free: { unlimited: 'Unlimited', '30days': '30 Days Trial', '1year': '1 Year', custom: 'Custom' },
  paid: { unlimited: 'Unlimited', '30days': '30 Days', '1year': '1 Year', custom: 'Custom' },
};
type LoginMode = 'phone' | 'email';

// A round radio button with a label.
function Radio({ label, selected, onPress, disabled }: { label: string; selected: boolean; onPress: () => void; disabled?: boolean }) {
  return (
    <TouchableOpacity style={styles.radioRow} onPress={onPress} disabled={disabled} activeOpacity={0.7}>
      <View style={[styles.radioOuter, selected && styles.radioOuterOn]}>
        {selected && <View style={styles.radioInner} />}
      </View>
      <Text style={[styles.radioLabel, selected && styles.radioLabelOn]}>{label}</Text>
    </TouchableOpacity>
  );
}

export default function AdminClientsScreen() {
  const navigation = useNavigation();
  const [clients, setClients] = useState<ClientWithSub[]>([]);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [search, setSearch] = useState('');

  // Edit / Details Modal
  const [selectedClient, setSelectedClient] = useState<ClientWithSub | null>(null);
  const [modalVisible, setModalVisible] = useState(false);
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editValidityDays, setEditValidityDays] = useState('30');
  const [editIsActive, setEditIsActive] = useState(true);
  const [saving, setSaving] = useState(false);

  // Subscription fields in modal
  const [editSubPlan, setEditSubPlan] = useState<PlanName>('unlimited');
  const [editSubCustomDays, setEditSubCustomDays] = useState('');
  const [initialPlan, setInitialPlan] = useState<PlanName>('unlimited');
  const [initialDays, setInitialDays] = useState('');

  // Login method shown on the login screen, and the phone-verification requirement
  const [loginMode, setLoginMode] = useState<LoginMode>('email');
  const [requirePhone, setRequirePhone] = useState(false);

  const saveRequirePhone = async (on: boolean) => {
    const previous = requirePhone;
    setRequirePhone(on);
    const { error } = await supabase.from('app_settings').upsert(
      { key: 'require_phone_verification', value: String(on) },
      { onConflict: 'key' }
    );
    if (error) {
      setRequirePhone(previous);
      showAlert('Save Error', error.message);
    }
  };

  // Subscription card: who the chosen plan is applied to
  const [applyPlan, setApplyPlan] = useState<PlanName>('unlimited');
  const [applyCustomDays, setApplyCustomDays] = useState('');
  const [applyScope, setApplyScope] = useState<'all' | 'one'>('all');
  const [clientQuery, setClientQuery] = useState('');
  const [pickedClient, setPickedClient] = useState<ClientWithSub | null>(null);
  const [applyLoading, setApplyLoading] = useState(false);

  // Pricing card
  const [plans, setPlans] = useState<SubscriptionPlan[]>([]);
  const [pricingEdits, setPricingEdits] = useState<Record<string, { price_per_tenant: string; price_per_property: string }>>({});
  const [pricingSaving, setPricingSaving] = useState(false);
  const [subscriptionModel, setSubscriptionModel] = useState<BillingModel>('free');
  const [subModelSaving, setSubModelSaving] = useState(false);

  const fetchClients = useCallback(async () => {
    setLoading(true);
    const { data, error } = await supabase
      .from('profiles')
      .select('*')
      .order('created_at', { ascending: false });

    setLoading(false);
    if (error) {
      showAlert('Error', error.message);
    } else if (data) {
      setClients(data as ClientWithSub[]);
    }
  }, []);

  const fetchOtpSettings = useCallback(async () => {
    const { data } = await supabase
      .from('app_settings')
      .select('key, value')
      .in('key', ['login_mode', 'subscription_model', 'require_phone_verification']);
    if (data) {
      const map: Record<string, string> = {};
      data.forEach((r: { key: string; value: string }) => { map[r.key] = r.value; });
      setLoginMode(map['login_mode'] === 'phone' ? 'phone' : 'email');
      setRequirePhone(map['require_phone_verification'] === 'true');
      setSubscriptionModel((map['subscription_model'] as 'free' | 'paid') || 'free');
    }
  }, []);

  const fetchPlans = useCallback(async () => {
    const { data } = await supabase
      .from('subscription_plans')
      .select('*')
      .order('created_at');
    if (data) {
      setPlans(data as SubscriptionPlan[]);
      const edits: Record<string, { price_per_tenant: string; price_per_property: string }> = {};
      (data as SubscriptionPlan[]).forEach(p => {
        edits[p.id] = {
          price_per_tenant: String(p.price_per_tenant),
          price_per_property: String(p.price_per_property),
        };
      });
      setPricingEdits(edits);
    }
  }, []);

  useEffect(() => {
    fetchClients();
    fetchOtpSettings();
    fetchPlans();
  }, [fetchClients, fetchOtpSettings, fetchPlans]);

  // Reset search on every focus
  useFocusEffect(useCallback(() => {
    setSearch('');
  }, []));

  // Leaving the screen drops anything typed but not saved: the edit modal, the subscription
  // "apply to" fields, and the pricing inputs (reloaded from the saved prices).
  useCloseOnBlur(() => {
    setModalVisible(false);
    setSelectedClient(null);
    setApplyCustomDays('');
    setApplyScope('all');
    setClientQuery('');
    setPickedClient(null);
    fetchPlans();
  });

  const onRefresh = async () => {
    setRefreshing(true);
    await Promise.all([fetchClients(), fetchOtpSettings(), fetchPlans()]);
    setRefreshing(false);
  };

  const saveSubscriptionModel = async (model: BillingModel) => {
    if (model === subscriptionModel) return;
    const previous = subscriptionModel;
    setSubModelSaving(true);
    setSubscriptionModel(model);
    // Paid has no "Unlimited" choice; Free's default is Unlimited.
    if (!MODEL_PLANS[model].includes(applyPlan)) setApplyPlan(MODEL_PLANS[model][0]);
    const { error } = await supabase.from('app_settings').upsert(
      { key: 'subscription_model', value: model },
      { onConflict: 'key' }
    );
    setSubModelSaving(false);
    if (error) {
      setSubscriptionModel(previous);
      showAlert('Save Error', error.message);
    } else {
      showAlert('Saved', model === 'free'
        ? 'Billing model is now Free. Everything is enabled and payment options are hidden.'
        : 'Billing model is now Paid. Clients whose validity has ended become read-only.');
    }
  };

  const handleOpenEdit = (client: ClientWithSub) => {
    const plan = (client.subscription_plan as PlanName) || 'unlimited';
    setSelectedClient(client);
    setEditName(client.full_name || '');
    setEditPhone(client.phone || '');
    setEditIsActive(client.is_active !== false);
    setEditSubPlan(plan);
    setInitialPlan(plan);
    setEditSubCustomDays('');

    let days = '30';
    if (client.valid_until) {
      days = String(Math.max(0, Math.ceil((new Date(client.valid_until).getTime() - Date.now()) / (1000 * 60 * 60 * 24))));
    }
    setEditValidityDays(days);
    setInitialDays(days);

    setModalVisible(true);
  };

  const handleSaveClient = async () => {
    if (!selectedClient) return;
    setSaving(true);

    // Validity is only touched when the admin changed the plan or the number of days, so saving
    // a name or phone never resets a client's validity.
    let validityFields: Record<string, unknown> = {};
    if (editSubPlan !== initialPlan || (editSubPlan === 'custom' && editSubCustomDays)) {
      validityFields = planProfileFields(editSubPlan, editSubCustomDays);
    } else if (editValidityDays !== initialDays) {
      const days = parseInt(editValidityDays, 10);
      if (days > 0) {
        const until = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
        validityFields = { valid_until: until, subscription_expires_at: until };
      }
    }

    const { error } = await supabase
      .from('profiles')
      .update({
        full_name: editName.trim() || null,
        phone: editPhone.trim() || null,
        is_active: editIsActive,
        ...validityFields,
      } as any)
      .eq('id', selectedClient.id);

    setSaving(false);

    if (error) {
      showAlert('Save Error', error.message);
    } else {
      showAlert('Success', 'Client updated successfully.');
      setModalVisible(false);
      fetchClients();
    }
  };

  const handleToggleStatus = async (client: ClientWithSub) => {
    const nextStatus = !(client.is_active !== false);
    const { error } = await supabase
      .from('profiles')
      .update({ is_active: nextStatus })
      .eq('id', client.id);

    if (error) {
      showAlert('Error', error.message);
    } else {
      fetchClients();
    }
  };

  const handleDeleteClient = (client: ClientWithSub) => {
    showAlert(
      'Delete Client',
      `Are you sure you want to delete ${client.full_name || client.email}? This will remove all their data.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            const { error } = await supabase.from('profiles').delete().eq('id', client.id);
            if (error) showAlert('Delete Error', error.message);
            else {
              showAlert('Deleted', 'Client deleted.');
              fetchClients();
            }
          },
        },
      ]
    );
  };

  // ── Apply the chosen plan to everyone, or to one searched client ─────────
  const handleApplyPlan = async () => {
    if (applyPlan === 'custom' && !(parseInt(applyCustomDays, 10) > 0)) {
      showAlert('Invalid', 'Please enter a valid number of days for the Custom plan.');
      return;
    }
    const targets = applyScope === 'all' ? nonAdminClients : (pickedClient ? [pickedClient] : []);
    if (targets.length === 0) {
      showAlert('Pick a client', 'Search and tap a client first.');
      return;
    }
    const planText = PLAN_CHOICE_LABEL[subscriptionModel][applyPlan];
    const who = applyScope === 'all' ? `all ${targets.length} clients` : (targets[0].full_name || targets[0].email || 'this client');
    showAlert(
      'Apply plan',
      `Set the "${planText}" plan for ${who}? Their validity restarts from today.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Apply',
          onPress: async () => {
            setApplyLoading(true);
            const { error } = await supabase
              .from('profiles')
              .update(planProfileFields(applyPlan, applyCustomDays) as any)
              .in('id', targets.map(c => c.id));
            setApplyLoading(false);
            if (error) showAlert('Error', error.message);
            else {
              showAlert('Done', `Plan applied to ${who}.`);
              setPickedClient(null);
              setClientQuery('');
              fetchClients();
            }
          },
        },
      ]
    );
  };

  // ── Save pricing ──────────────────────────────────────────────────────────
  const handleSavePricing = async () => {
    setPricingSaving(true);
    const updates = plans.map(p => {
      const edit = pricingEdits[p.id];
      return supabase
        .from('subscription_plans')
        .update({
          price_per_tenant: parseFloat(edit?.price_per_tenant ?? '0') || 0,
          price_per_property: parseFloat(edit?.price_per_property ?? '0') || 0,
        })
        .eq('id', p.id);
    });
    const results = await Promise.all(updates);
    setPricingSaving(false);
    const err = results.find(r => r.error)?.error;
    if (err) showAlert('Save Error', err.message);
    else {
      showAlert('Saved', 'Pricing updated successfully.');
      fetchPlans();
    }
  };

  const nonAdminClients = clients.filter(c => c.role !== 'admin');
  const unverifiedClients = nonAdminClients.filter(c => !c.phone_number);
  const verifiedCount = nonAdminClients.length - unverifiedClients.length;

  const filtered = clients.filter(c => {
    const q = search.toLowerCase();
    return (
      (c.full_name || '').toLowerCase().includes(q) ||
      (c.email || '').toLowerCase().includes(q) ||
      (c.phone || '').includes(q)
    );
  });

  const renderClientItem = ({ item }: { item: ClientWithSub }) => {
    const isActive = item.is_active !== false;
    const isExpired = item.valid_until ? new Date(item.valid_until) < new Date() : false;
    const isAdminRole = item.role === 'admin';
    const subPlan = item.subscription_plan || 'unlimited';

    return (
      <View style={styles.clientCard}>
        <View style={styles.cardHeader}>
          <View style={{ flex: 1 }}>
            <View style={styles.nameRow}>
              <Text style={styles.clientName}>{item.full_name || 'Unnamed Client'}</Text>
              {isAdminRole && <Text style={styles.adminBadge}>ADMIN</Text>}
            </View>
            <Text style={styles.clientSub}>✉️ {item.email || 'No email'}</Text>
            {item.phone_number
              ? <Text style={styles.clientSub}>📞 {item.phone_number} ✓ verified</Text>
              : item.phone
                ? <Text style={styles.clientSub}>📞 {item.phone} (not verified)</Text>
                : null}
            {item.dob ? <Text style={styles.clientSub}>🎂 DOB: {item.dob}</Text> : null}
            <Text style={styles.clientSub}>
              ⏳ Validity: {item.valid_until ? `until ${formatDate(item.valid_until)}` : 'never expires'}{isExpired ? ' (EXPIRED)' : ''}
            </Text>
            {!isAdminRole && <Text style={styles.clientSub}>📋 Plan: {PLAN_CHOICE_LABEL.paid[subPlan as PlanName] ?? subPlan}</Text>}
          </View>

          <View style={styles.statusCol}>
            <View style={[styles.statusBadge, isActive ? styles.activeBadge : styles.inactiveBadge]}>
              <Text style={[styles.statusText, isActive ? styles.activeText : styles.inactiveText]}>
                {isActive ? 'Active' : 'Disabled'}
              </Text>
            </View>
          </View>
        </View>

        {/* Modify button → shows action menu */}
        {!isAdminRole && (
          <View style={styles.actionRow}>
            <TouchableOpacity style={styles.actionBtn} onPress={() => handleOpenEdit(item)}>
              <Ionicons name="create-outline" size={16} color={COLORS.primary} />
              <Text style={styles.actionBtnText}>Edit Details</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.actionBtn}
              onPress={() => handleToggleStatus(item)}
            >
              <Ionicons
                name={isActive ? 'pause-circle-outline' : 'play-circle-outline'}
                size={16}
                color={isActive ? COLORS.warning : COLORS.success}
              />
              <Text style={[styles.actionBtnText, { color: isActive ? COLORS.warning : COLORS.success }]}>
                {isActive ? 'Deactivate' : 'Activate'}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity style={styles.actionBtn} onPress={() => handleDeleteClient(item)}>
              <Ionicons name="trash-outline" size={16} color={COLORS.danger} />
              <Text style={[styles.actionBtnText, { color: COLORS.danger }]}>Delete</Text>
            </TouchableOpacity>
          </View>
        )}
      </View>
    );
  };

  return (
    <View style={styles.container}>
      <BlueBannerHeader
        title="Client Management"
        subtitle={`${clients.filter(c => c.role !== 'admin').length} clients registered`}
        onBack={navigation.canGoBack() ? () => navigation.goBack() : undefined}
      />

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      >

      {/* Login Settings Card */}
      <Card title="🔐 Login Settings">
        <Text style={styles.cardHint}>
          Choose which login screen users see first. Codes are always sent and checked on the server; SMS needs the MSG91 edge functions deployed.
        </Text>
        <Text style={styles.otpSettingLabel}>Login Method</Text>
        <View style={styles.planRow}>
          {(['email', 'phone'] as LoginMode[]).map((mode) => {
            const labels: Record<LoginMode, string> = {
              phone: 'SMS OTP',
              email: 'Email OTP',
            };
            return (
              <TouchableOpacity
                key={mode}
                style={[styles.planChip, loginMode === mode && styles.planChipActive]}
                onPress={async () => {
                  const previous = loginMode;
                  setLoginMode(mode);
                  const { error } = await supabase.from('app_settings').upsert(
                    { key: 'login_mode', value: mode },
                    { onConflict: 'key' }
                  );
                  if (error) {
                    setLoginMode(previous);
                    showAlert('Save Error', error.message);
                  }
                }}
              >
                <Text style={[styles.planChipText, loginMode === mode && styles.planChipTextActive]}>
                  {labels[mode]}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>

        {/* Phone verification: every existing user links a verified mobile number before SMS login */}
        <Text style={[styles.otpSettingLabel, { marginTop: 16 }]}>Mobile number verification</Text>
        <Text style={styles.cardHint}>
          {verifiedCount} of {nonAdminClients.length} users have a verified mobile number.
          Turn this on to ask every user (never you, the admin) to verify one by SMS. They see a popup once a day and can skip it up to 8 times; after that it can no longer be skipped. Until they verify, a "Verify your mobile number" link stays at the bottom of their Home screen. Wait until everyone is verified before switching Login Method to SMS OTP. Needs the verify-phone function and MSG91.
        </Text>
        <View style={styles.planRow}>
          {([true, false] as const).map((on) => (
            <TouchableOpacity
              key={String(on)}
              style={[styles.planChip, requirePhone === on && styles.planChipActive]}
              onPress={() => saveRequirePhone(on)}
            >
              <Text style={[styles.planChipText, requirePhone === on && styles.planChipTextActive]}>
                {on ? 'Required' : 'Not required'}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
        {unverifiedClients.length > 0 && (
          <Text style={[styles.cardHint, { marginTop: 10 }]}>
            Not verified yet: {unverifiedClients.slice(0, 8).map(c => c.full_name || c.email || 'Unnamed').join(', ')}
            {unverifiedClients.length > 8 ? ` and ${unverifiedClients.length - 8} more` : ''}
          </Text>
        )}
      </Card>

      {/* Subscription card: billing model, plan, who it applies to, and the price */}
      <Card title="📦 Subscription Model">
        <Text style={styles.otpSettingLabel}>Billing Model</Text>
        <View style={styles.radioGroup}>
          <Radio label="Free" selected={subscriptionModel === 'free'} disabled={subModelSaving} onPress={() => saveSubscriptionModel('free')} />
          <Radio label="Paid" selected={subscriptionModel === 'paid'} disabled={subModelSaving} onPress={() => saveSubscriptionModel('paid')} />
        </View>
        <Text style={styles.cardHint}>
          {subscriptionModel === 'free'
            ? 'Free: nothing is restricted and no payment options are shown to clients.'
            : 'Paid: when a client\'s validity ends they can still log in and view data, but adding, editing and deleting are switched off until they subscribe.'}
        </Text>

        <Text style={[styles.otpSettingLabel, { marginTop: 6 }]}>Plan</Text>
        <View style={styles.radioGroup}>
          {MODEL_PLANS[subscriptionModel].map(p => (
            <Radio key={p} label={PLAN_CHOICE_LABEL[subscriptionModel][p]} selected={applyPlan === p} onPress={() => setApplyPlan(p)} />
          ))}
        </View>
        {applyPlan === 'custom' && (
          <FormField
            label="Custom Days"
            value={applyCustomDays}
            onChangeText={setApplyCustomDays}
            placeholder="e.g. 90"
            keyboardType="numeric"
          />
        )}

        {/* Pricing for the selected plan (Paid model only) */}
        {subscriptionModel === 'paid' && (() => {
          const plan = plans.find(p => p.name === applyPlan);
          if (!plan) return null;
          return (
            <View style={styles.pricingRow}>
              <Text style={styles.pricingLabel}>Pricing · {plan.label}</Text>
              <View style={styles.pricingInputs}>
                <View style={styles.pricingField}>
                  <Text style={styles.pricingFieldLabel}>Per Tenant (₹)</Text>
                  <TextInput
                    style={styles.pricingInput}
                    value={pricingEdits[plan.id]?.price_per_tenant ?? ''}
                    onChangeText={v => setPricingEdits(prev => ({ ...prev, [plan.id]: { ...prev[plan.id], price_per_tenant: v } }))}
                    keyboardType="numeric"
                    placeholder="0"
                    placeholderTextColor={COLORS.muted}
                  />
                </View>
                <View style={styles.pricingField}>
                  <Text style={styles.pricingFieldLabel}>Per Property (₹)</Text>
                  <TextInput
                    style={styles.pricingInput}
                    value={pricingEdits[plan.id]?.price_per_property ?? ''}
                    onChangeText={v => setPricingEdits(prev => ({ ...prev, [plan.id]: { ...prev[plan.id], price_per_property: v } }))}
                    keyboardType="numeric"
                    placeholder="0"
                    placeholderTextColor={COLORS.muted}
                  />
                </View>
              </View>
              <Button title="Save Pricing" variant="ghost" onPress={handleSavePricing} loading={pricingSaving} style={{ marginTop: 8 }} />
            </View>
          );
        })()}

        <Text style={[styles.otpSettingLabel, { marginTop: 14 }]}>Apply this plan to</Text>
        <View style={styles.radioGroup}>
          <Radio label="All clients" selected={applyScope === 'all'} onPress={() => setApplyScope('all')} />
          <Radio label="One client (search)" selected={applyScope === 'one'} onPress={() => setApplyScope('one')} />
        </View>

        {applyScope === 'one' && (
          <View style={{ marginBottom: 8 }}>
            <View style={styles.pickSearch}>
              <Ionicons name="search-outline" size={16} color={COLORS.muted} />
              <TextInput
                style={styles.searchInput}
                placeholder="Search by name, email or phone"
                placeholderTextColor={COLORS.muted}
                value={clientQuery}
                onChangeText={t => { setClientQuery(t); setPickedClient(null); }}
              />
            </View>
            {pickedClient ? (
              <Text style={styles.pickedText}>
                Selected: {pickedClient.full_name || pickedClient.email}
                {pickedClient.valid_until ? ` · valid until ${formatDate(pickedClient.valid_until)}` : ' · never expires'}
              </Text>
            ) : clientQuery.trim().length > 0 ? (
              nonAdminClients
                .filter(c => {
                  const q = clientQuery.trim().toLowerCase();
                  return (c.full_name || '').toLowerCase().includes(q)
                    || (c.email || '').toLowerCase().includes(q)
                    || (c.phone || '').includes(q)
                    || (c.phone_number || '').includes(q);
                })
                .slice(0, 6)
                .map(c => (
                  <TouchableOpacity key={c.id} style={styles.pickRow} onPress={() => setPickedClient(c)}>
                    <Text style={styles.pickName}>{c.full_name || 'Unnamed'}</Text>
                    <Text style={styles.pickSub}>{c.email || c.phone_number || c.phone || ''}</Text>
                  </TouchableOpacity>
                ))
            ) : null}
          </View>
        )}

        <Button
          title={applyScope === 'all' ? 'Apply to All Clients' : 'Apply to Selected Client'}
          onPress={handleApplyPlan}
          loading={applyLoading}
          style={{ marginTop: 4 }}
        />
      </Card>

      <View style={styles.searchWrap}>
        <Ionicons name="search-outline" size={18} color={COLORS.muted} />
        <TextInput
          style={styles.searchInput}
          placeholder="Search client by name, email, phone"
          placeholderTextColor={COLORS.muted}
          value={search}
          onChangeText={setSearch}
        />
        {search.length > 0 && (
          <TouchableOpacity onPress={() => setSearch('')} style={{ paddingRight: 4 }}>
            <Ionicons name="close-circle" size={18} color={COLORS.muted} />
          </TouchableOpacity>
        )}
      </View>

      {filtered.length === 0 ? (
        <View style={styles.emptyWrap}>
          <Text style={styles.emptyText}>{loading ? 'Loading clients...' : 'No clients found'}</Text>
        </View>
      ) : (
        filtered.map(item => (
          <View key={item.id} style={styles.listPad}>
            {renderClientItem({ item })}
          </View>
        ))
      )}

      </ScrollView>

      {/* Edit Client Modal — bottom sheet */}
      <Modal visible={modalVisible} animationType="fade" transparent statusBarTranslucent onRequestClose={() => setModalVisible(false)}>
        <TouchableOpacity style={styles.modalBackdrop} activeOpacity={1} onPress={() => setModalVisible(false)}>
          <TouchableOpacity activeOpacity={1} style={styles.modalBox}>
            <ScrollView keyboardShouldPersistTaps="handled">
              <Text style={styles.modalTitle}>Edit Client Profile</Text>
              <Text style={styles.modalSub}>{selectedClient?.email}</Text>

              <FormField
                label="Full Name"
                value={editName}
                onChangeText={setEditName}
                placeholder="Client Name"
              />

              <FormField
                label="Mobile Number"
                value={editPhone}
                onChangeText={setEditPhone}
                placeholder="10-digit mobile"
                keyboardType="phone-pad"
              />

              {/* Subscription plan: picking a different plan restarts the validity from today */}
              <Text style={styles.subPlanLabel}>Plan</Text>
              <View style={styles.radioGroup}>
                {PLAN_OPTIONS.map(p => (
                  <Radio key={p} label={PLAN_CHOICE_LABEL.paid[p]} selected={editSubPlan === p} onPress={() => setEditSubPlan(p)} />
                ))}
              </View>
              {editSubPlan === 'custom' ? (
                <FormField
                  label="Custom Days (from today)"
                  value={editSubCustomDays}
                  onChangeText={setEditSubCustomDays}
                  placeholder="e.g. 90"
                  keyboardType="numeric"
                />
              ) : editSubPlan !== 'unlimited' && editSubPlan === initialPlan ? (
                <FormField
                  label="Days of validity left"
                  value={editValidityDays}
                  onChangeText={setEditValidityDays}
                  placeholder="e.g. 30"
                  keyboardType="numeric"
                />
              ) : null}

              <View style={styles.toggleRow}>
                <Text style={styles.toggleLabel}>Client Account Status</Text>
                <TouchableOpacity
                  style={[styles.statusBadge, editIsActive ? styles.activeBadge : styles.inactiveBadge]}
                  onPress={() => setEditIsActive(!editIsActive)}
                >
                  <Text style={[styles.statusText, editIsActive ? styles.activeText : styles.inactiveText]}>
                    {editIsActive ? 'Active' : 'Disabled'}
                  </Text>
                </TouchableOpacity>
              </View>

              <View style={styles.modalBtns}>
                <Button title="Cancel" variant="ghost" onPress={() => setModalVisible(false)} style={{ flex: 1 }} />
                <Button title="Save Changes" onPress={handleSaveClient} loading={saving} style={{ flex: 1 }} />
              </View>
            </ScrollView>
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.bg },
  scrollContent: { paddingBottom: 40 },
  listPad: { paddingHorizontal: 12, paddingBottom: 8 },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.white,
    margin: 12,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    gap: 8,
  },
  searchInput: {
    flex: 1,
    paddingVertical: 10,
    fontSize: 14,
    color: COLORS.text,
  },
  list: { padding: 12, gap: 10 },
  clientCard: {
    backgroundColor: COLORS.white,
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  cardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  clientName: { fontSize: 16, fontWeight: '700', color: COLORS.text },
  adminBadge: {
    fontSize: 10,
    fontWeight: '700',
    backgroundColor: '#FEF3C7',
    color: '#D97706',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  clientSub: { fontSize: 13, color: COLORS.muted, marginTop: 2 },
  statusCol: { alignItems: 'flex-end' },
  statusBadge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12 },
  activeBadge: { backgroundColor: COLORS.successLight },
  inactiveBadge: { backgroundColor: COLORS.dangerLight },
  statusText: { fontSize: 12, fontWeight: '600' },
  activeText: { color: COLORS.success },
  inactiveText: { color: COLORS.danger },
  actionRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 16,
    marginTop: 12,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  actionBtn: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  actionBtnText: { fontSize: 13, fontWeight: '600', color: COLORS.primary },
  emptyWrap: { alignItems: 'center', padding: 32 },
  emptyText: { color: COLORS.muted },
  otpSettingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
    gap: 12,
  },
  otpSettingLabel: { fontSize: 14, fontWeight: '600', color: COLORS.text },
  otpSettingHint: { fontSize: 12, color: COLORS.muted, marginTop: 2 },
  cardHint: { fontSize: 12, color: COLORS.muted, marginBottom: 10 },
  planRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 10 },
  planChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.bg,
  },
  planChipActive: { borderColor: COLORS.primary, backgroundColor: '#EEF2FF' },
  planChipText: { fontSize: 13, color: COLORS.muted, fontWeight: '500' },
  planChipTextActive: { color: COLORS.primary, fontWeight: '700' },
  subPlanLabel: { fontSize: 13, fontWeight: '600', color: COLORS.text, marginBottom: 8, marginTop: 4 },
  pricingRow: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 8,
    padding: 10,
    marginBottom: 8,
  },
  pricingLabel: { fontSize: 13, fontWeight: '600', color: COLORS.text, marginBottom: 8 },
  pricingInputs: { flexDirection: 'row', gap: 10 },
  pricingField: { flex: 1 },
  pricingFieldLabel: { fontSize: 11, color: COLORS.muted, marginBottom: 4 },
  pricingInput: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 6,
    padding: 8,
    fontSize: 14,
    color: COLORS.text,
    backgroundColor: COLORS.white,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'flex-end',
  },
  modalBox: {
    backgroundColor: COLORS.white,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 20,
    paddingBottom: 36,
    maxHeight: '92%',
  },
  modalTitle: { fontSize: 20, fontWeight: '700', color: COLORS.text },
  modalSub: { fontSize: 13, color: COLORS.muted, marginBottom: 16, marginTop: 2 },
  toggleRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginVertical: 12,
  },
  radioGroup: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 18, rowGap: 6, marginTop: 6, marginBottom: 10 },
  radioRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 },
  radioOuter: {
    width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: COLORS.border,
    alignItems: 'center', justifyContent: 'center', backgroundColor: COLORS.white,
  },
  radioOuterOn: { borderColor: COLORS.primary },
  radioInner: { width: 10, height: 10, borderRadius: 5, backgroundColor: COLORS.primary },
  radioLabel: { fontSize: 14, color: COLORS.muted, fontWeight: '500' },
  radioLabelOn: { color: COLORS.text, fontWeight: '700' },
  pickSearch: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    borderWidth: 1, borderColor: COLORS.border, borderRadius: 8,
    paddingHorizontal: 10, backgroundColor: COLORS.white,
  },
  pickRow: { paddingVertical: 8, paddingHorizontal: 4, borderBottomWidth: 1, borderBottomColor: COLORS.border },
  pickName: { fontSize: 14, fontWeight: '600', color: COLORS.text },
  pickSub: { fontSize: 12, color: COLORS.muted },
  pickedText: { fontSize: 13, color: COLORS.success, fontWeight: '600', marginTop: 8 },
  toggleLabel: { fontSize: 14, fontWeight: '600', color: COLORS.text },
  modalBtns: { flexDirection: 'row', gap: 10, marginTop: 16 },
});
