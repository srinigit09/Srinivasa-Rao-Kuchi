import React from 'react';
import { View, Text, Pressable, StyleSheet, StyleProp, TextStyle } from 'react-native';
import { PROPERTY_TYPES } from '../../constants';
import { BuildingType } from '../../types';

/** Short property-type tag shown under / next to a property name in every property dropdown. */
export const propertyTypeBadge = (type?: BuildingType | string | null): string =>
  PROPERTY_TYPES.find(p => p.id === type)?.badge ?? '🏢 Property';

/** Property name with its type underneath, for the trigger row and the items of a property dropdown. */
export function PropertyLabel({ name, type, nameStyle, subStyle, extra }: {
  name: string;
  type?: BuildingType | string | null;
  nameStyle?: StyleProp<TextStyle>;
  subStyle?: StyleProp<TextStyle>;
  extra?: string;   // appended after the type, e.g. "12 units · 3 vacant"
}) {
  return (
    <View style={{ flex: 1 }}>
      <Text style={nameStyle} numberOfLines={1}>{name}</Text>
      {type ? (
        <Text style={[labelStyles.sub, subStyle]} numberOfLines={1}>
          {propertyTypeBadge(type)}{extra ? ` · ${extra}` : ''}
        </Text>
      ) : null}
    </View>
  );
}

const labelStyles = StyleSheet.create({
  sub: { fontSize: 11, color: '#6B7280', marginTop: 1 },
});

// Shared pieces for the inline "expanding box" dropdowns.
//
// Outside-tap closing: render <DropdownBackdrop> as a direct child of the screen's root View.
// It covers the whole screen at zIndex DROPDOWN_Z - 10; the dropdown box (and the screen header)
// sit at zIndex DROPDOWN_Z so they stay tappable above it.

export const DROPDOWN_Z = 20;

export function DropdownBackdrop({ visible, onPress }: { visible: boolean; onPress: () => void }) {
  if (!visible) return null;
  return <Pressable style={styles.backdrop} onPress={onPress} />;
}

/** Up/down arrows when there is nothing to choose from, otherwise a chevron that follows open/closed. */
export const dropdownArrow = (open: boolean, hasItems: boolean) =>
  !hasItems ? 'chevron-expand' : open ? 'chevron-up' : 'chevron-down';

const styles = StyleSheet.create({
  backdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: DROPDOWN_Z - 10 },
});
