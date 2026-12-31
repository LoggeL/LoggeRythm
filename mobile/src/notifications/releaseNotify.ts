import type { ReleaseRadarEntry } from '../api/types';

/*
 * Pure planning for "Benachrichtigungen bei Neuerscheinungen": which Release Radar albums of
 * followed artists are new since the last check, and the per-account state that remembers the
 * album ids already notified. The first check (no stored state) only seeds that state.
 */

export const RELEASE_NOTIFY_STATE_PREFIX = 'lr.release-notify.v1:';
/** Keep the entire current album feed, with a history floor for albums that rotated out. */
export const RELEASE_NOTIFY_MAX_REMEMBERED = 500;

export interface ReleaseNotifyState {
  version: 1;
  /** Album ids already notified or seen in the radar (any reason), most recent last. */
  notifiedAlbumIds: string[];
  /** Release dates keep still-eligible albums deduplicated after large rotations. */
  recent?: Record<string, string>;
}

export interface NewRelease {
  albumId: string;
  album: string;
  artist: string;
}

export interface ReleaseNotifyPlan {
  /** Empty on the seeding run. */
  releases: NewRelease[];
  nextState: ReleaseNotifyState;
  seeded: boolean;
}

export function releaseNotifyStorageKey(accountScope: string): string {
  const normalized = accountScope.trim();
  if (normalized.length === 0) throw new Error('Release notification storage scope must not be empty');
  return `${RELEASE_NOTIFY_STATE_PREFIX}${encodeURIComponent(normalized)}`;
}

export function decodeReleaseNotifyState(raw: string | null): ReleaseNotifyState | null {
  if (raw === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (cause) {
    throw new Error('Saved release notification state is not valid JSON', { cause });
  }
  const ids = (value as { notifiedAlbumIds?: unknown } | null)?.notifiedAlbumIds;
  if (
    (value as { version?: unknown } | null)?.version !== 1
    || !Array.isArray(ids)
    || !ids.every((id) => typeof id === 'string' && id.length > 0)
  ) {
    throw new Error('Saved release notification state must be {version: 1, notifiedAlbumIds: string[]}');
  }
  const recent = (value as { recent?: unknown }).recent;
  if (recent === undefined) return { version: 1, notifiedAlbumIds: ids as string[] };
  if (recent === null || typeof recent !== 'object' || Array.isArray(recent)
    || !Object.entries(recent).every(([id, date]) =>
      id.length > 0 && typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date))) {
    throw new Error('Saved recent release dates must be an album-to-date mapping');
  }
  return { version: 1, notifiedAlbumIds: ids as string[], recent: recent as Record<string, string> };
}

/** The followed artists' releases in radar order, one per album. */
export function followedReleases(entries: readonly ReleaseRadarEntry[]): NewRelease[] {
  const byAlbum = new Map<string, NewRelease>();
  for (const entry of entries) {
    const { track, radar_reason: reason } = entry;
    if (reason.kind !== 'followed') continue;
    const albumId = albumIdOf(entry);
    if (byAlbum.has(albumId)) continue;
    const artist = reason.artist_name.trim() || track.artist.trim();
    if (artist.length === 0) throw new Error(`Release Radar album ${albumId} has no artist name`);
    byAlbum.set(albumId, { albumId, album: track.album.trim() || albumId, artist });
  }
  return [...byAlbum.values()];
}

/**
 * A followed artist's album is only "neu" for this many days after its release. The radar holds
 * 90 days: without the window, following an artist (or unhiding one) announced albums that came
 * out months ago.
 */
export const RELEASE_NOTIFY_MAX_AGE_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

function albumIdOf(entry: ReleaseRadarEntry): string {
  const albumId = String(entry.track.album_id).trim();
  if (albumId.length === 0 || albumId === '0') {
    throw new Error(`Release Radar track ${String(entry.track.id)} has no album id`);
  }
  return albumId;
}

/** Days from the album's release date to the device's calendar day of `now`. */
function releaseAgeDays(releaseDate: string, albumId: string, now: Date): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(releaseDate.trim());
  if (match === null) {
    throw new Error(`Release Radar album ${albumId} has no valid release_date (got '${releaseDate}')`);
  }
  if (Number.isNaN(now.getTime())) throw new Error('Release notification check needs a valid date');
  const released = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((today - released) / DAY_MS);
}

/**
 * Plans one check. Every album the radar shows is remembered, whatever put it there, so an album
 * the listener already saw in the radar (because they played the artist) is not announced when
 * they follow the artist later. A followed artist's album is announced once, and only while it is
 * at most {@link RELEASE_NOTIFY_MAX_AGE_DAYS} days old.
 */
export function planReleaseNotifications(
  entries: readonly ReleaseRadarEntry[],
  state: ReleaseNotifyState | null,
  now: Date,
): ReleaseNotifyPlan {
  const followed = followedReleases(entries);
  const known = new Set(state?.notifiedAlbumIds ?? []);
  const recent = new Map(Object.entries(state?.recent ?? {}));
  for (const [id, date] of recent) {
    if (releaseAgeDays(date, id, now) > RELEASE_NOTIFY_MAX_AGE_DAYS) recent.delete(id);
    else known.add(id);
  }
  const releaseDates = new Map<string, string>();
  for (const entry of entries) {
    const albumId = albumIdOf(entry);
    if (!releaseDates.has(albumId)) releaseDates.set(albumId, entry.track.release_date);
  }
  for (const [id, date] of releaseDates) {
    const age = releaseAgeDays(date, id, now);
    if (age >= 0 && age <= RELEASE_NOTIFY_MAX_AGE_DAYS) recent.set(id, date.trim());
    else recent.delete(id);
  }
  const releases = state === null
    ? []
    : followed.filter(({ albumId }) => !known.has(albumId) && recent.has(albumId));
  // The notification feed is not subject to the 100-track shelf cap. Do
  // not evict albums that are still present and announce them again.
  const history = [...known].filter((id) => !releaseDates.has(id));
  const merged = [...history, ...releaseDates.keys()];
  const capacity = Math.max(RELEASE_NOTIFY_MAX_REMEMBERED, releaseDates.size);
  return {
    releases,
    nextState: {
      version: 1, notifiedAlbumIds: merged.slice(-capacity), recent: Object.fromEntries(recent),
    },
    seeded: state === null,
  };
}

export function albumDeepLink(albumId: string): string {
  return `loggerythm://album/${encodeURIComponent(albumId)}`;
}

export const RADAR_DEEP_LINK = 'loggerythm://radar';
