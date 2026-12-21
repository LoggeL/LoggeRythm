import React from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { colors, metrics, opacity, radii, spacing } from '../../theme';
import type { AppIconName } from '../AppIcon';
import { AppText } from './AppText';
import { GlyphTile, type GlyphTileTone } from './GlyphTile';
import { createFocusRingController, FocusRingOverlay } from './PressableScale';
import { Switch } from './Switch';

export interface SwitchRowProps {
  label: string;
  /** What the setting does or currently means; also the accessibility hint. */
  hint?: string;
  value: boolean;
  onValueChange: (next: boolean) => void;
  /** The setting cannot be changed right now. */
  disabled?: boolean;
  /** A change is being saved: presses are ignored, but the row does not dim. */
  busy?: boolean;
  /** Leading glyph tile, as in bottom-sheet menus and profile sections. */
  icon?: AppIconName;
  iconTone?: GlyphTileTone;
  /** Side padding and a pressed fill, for rows that run edge to edge in a sheet. */
  inset?: boolean;
  /** When the visible label alone does not name the setting. */
  accessibilityLabel?: string;
  /** When the explanation is in `children` instead of `hint`. */
  accessibilityHint?: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
  /** Extra status lines below the hint. */
  children?: React.ReactNode;
}

/**
 * SwitchRow is the one on/off setting: label, optional hint and switch as a
 * single 48dp+ target. The whole row toggles, and screen readers meet one
 * `switch` with its checked, disabled and busy state.
 */
export function SwitchRow({
  label,
  hint,
  value,
  onValueChange,
  disabled = false,
  busy = false,
  icon,
  iconTone,
  inset = false,
  accessibilityLabel,
  accessibilityHint,
  testID,
  style,
  children,
}: SwitchRowProps) {
  const unavailable = disabled || busy;
  const focusController = createFocusRingController();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint ?? hint}
      accessibilityState={{ checked: value, disabled: unavailable, busy }}
      disabled={unavailable}
      focusable={!unavailable}
      onFocus={() => focusController.setFocused(true)}
      onBlur={() => focusController.setFocused(false)}
      onPress={() => onValueChange(!value)}
      style={({ pressed }) => [
        styles.row,
        inset ? styles.inset : null,
        style,
        pressed ? styles.pressed : null,
        pressed && inset ? styles.pressedInset : null,
        disabled ? styles.disabled : null,
      ]}
    >
      {icon === undefined ? null : <GlyphTile icon={icon} tone={iconTone} />}
      <View style={styles.copy}>
        <AppText variant="bodyStrong">{label}</AppText>
        {hint === undefined ? null : (
          <AppText variant="callout" color="secondary">{hint}</AppText>
        )}
        {children}
      </View>
      <Switch value={value} />
      <FocusRingOverlay
        controller={focusController}
        borderRadius={radii.md}
        disabled={unavailable}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: metrics.minimumTouchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  inset: {
    minHeight: metrics.minimumTouchTarget + spacing.sm,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.md,
  },
  copy: { flex: 1, minWidth: 0, gap: spacing.xxs / 2 },
  pressed: { opacity: opacity.pressed },
  pressedInset: { backgroundColor: colors.fill },
  disabled: { opacity: opacity.disabled },
});
