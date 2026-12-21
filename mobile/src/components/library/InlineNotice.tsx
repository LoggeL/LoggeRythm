import React from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { strings } from '../../localization';
import { colors, metrics, radii, spacing } from '../../theme';
import AppIcon, { type AppIconName } from '../AppIcon';
import { AppText, ErrorDetail, IconButton, RetryButton, type AppTextColor } from '../ui';

export type InlineNoticeTone = 'warning' | 'danger' | 'neutral';

export interface InlineNoticeRetry {
  onRetry: () => void;
  busy: boolean;
  testID?: string;
  accessibilityLabel?: string;
  /** Visible label when the action is not a plain retry (e.g. "Rückgängig"). */
  label?: string;
}

export interface InlineNoticeProps {
  /** Already localized, user-facing copy. Never a raw error message. */
  message: string;
  /** The technical cause; shown on demand below the message. */
  detail?: string;
  title?: string;
  tone?: InlineNoticeTone;
  /** `assertive` for failures of something the user just did, `polite` for background state. */
  live?: 'polite' | 'assertive';
  retry?: InlineNoticeRetry;
  /** For a notice over content in use (lyrics): retry is a glyph beside the message, not a row of its own. */
  compact?: boolean;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

const tones: Record<
  InlineNoticeTone,
  { icon: AppIconName; glyph: string; text: AppTextColor; background: string }
> = {
  warning: {
    icon: 'cloud-off-outline',
    glyph: colors.warning,
    text: 'warning',
    background: colors.warningSubtle,
  },
  danger: {
    icon: 'alert-circle-outline',
    glyph: colors.danger,
    text: 'danger',
    background: colors.dangerSubtle,
  },
  neutral: {
    icon: 'information-outline',
    glyph: colors.textSecondary,
    text: 'secondary',
    background: colors.surface,
  },
};

/**
 * The one non-blocking notice of the Library and Playlist screens: a tinted
 * card announced as an alert, shown above or below content that stays
 * mounted (cached data, a failed action, an offline copy). Retryable notices
 * carry the shared RetryButton.
 */
export function InlineNotice({
  message,
  detail,
  title,
  tone = 'warning',
  live = 'polite',
  retry,
  compact = false,
  testID,
  style,
}: InlineNoticeProps) {
  const look = tones[tone];
  return (
    <View
      testID={testID}
      accessibilityRole="alert"
      accessibilityLiveRegion={live}
      style={[styles.notice, compact ? styles.compact : null, { backgroundColor: look.background }, style]}
    >
      <View style={[styles.line, compact ? styles.compactLine : null]}>
        <AppIcon name={look.icon} color={look.glyph} size={20} />
        <View style={[styles.copy, compact && detail !== undefined ? styles.compactDetail : null]}>
          {title === undefined ? null : <AppText variant="bodyStrong">{title}</AppText>}
          <AppText variant="callout" color={title === undefined ? look.text : 'secondary'}>
            {message}
          </AppText>
          {detail === undefined ? null : (
            <ErrorDetail testID={testID === undefined ? undefined : `${testID}-detail`} detail={detail} />
          )}
        </View>
        {retry === undefined || !compact ? null : (
          <IconButton
            testID={retry.testID}
            icon="refresh"
            accessibilityLabel={retry.accessibilityLabel ?? retry.label ?? strings.common.retry}
            busy={retry.busy}
            onPress={retry.onRetry}
          />
        )}
      </View>
      {retry === undefined || compact ? null : (
        <RetryButton
          testID={retry.testID}
          accessibilityLabel={retry.accessibilityLabel}
          label={retry.label}
          busy={retry.busy}
          onRetry={retry.onRetry}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  notice: { gap: spacing.sm, padding: spacing.md, borderRadius: radii.card },
  compact: { paddingVertical: spacing.xxs, paddingRight: spacing.xxs },
  line: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  compactLine: { minHeight: metrics.minimumTouchTarget, alignItems: 'center' },
  copy: { flex: 1, minWidth: 0, gap: spacing.xxs },
  // The details row brings its own space below the text; this matches it above.
  compactDetail: { paddingTop: spacing.xs, gap: 0 },
});
