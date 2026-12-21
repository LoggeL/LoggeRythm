import React from 'react';
import { View } from 'react-native';
import { useKeyboardInset } from './library/useKeyboardInset';

/**
 * Last child of a full-height screen with text inputs further down: takes the
 * keyboard's height, because the edge-to-edge window does not shrink for it.
 * The ScrollView above then gets smaller, and Android scrolls the focused
 * field back into view by itself. Put it next to the bottom safe-area spacer,
 * which covers the navigation bar the keyboard height leaves out.
 */
export function KeyboardSpacer() {
  const inset = useKeyboardInset();
  if (inset <= 0) return null;
  return <View testID="keyboard-spacer" pointerEvents="none" style={{ height: inset }} />;
}
