import React from 'react';
import { StyleSheet, Switch, View } from 'react-native';
import { privateSessionStrings } from '../../localization/privateSessionStrings';
import { splitRemaining } from '../../player/privateSession';
import { colors, spacing } from '../../theme';
import {
  usePrivateSessionControl,
  type PrivateSessionControl,
} from '../player/usePrivateSessionControl';
import { AppText, Surface } from '../ui';
import { TvToggleRow } from './TvSettingsRow';

/**
 * "Private Sitzung" in Profil → Privatsphäre, next to its permanent counterpart "Höraktivität
 * teilen": plays stay out of the history, stats, mixes and friends activity for 6 hours.
 */
export function PrivateSessionSettingView({ control }: { control: PrivateSessionControl }) {
  if (!control.supported && control.error === null) return null;
  const remaining = control.remainingMs !== null ? splitRemaining(control.remainingMs) : null;
  const active = remaining !== null;
  return (
    <View testID="profile-private-session" style={styles.section}>
      <View style={styles.toggleRow}>
        <View style={styles.toggleCopy}>
          <AppText variant="bodyStrong">{privateSessionStrings.title}</AppText>
          <AppText
            testID="profile-private-session-status"
            variant="caption"
            color={active ? 'accent' : 'secondary'}
          >
            {remaining !== null
              ? privateSessionStrings.remaining(remaining.hours, remaining.minutes)
              : privateSessionStrings.hint}
          </AppText>
        </View>
        {control.supported ? (
          <Switch
            testID="profile-private-session-toggle"
            accessibilityLabel={privateSessionStrings.title}
            disabled={control.busy}
            value={active}
            onValueChange={control.onToggle}
            trackColor={{ false: colors.border, true: colors.accentSolid }}
            thumbColor={active ? colors.onAccent : colors.textSecondary}
          />
        ) : null}
      </View>
      {control.error !== null ? (
        <AppText
          testID="profile-private-session-error"
          accessibilityRole="alert"
          variant="caption"
          color="danger"
        >
          {control.error}
        </AppText>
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
        <AppText
          testID="profile-private-session-error"
          accessibilityRole="alert"
          variant="callout"
          color="danger"
          style={styles.tvNotice}
        >
          {control.error}
        </AppText>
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
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  toggleCopy: { flex: 1, minWidth: 0, gap: spacing.xxs / 2 },
});
