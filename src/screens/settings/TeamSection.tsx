import React, { useCallback, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Switch } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import Button from '../../components/common/Button';
import FormField from '../../components/common/FormField';
import Card from '../../components/common/Card';
import { COLORS, APP_DOWNLOAD_URL } from '../../constants';
import { showAlert, normalizeUpiPhone, openWhatsApp, buildMemberInviteMessage } from '../../utils';

interface Role {
  id: string; name: string; is_system: boolean;
  can_add_residents: boolean; can_record_payments: boolean; can_manage_residents: boolean;
  can_manage_property: boolean; can_view_revenue: boolean;
}
interface Member {
  id: string; phone: string; full_name: string | null; role_id: string;
  all_properties: boolean; building_ids: string[]; is_active: boolean; member_id: string | null;
}
interface Prop { id: string; name: string }

const joinWithAnd = (a: string[]) => (a.length > 1 ? `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}` : a[0] ?? '');

// Shown under the role chips. Co-owner can do everything the owner can, except manage the team.
const roleText = (r: Role): string => {
  if (r.can_manage_property && r.can_view_revenue) return 'Same access as the Owner, except managing the team.';
  const resident = [r.can_add_residents && 'Add', r.can_manage_residents && 'Edit', r.can_manage_residents && 'Move Out']
    .filter(Boolean) as string[];
  const parts = [
    resident.length ? `${joinWithAnd(resident)} Residents` : '',
    r.can_record_payments ? 'Record Payments' : '',
    r.can_manage_property ? 'Manage Properties and Rooms / Flats' : '',
    r.can_view_revenue ? 'View Reports' : '',
  ].filter(Boolean);
  if (resident.length || r.can_manage_property) return parts.join(', ');
  return parts.length ? `View Only and ${joinWithAnd(parts)}` : 'View Only';
};

