import React from 'react';
import { StyleSheet, View } from 'react-native';
import { colors, metrics, opacity, radii, spacing } from '../../theme';
import { TvFocusable } from '../../tv';
import AppIcon from '../AppIcon';
import { AppText } from '../ui';

export interface TvToggleRowProps {
  testID: string;
  title: string;
  detail?: string;
  checked: boolean;
  /** Not ready, or a change is being saved: presses do nothing and the row keeps its focus. */
  locked?: boolean;
  preferredFocus?: boolean;
  onToggle: (next: boolean) => void;
}

/**
 * One on/off setting on Android TV: the whole row is the single D-pad stop. It
 * is never disabled while saving, because Android would move focus elsewhere.
 */
export function TvToggleRow({
  testID,
  title,
  detail,
  checked,
  locked = false,
  preferredFocus = false,
  onToggle,
}: TvToggleRowProps) {
  return (
    <TvFocusable
      testID={testID}
      focusKey={testID}
      preferredFocus={preferredFocus}
      ringRadius="md"
      focusScale={1.01}
      accessibilityRole="switch"
      accessibilityLabel={title}
      accessibilityHint={detail}
      accessibilityState={{ checked, busy: locked }}
      onPress={() => {
        if (!locked) onToggle(!checked);
      }}
      style={[styles.row, locked ? styles.locked : null]}
    >
      <View style={styles.copy}>
        <AppText variant="bodyStrong" numberOfLines={1}>{title}</AppText>
        {detail !== undefined ? (
          <AppText variant="callout" color="secondary" numberOfLines={1}>{detail}</AppText>
        ) : null}
      </View>
      <AppIcon
        name={checked ? 'toggle-switch' : 'toggle-switch-off-outline'}
        size={32}
        color={checked ? colors.accent : colors.textMuted}
      />
    </TvFocusable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: metrics.minimumTouchTarget,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radii.md,
  },
  copy: { flex: 1, minWidth: 0 },
  locked: { opacity: opacity.disabled },
});
