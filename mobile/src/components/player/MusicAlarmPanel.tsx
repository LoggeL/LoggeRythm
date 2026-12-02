import React, { useEffect, useState } from 'react';
import { PermissionsAndroid, Platform, ScrollView, StyleSheet, Switch, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentApiBase } from '../../config';
import { musicCacheScope, musicQueries } from '../../data';
import { strings } from '../../localization';
import {
  ALARM_MIX_IDS,
  ALARM_WEEKDAYS,
  disableMusicAlarm,
  formatAlarmTime,
  getMusicAlarm,
  LIKED_ALARM_SOURCE_ID,
  mixAlarmSourceId,
  playlistAlarmSourceId,
  setMusicAlarm,
  stepAlarmTime,
  toggleWeekday,
  type AlarmMixId,
  type MusicAlarmConfig,
  type MusicAlarmStatus,
} from '../../player/musicAlarm';
import { colors, radii, spacing } from '../../theme';
import { SheetActionRow } from '../library/SheetActionRow';
import { ProfileGroup } from '../profile/ProfileGroup';
import { ActionButton, AppText, FilterChip, IconButton } from '../ui';

const DEFAULT_DRAFT: MusicAlarmConfig = {
  hour: 7,
  minute: 0,
  weekdays: [],
  sourceId: LIKED_ALARM_SOURCE_ID,
  sourceTitle: '',
  offlineFallback: false,
};

const MIX_TITLES: Record<AlarmMixId, () => string> = {
  weekly: () => strings.player.autoWeekly,
  chill: () => strings.player.autoChill,
  discover: () => strings.player.autoDiscover,
};

/** Native error code from LoggeRythmMusicAlarm when Android refuses exact alarms (Android 12+). */
const EXACT_ALARM_PERMISSION_MISSING = 'alarm-exact-permission-missing';

function reason(failure: unknown): string {
  const message = failure instanceof Error ? failure.message : String(failure);
  return message.includes(EXACT_ALARM_PERMISSION_MISSING)
    ? `${strings.alarm.exactAlarmPermissionMissing} (${EXACT_ALARM_PERMISSION_MISSING})`
    : message;
}

/** "heute" / "morgen" / weekday name for the next ring, in the device's time zone. */
export function alarmDayLabel(triggerAtMs: number, nowMs: number): string {
  const startOfDay = (ms: number) => {
    const day = new Date(ms);
    day.setHours(0, 0, 0, 0);
    return day.getTime();
  };
  const days = Math.round((startOfDay(triggerAtMs) - startOfDay(nowMs)) / 86_400_000);
  if (days === 0) return strings.alarm.today;
  if (days === 1) return strings.alarm.tomorrow;
  const jsDay = new Date(triggerAtMs).getDay(); // 0 = Sunday
  return strings.alarm.weekdaysLong[(jsDay + 6) % 7];
}

function statusLabel(status: MusicAlarmStatus | null): string {
  if (status === null) return strings.alarm.statusOff;
  if (status.snoozeUntilMs !== null) {
    const until = new Date(status.snoozeUntilMs);
    return strings.alarm.statusSnoozed(formatAlarmTime(until.getHours(), until.getMinutes()));
  }
  if (!status.enabled || status.config === null || status.nextTriggerAtMs === null) return strings.alarm.statusOff;
  return strings.alarm.statusNext(
    alarmDayLabel(status.nextTriggerAtMs, Date.now()),
    formatAlarmTime(status.config.hour, status.config.minute),
    status.config.sourceTitle,
  );
}

async function ensureNotificationPermission(): Promise<void> {
  if (Platform.OS !== 'android' || Number(Platform.Version) < 33) return;
  // A denial is reported through the status (notificationsEnabled) right below the button.
  await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
}

/**
 * Musik-Wecker: time, repeat weekdays, wake-up source (Lieblingstitel, a mix or a playlist) and
 * the explicit Offline-Ersatz. Lives in the Now Playing sleep-timer sheet; the native side rings
 * via AlarmManager.setAlarmClock even when the app is closed.
 */
