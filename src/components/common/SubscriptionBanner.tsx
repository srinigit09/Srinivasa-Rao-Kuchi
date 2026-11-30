import React from 'react';
import { Text, StyleSheet, TouchableOpacity } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useSubscription } from '../../hooks/useSubscription';
import { AppStackParamList } from '../../navigation/RootNavigator';

type Nav = NativeStackNavigationProp<AppStackParamList>;

// Strip under the dashboard header. Only shows under the Paid model, from 7 days before validity ends
// (see useSubscription), so switching the admin setting back to Free removes it.
export default function SubscriptionBanner() {
  const { daysLeft, isExpired, isWarning } = useSubscription();
  const navigation = useNavigation<Nav>();

  if (!isWarning && !isExpired) return null;

  const message = isExpired
    ? 'Your validity has ended. You can view your data, but editing is off. Please subscribe to continue the services.'
    : `Your validity is expiring soon (${daysLeft} day${daysLeft === 1 ? '' : 's'} left). Please subscribe to continue the services.`;

  return (
    <TouchableOpacity
      style={[styles.banner, isExpired ? styles.expired : styles.warning]}
      onPress={() => navigation.navigate('Activate')}
      activeOpacity={0.85}
    >
      <Text style={[styles.text, isExpired ? styles.expiredText : styles.warningText]}>
        {message}
      </Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  banner: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  warning: {
    backgroundColor: '#FFFBEB',
    borderBottomColor: '#FDE68A',
  },
  expired: {
    backgroundColor: '#FEF2F2',
    borderBottomColor: '#FECACA',
  },
  text: {
    fontSize: 13,
    fontWeight: '500',
    lineHeight: 18,
    textAlign: 'center',
  },
  warningText: { color: '#92400E' },
  expiredText: { color: '#991B1B' },
});
