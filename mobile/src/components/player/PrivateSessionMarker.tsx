import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { privateSessionStrings } from '../../localization/privateSessionStrings';
import { splitRemaining, usePrivateSession } from '../../player/privateSession';
import { colors, radii, spacing, typography } from '../../theme';
import AppIcon from '../AppIcon';

/** Small "Privat" pill shown on the mini player and Now Playing while a private session runs. */
export default function PrivateSessionMarker({
  testID,
  compact = false,
}: {
  testID: string;
  /** Icon only (mini player): the pill text would crowd the title. */
  compact?: boolean;
}) {
  const { remainingMs } = usePrivateSession();
  if (remainingMs === null) return null;
  const { hours, minutes } = splitRemaining(remainingMs);
  return (
    <View
      testID={testID}
      accessible
      accessibilityLabel={privateSessionStrings.markerAccessibility(hours, minutes)}
      style={[styles.pill, compact && styles.compact]}
    >
      <AppIcon name="incognito" size={compact ? 14 : 12} color={colors.accent} />
      {compact ? null : (
        <Text numberOfLines={1} style={styles.text}>
          {privateSessionStrings.marker}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xxs,
    paddingHorizontal: spacing.xs,
    paddingVertical: 2,
    borderRadius: radii.pill,
    backgroundColor: colors.accentSubtle,
  },
  compact: { paddingHorizontal: spacing.xxs },
  text: { ...typography.caption, color: colors.accent },
});
