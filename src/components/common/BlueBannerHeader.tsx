import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity, StatusBar } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { COLORS } from '../../constants';
import HomeButton from './HomeButton';

interface Props {
  title: string;
  subtitle?: string;
  onBack?: () => void;
}

export default function BlueBannerHeader({ title, subtitle, onBack }: Props) {
  const insets = useSafeAreaInsets();
  return (
    <>
      <StatusBar barStyle="light-content" backgroundColor={COLORS.primaryDark} />
      <View style={[styles.banner, { paddingTop: insets.top + 10 }]}>
        <View style={styles.row}>
          {onBack ? (
            <TouchableOpacity style={styles.backBtn} onPress={onBack} activeOpacity={0.7}>
              <Ionicons name="arrow-back" size={22} color="#fff" />
            </TouchableOpacity>
          ) : <View style={styles.backPlaceholder} />}
          <View style={styles.textBlock}>
            <Text style={styles.title}>{title}</Text>
            {/* An empty string (page still loading) keeps the line's height, so the banner never resizes when the count arrives */}
            {subtitle !== undefined ? <Text style={styles.subtitle}>{subtitle || ' '}</Text> : null}
          </View>
          {/* Sub-screens (the ones with a back arrow) get a shortcut to Home. */}
          {onBack ? <HomeButton /> : null}
        </View>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  banner: {
    backgroundColor: COLORS.primaryDark,
    paddingHorizontal: 16,
    paddingBottom: 16,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  backBtn: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: 'rgba(255,255,255,0.18)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  backPlaceholder: { width: 36, height: 36 },
  textBlock: { flex: 1 },
  title: { fontSize: 20, fontWeight: '800', color: '#fff' },
  subtitle: { fontSize: 16, fontWeight: '600', color: 'rgba(255,255,255,0.9)', marginTop: 3 },
});
