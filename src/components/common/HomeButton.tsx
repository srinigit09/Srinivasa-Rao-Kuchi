import React from 'react';
import { TouchableOpacity, Text, StyleSheet } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';

// Jumps back to the Home tab from any screen. Navigating to 'Tabs' pops every screen above it.
export default function HomeButton({ style }: { style?: object }) {
  const navigation = useNavigation<any>();
  return (
    <TouchableOpacity
      style={[styles.btn, style]}
      onPress={() => navigation.navigate('Tabs', { screen: 'Dashboard' })}
      activeOpacity={0.7}
      accessibilityLabel="Go to Home"
      hitSlop={6}
    >
      <Ionicons name="home-outline" size={18} color="#fff" />
      <Text style={styles.label}>Home</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  btn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 36,
    paddingHorizontal: 12,
    borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.18)',
  },
  label: { fontSize: 13, fontWeight: '700', color: '#fff' },
});
