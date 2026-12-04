import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Animated,
  Easing,
  Platform,
  Pressable,
  StyleSheet,
  ToastAndroid,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import type { Track } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { getCurrentApiBase } from '../config';
import {
  createTrackLikeMutationOptions,
  musicCacheScope,
  musicQueries,
  trackLikeMutationKey,
} from '../data';
import {
  getLikedTrackIndex,
  isTrackLiked,
  trackLikeIdentityKey,
} from '../data/trackIdentity';
import { resolveRemoteVisualState } from '../data/remoteState';
import { useHaptics } from '../hooks/useHaptics';
import { useReducedMotion } from '../hooks/useReducedMotion';
import { strings } from '../localization';
import { refreshBrowseTree } from '../player/browseTree';
import { reportPlayerNotice } from '../player/notices';
import { colors, metrics, opacity, radii } from '../theme';
import AppIcon from './AppIcon';
import {
  createFocusRingController,
  FocusRingOverlay,
  type TvFocusProps,
} from './ui';

export interface TrackLikeButtonProps extends TvFocusProps {
  track: Track;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

export interface EpicLikeGlyphProps {
  liked: boolean;
  color: string;
  celebrating?: boolean;
  celebrationKey?: number;
  onCelebrationComplete?: () => void;
}

/** Same glyph size as IconButton md, so Like lines up with the overflow control. */
const GLYPH_SIZE = 24;

/*
 * The like celebration is the logo's step sequencer, programmed to a heart, as
 * in web/src/components/LikeButton.motion.ts: a small app-icon tile opens over
 * the button, a playhead sweeps its 7 x 7 grid, set steps (#) hit and empty ones
 * stay dots, plus one off-beat hit (o).
 */
export const LIKE_PATTERN = [
  '......o',
  '.##.##.',
  '#######',
  '#######',
  '.#####.',
  '..###..',
  '...#...',
] as const;

export const LIKE_CELEBRATION_MS = 780;
const SWEEP_START_MS = 60;
const COLUMN_MS = 42;
const HIT_MS = 150;
const OFFBEAT_MS = 366;
const COLUMNS = LIKE_PATTERN[0].length;

/** The tile is sized for the 64dp track rows and mini player, which clip. */
const TILE_SIZE = 60;
const STEP_PITCH = 7;
const STEP_SIZE = 5.5;
const DOT_SIZE = 2;
const GRID_INSET = (TILE_SIZE - ((COLUMNS - 1) * STEP_PITCH + STEP_SIZE)) / 2;
const FRAME_SIZE = 36;

const likedIdSetCache = new WeakMap<readonly Track[], ReadonlySet<string>>();

/**
 * Derive one O(1) lookup set per React Query likes array reference.
 * All visible rows share the cached Set without duplicating O(L) scans.
 */
export function getLikedTrackIdSet(tracks: readonly Track[]): ReadonlySet<string> {
  let ids = likedIdSetCache.get(tracks);
  if (ids === undefined) {
    ids = new Set(tracks.map((item) => String(item.id)));
    likedIdSetCache.set(tracks, ids);
  }
  return ids;
}

interface ActiveLikeCelebrationProps {
  liked: boolean;
  color: string;
  onComplete?: () => void;
}

/**
 * Mounted ONLY while an active user-triggered like burst is running (0 idle
 * Animated views or interpolations at rest). Owns transform/opacity animations
 * exclusively so Android's native driver keeps every frame off the JS thread.
 */
const ActiveLikeCelebration = React.memo(function ActiveLikeCelebration({
  liked,
  color,
  onComplete,
}: ActiveLikeCelebrationProps) {
  /** The celebration's clock, in milliseconds. */
  const [clock] = useState(() => new Animated.Value(0));
  const onCompleteRef = useRef(onComplete);
  useEffect(() => {
    onCompleteRef.current = onComplete;
  }, [onComplete]);

  const motion = useMemo(() => {
    const at = (inputRange: number[], outputRange: number[] | string[]) =>
      clock.interpolate({ inputRange, outputRange, extrapolate: 'clamp' });
    const hit = (start: number) =>
      at([0, start, start + HIT_MS * 0.55, start + HIT_MS], [0, 0, 1.25, 1]);
    // The playhead holds each column for its beat, then jumps to the next.
    const playheadInput = [0];
    const playheadOutput = [0];
    for (let column = 0; column < COLUMNS; column += 1) {
      const start = SWEEP_START_MS + column * COLUMN_MS;
      playheadInput.push(start, start + COLUMN_MS - 1);
      playheadOutput.push(column * STEP_PITCH, column * STEP_PITCH);
    }
    const sweepEnd = SWEEP_START_MS + COLUMNS * COLUMN_MS;
    return {
      // Pop out of the button, hold for the sweep, thump once, drop back in.
      tileScale: at(
        [0, 62, 94, 452, 507, 562, 686],
        // The tilted thump stays small enough for the clipping rows.
        [0.4, 1.06, 1, 1, 1.03, 1, 0.22],
      ),
      tileRotate: at([0, 452, 507, 562], ['0deg', '0deg', '-5deg', '0deg']),
      tileOpacity: at([0, 39, 593, 686], [0, 1, 1, 0]),
      playheadShift: at(playheadInput, playheadOutput),
      playheadOpacity: at(
        [0, SWEEP_START_MS - 1, SWEEP_START_MS, sweepEnd - 1, sweepEnd],
        [0, 0, 0.22, 0.22, 0],
      ),
      columnHits: Array.from({ length: COLUMNS }, (_, column) =>
        hit(SWEEP_START_MS + column * COLUMN_MS)),
      offbeatHit: hit(OFFBEAT_MS),
      // The button's own heart is inside the tile meanwhile and takes the landing.
      heartScale: at([0, 62, 640, 702, 741, 780], [1, 0.3, 0.3, 1.5, 0.9, 1]),
      heartOpacity: at([0, 62, 640, 702], [1, 0, 0, 1]),
    };
  }, [clock]);

  useEffect(() => {
    clock.setValue(0);
    const animation = Animated.timing(clock, {
      toValue: LIKE_CELEBRATION_MS,
      duration: LIKE_CELEBRATION_MS,
      easing: Easing.linear,
      useNativeDriver: true,
    });
    animation.start(({ finished }) => {
      if (finished) onCompleteRef.current?.();
    });
    return () => {
      animation.stop();
    };
  }, [clock]);

  return (
    <View
      testID="like-celebration-active"
      accessible={false}
      pointerEvents="none"
      style={styles.celebrationFrame}
    >
      <Animated.View
        style={{ opacity: motion.heartOpacity, transform: [{ scale: motion.heartScale }] }}
      >
        <AppIcon
          name={liked ? 'heart' : 'heart-outline'}
          color={color}
          size={GLYPH_SIZE}
        />
      </Animated.View>
      <Animated.View
        testID="like-celebration-tile"
        style={[
          styles.tile,
          {
            opacity: motion.tileOpacity,
            transform: [{ scale: motion.tileScale }, { rotate: motion.tileRotate }],
          },
        ]}
      >
        <View style={styles.tileEdge} />
        <Animated.View
          style={[
            styles.playhead,
            {
              opacity: motion.playheadOpacity,
              transform: [{ translateX: motion.playheadShift }],
            },
          ]}
        />
        {LIKE_PATTERN.flatMap((line, row) => Array.from(line, (mark, column) => (
          <View
            key={`${column}-${row}`}
            style={[
              styles.step,
              {
                left: GRID_INSET + column * STEP_PITCH,
                top: GRID_INSET + row * STEP_PITCH,
              },
            ]}
          >
            <View style={styles.dot} />
            {mark === '.' ? null : (
              <Animated.View
                testID={mark === 'o' ? 'like-offbeat' : 'like-hit'}
                style={[
                  styles.hit,
                  {
                    transform: [{
                      scale: mark === 'o' ? motion.offbeatHit : motion.columnHits[column],
                    }],
                  },
                ]}
              />
            )}
          </View>
        )))}
      </Animated.View>
    </View>
  );
});

/**
 * Renders a lightweight static heart at rest (0 Animated views, 0 particles,
 * 0 native listeners) and mounts `ActiveLikeCelebration` only during an active
 * user-triggered like burst.
 */
export function EpicLikeGlyph({
  liked,
  color,
  celebrating = false,
  celebrationKey = 0,
  onCelebrationComplete,
}: EpicLikeGlyphProps) {
  if (celebrating) {
    return (
      <ActiveLikeCelebration
        key={celebrationKey}
        liked={liked}
        color={color}
        onComplete={onCelebrationComplete}
      />
    );
  }
  return (
    <AppIcon
      name={liked ? 'heart' : 'heart-outline'}
      color={color}
      size={GLYPH_SIZE}
    />
  );
}

function notifyFailure(message: string): void {
  AccessibilityInfo.announceForAccessibility(message);
  if (Platform.OS === 'android') ToastAndroid.show(message, ToastAndroid.SHORT);
}

/** Account-scoped favorite control shared by rows, cards, and player surfaces. */
export default function TrackLikeButton({
  track,
  testID,
  style,
  focusable,
  hasTVPreferredFocus,
  onFocus,
  onBlur,
  focused = false,
  focusedStyle,
}: TrackLikeButtonProps) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const reducedMotion = useReducedMotion();
  const haptics = useHaptics();
  const [focusController] = useState(createFocusRingController);
  const trackId = String(track.id);
  const burstSequenceRef = useRef(0);
  const [celebration, setCelebration] = useState<{
    ownerTrackId: string;
    burstId: number;
  } | null>(null);

