import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { strings } from '../../localization';
import { privateSessionStrings } from '../../localization/privateSessionStrings';
import { splitRemaining, usePrivateSession } from '../../player/privateSession';
import { colors, opacity, radii, spacing, typography } from '../../theme';
import AppIcon from '../AppIcon';
import { ActionButton, AppText, BottomSheet } from '../ui';
import { usePrivateSessionControl, type PrivateSessionControl } from './usePrivateSessionControl';
import { InlineNotice } from '../library/InlineNotice';

export interface EndPrivateSessionSheetProps {
  testID: string;
  visible: boolean;
  remainingMs: number;
  control: PrivateSessionControl;
  onClose: () => void;
}

/** Small confirm that ends the private session from Now Playing. */
export function EndPrivateSessionSheet({
  testID,
  visible,
  remainingMs,
  control,
  onClose,
}: EndPrivateSessionSheetProps) {
  const { hours, minutes } = splitRemaining(remainingMs);
  return (
    <BottomSheet
      testID={testID}
      visible={visible}
      onClose={() => {
        if (!control.busy) onClose();
      }}
      closeLabel={strings.common.cancel}
      title={privateSessionStrings.endTitle}
      contentStyle={styles.sheet}
    >
      <AppText variant="caption" color="accent">
        {privateSessionStrings.remaining(hours, minutes)}
      </AppText>
      <AppText color="secondary">{privateSessionStrings.endBody}</AppText>
      {control.error !== null ? (
        <InlineNotice
          testID={`${testID}-error`}
          tone="danger"
          live="assertive"
          message={control.error.message}
          detail={control.error.detail}
        />
      ) : null}
      <ActionButton
        testID={`${testID}-confirm`}
        variant="danger"
        icon="incognito-off"
        label={control.busy ? privateSessionStrings.ending : privateSessionStrings.endConfirm}
        busy={control.busy}
        // signed out: there is no account to save the end to
        disabled={control.busy || !control.supported}
        fullWidth
        onPress={() => control.onToggle(false)}
      />
      <ActionButton
        testID={`${testID}-cancel`}
        variant="secondary"
        label={strings.common.cancel}
        disabled={control.busy}
        fullWidth
        onPress={onClose}
      />
    </BottomSheet>
  );
}

function MarkerPill({ compact }: { compact: boolean }) {
  return (
    <View style={[styles.pill, compact && styles.compact]}>
      <AppIcon name="incognito" size={compact ? 14 : 12} color={colors.accent} />
      {compact ? null : (
        <Text numberOfLines={1} style={styles.text}>
          {privateSessionStrings.marker}
        </Text>
      )}
    </View>
  );
}

/** Now Playing: the pill is a button that asks whether to end the private session. */
function EndablePrivateSessionMarker({
  testID,
  remainingMs,
}: {
  testID: string;
  remainingMs: number | null;
}) {
  const [confirming, setConfirming] = useState(false);
  // refresh from the account when the confirm opens: the web player may have ended it meanwhile
  const control = usePrivateSessionControl(confirming);
  // a session that ended (here or elsewhere) closes the confirm, so a later one never reopens it
  if (confirming && remainingMs === null) setConfirming(false);
  if (remainingMs === null) return null;
  const { hours, minutes } = splitRemaining(remainingMs);
  return (
    <>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={privateSessionStrings.markerAccessibility(hours, minutes)}
        accessibilityHint={privateSessionStrings.markerHint}
        hitSlop={spacing.sm}
        onPress={() => setConfirming(true)}
        style={({ pressed }) => pressed && styles.pressed}
      >
        <MarkerPill compact={false} />
      </Pressable>
      <EndPrivateSessionSheet
        testID={`${testID}-end`}
        visible={confirming}
        remainingMs={remainingMs}
        control={control}
        onClose={() => setConfirming(false)}
      />
    </>
  );
}

/**
 * "Privat" marker shown while a private session runs: a lock icon on the mini player (`compact`),
 * a tappable pill on Now Playing that opens a confirm to end the session.
 */
export default function PrivateSessionMarker({
  testID,
  compact = false,
}: {
  testID: string;
  /** Icon only and not tappable (mini player): the pill text would crowd the title. */
  compact?: boolean;
}) {
  const { remainingMs } = usePrivateSession();
  if (!compact) return <EndablePrivateSessionMarker testID={testID} remainingMs={remainingMs} />;
  if (remainingMs === null) return null;
  const { hours, minutes } = splitRemaining(remainingMs);
  return (
    <View
      testID={testID}
      accessible
      accessibilityLabel={privateSessionStrings.markerAccessibility(hours, minutes)}
    >
      <MarkerPill compact />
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
  pressed: { opacity: opacity.pressed },
  sheet: { gap: spacing.sm, paddingHorizontal: spacing.lg, paddingTop: spacing.xxs },
});
