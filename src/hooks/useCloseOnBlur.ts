import { useCallback, useRef } from 'react';
import { useFocusEffect } from '@react-navigation/native';

/**
 * Runs `onBlur` whenever the screen loses focus (tab switch, pushing another screen, going back).
 * Used to close open dropdowns, leave selection mode and drop unsaved form input.
 * The callback is read through a ref so it only fires on blur, never when its identity changes.
 */
export function useCloseOnBlur(onBlur: () => void) {
  const ref = useRef(onBlur);
  ref.current = onBlur;
  useFocusEffect(useCallback(() => () => ref.current(), []));
}