export function MusicAlarmPanel() {
  const { user } = useAuth();
  const scope = user === null ? 'signed-out' : musicCacheScope(getCurrentApiBase(), user.id);
  const playlists = useQuery({ ...musicQueries.playlists(scope), enabled: user !== null });
  const [status, setStatus] = useState<MusicAlarmStatus | null>(null);
  const [draft, setDraft] = useState<MusicAlarmConfig>(DEFAULT_DRAFT);
  const [busy, setBusy] = useState<'save' | 'disable' | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getMusicAlarm().then(
      (loaded) => {
        if (cancelled) return;
        setStatus(loaded);
        if (loaded.config !== null) setDraft(loaded.config);
      },
      (failure: unknown) => {
        if (!cancelled) setError(strings.alarm.loadFailed(reason(failure)));
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const sources: { id: string; title: string }[] = [
    { id: LIKED_ALARM_SOURCE_ID, title: strings.player.autoLikedSongs },
    ...ALARM_MIX_IDS.map((mix) => ({ id: mixAlarmSourceId(mix), title: MIX_TITLES[mix]() })),
    ...(playlists.data ?? []).map((playlist) => ({
      id: playlistAlarmSourceId(String(playlist.id)),
      title: playlist.name,
    })),
  ];
  const selectedTitle = sources.find((source) => source.id === draft.sourceId)?.title
    ?? (draft.sourceTitle !== '' ? draft.sourceTitle : strings.player.autoLikedSongs);

  const run = async (key: 'save' | 'disable', operation: () => Promise<MusicAlarmStatus>) => {
    if (busy !== null) return;
    setBusy(key);
    setError(null);
    try {
      setStatus(await operation());
    } catch (failure) {
      setError(strings.alarm.saveFailed(reason(failure)));
    } finally {
      setBusy(null);
    }
  };

  const save = () => run('save', async () => {
    await ensureNotificationPermission();
    return setMusicAlarm({ ...draft, sourceTitle: selectedTitle.slice(0, 120) });
  });

  const step = (delta: number) => setDraft((current) => ({ ...current, ...stepAlarmTime(current.hour, current.minute, delta) }));
  const armed = status?.enabled === true || status?.snoozeUntilMs != null;
  const blocked = busy !== null;

  return (
    <ProfileGroup testID="music-alarm" icon="alarm" title={strings.alarm.title}>
      <View
        testID="music-alarm-status"
        accessibilityLiveRegion="polite"
        style={[styles.status, armed ? styles.statusActive : null]}
      >
        <View style={[styles.dot, armed ? styles.dotActive : null]} />
        <AppText variant="label" color={armed ? 'success' : 'secondary'} style={styles.flex}>
          {statusLabel(status)}
        </AppText>
      </View>

      <View style={styles.timeRow} accessibilityLabel={strings.alarm.time}>
        <IconButton
          testID="music-alarm-earlier"
          icon="minus"
          variant="tonal"
          accessibilityLabel={strings.alarm.earlier}
          accessibilityHint={strings.alarm.stepHint}
          onPress={() => step(-5)}
          onLongPress={() => step(-60)}
        />
        <AppText testID="music-alarm-time" variant="title" style={styles.time}>
          {formatAlarmTime(draft.hour, draft.minute)}
        </AppText>
        <IconButton
          testID="music-alarm-later"
          icon="plus"
          variant="tonal"
          accessibilityLabel={strings.alarm.later}
          accessibilityHint={strings.alarm.stepHint}
          onPress={() => step(5)}
          onLongPress={() => step(60)}
        />
      </View>

      <AppText variant="overline" color="secondary">{strings.alarm.repeat}</AppText>
      <View style={styles.chips}>
        {ALARM_WEEKDAYS.map((day) => (
          <FilterChip
            key={day}
            testID={`music-alarm-day-${day}`}
            label={strings.alarm.weekdaysShort[day - 1]}
            accessibilityLabel={strings.alarm.weekdaysLong[day - 1]}
            selected={draft.weekdays.includes(day)}
            onPress={() => setDraft((current) => ({ ...current, weekdays: toggleWeekday(current.weekdays, day) }))}
          />
        ))}
      </View>
      {draft.weekdays.length === 0 ? (
        <AppText variant="caption" color="secondary">{strings.alarm.repeatOnce}</AppText>
      ) : null}

      <AppText variant="overline" color="secondary">{strings.alarm.source}</AppText>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.sourceRow}>
        {sources.map((source) => (
          <FilterChip
            key={source.id}
            testID={`music-alarm-source-${source.id}`}
            label={source.title}
            selected={draft.sourceId === source.id}
            onPress={() => setDraft((current) => ({ ...current, sourceId: source.id, sourceTitle: source.title }))}
          />
        ))}
      </ScrollView>
      {playlists.isPending && user !== null ? (
        <AppText variant="caption" color="secondary">{strings.alarm.playlistsLoading}</AppText>
      ) : null}
      {playlists.isError ? (
        <AppText variant="caption" color="danger">{strings.alarm.playlistsFailed}</AppText>
      ) : null}

      <SheetActionRow
        icon="cloud-off-outline"
        label={strings.alarm.offlineFallback}
        description={strings.alarm.offlineFallbackHint}
        testID="music-alarm-offline-row"
        trailing={
          <Switch
            testID="music-alarm-offline"
            accessibilityLabel={strings.alarm.offlineFallback}
            value={draft.offlineFallback}
            onValueChange={(value) => setDraft((current) => ({ ...current, offlineFallback: value }))}
            trackColor={{ false: colors.border, true: colors.accentSolid }}
            thumbColor={draft.offlineFallback ? colors.accentSoft : colors.textSecondary}
          />
        }
      />

      {status !== null && !status.notificationsEnabled && armed ? (
        <AppText testID="music-alarm-notifications-blocked" variant="callout" color="danger">
          {strings.alarm.notificationsBlocked}
        </AppText>
      ) : null}
      {error !== null ? (
        <AppText
          testID="music-alarm-error"
          variant="callout"
          color="danger"
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
        >
          {error}
        </AppText>
      ) : null}

      <ActionButton
        testID="music-alarm-save"
        icon="alarm-check"
        label={status?.enabled === true ? strings.alarm.update : strings.alarm.save}
        disabled={blocked}
        busy={busy === 'save'}
        fullWidth
        onPress={() => void save()}
      />
      <ActionButton
        testID="music-alarm-disable"
        variant="secondary"
        icon="alarm-off"
        label={strings.alarm.disable}
        disabled={!armed || blocked}
        busy={busy === 'disable'}
        fullWidth
        onPress={() => void run('disable', disableMusicAlarm)}
      />
    </ProfileGroup>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  status: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radii.md,
    backgroundColor: colors.fill,
  },
  statusActive: { backgroundColor: colors.successSubtle },
  dot: {
    width: spacing.xs,
    height: spacing.xs,
    borderRadius: radii.pill,
    backgroundColor: colors.textMuted,
  },
  dotActive: { backgroundColor: colors.success },
  timeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
  },
  time: { minWidth: 96, textAlign: 'center', fontVariant: ['tabular-nums'] },
  chips: { flexDirection: 'row', flexWrap: 'wrap', columnGap: spacing.xs },
  sourceRow: { columnGap: spacing.xs },
});
