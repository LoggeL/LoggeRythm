import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import type { PartyState, PartyTrack, Track } from '../../api/types';
import { strings } from '../../localization';
import {
  canControlPartyPlayback,
  canRemovePartyTrack,
  isPartyTrackStored,
  partyLoadLabel,
} from '../../party/partyModel';
import type { TrackPresentationState } from '../../player/trackPresentation';
import { colors, layout, metrics, opacity, radii, spacing } from '../../theme';
import AppIcon, { type AppIconName } from '../AppIcon';
import { trackStateIndicatorCopy } from '../track/trackPresentationCopy';
import TrackStateIndicator, { MemoEqualizerBars } from '../TrackStateIndicator';
import { AppText, Artwork, createFocusRingController, FocusRingOverlay, IconButton } from '../ui';

const LOAD_ICONS: Record<PartyTrack['load_state'], AppIconName> = {
  ready: 'check-circle-outline',
  loading: 'progress-download',
  queued: 'clock-outline',
  failed: 'alert-circle-outline',
  idle: 'cloud-outline',
};

/**
 * Transient server load status for party entries.
 * Stored/downloaded state uses the standard `TrackStateIndicator` icons instead;
 * this badge surfaces only active loading, queued preloads, buffering, or explicit
 * load errors.
 */
export function PartyLoadBadge({ entry, buffering }: { entry: PartyTrack; buffering: boolean }) {
  const showTransient =
    buffering
    || entry.load_state === 'loading'
    || entry.load_state === 'queued'
    || entry.load_state === 'failed';
  if (!showTransient) return null;

  const label = buffering ? strings.party.buffering : partyLoadLabel(entry);
  const failed = entry.load_state === 'failed' && !buffering;
  const busy = buffering || entry.load_state === 'loading';
  return (
    <View testID={`party-load-${entry.id}`} accessibilityLabel={label} style={styles.badge}>
      {busy ? (
        <ActivityIndicator size="small" color={colors.accentSoft} />
      ) : (
        <AppIcon
          name={LOAD_ICONS[entry.load_state]}
          size={14}
          color={failed ? colors.danger : colors.textMuted}
        />
      )}
      <AppText
        variant="caption"
        color={failed ? 'danger' : 'muted'}
        numberOfLines={2}
        style={styles.badgeText}
      >
        {label}
      </AppText>
    </View>
  );
}

export function partyTrackPresentation(
  entry: Pick<PartyTrack, 'is_stored' | 'load_state'>,
  base: TrackPresentationState | undefined,
  active: boolean,
  isPlaying: boolean,
  buffering: boolean,
): TrackPresentationState {
  const serverCached = isPartyTrackStored(entry) || base?.serverCache === 'cached';
  const playback: TrackPresentationState['playback'] = !active
    ? 'inactive'
    : buffering
      ? 'buffering'
      : isPlaying
        ? 'playing'
        : 'paused';
  return {
    active,
    playback,
    serverCache: serverCached ? 'cached' : base?.serverCache ?? 'not-cached',
    rollingDeviceCache: base?.rollingDeviceCache ?? null,
    explicitDownload: base?.explicitDownload ?? { kind: 'unknown' },
  };
}

function addedByLabel(party: PartyState, entry: PartyTrack): string | null {
  const own = entry.added_by_member !== '' && entry.added_by_member === party.viewer_key;
  if (own) return strings.party.addedByYou;
  return entry.added_by === '' ? null : strings.party.addedBy(entry.added_by);
}

export interface PartyNowPlayingCardProps {
  party: PartyState;
  buffering: boolean;
  locked: boolean;
  presentation?: TrackPresentationState;
  onPrev: () => void;
  onTogglePlay: () => void;
  onNext: () => void;
  /** Android TV: play/pause takes initial focus. */
  tv?: boolean;
}

