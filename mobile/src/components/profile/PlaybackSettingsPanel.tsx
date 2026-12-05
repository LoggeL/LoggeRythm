import React, { useEffect, useState } from 'react';
import { AccessibilityInfo, StyleSheet, Switch, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { captureSessionGuard } from '../../api/client';
import type { PlaybackSettings } from '../../api/types';
import type { PlaybackSettingsUpdate } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentApiBase } from '../../config';
import { musicCacheScope, musicQueries, musicRepository, queryKeys } from '../../data';
import { strings } from '../../localization';
import { syncNativePlaybackSettings } from '../../player/playbackSettingsSync';
import { colors, layout, spacing } from '../../theme';
import { useTvEnvironment } from '../../tv';
import { AppText, ErrorState, FilterChip, Skeleton, Surface } from '../ui';
import { ProfileGroup } from './ProfileGroup';
import { TvToggleRow } from './TvSettingsRow';

export const CROSSFADE_PRESETS_SECONDS = [0, 2, 4, 6, 8, 12] as const;

/**
 * The crossfade length the duration chips show; 0 means off (there is no separate switch).
 * Settings saved while the old "Crossfade aktivieren" switch existed can still carry
 * `crossfade_enabled: false` next to a leftover duration: that reads as 0, and the next chip
 * press writes both fields consistently.
 */
export function crossfadeSecondsFromSettings(settings: PlaybackSettings): number {
  return settings.crossfade_enabled ? settings.crossfade_duration_sec : 0;
}

export interface PlaybackSettingsPanelProps {
  /** Omit the inner "Playback" group header when the screen header already carries that title. */
  hideHeader?: boolean;
}

export interface PlaybackSettingsPanelViewProps {
  settings: PlaybackSettings | undefined;
  isPending: boolean;
  isError: boolean;
  saving: boolean;
  savedNotice: boolean;
  saveError: string | null;
  onRetry: () => void;
  onUpdate: (patch: PlaybackSettingsUpdate) => void;
  hideHeader?: boolean;
  /** Android TV: no hint paragraphs, whole-row switches, controls keep focus while saving. */
  isTv?: boolean;
}

export function PlaybackSettingsPanelView({
  settings,
  isPending,
  isError,
  saving,
  savedNotice,
  saveError,
  onRetry,
  onUpdate,
  hideHeader = false,
  isTv = false,
}: PlaybackSettingsPanelViewProps) {
  const djTransitions = settings?.dj_transitions_enabled === true;
  // absent only from a server that predates the setting: its default, on
  const gaplessAlbums = settings?.gapless_albums_enabled !== false;
  if (settings === undefined && !isPending && !isError) {
    throw new Error(
      'PlaybackSettingsPanelView: the playback settings query neither loaded, failed nor is pending',
    );
  }
  const crossfadeSeconds = settings === undefined ? null : crossfadeSecondsFromSettings(settings);

  const content = isPending && settings === undefined ? (
    <View testID="profile-playback-loading" style={styles.skeleton}>
      <Skeleton width="65%" height={20} />
      <Skeleton width="90%" height={36} />
    </View>
  ) : isError && settings === undefined ? (
    <ErrorState
      testID="profile-playback-error"
      retryTestID="profile-playback-retry"
      message={strings.profile.crossfadeLoadFailed}
      onRetry={onRetry}
      style={styles.flat}
    />
  ) : (
    <>
      <View style={styles.toggleCopy}>
        <AppText variant="bodyStrong">{strings.profile.crossfadeTitle}</AppText>
        {isTv ? null : (
          <AppText variant="caption" color="secondary">
            {strings.profile.crossfadeHint}
          </AppText>
        )}
      </View>

      <View style={styles.chips}>
        {CROSSFADE_PRESETS_SECONDS.map((seconds) => {
          const selected = crossfadeSeconds === seconds;
          return (
            <FilterChip
              key={seconds}
              testID={`profile-crossfade-${seconds}`}
              label={strings.profile.crossfadeDuration(seconds)}
              selected={selected}
              // A disabled chip would throw the TV remote's focus elsewhere.
              disabled={saving && !isTv}
              hasTVPreferredFocus={isTv && seconds === CROSSFADE_PRESETS_SECONDS[0] ? true : undefined}
              onPress={() => {
                if (saving && isTv) return;
                onUpdate({
                  crossfade_enabled: seconds > 0,
                  crossfade_duration_sec: seconds,
                });
              }}
            />
          );
        })}
      </View>

      {isTv ? (
        <View>
          <TvToggleRow
            testID="profile-dj-transitions-toggle"
            title={strings.profile.djTransitionsEnabled}
            checked={djTransitions}
            locked={saving}
            onToggle={(next) => onUpdate({ dj_transitions_enabled: next })}
          />
          <TvToggleRow
            testID="profile-gapless-albums-toggle"
            title={strings.profile.gaplessAlbumsEnabled}
            checked={gaplessAlbums}
            locked={saving}
            onToggle={(next) => onUpdate({ gapless_albums_enabled: next })}
          />
        </View>
      ) : (
        <>
          <View style={styles.toggleRow}>
            <View style={styles.toggleCopy}>
              <AppText variant="bodyStrong">{strings.profile.djTransitionsEnabled}</AppText>
              <AppText variant="caption" color="secondary">
                {strings.profile.djTransitionsHint}
              </AppText>
            </View>
            <Switch
              testID="profile-dj-transitions-toggle"
              accessibilityLabel={strings.profile.djTransitionsEnabled}
              disabled={saving}
              value={djTransitions}
              onValueChange={(next) => onUpdate({ dj_transitions_enabled: next })}
              trackColor={{ false: colors.border, true: colors.accentSolid }}
              thumbColor={djTransitions ? colors.onAccent : colors.textSecondary}
            />
          </View>

          <View style={styles.toggleRow}>
            <View style={styles.toggleCopy}>
              <AppText variant="bodyStrong">{strings.profile.gaplessAlbumsEnabled}</AppText>
              <AppText variant="caption" color="secondary">
                {strings.profile.gaplessAlbumsHint}
              </AppText>
            </View>
            <Switch
              testID="profile-gapless-albums-toggle"
              accessibilityLabel={strings.profile.gaplessAlbumsEnabled}
              disabled={saving}
              value={gaplessAlbums}
              onValueChange={(next) => onUpdate({ gapless_albums_enabled: next })}
              trackColor={{ false: colors.border, true: colors.accentSolid }}
              thumbColor={gaplessAlbums ? colors.onAccent : colors.textSecondary}
            />
          </View>
        </>
      )}

      {savedNotice ? (
        <AppText
          testID="profile-crossfade-saved"
          accessibilityLiveRegion="polite"
          variant="callout"
          color="success"
        >
          {strings.profile.crossfadeSaved}
        </AppText>
      ) : null}

      {saveError !== null ? (
        <AppText
          testID="profile-crossfade-save-error"
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
          variant="callout"
          color="danger"
        >
          {saveError}
        </AppText>
      ) : null}
    </>
  );

  if (hideHeader) {
    return (
      <Surface testID="profile-playback" padded style={styles.card}>
        {content}
      </Surface>
    );
  }

  return (
    <ProfileGroup
      testID="profile-playback"
      icon="transition"
      title={strings.profile.playbackTitle}
    >
      {content}
    </ProfileGroup>
  );
}

