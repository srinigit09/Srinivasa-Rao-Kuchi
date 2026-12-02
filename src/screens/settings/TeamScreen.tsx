import React, { useCallback, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, Switch } from 'react-native';
import { useNavigation, useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import Button from '../../components/common/Button';
import FormField from '../../components/common/FormField';
import Card from '../../components/common/Card';
import BlueBannerHeader from '../../components/common/BlueBannerHeader';
import { COLORS } from '../../constants';
import { showAlert } from '../../utils';

interface Role {
  id: string; name: string;
  can_add_residents: boolean; can_record_payments: boolean; can_manage_residents: boolean;
}
interface Member {
  id: string; phone: string; full_name: string | null; role_id: string;
  all_properties: boolean; building_ids: string[]; is_active: boolean; member_id: string | null;
}
interface Prop { id: string; name: string }

const PERMS: { key: 'can_add_residents' | 'can_record_payments' | 'can_manage_residents'; label: string }[] = [
  { key: 'can_add_residents', label: 'Add residents' },
  { key: 'can_record_payments', label: 'Record payments' },
  { key: 'can_manage_residents', label: 'Edit / move out residents' },
];

// Owner only: define roles, invite people by mobile number and choose which properties they can see.
// Members can always view properties, units and rent status and send reminders; they can never change
// properties / units or see reports (enforced by the database as well).
export default function TeamScreen() {
  const navigation = useNavigation();
  const { ownerId } = useAuth();

  const [roles, setRoles] = useState<Role[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [props, setProps] = useState<Prop[]>([]);

  // new role form
  const [roleName, setRoleName] = useState('');
  const [rolePerms, setRolePerms] = useState({ can_add_residents: true, can_record_payments: false, can_manage_residents: false });
  const [savingRole, setSavingRole] = useState(false);

  // invite form
  const [phone, setPhone] = useState('');
  const [memberName, setMemberName] = useState('');
  const [roleId, setRoleId] = useState('');
  const [allProps, setAllProps] = useState(true);
  const [picked, setPicked] = useState<string[]>([]);
  const [inviting, setInviting] = useState(false);

  const load = useCallback(async () => {
    const [r, m, b] = await Promise.all([
      supabase.from('team_roles').select('*').eq('owner_id', ownerId).order('created_at'),
      supabase.from('property_members').select('*').eq('owner_id', ownerId).order('created_at'),
      supabase.from('buildings').select('id, name').eq('owner_id', ownerId).order('name'),
    ]);
    setRoles((r.data as Role[]) ?? []);
    setMembers((m.data as Member[]) ?? []);
    setProps((b.data as Prop[]) ?? []);
  }, [ownerId]);

  // Reload on open; leaving the page drops anything typed but not saved.
  useFocusEffect(useCallback(() => {
    load();
    return () => {
      setRoleName(''); setPhone(''); setMemberName(''); setRoleId(''); setAllProps(true); setPicked([]);
      setRolePerms({ can_add_residents: true, can_record_payments: false, can_manage_residents: false });
    };
  }, [load]));

  const addRole = async () => {
    const name = roleName.trim();
    if (!name) { showAlert('Required', 'Enter a role name, e.g. Caretaker.'); return; }
    setSavingRole(true);
    const { error } = await supabase.from('team_roles').insert({ owner_id: ownerId, name, ...rolePerms });
    setSavingRole(false);
    if (error) {
      showAlert('Could not save', error.code === '23505' ? 'You already have a role with this name.' : 'Please try again.');
      return;
    }
    setRoleName('');
    load();
  };

  const deleteRole = (role: Role) => {
    if (members.some(m => m.role_id === role.id)) {
      showAlert('Role in use', 'Move its members to another role before deleting it.');
      return;
    }
    showAlert('Delete role', `Delete "${role.name}"?`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: async () => {
        const { error } = await supabase.from('team_roles').delete().eq('id', role.id);
        if (error) showAlert('Error', 'Could not delete the role.');
        load();
      } },
    ]);
  };

  const invite = async () => {
    let digits = phone.replace(/\D/g, '');
    if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
    if (!/^[6-9]\d{9}$/.test(digits)) { showAlert('Invalid number', 'Enter a valid 10-digit mobile number.'); return; }
    if (!roleId) { showAlert('Required', 'Choose a role. Create one above first if the list is empty.'); return; }
    if (!allProps && picked.length === 0) { showAlert('Required', 'Choose at least one property, or pick "All properties".'); return; }
    setInviting(true);
    const { error } = await supabase.from('property_members').insert({
      owner_id: ownerId, phone: digits, full_name: memberName.trim() || null,
      role_id: roleId, all_properties: allProps, building_ids: allProps ? [] : picked,
    });
    setInviting(false);
    if (error) {
      showAlert('Could not invite', error.code === '23505' ? 'This number is already in your team.' : 'Please try again.');
      return;
    }
    setPhone(''); setMemberName(''); setRoleId(''); setAllProps(true); setPicked([]);
    showAlert('Member added', 'Ask them to sign in to RentEase with this mobile number. They will see your properties.');
    load();
  };

  const toggleActive = async (m: Member) => {
    await supabase.from('property_members').update({ is_active: !m.is_active }).eq('id', m.id);
    load();
  };

  const removeMember = (m: Member) => {
    showAlert('Remove member', `Remove ${m.full_name || m.phone} from your team?`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: async () => {
        await supabase.from('property_members').delete().eq('id', m.id);
        load();
      } },
    ]);
  };

  const roleOf = (id: string) => roles.find(r => r.id === id);

  return (
    <View style={{ flex: 1, backgroundColor: COLORS.bg }}>
      <BlueBannerHeader title="Team" subtitle="Roles & members" onBack={navigation.canGoBack() ? () => navigation.goBack() : undefined} />
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <Text style={styles.note}>
          Members can view properties, units, residents and rent status, and send reminders. They can never add, edit or
          delete a property or unit, and they cannot see reports or revenue.
        </Text>

        <Card title="Roles">
          {roles.length === 0 && <Text style={styles.muted}>No roles yet. Create the first one below.</Text>}
          {roles.map(r => (
            <View key={r.id} style={styles.row}>
              <View style={{ flex: 1 }}>
                <Text style={styles.rowTitle}>{r.name}</Text>
                <Text style={styles.muted}>
                  {PERMS.filter(p => r[p.key]).map(p => p.label).join(' · ') || 'View only'}
                </Text>
              </View>
              <TouchableOpacity onPress={() => deleteRole(r)} hitSlop={8}>
                <Ionicons name="trash-outline" size={18} color={COLORS.danger} />
              </TouchableOpacity>
            </View>
          ))}

          <View style={styles.divider} />
          <FormField label="New role name" placeholder="e.g. Caretaker" value={roleName} onChangeText={setRoleName} maxLength={40} />
          {PERMS.map(p => (
            <View key={p.key} style={styles.switchRow}>
              <Text style={styles.rowTitle}>{p.label}</Text>
              <Switch
                value={rolePerms[p.key]}
                onValueChange={v => setRolePerms(prev => ({ ...prev, [p.key]: v }))}
                trackColor={{ false: COLORS.border, true: COLORS.primaryLight }}
                thumbColor={rolePerms[p.key] ? COLORS.primary : '#f4f3f4'}
              />
            </View>
          ))}
          <Button title="Add Role" onPress={addRole} loading={savingRole} />
        </Card>

        <Card title="Members">
          {members.length === 0 && <Text style={styles.muted}>No members yet.</Text>}
          {members.map(m => (
            <View key={m.id} style={styles.row}>
              <View style={{ flex: 1 }}>
                <Text style={styles.rowTitle}>{m.full_name || m.phone}</Text>
                <Text style={styles.muted}>
                  {m.phone} · {roleOf(m.role_id)?.name ?? 'Role'} ·{' '}
                  {m.all_properties ? 'All properties' : `${m.building_ids.length} propert${m.building_ids.length === 1 ? 'y' : 'ies'}`}
                </Text>
                <Text style={[styles.muted, { color: m.member_id ? COLORS.success : COLORS.warning }]}>
                  {m.member_id ? (m.is_active ? 'Active' : 'Paused') : 'Invited — waiting for first sign-in'}
                </Text>
              </View>
              <Switch value={m.is_active} onValueChange={() => toggleActive(m)}
                trackColor={{ false: COLORS.border, true: COLORS.primaryLight }}
                thumbColor={m.is_active ? COLORS.primary : '#f4f3f4'} />
              <TouchableOpacity onPress={() => removeMember(m)} hitSlop={8} style={{ marginLeft: 10 }}>
                <Ionicons name="trash-outline" size={18} color={COLORS.danger} />
              </TouchableOpacity>
            </View>
          ))}

          <View style={styles.divider} />
          <FormField label="Mobile number" required placeholder="10-digit mobile" keyboardType="phone-pad" value={phone} onChangeText={setPhone} maxLength={15} />
          <FormField label="Name (optional)" placeholder="e.g. Ramesh" value={memberName} onChangeText={setMemberName} maxLength={80} />

          <Text style={styles.label}>Role</Text>
          <View style={styles.chips}>
            {roles.length === 0 && <Text style={styles.muted}>Create a role first.</Text>}
            {roles.map(r => (
              <TouchableOpacity key={r.id} style={[styles.chip, roleId === r.id && styles.chipOn]} onPress={() => setRoleId(r.id)}>
                <Text style={[styles.chipText, roleId === r.id && styles.chipTextOn]}>{r.name}</Text>
              </TouchableOpacity>
            ))}
          </View>

          <View style={styles.switchRow}>
            <Text style={styles.rowTitle}>All properties</Text>
            <Switch value={allProps} onValueChange={setAllProps}
              trackColor={{ false: COLORS.border, true: COLORS.primaryLight }}
              thumbColor={allProps ? COLORS.primary : '#f4f3f4'} />
          </View>
          {!allProps && (
            <View style={styles.chips}>
              {props.length === 0 && <Text style={styles.muted}>No properties yet.</Text>}
              {props.map(p => {
                const on = picked.includes(p.id);
                return (
                  <TouchableOpacity key={p.id} style={[styles.chip, on && styles.chipOn]}
                    onPress={() => setPicked(prev => on ? prev.filter(x => x !== p.id) : [...prev, p.id])}>
                    <Text style={[styles.chipText, on && styles.chipTextOn]}>{p.name}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          )}
          <Button title="Add Member" onPress={invite} loading={inviting} />
        </Card>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { paddingBottom: 40, flexGrow: 1 },
  note: { fontSize: 12, color: COLORS.muted, lineHeight: 18, marginHorizontal: 16, marginTop: 12 },
  muted: { fontSize: 12, color: COLORS.muted, marginTop: 2 },
  label: { fontSize: 13, color: COLORS.muted, marginBottom: 6, fontWeight: '500' },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 8, gap: 8 },
  rowTitle: { fontSize: 14, fontWeight: '600', color: COLORS.text },
  divider: { height: 1, backgroundColor: COLORS.border, marginVertical: 12 },
  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 6 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 },
  chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 16, borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.bg },
  chipOn: { borderColor: COLORS.primary, backgroundColor: '#EEF2FF' },
  chipText: { fontSize: 13, color: COLORS.text },
  chipTextOn: { color: COLORS.primary, fontWeight: '700' },
});
