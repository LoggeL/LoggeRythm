import React, { useState } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { strings } from '../../localization';
import type { PlayerErrorReport } from '../../player/errors';
import { colors, metrics, opacity, radii, spacing } from '../../theme';
import { AppText, IconButton } from '../ui';
import { createFocusRingController, FocusRingOverlay } from '../ui/PressableScale';

export interface PlayerErrorBannerProps {
  error: PlayerErrorReport;
  onDismiss: () => void;
  testID: string;
  style?: StyleProp<ViewStyle>;
}

/**
 * The one dismissible player-error banner (global overlay, fullscreen player, queue): one line
 * "headline · CODE" that opens the full detail on press and closes it on the next press.
 */
export function PlayerErrorBanner({ error, onDismiss, testID, style }: PlayerErrorBannerProps) {
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [toggleFocus] = useState(createFocusRingController);
  const expanded = expandedId === error.id;
  const toggleHint = expanded ? strings.player.playerErrorHideDetails : strings.player.playerErrorShowDetails;

  return (
    <View
      testID={testID}
      accessibilityRole="alert"
      accessibilityLiveRegion="assertive"
      style={[styles.banner, style]}
    >
      <View style={styles.line}>
        <Pressable
          testID={`${testID}-toggle`}
          accessibilityRole="button"
          accessibilityLabel={`${error.headline}, ${error.code}. ${toggleHint}`}
          accessibilityState={{ expanded }}
          focusable
          onFocus={() => toggleFocus.setFocused(true)}
          onBlur={() => toggleFocus.setFocused(false)}
          onPress={() => setExpandedId(expanded ? null : error.id)}
          style={({ pressed }) => [styles.toggle, pressed && styles.pressed]}
        >
          <AppText
            variant="callout"
            color="danger"
            numberOfLines={expanded ? undefined : 1}
            style={styles.headline}
          >
            {error.headline}
          </AppText>
          <AppText variant="callout" color="danger" numberOfLines={1} style={styles.code}>
            {` · ${error.code}`}
          </AppText>
          <FocusRingOverlay controller={toggleFocus} borderRadius={radii.md} />
        </Pressable>
        <IconButton
          testID={`${testID}-dismiss`}
          icon="close"
          size="sm"
          focusable
          accessibilityLabel={strings.player.playerErrorDismiss}
          onPress={onDismiss}
        />
      </View>
      {expanded && (error.detail !== null || error.technical !== null) ? (
        <View testID={`${testID}-detail`} style={styles.detail}>
          {error.detail !== null ? <AppText variant="callout">{error.detail}</AppText> : null}
          {error.technical !== null ? (
            <AppText variant="caption" color="secondary">{error.technical}</AppText>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    borderRadius: radii.panel,
    borderWidth: 1,
    borderColor: colors.danger,
    backgroundColor: colors.dangerSubtle,
  },
  line: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  toggle: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: metrics.minimumTouchTarget,
    paddingLeft: spacing.md,
    borderRadius: radii.md,
  },
  headline: { flexShrink: 1 },
  code: { flexShrink: 0, maxWidth: '60%' },
  detail: { gap: spacing.xs, paddingHorizontal: spacing.md, paddingBottom: spacing.sm },
  pressed: { opacity: opacity.pressed },
});