/** Spotify Jam "Now Playing" hero card with contributor info and shared controls. */
export function PartyNowPlayingCard({
  party,
  buffering,
  locked,
  presentation,
  onPrev,
  onTogglePlay,
  onNext,
  tv = false,
}: PartyNowPlayingCardProps) {
  const entry = party.current_index >= 0 ? party.tracks[party.current_index] : undefined;
  if (entry === undefined) return null;
  const canControl = canControlPartyPlayback(party);
  const effectivePresentation = partyTrackPresentation(
    entry,
    presentation,
    true,
    party.is_playing,
    buffering,
  );
  const addedBy = addedByLabel(party, entry);
  const hasPrev = party.current_index > 0;
  const hasNext = party.current_index < party.tracks.length - 1;

  return (
    <View testID="party-now-playing" style={styles.nowPlayingCard}>
      <AppText variant="overline" color="accent">{strings.party.nowPlaying}</AppText>
      <View style={styles.nowPlayingBody}>
        <Artwork uri={entry.cover} size={layout.artwork.md} icon="music-note" />
        <View style={styles.rowCopy}>
          <View style={styles.titleIndicatorLine}>
            <AppText variant="bodyStrong" color="accent" numberOfLines={1} style={styles.flexShrinkText}>
              {entry.title}
            </AppText>
            <MemoEqualizerBars
              testID={`party-now-playing-eq-${entry.id}`}
              isPlaying={party.is_playing && !buffering}
            />
            <TrackStateIndicator
              presentation={effectivePresentation}
              copy={trackStateIndicatorCopy}
              testID={`party-now-playing-state-${entry.id}`}
            />
          </View>
          <AppText variant="callout" color="secondary" numberOfLines={1}>
            {addedBy === null ? entry.artist : `${entry.artist} · ${addedBy}`}
          </AppText>
          <PartyLoadBadge entry={entry} buffering={buffering} />
        </View>
      </View>

      {canControl ? (
        <View testID="party-now-playing-controls" style={styles.nowPlayingControls}>
          <IconButton
            testID="party-now-playing-prev"
            icon="skip-previous"
            variant="tonal"
            disabled={locked || !hasPrev}
            accessibilityLabel={strings.common.previousTrack}
            onPress={onPrev}
          />
          <IconButton
            testID="party-now-playing-toggle"
            icon={party.is_playing ? 'pause' : 'play'}
            variant="tonal"
            disabled={locked}
            accessibilityLabel={party.is_playing ? strings.common.pause : strings.common.play}
            hasTVPreferredFocus={tv ? true : undefined}
            onPress={onTogglePlay}
          />
          <IconButton
            testID="party-now-playing-next"
            icon="skip-next"
            variant="tonal"
            disabled={locked || !hasNext}
            accessibilityLabel={strings.common.nextTrack}
            onPress={onNext}
          />
        </View>
      ) : (
        <AppText variant="caption" color="muted">
          {strings.party.controlledByHost(party.host_name)}
        </AppText>
      )}
    </View>
  );
}

export interface PartyQueueRowProps {
  party: PartyState;
  index: number;
  /** This device is buffering the running entry. */
  buffering: boolean;
  locked: boolean;
  /** Optional TrackPresentation from TrackPresentationProvider (explicit downloads + server cache). */
  presentation?: TrackPresentationState;
  onPlay: () => void;
  /** Phone: opens the row's PartyTrackActionsSheet (move, remove). */
  onActions: () => void;
  /** Android TV: removes the entry directly. */
  onRemove: () => void;
  /** Android TV: no reordering, a remove button instead of the menu, a focus ring on the play target. */
  tv?: boolean;
}

/**
 * One party entry: contributor attribution, standard stored/downloaded icons
 * (`TrackStateIndicator`), transient load status, and role-permitted actions.
 */