  // Drop stale celebration ownership immediately on FlatList row recycle (A -> B -> A)
  // or when reduced motion turns on, so passive rows never burst.
  if (
    celebration !== null
    && (celebration.ownerTrackId !== trackId || reducedMotion)
  ) {
    setCelebration(null);
  }
  const activeCelebration =
    !reducedMotion && celebration !== null && celebration.ownerTrackId === trackId
      ? celebration
      : null;

  const clearCelebration = useCallback(() => {
    setCelebration((current) =>
      current !== null && current.ownerTrackId === trackId ? null : current,
    );
  }, [trackId]);

  const scope =
    user === null
      ? 'signed-out'
      : musicCacheScope(getCurrentApiBase(), user.id);
  const selectLiked = useCallback(
    (tracks: readonly Track[]) => isTrackLiked(getLikedTrackIndex(tracks), track),
    [track],
  );
  const likes = useQuery({
    ...musicQueries.likes(scope),
    enabled: user !== null,
    select: selectLiked,
  });
  const mutationKey = trackLikeMutationKey(scope, trackLikeIdentityKey(track));
  const matchingMutations = useIsMutating({ mutationKey, exact: true });
  const mutation = useMutation(
    createTrackLikeMutationOptions({
      queryClient,
      scope,
      track,
      refreshAutoBrowse: () => refreshBrowseTree('likes'),
      onMutationError: () => {
        clearCelebration();
        notifyFailure(strings.player.likeFailed);
      },
      onMutationSuccess: (nextLiked) => {
        AccessibilityInfo.announceForAccessibility(
          nextLiked
            ? strings.player.likedTrack(track.title)
            : strings.player.unlikedTrack(track.title),
        );
      },
      onAutoBrowseError: () => {
        reportPlayerNotice(
          'bookkeeping',
          'auto-library-refresh',
          strings.player.autoLibraryFailed,
          strings.player.autoLibraryRefreshFailedMessage,
        );
      },
    }),
  );

