import React from 'react';
import { StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MINI_PLAYER_HEIGHT, TAB_BAR_HEIGHT } from '../components/MiniPlayer';
import { PlayerErrorBanner as PlayerErrorCard } from '../components/player/PlayerErrorBanner';
import PlayerNoticeBanner from '../components/PlayerNoticeBanner';
import { useHasEffectiveActiveTrack } from '../connect/effectivePlaybackState';
import { useMiniPlayerOutputStripHeight } from '../hooks/useBottomInset';
import { clearPlayerError, usePlayerError } from '../player/errors';
import { elevation, spacing } from '../theme';
import { useTvEnvironment } from '../tv';

export interface PlayerOverlayBottomOffsetInput {
  hasTabBar: boolean;
  bottomInset: number;
  isTv: boolean;
  aboveMiniPlayer: boolean;
  /** Height of the mini player's output strip row while it is shown; see `useMiniPlayerOutputStripHeight`. */
  outputStripHeight?: number;
}

/**
 * Computes overlay bottom clearance across phones (optional 64dp tab bar +
 * 72dp MiniPlayer) and Android TV (neither tab bar nor MiniPlayer).
 */
export function playerOverlayBottomOffset({
  hasTabBar,
  bottomInset,
  isTv,
  aboveMiniPlayer,
  outputStripHeight = 0,
}: PlayerOverlayBottomOffsetInput): number {
  if (isTv) return Math.max(spacing.md, bottomInset + spacing.xs);
  return (
    (hasTabBar ? TAB_BAR_HEIGHT : 0) +
    bottomInset +
    (aboveMiniPlayer ? MINI_PLAYER_HEIGHT + outputStripHeight : 0) +
    spacing.xs
  );
}

/** Fatal playback error, floating above the mini player until dismissed. */
export function PlayerErrorBanner({ hasTabBar = true }: { hasTabBar?: boolean }) {
  const error = usePlayerError();
  const insets = useSafeAreaInsets();
  const tv = useTvEnvironment();
  const outputStripHeight = useMiniPlayerOutputStripHeight();
  if (!error) return null;
  const bottom = playerOverlayBottomOffset({
    hasTabBar: hasTabBar && !tv.isTv,
    bottomInset: tv.isTv ? tv.overscan.bottom : insets.bottom,
    isTv: tv.isTv,
    aboveMiniPlayer: true,
    outputStripHeight,
  });
  return (
    <PlayerErrorCard
      testID="player-error-banner"
      error={error}
      onDismiss={clearPlayerError}
      style={[styles.errorBanner, { bottom }]}
    />
  );
}

/**
 * Non-fatal notices wherever no MiniPlayer hosts them: on phones while nothing
 * is loaded, on Android TV (which has no MiniPlayer) always.
 */
export function PlayerNoticeWithoutMiniPlayer({ hasTabBar = true }: { hasTabBar?: boolean }) {
  const hasActiveTrack = useHasEffectiveActiveTrack();
  const insets = useSafeAreaInsets();
  const tv = useTvEnvironment();
  if (hasActiveTrack && !tv.isTv) return null;
  const bottom = playerOverlayBottomOffset({
    hasTabBar: hasTabBar && !tv.isTv,
    bottomInset: tv.isTv ? tv.overscan.bottom : insets.bottom,
    isTv: tv.isTv,
    aboveMiniPlayer: false,
  });
  return <PlayerNoticeBanner bottom={bottom} />;
}

const styles = StyleSheet.create({
  errorBanner: {
    position: 'absolute',
    left: spacing.sm,
    right: spacing.sm,
    zIndex: 3,
    ...elevation.floating,
  },
});
