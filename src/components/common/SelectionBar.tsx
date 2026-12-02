import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { COLORS } from '../../constants';

/** Checkbox at the end of a list item. Tapping it ticks the item without opening it. */
export function SelectCheckbox({ checked, onPress }: { checked: boolean; onPress: () => void }) {
  return (
    <TouchableOpacity onPress={onPress} hitSlop={10} activeOpacity={0.7} accessibilityRole="checkbox" accessibilityState={{ checked }}>
      <View style={[styles.box, checked && styles.boxChecked]}>
        {checked && <Ionicons name="checkmark" size={15} color="#fff" />}
      </View>
    </TouchableOpacity>
  );
}

/** Top-right "Select All" / "De-Select All" (with the number ticked on the left). */
export function SelectAllRow({ count, total, onSelectAll, onClear }: {
  count: number; total: number; onSelectAll: () => void; onClear: () => void;
}) {
  if (total === 0) return null;
  const allSelected = count === total;
  return (
    <View style={styles.allRow}>
      <Text style={styles.countText}>{count > 0 ? `${count} selected` : ''}</Text>
      <TouchableOpacity onPress={allSelected ? onClear : onSelectAll} hitSlop={8}>
        <Text style={styles.allText}>{allSelected ? 'De-Select All' : 'Select All'}</Text>
      </TouchableOpacity>
    </View>
  );
}

/** Delete button floating at the bottom right; only there while something is ticked. */
export function DeleteButton({ count, onPress, busy }: { count: number; onPress: () => void; busy?: boolean }) {
  const insets = useSafeAreaInsets();
  if (count === 0) return null;
  return (
    <TouchableOpacity
      style={[styles.deleteBtn, { bottom: insets.bottom + 16 }, busy && { opacity: 0.6 }]}
      onPress={onPress}
      disabled={busy}
      activeOpacity={0.85}
    >
      <Ionicons name="trash-outline" size={18} color="#fff" />
      <Text style={styles.deleteText}>{busy ? 'Deleting…' : `Delete (${count})`}</Text>
    </TouchableOpacity>
  );
}

export interface BarAction {
  key: string;
  icon: React.ComponentProps<typeof Ionicons>['name'];
  label: string;
  onPress: () => void;
  color?: string;
  disabled?: boolean;
}

/**
 * Bottom bar shown while something is ticked: common actions on the left, Delete on the right.
 * Replaces DeleteButton on screens that have more than just delete.
 */
export function SelectionActionBar({ count, actions, onDelete, busy, canDelete = true }: {
  count: number; actions: BarAction[]; onDelete: () => void; busy?: boolean; canDelete?: boolean;
}) {
  const insets = useSafeAreaInsets();
  if (count === 0) return null;
  return (
    <View style={[styles.actionBar, { paddingBottom: insets.bottom + 10 }]}>
      <View style={styles.actionGroup}>
        {actions.map(a => (
          <TouchableOpacity
            key={a.key}
            style={[styles.actionBtn, a.disabled && { opacity: 0.35 }]}
            onPress={a.onPress}
            disabled={a.disabled}
            activeOpacity={0.7}
          >
            <Ionicons name={a.icon} size={20} color={a.color ?? COLORS.primary} />
            <Text style={[styles.actionText, { color: a.color ?? COLORS.primary }]} numberOfLines={1}>{a.label}</Text>
          </TouchableOpacity>
        ))}
      </View>
      {canDelete && (
        <TouchableOpacity
          style={[styles.barDelete, busy && { opacity: 0.6 }]}
          onPress={onDelete}
          disabled={busy}
          activeOpacity={0.85}
        >
          <Ionicons name="trash-outline" size={18} color="#fff" />
          <Text style={styles.deleteText}>{busy ? 'Deleting…' : `Delete (${count})`}</Text>
        </TouchableOpacity>
      )}
    </View>
  );
}

/** Extra space at the end of a list so the floating Delete button never covers the last item. */
export const listBottomPad = (count: number) => (count > 0 ? { paddingBottom: 90 } : null);

const styles = StyleSheet.create({
  box: {
    width: 22, height: 22, borderRadius: 6, borderWidth: 2, borderColor: COLORS.border,
    alignItems: 'center', justifyContent: 'center', backgroundColor: COLORS.white,
  },
  boxChecked: { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
  allRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 4, paddingBottom: 8, minHeight: 28,
  },
  countText: { fontSize: 13, fontWeight: '600', color: COLORS.muted },
  allText: { fontSize: 13, fontWeight: '700', color: COLORS.primary },
  deleteBtn: {
    position: 'absolute', right: 16, zIndex: 30,
    flexDirection: 'row', alignItems: 'center', gap: 8,
    backgroundColor: COLORS.danger, borderRadius: 28, paddingHorizontal: 20, paddingVertical: 13,
    shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 8, shadowOffset: { width: 0, height: 3 }, elevation: 8,
  },
  deleteText: { color: '#fff', fontWeight: '700', fontSize: 15 },
  actionBar: {
    position: 'absolute', left: 0, right: 0, bottom: 0, zIndex: 30,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8,
    backgroundColor: COLORS.white, borderTopWidth: 1, borderTopColor: COLORS.border,
    paddingHorizontal: 12, paddingTop: 10,
    shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 8, shadowOffset: { width: 0, height: -2 }, elevation: 10,
  },
  actionGroup: { flexDirection: 'row', flex: 1, gap: 4 },
  actionBtn: { alignItems: 'center', gap: 2, paddingHorizontal: 8, minWidth: 56 },
  actionText: { fontSize: 11, fontWeight: '700' },
  barDelete: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    backgroundColor: COLORS.danger, borderRadius: 24, paddingHorizontal: 16, paddingVertical: 11,
  },
});
