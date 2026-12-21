import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { strings } from '../../localization';
import { colors, metrics, opacity, radii, spacing } from '../../theme';
import AppIcon from '../AppIcon';
import { AppText } from './AppText';
import { createFocusRingController, FocusRingOverlay } from './PressableScale';

export { errorDetail } from './failure';

export interface ErrorDetailProps {
  /** The technical cause, exactly as reported. */
  detail: string;
  testID?: string;
}

export interface ErrorDetailViewProps extends ErrorDetailProps {
  expanded: boolean;
  onToggle: () => void;
}

/** Pure rendering of ErrorDetail; the open state lives in the wrapper below. */
export function ErrorDetailView({ detail, testID, expanded, onToggle }: ErrorDetailViewProps) {
  const focusController = createFocusRingController();
  return (
    <View testID={testID}>
      <Pressable
        testID={testID === undefined ? undefined : `${testID}-toggle`}
        accessibilityRole="button"
        accessibilityLabel={strings.common.errorDetails}
        accessibilityState={{ expanded }}
        focusable
        onFocus={() => focusController.setFocused(true)}
        onBlur={() => focusController.setFocused(false)}
        onPress={onToggle}
        style={({ pressed }) => [styles.toggle, pressed ? styles.pressed : null]}
      >
        <AppText variant="caption" color="secondary">{strings.common.errorDetails}</AppText>
        <AppIcon name={expanded ? 'chevron-up' : 'chevron-down'} color={colors.textSecondary} size={18} />
        <FocusRingOverlay controller={focusController} borderRadius={radii.sm} />
      </Pressable>
      {expanded ? (
        <AppText
          testID={testID === undefined ? undefined : `${testID}-text`}
          variant="caption"
          color="secondary"
          selectable
        >
          {detail}
        </AppText>
      ) : null}
    </View>
  );
}

/**
 * ErrorDetail keeps the technical cause of a failure one tap away: the message
 * above it says in plain words what went wrong, this says why. Pass it through
 * the `detail` prop of InlineNotice or ErrorState. A new cause starts closed.
 */
export const ErrorDetail = React.memo(function ErrorDetail({ detail, testID }: ErrorDetailProps) {
  const [openFor, setOpenFor] = useState<string | null>(null);
  const expanded = openFor === detail;
  return (
    <ErrorDetailView
      detail={detail}
      testID={testID}
      expanded={expanded}
      onToggle={() => setOpenFor(expanded ? null : detail)}
    />
  );
});

const styles = StyleSheet.create({
  toggle: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xxs,
    minHeight: metrics.minimumTouchTarget,
    paddingRight: spacing.xs,
  },
  pressed: { opacity: opacity.pressed },
});
