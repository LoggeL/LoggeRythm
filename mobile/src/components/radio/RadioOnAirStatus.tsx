import React from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { strings } from '../../localization';
import { accountStrings } from '../../screens/accountStrings';
import { colors, radii, spacing } from '../../theme';
import AppIcon from '../AppIcon';
import { AppText } from '../ui';

export interface RadioOnAirStatusProps {
  /** The radio queue that is currently loaded, if any. `label` may be unknown. */
  onAir: { label: string | null; playing: boolean } | null;
  style?: StyleProp<ViewStyle>;
}

/**
 * A compact live line under the Entdecken title naming the radio station that
 * is loaded (or paused). Renders nothing while the queue is not a radio.
 */
export function RadioOnAirStatus({ onAir, style }: RadioOnAirStatusProps) {
  if (onAir === null) return null;
  return (
    <View
      testID="radio-on-air"
      accessibilityLiveRegion="polite"
      style={[styles.onAir, !onAir.playing ? styles.onAirPaused : null, style]}
    >
      <AppIcon
        name={onAir.playing ? 'equalizer' : 'pause'}
        color={onAir.playing ? colors.success : colors.textSecondary}
        size={18}
      />
      <AppText
        variant="label"
        color={onAir.playing ? 'success' : 'secondary'}
        numberOfLines={1}
        style={styles.onAirText}
      >
        {onAir.label === null
          ? accountStrings.radio.onAirUnnamed
          : onAir.playing
            ? accountStrings.radio.onAirStation(onAir.label)
            : `${strings.trackPresentation.paused}: ${onAir.label}`}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  onAir: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    backgroundColor: colors.successSubtle,
  },
  onAirPaused: {
    backgroundColor: colors.fill,
  },
  onAirText: { flexShrink: 1 },
});