  const visual = resolveRemoteVisualState({
    hasData: likes.data !== undefined,
    empty: false,
    pending: likes.isPending,
    fetching: likes.isFetching,
    stale: likes.isStale,
    fetchStatus: likes.fetchStatus,
    error: likes.error,
  });
  const liked = likes.data === true;
  const hasLikeState = likes.data !== undefined;
  const loading = user !== null && visual.body === 'loading';
  const queryRetry = user !== null && (
    visual.body === 'offline'
    || visual.body === 'hard-error'
  );
  const cachedQueryIssue = visual.notice === 'cached-offline'
    || visual.notice === 'cached-refresh-error';
  const busy = loading || mutation.isPending || matchingMutations > 0;
  const disabled = user === null || busy;
  let accessibilityLabel: string;
  let accessibilityHint: string | undefined;
  if (user === null) {
    accessibilityLabel = strings.player.likeStateUnavailable(track.title);
  } else if (loading) {
    accessibilityLabel = strings.player.likeStateLoading(track.title);
  } else if (queryRetry) {
    accessibilityLabel = strings.player.retryLikeState(track.title);
    accessibilityHint = visual.body === 'offline' || visual.notice === 'cached-offline'
      ? strings.player.likeStateOffline
      : strings.player.likeStateLoadFailed;
  } else {
    accessibilityLabel = `${liked ? strings.player.unlikeTrack : strings.player.likeTrack}: ${track.title}`;
    if (cachedQueryIssue) {
      accessibilityHint = visual.notice === 'cached-offline'
        ? strings.player.likeStateOffline
        : strings.player.likeStateLoadFailed;
    } else if (visual.notice === 'refreshing') {
      accessibilityHint = strings.player.likeStateRefreshing;
    } else if (visual.notice === 'stale') {
      accessibilityHint = strings.player.likeStateStale;
    }
  }

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityState={{
        ...(hasLikeState ? { checked: liked } : {}),
        disabled,
        busy,
      }}
      disabled={disabled}
      focusable={focusable}
      hasTVPreferredFocus={hasTVPreferredFocus}
      android_ripple={{
        color: colors.fillStrong,
        borderless: true,
        radius: metrics.minimumTouchTarget / 2,
      }}
      hitSlop={8}
      onFocus={(event) => {
        focusController.setFocused(true);
        onFocus?.(event);
      }}
      onBlur={(event) => {
        focusController.setFocused(false);
        onBlur?.(event);
      }}
      onPress={() => {
        if (queryRetry) {
          void likes.refetch();
          return;
        }
        const nextLiked = !liked;
        if (nextLiked) {
          haptics.trigger('like');
          if (!reducedMotion) {
            burstSequenceRef.current += 1;
            setCelebration({
              ownerTrackId: trackId,
              burstId: burstSequenceRef.current,
            });
          }
        } else {
          clearCelebration();
        }
        mutation.mutate(nextLiked);
      }}
      style={({ pressed }) => [
        styles.button,
        style,
        // The celebration draws over its neighbours and is not dimmed by the save.
        activeCelebration !== null && styles.celebrating,
        busy && activeCelebration === null && styles.busy,
        pressed && !disabled && (reducedMotion ? styles.pressedReduced : styles.pressed),
      ]}
    >
      {loading ? (
        <ActivityIndicator
          accessible={false}
          color={colors.accent}
          size="small"
        />
      ) : (
        queryRetry && !hasLikeState ? (
          <AppIcon name="refresh" color={colors.warning} size={GLYPH_SIZE} />
        ) : (
          <EpicLikeGlyph
            liked={liked}
            color={
              cachedQueryIssue
                ? colors.warning
                : liked
                  ? colors.accent
                  : colors.textSecondary
            }
            celebrating={activeCelebration !== null}
            celebrationKey={activeCelebration?.burstId ?? 0}
            onCelebrationComplete={clearCelebration}
          />
        )
      )}
      <FocusRingOverlay
        controller={focusController}
        borderRadius={radii.pill}
        controlledFocused={focused}
        disabled={disabled}
        focusedStyle={focusedStyle}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    width: metrics.minimumTouchTarget,
    height: metrics.minimumTouchTarget,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.pill,
    overflow: 'visible',
  },
  celebrationFrame: {
    width: FRAME_SIZE,
    height: FRAME_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'visible',
  },
  celebrating: { zIndex: 1 },
  tile: {
    position: 'absolute',
    left: (FRAME_SIZE - TILE_SIZE) / 2,
    top: (FRAME_SIZE - TILE_SIZE) / 2,
    width: TILE_SIZE,
    height: TILE_SIZE,
    borderRadius: radii.card,
    backgroundColor: colors.background,
  },
  tileEdge: {
    position: 'absolute',
    width: TILE_SIZE,
    height: TILE_SIZE,
    borderRadius: radii.card,
    borderWidth: 1.5,
    borderColor: colors.accent,
    opacity: 0.32,
  },
  playhead: {
    position: 'absolute',
    left: GRID_INSET - (STEP_PITCH - STEP_SIZE) / 2,
    top: GRID_INSET - 2,
    width: STEP_PITCH,
    height: (COLUMNS - 1) * STEP_PITCH + STEP_SIZE + 4,
    borderRadius: 2,
    backgroundColor: colors.accent,
  },
  step: { position: 'absolute', width: STEP_SIZE, height: STEP_SIZE },
  dot: {
    position: 'absolute',
    left: (STEP_SIZE - DOT_SIZE) / 2,
    top: (STEP_SIZE - DOT_SIZE) / 2,
    width: DOT_SIZE,
    height: DOT_SIZE,
    borderRadius: DOT_SIZE / 2,
    backgroundColor: colors.accent,
    opacity: 0.42,
  },
  hit: {
    width: STEP_SIZE,
    height: STEP_SIZE,
    borderRadius: 1.5,
    backgroundColor: colors.accent,
  },
  busy: { opacity: opacity.pressed },
  pressed: { opacity: opacity.pressed, transform: [{ scale: 0.94 }] },
  pressedReduced: { opacity: opacity.pressed },
});
