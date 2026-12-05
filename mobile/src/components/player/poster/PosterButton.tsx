import React from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { triggerHaptic } from '../../../hooks/useHaptics';
import type { PosterTheme } from '../../../screens/posterModel';
import { TvFocusable } from '../../../tv';
import AppIcon, { type AppIconName } from '../../AppIcon';
import { POSTER_FONT } from './PosterType';

export interface PosterButtonProps {
  testID?: string;
  theme: PosterTheme;
  accessibilityLabel: string;
  accessibilityRole?: 'button' | 'tab' | 'switch';
  onPress: () => void;
  icon?: AppIconName;
  label?: string;
  size?: 'sm' | 'md' | 'lg';
  /** Filled even without focus: the primary action and the selected tab. */
  filled?: boolean;
  /** A mode that is on, marked with a dot. */
  checked?: boolean;
  selected?: boolean;
  busy?: boolean;
  focusKey?: string;
  preferredFocus?: boolean;
}

const SIZES = {
  sm: { box: 30, glyph: 20 },
  md: { box: 40, glyph: 24 },
  lg: { box: 52, glyph: 32 },
} as const;

/** A two-ink control: focus draws a ring in the ink and fills it. */
export function PosterButton({
  testID,
  theme,
  accessibilityLabel,
  accessibilityRole = 'button',
  onPress,
  icon,
  label,
  size = 'md',
  filled = false,
  checked,
  selected,
  busy = false,
  focusKey,
  preferredFocus,
}: PosterButtonProps) {
  const { box, glyph } = SIZES[size];
  return (
    <TvFocusable
      testID={testID}
      focusKey={focusKey}
      preferredFocus={preferredFocus}
      showFocusRing={false}
      showFocusHighlight={false}
      accessibilityRole={accessibilityRole}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked, selected, busy }}
      onPress={() => {
        triggerHaptic('tap');
        onPress();
      }}
      style={({ focused }) => [styles.ring, { borderColor: focused ? theme.fg : 'transparent' }]}
    >
      {({ focused }) => {
        const solid = filled || focused;
        const color = solid ? theme.bg : theme.fg;
        return (
          <View
            style={[styles.face, { height: box, minWidth: box }, label === undefined ? null : styles.textFace]}
          >
            {/* Mounted with its colour: Android 9 drops the radius when a mounted view turns opaque. */}
            {solid ? <View style={[styles.fill, { backgroundColor: theme.fg }]} /> : null}
            {busy ? (
              <ActivityIndicator accessible={false} color={color} size="small" />
            ) : icon !== undefined ? (
              <AppIcon name={icon} color={color} size={glyph} />
            ) : (
              <Text allowFontScaling={false} numberOfLines={1} style={[POSTER_FONT, styles.label, { color }]}>
                {label}
              </Text>
            )}
            {checked ? <View style={[styles.dot, { backgroundColor: color }]} /> : null}
          </View>
        );
      }}
    </TvFocusable>
  );
}

const styles = StyleSheet.create({
  ring: { borderWidth: 3, borderRadius: 999, padding: 2 },
  face: { alignItems: 'center', justifyContent: 'center' },
  fill: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: 999 },
  textFace: { paddingHorizontal: 12 },
  label: { fontSize: 15, lineHeight: 19 },
  dot: { position: 'absolute', bottom: 3, width: 4, height: 4, borderRadius: 2 },
});
