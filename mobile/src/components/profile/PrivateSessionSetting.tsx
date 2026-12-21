import React from 'react';
import { StyleSheet, View } from 'react-native';
import { privateSessionStrings } from '../../localization/privateSessionStrings';
import { splitRemaining } from '../../player/privateSession';
import { spacing } from '../../theme';
import {
  usePrivateSessionControl,
  type PrivateSessionControl,
} from '../player/usePrivateSessionControl';
import { AppText, Surface, SwitchRow } from '../ui';
import { TvToggleRow } from './TvSettingsRow';
import { InlineNotice } from '../library/InlineNotice';

/**
 * "Private Sitzung" in Profil → Privatsphäre, next to its permanent counterpart "Höraktivität
 * teilen": plays stay out of the history, stats, mixes and friends activity for 6 hours.
 */
export function PrivateSessionSettingView({ control }: { control: PrivateSessionControl }) {
  if (!control.supported && control.error === null) return null;
  const remaining = control.remainingMs !== null ? splitRemaining(control.remainingMs) : null;
  const status = remaining !== null
    ? privateSessionStrings.remaining(remaining.hours, remaining.minutes)
    : privateSessionStrings.hint;
  return (
    <View testID="profile-private-session" style={styles.section}>
      {control.supported ? (
        <SwitchRow
          testID="profile-private-session-toggle"
          label={privateSessionStrings.title}
          accessibilityHint={status}
          value={remaining !== null}
          busy={control.busy}
          onValueChange={control.onToggle}
        >
          <AppText
            testID="profile-private-session-status"
            variant="callout"
            color={remaining !== null ? 'accent' : 'secondary'}
          >
            {status}
          </AppText>
        </SwitchRow>
      ) : (
        <AppText variant="bodyStrong">{privateSessionStrings.title}</AppText>
      )}
      {control.error !== null ? (
        <InlineNotice
          testID="profile-private-session-error"
          tone="danger"
          message={control.error.message}
          detail={control.error.detail}
        />
      ) : null}
    </View>
  );
}

/** Android TV: one switch row; only a running session adds a line (its remaining time). */
export function PrivateSessionTvView({ control }: { control: PrivateSessionControl }) {
  if (!control.supported && control.error === null) return null;
  const remaining = control.remainingMs !== null ? splitRemaining(control.remainingMs) : null;
  return (
    <Surface testID="profile-private-session" style={styles.tvCard}>
      {control.supported ? (
        <TvToggleRow
          testID="profile-private-session-toggle"
          title={privateSessionStrings.title}
          detail={remaining === null
            ? undefined
            : privateSessionStrings.remaining(remaining.hours, remaining.minutes)}
          checked={remaining !== null}
          locked={control.busy}
          onToggle={control.onToggle}
        />
      ) : null}
      {control.error !== null ? (
        <InlineNotice
          testID="profile-private-session-error"
          tone="danger"
          message={control.error.message}
          detail={control.error.detail}
        />
      ) : null}
    </Surface>
  );
}

export function PrivateSessionTvSetting() {
  const control = usePrivateSessionControl(true);
  return <PrivateSessionTvView control={control} />;
}

export default function PrivateSessionSetting() {
  // the screen is open while this renders: refresh the state from the account on mount
  const control = usePrivateSessionControl(true);
  return <PrivateSessionSettingView control={control} />;
}

const styles = StyleSheet.create({
  tvCard: { padding: spacing.xxs },
  tvNotice: { padding: spacing.sm },
  section: { gap: spacing.xxs },
});