export function PartyQueueRow({
  party,
  index,
  buffering,
  locked,
  presentation,
  onPlay,
  onActions,
  onRemove,
  tv = false,
}: PartyQueueRowProps) {
  const entry = party.tracks[index];
  if (entry === undefined) throw new RangeError(`Party queue row ${index} does not exist`);
  const current = index === party.current_index;
  const canControl = canControlPartyPlayback(party);
  const addedBy = addedByLabel(party, entry);
  const removable = canRemovePartyTrack(party, index);
  const effectivePresentation = partyTrackPresentation(
    entry,
    presentation,
    current,
    party.is_playing,
    current && buffering,
  );
  const focusRing = tv ? createFocusRingController() : null;
  const body = (
    <>
      <Artwork uri={entry.cover} size={layout.artwork.sm} icon="music-note" />
      <View style={styles.rowCopy}>
        {current ? (
          <AppText variant="overline" color="accent">{strings.party.nowPlaying}</AppText>
        ) : null}
        <View style={styles.titleIndicatorLine}>
          <AppText
            variant="bodyStrong"
            color={current ? 'accent' : 'primary'}
            numberOfLines={1}
            style={styles.flexShrinkText}
          >
            {entry.title}
          </AppText>
          {current ? (
            <MemoEqualizerBars
              testID={`party-track-${entry.id}-equalizer`}
              isPlaying={party.is_playing && !(current && buffering)}
            />
          ) : null}
          <TrackStateIndicator
            presentation={effectivePresentation}
            copy={trackStateIndicatorCopy}
            testID={`party-track-${entry.id}-state`}
          />
        </View>
        <AppText variant="callout" color="secondary" numberOfLines={1}>
          {addedBy === null ? entry.artist : `${entry.artist} · ${addedBy}`}
        </AppText>
        <PartyLoadBadge entry={entry} buffering={current && buffering} />
      </View>
    </>
  );
  return (
    <View
      testID={`party-track-${entry.id}`}
      style={[styles.row, current ? styles.rowCurrent : null]}
    >
      {canControl ? (
        <Pressable
          testID={`party-track-${entry.id}-play`}
          accessibilityRole="button"
          accessibilityLabel={strings.party.playAt(entry.title)}
          accessibilityState={{ selected: current, disabled: locked }}
          disabled={locked}
          onPress={onPlay}
          onFocus={focusRing === null ? undefined : () => focusRing.setFocused(true)}
          onBlur={focusRing === null ? undefined : () => focusRing.setFocused(false)}
          style={({ pressed }) => [styles.rowMain, pressed ? styles.pressed : null]}
        >
          {body}
          {focusRing === null ? null : (
            <FocusRingOverlay controller={focusRing} borderRadius={radii.md} />
          )}
        </Pressable>
      ) : (
        <View style={styles.rowMain}>{body}</View>
      )}
      {!tv && (canControl || removable) ? (
        <IconButton
          testID={`party-track-${entry.id}-more`}
          icon="dots-horizontal"
          size="sm"
          accessibilityLabel={strings.party.trackActions(entry.title)}
          onPress={onActions}
        />
      ) : null}
      {tv && removable ? (
        <IconButton
          testID={`party-track-${entry.id}-remove`}
          icon="close"
          size="sm"
          accessibilityLabel={strings.party.remove(entry.title)}
          disabled={locked}
          onPress={onRemove}
        />
      ) : null}
    </View>
  );
}

export interface PartySearchResultRowProps {
  track: Track;
  locked: boolean;
  adding: boolean;
  addingNext?: boolean;
  presentation?: TrackPresentationState;
  onAdd: () => void;
  onPlayNext?: () => void;
}

export function PartySearchResultRow({
  track,
  locked,
  adding,
  addingNext = false,
  presentation,
  onAdd,
  onPlayNext,
}: PartySearchResultRowProps) {
  return (
    <View testID={`party-search-result-${track.id}`} style={styles.row}>
      <View style={styles.rowMain}>
        <Artwork uri={track.cover} size={layout.artwork.sm} icon="music-note" />
        <View style={styles.rowCopy}>
          <View style={styles.titleIndicatorLine}>
            <AppText variant="bodyStrong" numberOfLines={1} style={styles.flexShrinkText}>
              {track.title}
            </AppText>
            {presentation !== undefined ? (
              <TrackStateIndicator
                presentation={presentation}
                copy={trackStateIndicatorCopy}
                testID={`party-search-result-${track.id}-state`}
              />
            ) : null}
          </View>
          <AppText variant="callout" color="secondary" numberOfLines={1}>{track.artist}</AppText>
        </View>
      </View>
      {onPlayNext !== undefined ? (
        <IconButton
          testID={`party-search-result-${track.id}-play-next`}
          icon="playlist-play"
          size="sm"
          accessibilityLabel={strings.party.playNext(track.title)}
          busy={addingNext}
          disabled={locked}
          onPress={onPlayNext}
        />
      ) : null}
      <IconButton
        testID={`party-search-result-${track.id}-add`}
        icon="playlist-plus"
        variant="tonal"
        size="sm"
        accessibilityLabel={strings.party.add(track.title)}
        busy={adding}
        disabled={locked}
        onPress={onAdd}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  nowPlayingCard: {
    marginHorizontal: layout.pagePadding,
    marginTop: spacing.md,
    padding: spacing.md,
    borderRadius: radii.card,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.accentSubtle,
    gap: spacing.sm,
  },
  nowPlayingBody: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  nowPlayingControls: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
  },
  badge: { flexDirection: 'row', alignItems: 'center', gap: spacing.xxs, minHeight: 18 },
  badgeText: { flexShrink: 1 },
  titleIndicatorLine: { flexDirection: 'row', alignItems: 'center', minWidth: 0 },
  flexShrinkText: { flexShrink: 1, minWidth: 0 },
  row: {
    minHeight: layout.rowHeight,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: layout.pagePadding,
    paddingRight: spacing.xs,
  },
  rowCurrent: { backgroundColor: colors.accentSubtle },
  rowMain: {
    flex: 1,
    minWidth: 0,
    minHeight: metrics.minimumTouchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.xs,
  },
  rowCopy: { flex: 1, minWidth: 0, gap: 2 },
  pressed: { opacity: opacity.pressed },
});
