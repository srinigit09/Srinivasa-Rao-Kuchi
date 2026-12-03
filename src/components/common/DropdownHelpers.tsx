import React from 'react';
import { View, Text, Pressable, StyleSheet, StyleProp, TextStyle } from 'react-native';
import { propertyWithType } from '../../constants';
import { BuildingType } from '../../types';

/** Property name and its type together on one line, e.g. "SrPG (PG/Hostel)", for property dropdowns. */
export function PropertyLabel({ name, type, nameStyle }: {
  name: string;
  type?: BuildingType | string | null;
  nameStyle?: StyleProp<TextStyle>;
}) {
  return (
    <View style={{ flex: 1 }}>
      <Text style={nameStyle} numberOfLines={1}>{type ? propertyWithType(name, type) : name}</Text>
    </View>
  );
}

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
