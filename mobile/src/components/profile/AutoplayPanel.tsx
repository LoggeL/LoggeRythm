import React, { useRef, useState } from 'react';
import { AccessibilityInfo, Switch } from 'react-native';
import { captureSessionGuard } from '../../api/client';
import type { PlaybackSettings } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentApiBase } from '../../config';
import { musicCacheScope, musicQueryClient, musicRepository, queryKeys } from '../../data';
import { strings } from '../../localization';
import { pruneUpcomingAutoRadioItems, setAutoRadioEnabled } from '../../player/controller';
import Player, { useAutoRadioEnabled, usePlayerIsSetup } from '../../player/player';
import { ensurePlayer } from '../../player/setup';
import { colors, spacing } from '../../theme';
import { useTvEnvironment } from '../../tv';
import { AppText, Surface } from '../ui';
import { ProfileGroup } from './ProfileGroup';
import { TvToggleRow } from './TvSettingsRow';

interface AutoplayPanelViewProps {
  enabled: boolean;
  ready: boolean;
  busy: boolean;
  error: string | null;
  onChange(enabled: boolean): void;
}

/**
 * The Autoplay setting: with it on, a queue that runs out continues with the
 * track radio of its last track instead of stopping.
 */
export function AutoplayPanelView({ enabled, ready, busy, error, onChange }: AutoplayPanelViewProps) {
  const disabled = !ready || busy;
  return (
    <ProfileGroup
      testID="profile-autoplay"
      icon="radio-tower"
      title={strings.profile.autoplayTitle}
      description={strings.profile.autoplaySubtitle}
      trailing={
        <Switch
          testID="profile-autoplay-switch"
          accessibilityLabel={strings.profile.autoplayToggle}
          accessibilityState={{ disabled, busy, checked: enabled }}
          disabled={disabled}
          value={enabled}
          onValueChange={onChange}
          trackColor={{ false: colors.border, true: colors.accentSolid }}
          thumbColor={enabled ? colors.accentSoft : colors.textSecondary}
        />
      }
    >
      {error ? (
        <AppText
          testID="profile-autoplay-error"
          variant="callout"
          color="danger"
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
        >
          {error}
        </AppText>
      ) : null}
    </ProfileGroup>
  );
}

/** Android TV: Autoplay as one switch row, without the explanatory subtitle. */
export function AutoplayTvRow({ enabled, ready, busy, error, onChange }: AutoplayPanelViewProps) {
  return (
    <Surface testID="profile-autoplay" style={{ padding: spacing.xxs }}>
      <TvToggleRow
        testID="profile-autoplay-switch"
        title={strings.profile.autoplayTitle}
        checked={enabled}
        locked={!ready || busy}
        onToggle={onChange}
      />
      {error ? (
        <AppText
          testID="profile-autoplay-error"
          variant="callout"
          color="danger"
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
          style={{ padding: spacing.sm }}
        >
          {error}
        </AppText>
      ) : null}
    </Surface>
  );
}

/**
 * Persists Autoplay to the account profile (`PATCH /api/me/settings`), updates
 * the cached settings, applies it through the native player, and removes
 * unplayed Auto-Radio suggestions when disabling so silence follows the queue.
 */
export async function changeAutoplay(
  enabled: boolean,
  options?: { scope?: string | null },
): Promise<void> {
  const isStillCurrent = await captureSessionGuard();
  const saved = await musicRepository.updatePlaybackSettings({ auto_radio_enabled: enabled });
  if (!isStillCurrent()) {
    throw new Error('The account signed out or changed while Autoplay was being saved');
  }
  const effective = saved.auto_radio_enabled !== false;
  if (options?.scope) {
    musicQueryClient.setQueryData(queryKeys.profile.settings(options.scope), saved);
  } else {
    musicQueryClient.setQueriesData<PlaybackSettings>(
      { predicate: (query) => query.queryKey[0] === 'profile' && query.queryKey[1] === 'settings' },
      saved,
    );
  }
  await ensurePlayer();
  setAutoRadioEnabled(effective);
  await Player.flush();
  if (Player.isAutoRadioEnabled() !== effective) {
    throw new Error(`Native player kept Autoplay ${effective ? 'off' : 'on'} after the change`);
  }
  if (!effective) {
    await pruneUpcomingAutoRadioItems();
  }
}

export default function AutoplayPanel() {
  const { user } = useAuth();
  const enabled = useAutoRadioEnabled();
  const ready = usePlayerIsSetup();
  const tv = useTvEnvironment();
  const scope = user === null ? null : musicCacheScope(getCurrentApiBase(), user.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const locked = useRef(false);

  const change = async (next: boolean) => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError(null);
    try {
      await changeAutoplay(next, { scope });
      AccessibilityInfo.announceForAccessibility(
        next ? strings.profile.autoplayEnabled : strings.profile.autoplayDisabled,
      );
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      setError(`${strings.profile.autoplayFailed} (${detail})`);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };

  const Presentation = tv.isTv ? AutoplayTvRow : AutoplayPanelView;
  return (
    <Presentation
      enabled={enabled}
      ready={ready}
      busy={busy}
      error={error}
      onChange={(next) => void change(next)}
    />
  );
}
