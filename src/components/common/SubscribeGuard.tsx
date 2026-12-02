import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Ionicons } from '@expo/vector-icons';
import { useSubscription } from '../../hooks/useSubscription';
import { usePermissions, Permissions } from '../../hooks/usePermissions';
import { showAlert } from '../../utils';
import { COLORS } from '../../constants';
import type { AppStackParamList } from '../../navigation/RootNavigator';

type Nav = NativeStackNavigationProp<AppStackParamList>;

export const SUBSCRIBE_TEXT = 'Please Subscribe to Continue the Services';

/** Wraps an action that adds / edits / deletes data. Once validity has ended it explains why and offers to subscribe. */
export function useWriteGuard() {
  const { isReadOnly } = useSubscription();
  const navigation = useNavigation<Nav>();
  return (action: () => void) => {
    if (!isReadOnly) { action(); return; }
    showAlert(
      'Validity ended',
      'Your validity has ended, so adding, editing and deleting are switched off. You can still view everything. Please subscribe to continue the services.',
      [
        { text: 'Not now', style: 'cancel' },
        { text: 'Subscribe', onPress: () => navigation.navigate('Activate') },
      ],
    );
  };
}

/** Tappable "Please Subscribe to Continue the Services" line that opens the payment options. */
export function SubscribeLink({ light = false }: { light?: boolean }) {
  const navigation = useNavigation<Nav>();
  return (
    <TouchableOpacity style={styles.link} onPress={() => navigation.navigate('Activate')} activeOpacity={0.8}>
      <Ionicons name="card-outline" size={15} color={light ? '#FFFFFF' : COLORS.primary} />
      <Text style={[styles.linkText, light && { color: '#FFFFFF' }]}>{SUBSCRIBE_TEXT}</Text>
    </TouchableOpacity>
  );
}

/**
 * Wraps a screen that adds or edits data. When validity has ended it shows a read-only notice
 * instead, so every entry point (buttons, cards, deep links) is covered in one place.
 */
export function withWriteAccess<P extends object>(Screen: React.ComponentType<P>): React.ComponentType<P> {
  const Guarded = (props: P) => {
    const { isReadOnly } = useSubscription();
    const navigation = useNavigation<Nav>();
    if (!isReadOnly) return <Screen {...props} />;
    return (
      <View style={styles.blocked}>
        <Ionicons name="lock-closed-outline" size={44} color={COLORS.warning} />
        <Text style={styles.blockedTitle}>Editing is switched off</Text>
        <Text style={styles.blockedText}>
          Your validity has ended. You can still view your data, but adding or changing it needs an active subscription.
        </Text>
        <SubscribeLink />
        <TouchableOpacity onPress={() => navigation.goBack()} style={styles.back}>
          <Text style={styles.backText}>Go back</Text>
        </TouchableOpacity>
      </View>
    );
  };
  Guarded.displayName = `WithWriteAccess(${Screen.displayName || Screen.name || 'Screen'})`;
  return Guarded;
}

/**
 * Wraps a screen that only some people may open (property / unit editing, reports, team). Anyone
 * without the permission sees a notice instead. The database enforces the same rule; this is the
 * app side, so every entry point is covered in one place.
 */
export function withPermission<P extends object>(
  Screen: React.ComponentType<P>,
  allowed: (p: Permissions) => boolean,
  what: string,
): React.ComponentType<P> {
  const Guarded = (props: P) => {
    const perms = usePermissions();
    const navigation = useNavigation<Nav>();
    if (allowed(perms)) return <Screen {...props} />;
    return (
      <View style={styles.blocked}>
        <Ionicons name="lock-closed-outline" size={44} color={COLORS.warning} />
        <Text style={styles.blockedTitle}>Not available</Text>
        <Text style={styles.blockedText}>{what} Please ask the account owner.</Text>
        <TouchableOpacity onPress={() => navigation.goBack()} style={styles.back}>
          <Text style={styles.backText}>Go back</Text>
        </TouchableOpacity>
      </View>
    );
  };
  Guarded.displayName = `WithPermission(${Screen.displayName || Screen.name || 'Screen'})`;
  return Guarded;
}

const styles = StyleSheet.create({
  link: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 8 },
  linkText: { fontSize: 13, fontWeight: '700', color: COLORS.primary, textDecorationLine: 'underline' },
  blocked: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28, gap: 10, backgroundColor: COLORS.bg },
  blockedTitle: { fontSize: 18, fontWeight: '800', color: COLORS.text },
  blockedText: { fontSize: 14, color: COLORS.muted, textAlign: 'center', lineHeight: 20 },
  back: { marginTop: 8, padding: 8 },
  backText: { color: COLORS.muted, fontSize: 14, fontWeight: '600' },
});
