import React from 'react';
import { Pressable, StyleSheet } from 'react-native';
import { strings } from '../../localization';
import { colors, metrics, opacity, spacing } from '../../theme';
import AppIcon from '../AppIcon';
import { AppText } from '../ui';

/**
 * Heading of the played tracks: one quiet line that folds them away. It never
 * competes with the current track for attention.
 */
export function QueueHistoryToggle({
  testID,
  title,
  count,
  expanded,
  onToggle,
}: {
  testID: string;
  title: string;
  count: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const countLabel = strings.common.trackCount(count);
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${countLabel}`}
      accessibilityState={{ expanded }}
      onPress={onToggle}
      style={({ pressed }) => [styles.historyToggle, pressed ? styles.pressed : null]}
    >
      <AppText variant="caption" color="muted" numberOfLines={1} style={styles.historyTitle}>
        {`${title} · ${countLabel}`}
      </AppText>
      <AppIcon
        name={expanded ? 'chevron-up' : 'chevron-down'}
        color={colors.textMuted}
        size={18}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  historyToggle: {
    minHeight: metrics.minimumTouchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.xs,
  },
  historyTitle: { flex: 1 },
  pressed: { opacity: opacity.pressed },
});
