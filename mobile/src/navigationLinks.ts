import type { Track } from './api/types';
import type { AlbumRouteParams, ArtistRouteParams } from './screens/catalogModel';
import { RADIO_MOODS, type RadioMoodTag } from './screens/radioModel';

export type RadioStationParams =
  | { kind: 'song' | 'genre' | 'playlist' | 'tag'; stationId: string }
  | { kind: 'mood'; stationId: RadioMoodTag }
  | { kind: 'liked'; stationId?: never };

/** Persist a locator only. A shared link must never supply tracks or playback state. */
export function radioStationFromParams(params: { kind?: unknown; stationId?: unknown }): RadioStationParams | null {
  const { kind, stationId } = params;
  if (kind === 'liked' && stationId === undefined) return { kind };
  if (typeof stationId !== 'string' || !stationId || stationId !== stationId.trim()) return null;
  if (kind === 'mood') {
    const mood = RADIO_MOODS.find(({ tag }) => tag === stationId);
    return mood ? { kind, stationId: mood.tag } : null;
  }
  if (kind === 'tag') {
    if (stationId.length > 120 || stationId === '.' || stationId === '..' || /\p{Cc}/u.test(stationId)) return null;
    return { kind, stationId };
  }
  if (kind === 'playlist' && /^[1-9]\d*$/u.test(stationId) && Number.isSafeInteger(Number(stationId))) return { kind, stationId };
  if ((kind === 'song' || kind === 'genre') && deezerReferenceIdFromRouteValue(stationId) !== null) {
    return { kind, stationId };
  }
  return null;
}

export interface SharedSearch {
  q: string;
  track?: string;
}

/** Search text is transient. A recording link also identifies the exact edition. */
export function validSharedSearch(params: { q?: unknown; track?: unknown }): params is SharedSearch {
  if (typeof params.q !== 'string' || params.q.trim().length === 0 || params.q.length > 512) {
    return false;
  }
  return params.track === undefined
    || (typeof params.track === 'string' && deezerReferenceIdFromRouteValue(params.track) === params.track);
}

export function playlistIdFromRouteValue(value: unknown): number | null {
  const segment = String(value ?? '').trim().split('-')[0];
  if (!/^0*[1-9]\d*$/u.test(segment)) return null;
  const id = Number(segment);
  return Number.isSafeInteger(id) ? id : null;
}

export function safeRouteLabel(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : fallback;
}

export function mixKeyFromRouteValue(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const key = value.trim();
  if (key.length === 0 || key.length > 200 || /[/?#]/u.test(key)) return null;
  return key;
}

/** Normalize an optional Deezer reference into one safe, positive route segment. */
export function deezerReferenceIdFromRouteValue(value: unknown): string | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  }
  if (typeof value !== 'string') return null;
  const id = value.trim();
  return id.length <= 32 && /^(?:0*[1-9]\d*)$/u.test(id) ? id : null;
}

function optionalRouteLabel(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

/** Build typed catalog routes only when stored track metadata has usable Deezer ids. */
export function trackAlbumRoute(
  track: Pick<Track, 'album_id' | 'album'>,
): AlbumRouteParams | null {
  const albumId = deezerReferenceIdFromRouteValue(track.album_id);
  return albumId === null
    ? null
    : { albumId, title: optionalRouteLabel(track.album) };
}

export function trackArtistRoute(
  track: Pick<Track, 'artist_id' | 'artist'>,
): ArtistRouteParams | null {
  const artistId = deezerReferenceIdFromRouteValue(track.artist_id);
  return artistId === null
    ? null
    : { artistId, name: optionalRouteLabel(track.artist) };
}