function applySyncedPlaybackSettings(
  settings: PlaybackSettings,
  isStillCurrent?: () => boolean,
): void {
  void syncNativePlaybackSettings(settings, isStillCurrent).catch((cause: unknown) => {
    console.error('[LoggeRythm] Failed to sync native playback settings:', cause);
  });
}

/** Account-synced Playback settings card backed by GET/PATCH /api/me/settings. */
export default function PlaybackSettingsPanel({
  hideHeader = false,
}: PlaybackSettingsPanelProps = {}) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const tv = useTvEnvironment();
  const scope = user === null ? null : musicCacheScope(getCurrentApiBase(), user.id);
  const [savedNotice, setSavedNotice] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const query = useQuery({
    ...musicQueries.playbackSettings(scope ?? 'signed-out'),
    enabled: scope !== null,
  });

  useEffect(() => {
    if (query.data !== undefined) {
      applySyncedPlaybackSettings(query.data);
    }
  }, [query.data]);

  const mutation = useMutation({
    mutationFn: async (patch: PlaybackSettingsUpdate) => {
      // captured before the PATCH: onSuccess can fire after this panel unmounted (sign-out,
      // account switch), and the answer must then never reach the next account's native state
      const isStillCurrent = await captureSessionGuard();
      return { saved: await musicRepository.updatePlaybackSettings(patch), isStillCurrent };
    },
    onMutate: () => {
      setSavedNotice(false);
      setSaveError(null);
    },
    onSuccess: ({ saved: updated, isStillCurrent }) => {
      if (!isStillCurrent()) {
        console.error('[LoggeRythm] A playback setting was saved after the account signed out or changed; not applying it');
        return;
      }
      if (scope !== null) {
        queryClient.setQueryData(queryKeys.profile.settings(scope), updated);
      }
      applySyncedPlaybackSettings(updated, isStillCurrent);
      setSavedNotice(true);
      AccessibilityInfo.announceForAccessibility(strings.profile.crossfadeSaved);
    },
    onError: () => {
      setSaveError(strings.profile.crossfadeSaveFailed);
    },
  });

  return (
    <PlaybackSettingsPanelView
      settings={query.data}
      isPending={query.isPending}
      isError={query.isError}
      saving={mutation.isPending}
      savedNotice={savedNotice}
      saveError={saveError}
      onRetry={() => void query.refetch()}
      onUpdate={(patch) => mutation.mutate(patch)}
      hideHeader={hideHeader}
      isTv={tv.isTv}
    />
  );
}

const styles = StyleSheet.create({
  card: { gap: layout.stackGap },
  flat: { padding: 0, borderWidth: 0, backgroundColor: 'transparent' },
  skeleton: { gap: spacing.sm },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  toggleCopy: {
    flex: 1,
    minWidth: 0,
    gap: spacing.xxs / 2,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: spacing.xs,
  },
});
