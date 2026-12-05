import React from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { colors, radii, spacing } from '../../theme';
import AppIcon from '../AppIcon';
import { AppText, RetryButton } from '../ui';

export interface HomeTvNoticeProps {
  testID: string;
  /** offline and error are failed loads; cached keeps older content on screen. */
  kind: 'offline' | 'error' | 'cached-offline' | 'cached-error';
  /** Names the failed source when a section has more than one. */
  title?: string;
  /** User-facing, already localized and sanitized message. */
  message: string;
  onRetry: () => void;
  retryBusy: boolean;
  retryAccessibilityLabel: string;
  retryTestID: string;
  style?: StyleProp<ViewStyle>;
}

/**
 * The Android TV form of a Home failure notice: one low line with glyph, copy
 * and retry side by side, so a failed section does not take half the screen.
 */
export function HomeTvNotice({
  testID,
  kind,
  title,
  message,
  onRetry,
  retryBusy,
  retryAccessibilityLabel,
  retryTestID,
  style,
}: HomeTvNoticeProps) {
  const cached = kind === 'cached-offline' || kind === 'cached-error';
  const offline = kind === 'offline' || kind === 'cached-offline';
  return (
    <View
      testID={testID}
      accessibilityRole="alert"
      accessibilityLiveRegion={cached ? 'polite' : 'assertive'}
      style={[styles.notice, style]}
    >
      <AppIcon
        name={offline ? 'wifi-off' : 'alert-circle-outline'}
        color={cached ? colors.warning : offline ? colors.textSecondary : colors.danger}
        size={24}
      />
      <View style={styles.copy}>
        {title === undefined ? null : <AppText variant="bodyStrong">{title}</AppText>}
        <AppText variant="body" color={cached ? 'warning' : 'secondary'}>
          {message}
        </AppText>
      </View>
      <RetryButton
        testID={retryTestID}
        onRetry={onRetry}
        busy={retryBusy}
        accessibilityLabel={retryAccessibilityLabel}
        style={styles.retry}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radii.panel,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.surface,
  },
  copy: { flex: 1, minWidth: 0 },
  // RetryButton aligns itself to the start; in this row it sits on the centre line.
  retry: { alignSelf: 'center' },
});
