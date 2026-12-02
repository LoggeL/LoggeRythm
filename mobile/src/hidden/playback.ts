import type { Track } from '../api/types';
import { activeConnectRouter } from '../connect/activeConnect';
import { activePartyRouter } from '../party/activeParty';
import { getQueueSnapshot, next } from '../player/controller';
import { mediaItemIsRadio, mediaItemToTrack } from '../player/mediaItem';
import type { MediaItem } from '../player/player';
import {
  queueContextOf,
  queueIsRadioSeedOf,
  queueIsRecommendationOf,
  queueOriginOf,
} from '../player/queueContract';
import type { HiddenTarget } from './api';

/**
 * True when the queue entry came from a recommendation rather than an explicit
 * choice: a song radio or its Autoplay extension (`extras.radio` or a radio
 * context), a Home mix/mood/Release Radar shelf (`home`) or playlist
 * suggestions (`discover`). "Play next"/"Add to queue" entries are manual and
 * an album, playlist, search or artist page is explicit, so those never skip.
 * The seed of a track radio (the song tapped in Search or asked for by voice)
 * carries the radio marker and context too, but the user picked it: it is
 * marked as the radio seed and never skips; the radio songs after it do.
 * Smart Shuffle suggestions keep the playlist's context but carry the
 * `queueRecommendation` marker, so they skip as well.
 */
export function isRecommendationQueueItem(item: MediaItem): boolean {
  if (queueOriginOf(item) === 'manual') return false;
  if (queueIsRadioSeedOf(item)) return false;
  if (queueIsRecommendationOf(item)) return true;
  if (mediaItemIsRadio(item)) return true;
  const context = queueContextOf(item);
  return context !== null
    && (context.type === 'radio' || context.type === 'home' || context.type === 'discover');
}

function trackMatchesTarget(track: Track, target: HiddenTarget): boolean {
  if (target.kind === 'track') return String(track.id) === target.id;
  return String(track.artist_id) === target.id
    || track.artists.some((artist) => String(artist.id) === target.id);
}

export type HiddenSkipResult = 'skipped' | 'not-active' | 'explicit';

/**
 * After hiding: skip the playing song when it is the hidden track (or by the
 * hidden artist) and it reached the queue as a recommendation. An explicitly
 * chosen song keeps playing. Throws when the player cannot be read or skipped;
 * the caller shows that in the sheet.
 */
export function skipHiddenActiveRecommendation(
  sheetTrack: Track,
  target: HiddenTarget,
): HiddenSkipResult {
  // A followed Jam or a remote Connect device owns the queue; it is not ours to skip.
  if (activePartyRouter()?.isFollowingParty() === true) return 'not-active';
  if (activeConnectRouter()?.isControllingRemote() === true) return 'not-active';
  const snapshot = getQueueSnapshot();
  if (snapshot.activeIndex === null) return 'not-active';
  const active = snapshot.items[snapshot.activeIndex];
  const activeTrack = mediaItemToTrack(active);
  if (activeTrack === null || String(activeTrack.id) !== String(sheetTrack.id)) return 'not-active';
  if (!trackMatchesTarget(activeTrack, target)) return 'not-active';
  if (!isRecommendationQueueItem(active)) return 'explicit';
  next();
  return 'skipped';
}
