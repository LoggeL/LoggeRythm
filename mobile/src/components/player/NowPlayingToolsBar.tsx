import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import type { Track } from '../../api/types';
import { useHaptics } from '../../hooks/useHaptics';
import { strings } from '../../localization';
import { reportPlayerError, UserFacingPlayerError } from '../../player/errors';
import { getMusicAlarm, type MusicAlarmStatus } from '../../player/musicAlarm';
import { isPlayerReady } from '../../player/setup';
import { formatTimerRemaining } from '../../screens/profileModel';
import {
  nativeSleepTimerGateway,
  type ProfileSleepTimerState,
} from '../../screens/profileSleepTimer';
import { colors, metrics, opacity, radii, spacing } from '../../theme';
import AppIcon from '../AppIcon';
import { SleepTimerPanel } from '../profile/SleepTimerPanel';
import { SheetActionRow } from '../library/SheetActionRow';
import { showTrackActions } from '../trackActions';
import { AppText, BottomSheet, IconButton } from '../ui';
import { MusicAlarmPanel } from './MusicAlarmPanel';
import { alarmFailureReason, alarmPillTime, alarmSummaryLabel } from './musicAlarmSummary';
import { NowPlayingAudioTools, NowPlayingVisualizerModal } from './NowPlayingAudioTools';

export interface NowPlayingToolsBarProps {
  track: Track;
  style?: StyleProp<ViewStyle>;
  /** Android TV keeps the sleep timer and the track menu; audio tools, alarm and visualizer stay on the phone. */
  tv?: boolean;
}

type AlarmSummaryState =
  | { kind: 'loading' }
  /** readAtMs anchors "heute/morgen" of a one-time alarm to when the status was read. */
  | { kind: 'ready'; status: MusicAlarmStatus; readAtMs: number }
  | { kind: 'failed'; message: string };

function compactTimerLabel(timer: ProfileSleepTimerState): string | null {
  if (timer === null) return null;
  if (timer.type === 'mediaItem') return strings.profile.endOfTrack;
  return formatTimerRemaining(timer.remainingSeconds);
}

/**
 * Secondary utility row on Now Playing: "Timer & Wecker" sheet (Sleep Timer plus a one-line
 * Musik-Wecker summary that opens the full alarm panel in its own sheet) with a live badge
 * (remaining sleep time, else the armed alarm time), Audio Craft tools, and the full TrackActions
 * overflow (which also holds Share and, only here, the full-screen Visualizer).
 */