// Owner only (shown in Settings): the ready-made roles (Co-owner, Manager, Caretaker), and people invited by
// mobile number. Everything a role allows is enforced by the database as well.
export default function TeamSection() {
  const { ownerId, profile } = useAuth();

  const [roles, setRoles] = useState<Role[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [props, setProps] = useState<Prop[]>([]);

  const [phone, setPhone] = useState('');
  const [memberName, setMemberName] = useState('');
  const [roleId, setRoleId] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [inviting, setInviting] = useState(false);

  const load = useCallback(async () => {
    await supabase.rpc('ensure_default_team_roles');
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
    return () => { setPhone(''); setMemberName(''); setRoleId(''); setPicked([]); };
  }, [load]));

  const roleOf = (id: string) => roles.find(r => r.id === id);
  // A role that manages properties or sees reports always covers all properties (Co-owner).
  // Every other role gets only the properties the owner ticks.
  const needsAll = !!(roleOf(roleId)?.can_manage_property || roleOf(roleId)?.can_view_revenue);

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

  // The invite wording follows the login method the admin has set right now (it can change later).
  const inviteMessage = async (memberName: string, roleName: string) => {
    const { data } = await supabase.from('app_settings').select('value').eq('key', 'login_mode').maybeSingle();
    return buildMemberInviteMessage({
      memberName, ownerName: profile?.full_name ?? '', roleName,
      loginMode: (data as any)?.value === 'phone' ? 'phone' : 'email', appUrl: APP_DOWNLOAD_URL,
    });
  };

  const invite = async () => {
    const digits = normalizeUpiPhone(phone);
    if (!digits) { showAlert('Invalid number', 'Enter a valid 10-digit mobile number.'); return; }
    const role = roleOf(roleId);
    if (!role) { showAlert('Required', 'Choose a role.'); return; }
    if (!needsAll && picked.length === 0) { showAlert('Required', 'Choose at least one property.'); return; }
    setInviting(true);
    const { error } = await supabase.from('property_members').insert({
      owner_id: ownerId, phone: digits, full_name: memberName.trim() || null,
      role_id: roleId, all_properties: needsAll, building_ids: needsAll ? [] : picked,
    });
    setInviting(false);
    if (error) {
      showAlert('Could not invite', error.code === '23505' ? 'This number is already in your team.' : 'Please try again.');
      return;
    }
    const name = memberName.trim();
    setPhone(''); setMemberName(''); setRoleId(''); setPicked([]);
    load();
    // The app cannot send WhatsApp messages by itself: this opens the chat with the message filled in.
    showAlert('Member added', 'Send them the invite on WhatsApp now? It has the app link and how to sign in.', [
      { text: 'Not now', style: 'cancel' },
      { text: 'Send on WhatsApp', onPress: async () => openWhatsApp(digits, await inviteMessage(name, role.name)) },
    ]);
  };

  const sendInviteAgain = async (m: Member) =>
    openWhatsApp(m.phone, await inviteMessage(m.full_name ?? '', roleOf(m.role_id)?.name ?? ''));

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

  const selectedRole = roleOf(roleId);

  return (
    <>
      <Card title="Team Members">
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
            {!m.member_id && (
              <TouchableOpacity onPress={() => sendInviteAgain(m)} hitSlop={8} style={{ marginRight: 10 }}>
                <Ionicons name="logo-whatsapp" size={20} color="#25D366" />
              </TouchableOpacity>
            )}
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
          {roles.map(r => (
            <TouchableOpacity key={r.id} style={[styles.chip, roleId === r.id && styles.chipOn]} onPress={() => setRoleId(r.id)}>
              <Text style={[styles.chipText, roleId === r.id && styles.chipTextOn]}>{r.name}</Text>
            </TouchableOpacity>
          ))}
        </View>
        {selectedRole && (
          <View style={styles.roleInfo}>
            <Text style={styles.roleInfoText}>{roleText(selectedRole)}</Text>
            {!selectedRole.is_system && (
              <TouchableOpacity onPress={() => deleteRole(selectedRole)} hitSlop={8}>
                <Ionicons name="trash-outline" size={18} color={COLORS.danger} />
              </TouchableOpacity>
            )}
          </View>
        )}

        <Text style={styles.label}>
          {needsAll ? 'Properties — this role covers all of them' : 'Properties — tap to choose'}
        </Text>
        <View style={styles.chips}>
          {props.length === 0 && <Text style={styles.muted}>No properties yet.</Text>}
          {props.map(p => {
            const on = needsAll || picked.includes(p.id);
            return (
              <TouchableOpacity key={p.id} disabled={needsAll} activeOpacity={0.7}
                style={[styles.chip, on && styles.chipOn]}
                onPress={() => setPicked(prev => on ? prev.filter(x => x !== p.id) : [...prev, p.id])}>
                <Text style={[styles.chipText, on && styles.chipTextOn]}>{on ? '✓ ' : ''}{p.name}</Text>
              </TouchableOpacity>
            );
          })}
        </View>
        <Button title="Add Member" onPress={invite} loading={inviting} />
      </Card>
    </>
  );
}

const styles = StyleSheet.create({
  muted: { fontSize: 12, color: COLORS.muted, marginTop: 2 },
  label: { fontSize: 13, color: COLORS.muted, marginBottom: 6, fontWeight: '500' },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 8, gap: 8 },
  roleInfo: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12 },
  roleInfoText: { flex: 1, fontSize: 14, lineHeight: 20, color: COLORS.muted },
  rowTitle: { fontSize: 14, fontWeight: '600', color: COLORS.text },
  divider: { height: 1, backgroundColor: COLORS.border, marginVertical: 12 },
  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 6 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 },
  chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 16, borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.bg },
  chipOn: { borderColor: COLORS.primary, backgroundColor: '#EEF2FF' },
  chipText: { fontSize: 13, color: COLORS.text },
  chipTextOn: { color: COLORS.primary, fontWeight: '700' },
});
