import type { MediaItem } from './player';
import type { AudioQualityTier, Track } from '../api/types';
import { trackArtistLabel } from '../api/trackArtists';
import { resolveServerUrl } from '../api/url';
import { calculateLoudnessGain, loudnessMetadataFromTrack } from './loudness';
import {
  audioMimeTypeForQuality,
  buildTrackStreamUri,
  getAudioQualityPreference,
} from './qualityPreference';

function isArtistRef(value: unknown): value is Track['artists'][number] {
  if (typeof value !== 'object' || value === null) return false;
  const artist = value as Record<string, unknown>;
  return (
    (typeof artist.id === 'string' || typeof artist.id === 'number') &&
    typeof artist.name === 'string'
  );
}

function normalizeArtists(value: unknown): Track['artists'] | null {
  if (Array.isArray(value)) return value.every(isArtistRef) ? value : null;
  return null;
}

function normalizeOptionalNumber(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().toLowerCase() === 'null') return null;
  return undefined;
}

/**
 * A queue item's 0-based place in its album's track list. The native player plays two adjacent
 * album tracks (same album, index + 1) gapless, without crossfade or DJ transition, while the
 * account's "Alben lückenlos abspielen" setting is on.
 */
export interface AlbumPosition {
  albumId: string;
  index: number;
}

/** Media item extra read by LoggeRythmAlbumPosition.fromExtras (Kotlin). */
export const ALBUM_POSITION_EXTRA = 'albumPosition';

/**
 * Convert a backend Track into a first-party player MediaItem. The stream endpoint supports
 * HTTP Range requests and receives the account cookie through native URL headers.
 * The full Track is stashed in `extras` so it can be recovered from the queue
 * (for like/record-play calls and Android Auto selections) without a re-fetch.
 */
export function trackToMediaItem(
  track: Track,
  apiBase: string,
  streamHeaders: Record<string, string>,
  options: {
    mediaId?: string;
    radio?: boolean;
    explicitDownloadUri?: string;
    quality?: AudioQualityTier;
    crossfade?: { introEndSec?: number | null; outroStartSec?: number | null };
    albumPosition?: AlbumPosition;
  } = {},
): MediaItem {
  const explicitDownloadUri = options.explicitDownloadUri?.trim();
  if (explicitDownloadUri !== undefined && !explicitDownloadUri.startsWith('file://')) {
    throw new Error(`Explicit download for track ${track.id} must use an app-private file URI`);
  }
  const effectiveQuality = options.quality ?? getAudioQualityPreference();
  const loudnessNormalization = calculateLoudnessGain(loudnessMetadataFromTrack(track));
  const extras: Record<string, unknown> = {
    track: track as unknown as Record<string, unknown>,
    radio: options.radio === true,
    explicitDownload: explicitDownloadUri !== undefined,
    loudnessNormalization,
  };
  if (options.crossfade !== undefined) {
    extras.crossfade = options.crossfade;
  }
  if (options.albumPosition !== undefined) {
    const { albumId, index } = options.albumPosition;
    if (albumId.trim().length === 0 || !Number.isInteger(index) || index < 0) {
      throw new Error(
        `Track ${track.id} has an invalid album position ${JSON.stringify(options.albumPosition)}`,
      );
    }
    if (String(track.album_id) !== albumId) {
      throw new Error(`Track ${track.id} of album ${String(track.album_id)} cannot sit at a position of album ${albumId}`);
    }
    extras[ALBUM_POSITION_EXTRA] = { albumId, index };
  }
  const item: MediaItem = {
    mediaId: options.mediaId ?? `track:${track.id}`,
    url: explicitDownloadUri === undefined
      ? { uri: buildTrackStreamUri(apiBase, track.id, effectiveQuality), headers: streamHeaders }
      : { uri: explicitDownloadUri },
    title: track.title,
    artist: trackArtistLabel(track),
    albumTitle: track.album,
    // Saved metadata (including a lyric hit) can point at an API cover.
    // The native player requires an absolute URI even for same-origin images.
    artworkUrl: track.cover.startsWith('/') ? resolveServerUrl(track.cover, apiBase) : track.cover || undefined,
    duration: track.duration_sec,
    extras,
  };
  if (explicitDownloadUri === undefined && effectiveQuality === 'lossless') {
    item.mimeType = audioMimeTypeForQuality(effectiveQuality);
  }
  return item;
}

/** Recover the original Track from a MediaItem's extras, or null if absent. */
export function mediaItemToTrack(item: MediaItem | null | undefined): Track | null {
  if (item == null) return null;
  const t = item?.extras?.track;
  if (typeof t !== 'object' || t === null) {
    throw new Error(`Media item ${String(item.mediaId)} is missing Track metadata in extras.track`);
  }
  const candidate = t as Partial<Track>;
  const artists = normalizeArtists(candidate.artists);
  if (
    typeof candidate.id !== 'string' ||
    typeof candidate.title !== 'string' ||
    typeof candidate.artist !== 'string' ||
    artists === null
  ) {
    throw new Error(`Media item ${String(item.mediaId)} contains invalid Track metadata`);
  }
  const normalized = { ...candidate, artists } as Track;
  for (const key of ['loudness_gain_db', 'loudness_lufs', 'loudness_peak'] as const) {
    const value = normalizeOptionalNumber(candidate[key]);
    if (value === undefined) delete normalized[key];
    else normalized[key] = value;
  }
  return normalized;
}

export function mediaItemIsRadio(item: MediaItem | null | undefined): boolean {
  return item?.extras?.radio === true;
}

/** True only for queue entries assembled from the verified explicit-download registry. */
export function mediaItemUsesExplicitDownload(item: MediaItem | null | undefined): boolean {
  const uri = typeof item?.url === 'object' && item.url !== null ? item.url.uri : null;
  return item?.extras?.explicitDownload === true
    && typeof uri === 'string'
    && uri.startsWith('file://');
}
