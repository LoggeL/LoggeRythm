import React from 'react';
import { Pressable, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { triggerHaptic } from '../../hooks/useHaptics';
import { colors, metrics, opacity, radii, spacing } from '../../theme';
import AppIcon, { type AppIconName } from '../AppIcon';
import { AppText, createFocusRingController, FocusRingOverlay } from '../ui';

export interface PlayerPillProps {
  testID: string;
  icon: AppIconName;
  /** Short live value next to the glyph; null shows the glyph alone. */
  label: string | null;
  accessibilityLabel: string;
  /** Something is running or switched on behind this pill. */
  active?: boolean;
  onPress: () => void;
  style?: StyleProp<ViewStyle>;
}

/**
 * One 48dp control of the row under the transport. Pills share that row, so
 * they give way by ellipsizing their label, down to the glyph alone.
 */
export function PlayerPill({
  testID,
  icon,
  label,
  accessibilityLabel,
  active = false,
  onPress,
  style,
}: PlayerPillProps) {
  const focusController = createFocusRingController();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected: active }}
      focusable
      onFocus={() => focusController.setFocused(true)}
      onBlur={() => focusController.setFocused(false)}
      onPress={() => {
        triggerHaptic('tap');
        onPress();
      }}
      style={({ pressed }) => [
        styles.pill,
        active ? styles.active : null,
        style,
        pressed ? styles.pressed : null,
      ]}
    >
      <AppIcon name={icon} size={18} color={active ? colors.accentSoft : colors.textSecondary} />
      {label === null ? null : (
        <AppText
          variant="caption"
          color={active ? 'accent' : 'secondary'}
          numberOfLines={1}
          style={styles.label}
        >
          {label}
        </AppText>
      )}
      <FocusRingOverlay controller={focusController} borderRadius={radii.pill} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexShrink: 1,
    minWidth: metrics.minimumTouchTarget,
    minHeight: metrics.minimumTouchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    backgroundColor: colors.fill,
  },
  label: { flexShrink: 1, minWidth: 0 },
  active: { backgroundColor: colors.accentSubtle },
  pressed: { opacity: opacity.pressed },
});