export function NowPlayingToolsBar({ track, style, tv = false }: NowPlayingToolsBarProps) {
  const haptics = useHaptics();
  const [sleepSheetOpen, setSleepSheetOpen] = useState(false);
  const [timer, setTimer] = useState<ProfileSleepTimerState>(null);
  const [visualizerOpen, setVisualizerOpen] = useState(false);
  const [alarmSheetOpen, setAlarmSheetOpen] = useState(false);
  const [alarm, setAlarm] = useState<AlarmSummaryState>({ kind: 'loading' });
  const [pillFocused, setPillFocused] = useState(false);

  useEffect(() => {
    const refresh = () => {
      if (!isPlayerReady()) {
        setTimer(null);
        return;
      }
      try {
        setTimer(nativeSleepTimerGateway.read());
      } catch (cause: unknown) {
        setTimer(null);
        console.error('[LoggeRythm] Failed to read native sleep timer state:', cause);
      }
    };
    const immediate = setTimeout(refresh, 0);
    const interval = setInterval(refresh, 1000);
    return () => {
      clearTimeout(immediate);
      clearInterval(interval);
    };
  }, [sleepSheetOpen]);

  // Re-read whenever the sleep sheet opens: the alarm may have rung, been snoozed or turned off
  // from its notification since the last read.
  useEffect(() => {
    if (tv) return undefined;
    let cancelled = false;
    getMusicAlarm().then(
      (status) => {
        if (!cancelled) setAlarm({ kind: 'ready', status, readAtMs: Date.now() });
      },
      (failure: unknown) => {
        if (!cancelled) {
          setAlarm({ kind: 'failed', message: strings.alarm.loadFailed(alarmFailureReason(failure)) });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [sleepSheetOpen, tv]);

  const handleAlarmStatus = useCallback((status: MusicAlarmStatus) => {
    setAlarm({ kind: 'ready', status, readAtMs: Date.now() });
  }, []);

  const timerBadge = compactTimerLabel(timer);
  const alarmTime = alarm.kind === 'ready' ? alarmPillTime(alarm.status) : null;
  // A running sleep timer wins the pill; otherwise an armed alarm shows its wake time.
  const pillBadge = timerBadge ?? alarmTime;
  const showsAlarm = timerBadge === null && alarmTime !== null;
  const alarmRowLabel = alarm.kind === 'ready'
    ? alarmSummaryLabel(alarm.status, alarm.readAtMs)
    : alarm.kind === 'failed'
      ? alarm.message
      : strings.alarm.title;

  const openAlarmSheet = () => {
    setSleepSheetOpen(false);
    setAlarmSheetOpen(true);
  };
  const backToSleepSheet = () => {
    setAlarmSheetOpen(false);
    setSleepSheetOpen(true);
  };

  // The TV has no alarm, so its sheet and button name only the sleep timer.
  const sleepName = tv ? strings.profile.sleepTitle : strings.player.sleepTimer;

  const handleMore = () => {
    haptics.trigger('tap');
    showTrackActions(
      track,
      (message, { headline, cause }) => {
        reportPlayerError(headline, new UserFacingPlayerError(message, { cause }));
      },
      tv ? {} : { openVisualizer: () => setVisualizerOpen(true) },
    );
  };

  return (
    <>
      <View testID="now-playing-tools-bar" style={[styles.row, style]}>
        <Pressable
          testID="now-playing-sleep-timer"
          accessibilityRole="button"
          accessibilityLabel={
            timerBadge !== null
              ? strings.player.sleepTimerActive(timerBadge)
              : alarmTime !== null
                ? strings.player.sleepTimerAlarmSet(alarmTime)
                : sleepName
          }
          accessibilityState={{ selected: pillBadge !== null }}
          focusable
          onFocus={() => setPillFocused(true)}
          onBlur={() => setPillFocused(false)}
          onPress={() => {
            haptics.trigger('tap');
            setSleepSheetOpen(true);
          }}
          style={({ pressed }) => [
            styles.pill,
            pillBadge !== null ? styles.pillActive : null,
            pillFocused ? styles.pillFocused : null,
            pressed ? styles.pressed : null,
          ]}
        >
          <AppIcon
            name={showsAlarm ? 'alarm' : 'timer-outline'}
            size={18}
            color={pillBadge !== null ? colors.accentSoft : colors.textSecondary}
          />
          {/* The TV player has no room for a label while nothing is running. */}
          {tv && pillBadge === null ? null : (
            <AppText
              variant="caption"
              color={pillBadge !== null ? 'accent' : 'secondary'}
              numberOfLines={1}
              style={styles.pillLabel}
            >
              {pillBadge ?? strings.player.sleepTimer}
            </AppText>
          )}
        </Pressable>

        {tv ? null : <NowPlayingAudioTools />}

        <IconButton
          testID="now-playing-more"
          icon="dots-horizontal"
          variant="tonal"
          haptic="tap"
          focusable
          accessibilityLabel={strings.player.moreTrackActions}
          onPress={handleMore}
        />
      </View>

      <BottomSheet
        visible={sleepSheetOpen}
        onClose={() => setSleepSheetOpen(false)}
        closeLabel={strings.player.sleepTimerSheetClose}
        // On TV the panel's own "Sleep-Timer" heading is enough.
        title={tv ? undefined : strings.player.sleepTimer}
        testID="now-playing-sleep-sheet"
      >
        <ScrollView contentContainerStyle={styles.sheetContent} testID="now-playing-sleep-sheet-scroll">
          <SleepTimerPanel preferredFocus={tv} />
          {/* One bedtime entry point: the alarm is a summary row here, its controls get their own sheet. */}
          {tv ? null : (
            <SheetActionRow
              testID="now-playing-alarm-row"
              icon="alarm"
              tone={alarm.kind === 'failed' ? 'danger' : 'default'}
              label={alarmRowLabel}
              description={strings.alarm.summaryHint}
              onPress={openAlarmSheet}
              trailing={<AppIcon name="chevron-right" size={22} color={colors.textMuted} />}
            />
          )}
        </ScrollView>
      </BottomSheet>

      <BottomSheet
        visible={alarmSheetOpen}
        onClose={() => setAlarmSheetOpen(false)}
        onBack={backToSleepSheet}
        closeLabel={strings.alarm.sheetClose}
        testID="now-playing-alarm-sheet"
      >
        <ScrollView contentContainerStyle={styles.sheetContent} testID="now-playing-alarm-sheet-scroll">
          {/* Modal children mount only while the sheet shows, so each open reloads the alarm. */}
          <MusicAlarmPanel onStatusChange={handleAlarmStatus} />
        </ScrollView>
      </BottomSheet>

      <NowPlayingVisualizerModal
        track={track}
        visible={visualizerOpen}
        onClose={() => setVisualizerOpen(false)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    marginTop: spacing.xs,
  },
  // The row holds three controls and does not wrap. The timer pill is the one
  // that gives way (its label ellipsizes), so on a narrow phone the row stays
  // inside the page instead of being clipped on both sides.
  pill: {
    flexShrink: 1,
    minWidth: metrics.minimumTouchTarget,
    minHeight: metrics.minimumTouchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xxs + 2,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.fill,
  },
  pillLabel: { flexShrink: 1 },
  pillActive: {
    borderColor: colors.accent,
    backgroundColor: colors.accentSubtle,
  },
  pressed: {
    opacity: opacity.pressed,
  },
  // The same ring the neighbouring icon button draws.
  pillFocused: { borderWidth: 2, borderColor: colors.accentSoft },
  sheetContent: { gap: spacing.md },
});
