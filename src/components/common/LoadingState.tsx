import React from 'react';
import { View, ActivityIndicator, StyleSheet } from 'react-native';
import { COLORS } from '../../constants';

/** Shown while a page's data is loading for the first time, instead of an empty or "nothing here" state. */
export default function LoadingState() {
  return (
    <View style={styles.wrap}>
      <ActivityIndicator size="large" color={COLORS.primary} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', justifyContent: 'center', paddingVertical: 60 },
});
