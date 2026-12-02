import type { ReleaseRadarEntry } from '../api/types';

/*
 * Pure planning for "Benachrichtigungen bei Neuerscheinungen": which Release Radar albums of
 * followed artists are new since the last check, and the per-account state that remembers the
 * album ids already notified. The first check (no stored state) only seeds that state.
 */

export const RELEASE_NOTIFY_STATE_PREFIX = 'lr.release-notify.v1:';
/** Bounded so the state cannot grow forever; far more than the radar ever holds (100 tracks). */
export const RELEASE_NOTIFY_MAX_REMEMBERED = 500;

export interface ReleaseNotifyState {
  version: 1;
  /** Album ids already notified (or seeded), most recent last. */
  notifiedAlbumIds: string[];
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
  return { version: 1, notifiedAlbumIds: ids as string[] };
}

/** The followed artists' releases in radar order, one per album. */
export function followedReleases(entries: readonly ReleaseRadarEntry[]): NewRelease[] {
  const byAlbum = new Map<string, NewRelease>();
  for (const { track, radar_reason: reason } of entries) {
    if (reason.kind !== 'followed') continue;
    const albumId = String(track.album_id).trim();
    if (albumId.length === 0 || albumId === '0') {
      throw new Error(`Release Radar track ${String(track.id)} has no album id`);
    }
    if (byAlbum.has(albumId)) continue;
    const artist = reason.artist_name.trim() || track.artist.trim();
    if (artist.length === 0) throw new Error(`Release Radar album ${albumId} has no artist name`);
    byAlbum.set(albumId, { albumId, album: track.album.trim() || albumId, artist });
  }
  return [...byAlbum.values()];
}

export function planReleaseNotifications(
  entries: readonly ReleaseRadarEntry[],
  state: ReleaseNotifyState | null,
): ReleaseNotifyPlan {
  const current = followedReleases(entries);
  const known = new Set(state?.notifiedAlbumIds ?? []);
  const releases = state === null ? [] : current.filter((release) => !known.has(release.albumId));
  const merged = [...(state?.notifiedAlbumIds ?? [])];
  for (const release of current) if (!known.has(release.albumId)) merged.push(release.albumId);
  return {
    releases,
    nextState: { version: 1, notifiedAlbumIds: merged.slice(-RELEASE_NOTIFY_MAX_REMEMBERED) },
    seeded: state === null,
  };
}

export function albumDeepLink(albumId: string): string {
  return `loggerythm://album/${encodeURIComponent(albumId)}`;
}

export const RADAR_DEEP_LINK = 'loggerythm://radar';
