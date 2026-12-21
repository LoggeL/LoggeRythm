import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { colors, metrics, opacity, radii, spacing } from '../../theme';
import type { AppIconName } from '../AppIcon';
import { AppText, createFocusRingController, FocusRingOverlay, GlyphTile } from '../ui';

export interface SheetActionRowProps {
  icon: AppIconName;
  label: string;
  description?: string;
  /** `danger` tints a destructive action. */
  tone?: 'default' | 'danger';
  /** Omit for a static row whose `trailing` control (e.g. a chip) is the interaction. */
  onPress?: () => void;
  disabled?: boolean;
  trailing?: React.ReactNode;
  testID?: string;
}

/**
 * One action of a bottom-sheet menu: a tinted glyph tile, a label with an
 * optional explanation, and a trailing control. With `onPress` the whole row
 * is one button; without it the row only labels its trailing control.
 */
export function SheetActionRow({
  icon,
  label,
  description,
  tone = 'default',
  onPress,
  disabled = false,
  trailing,
  testID,
}: SheetActionRowProps) {
  const danger = tone === 'danger';
  const content = (
    <>
      <GlyphTile icon={icon} tone={danger ? 'danger' : 'neutral'} />
      <View style={styles.copy}>
        <AppText variant="bodyStrong" color={danger ? 'danger' : 'primary'} numberOfLines={2}>
          {label}
        </AppText>
        {description === undefined ? null : (
          <AppText variant="callout" color="secondary" numberOfLines={2}>{description}</AppText>
        )}
      </View>
      {trailing}
    </>
  );

  if (onPress === undefined) {
    return (
      <View testID={testID} style={[styles.row, disabled ? styles.disabled : null]}>
        {content}
      </View>
    );
  }
  const focusController = createFocusRingController();
  return (
    <Pressable
      testID={testID}
      focusable={!disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={description}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onFocus={() => focusController.setFocused(true)}
      onBlur={() => focusController.setFocused(false)}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        pressed ? styles.pressed : null,
        disabled ? styles.disabled : null,
      ]}
    >
      {content}
      <FocusRingOverlay
        controller={focusController}
        borderRadius={radii.md}
        disabled={disabled}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: metrics.minimumTouchTarget + spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.md,
  },
  copy: { flex: 1, minWidth: 0 },
  pressed: { opacity: opacity.pressed, backgroundColor: colors.fill },
  disabled: { opacity: opacity.disabled },
});
