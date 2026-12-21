import type {
  Playlist,
  PlaylistCollaboratorUser,
  PlaylistSummary,
  Track,
} from '../api/types';
import {
  offlinePlaylistId,
  offlinePlaylistViews,
  type OfflineManifest,
  type OfflinePlaylistStatus,
  type OfflinePlaylistView,
  type OfflineTrackFailure,
} from './model';

export type OfflineOccurrenceAvailability = 'downloaded' | 'failed' | 'pending';

export interface OfflinePlaylistBrowseEvidence {
  status: OfflinePlaylistStatus;
  downloadedOccurrences: number;
  failedOccurrences: number;
  pendingOccurrences: number;
  totalOccurrences: number;
  sizeBytes: number;
  failures: OfflineTrackFailure[];
  failedTrackIds: string[];
  pendingTrackIds: string[];
  completedAt: string | null;
  updatedAt: string;
}

/** API-summary fields plus the ownership and local evidence needed by offline Library UI. */
export interface OfflinePlaylistBrowseSummary extends PlaylistSummary {
  is_owner: boolean;
  offline: OfflinePlaylistBrowseEvidence;
}

export interface OfflinePlaylistBrowseOccurrence {
  position: number;
  track: Track;
  availability: OfflineOccurrenceAvailability;
  failure: OfflineTrackFailure | null;
}

export interface OfflinePlaylistBrowseDetail {
  playlist: Playlist;
  occurrences: OfflinePlaylistBrowseOccurrence[];
  offline: OfflinePlaylistBrowseEvidence;
}

function assertAccountScope(manifest: OfflineManifest, expectedScope: string): void {
  if (typeof expectedScope !== 'string' || expectedScope.trim() !== expectedScope
    || expectedScope.length === 0) {
    throw new Error('Offline browse account scope must be a non-empty exact string');
  }
  if (manifest.scope !== expectedScope) {
    throw new Error('Offline browse manifest belongs to another account scope');
  }
}

function apiPlaylistId(value: string): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0 || String(id) !== value) {
    throw new Error('Offline playlist id cannot be represented by the API Playlist type');
  }
  return id;
}

function cloneTrack(track: Track): Track {
  const cloned: Track = {
    ...track,
    artists: track.artists.map((artist) => ({ ...artist })),
  };
  if (track.added_by !== undefined) {
    cloned.added_by = track.added_by === null ? null : { ...track.added_by };
  }
  return cloned;
}

/**
 * Blend fields of a snapshot.
 *
 * Accepted legacy state: manifests written before blends were flagged carry
 * neither key. Those snapshots were taken before the server or app could tell
 * a blend apart, so "not a blend" is the only truthful reading of them; they
 * show the first-track cover until the playlist is downloaded again. Snapshots
 * written by this app version always carry both keys (`playlistSnapshot`
 * throws otherwise), so this branch is reachable only for legacy manifests.
 */
function blendFields(
  view: OfflinePlaylistView,
): { is_blend: boolean; blend_members: PlaylistCollaboratorUser[] } {
  if (view.is_blend === undefined || view.blend_members === undefined) {
    if (view.is_blend !== undefined || view.blend_members !== undefined) {
      throw new Error(`Offline playlist ${view.id} must carry is_blend and blend_members together`);
    }
    return { is_blend: false, blend_members: [] };
  }
  return {
    is_blend: view.is_blend,
    blend_members: view.blend_members.map((member) => ({ ...member })),
  };
}

function cloneFailure(failure: OfflineTrackFailure): OfflineTrackFailure {
  return { ...failure };
}

function evidence(view: OfflinePlaylistView): OfflinePlaylistBrowseEvidence {
  return {
    status: view.status,
    downloadedOccurrences: view.downloadedOccurrences,
    failedOccurrences: view.failedOccurrences,
    pendingOccurrences: view.pendingOccurrences,
    totalOccurrences: view.totalOccurrences,
    sizeBytes: view.sizeBytes,
    failures: view.failures.map(cloneFailure),
    failedTrackIds: [...view.failedTrackIds],
    pendingTrackIds: [...view.pendingTrackIds],
    completedAt: view.completedAt,
    updatedAt: view.updatedAt,
  };
}

function assertExactSourceSnapshot(view: OfflinePlaylistView): void {
  if (view.sourceTracks.length !== view.sourceTrackIds.length) {
    throw new Error('Offline playlist source snapshot is not occurrence-aligned');
  }
  view.sourceTracks.forEach((occurrence, index) => {
    if (occurrence.position !== index || occurrence.track.id !== view.sourceTrackIds[index]) {
      throw new Error('Offline playlist source snapshot has inconsistent occurrence evidence');
    }
  });
}

function playlistFromView(view: OfflinePlaylistView): Playlist {
  assertExactSourceSnapshot(view);
  return {
    id: apiPlaylistId(view.id),
    name: view.name,
    description: view.description,
    cover_url: view.cover_url,
    is_public: view.is_public,
    is_owner: view.is_owner,
    owner_id: view.owner_id ?? null,
    owner_name: view.owner_name,
    owner_avatar_url: view.owner_avatar_url ?? null,
    is_collaborative: view.is_collaborative ?? false,
    is_collaborator: view.is_collaborator ?? false,
    can_edit_tracks: false,
    collaborators: [],
    collaborator_count: view.collaborator_count ?? 0,
    revision: 0,
    ...blendFields(view),
    // The source occurrence snapshot, rather than the deduplicated file table, is authoritative.
    tracks: view.sourceTracks.map(({ track }) => cloneTrack(track)),
  };
}

function viewForId(
  manifest: OfflineManifest,
  playlistIdValue: unknown,
): OfflinePlaylistView | null {
  let playlistId: string;
  try {
    playlistId = offlinePlaylistId(playlistIdValue);
  } catch {
    return null;
  }
  return offlinePlaylistViews(manifest).find(({ id }) => id === playlistId) ?? null;
}

function summaryFromView(view: OfflinePlaylistView): OfflinePlaylistBrowseSummary {
  assertExactSourceSnapshot(view);
  return {
    id: apiPlaylistId(view.id),
    name: view.name,
    description: view.description,
    cover_url: view.cover_url,
    is_public: view.is_public,
    track_count: view.totalOccurrences,
    owner_id: view.owner_id ?? null,
    owner_name: view.owner_name,
    owner_avatar_url: view.owner_avatar_url ?? null,
    is_collaborative: view.is_collaborative ?? false,
    is_owner: view.is_owner,
    is_collaborator: view.is_collaborator ?? false,
    can_edit_tracks: false,
    collaborator_count: view.collaborator_count ?? 0,
    ...blendFields(view),
    offline: evidence(view),
  };
}

function occurrencesFromView(
  manifest: OfflineManifest,
  view: OfflinePlaylistView,
): OfflinePlaylistBrowseOccurrence[] {
  const failures = new Map(view.failures.map((failure) => [failure.trackId, failure]));
  return view.sourceTracks.map(({ position, track }) => {
    const failure = failures.get(track.id);
    const downloaded = manifest.tracks[track.id]?.ownerPlaylistIds.includes(view.id) ?? false;
    return {
      position,
      track: cloneTrack(track),
      availability: downloaded ? 'downloaded' : failure === undefined ? 'pending' : 'failed',
      failure: failure === undefined ? null : cloneFailure(failure),
    };
  });
}

/** Lists only playlist snapshots belonging to the explicitly supplied account scope. */
export function listOfflinePlaylistSummaries(
  manifest: OfflineManifest,
  expectedScope: string,
): OfflinePlaylistBrowseSummary[] {
  assertAccountScope(manifest, expectedScope);
  return offlinePlaylistViews(manifest).map(summaryFromView);
}

/** Every playlist of the account with its occurrences, deriving the manifest's views once. */
export function listOfflinePlaylistsWithOccurrences(
  manifest: OfflineManifest,
  expectedScope: string,
): { summary: OfflinePlaylistBrowseSummary; occurrences: OfflinePlaylistBrowseOccurrence[] }[] {
  assertAccountScope(manifest, expectedScope);
  return offlinePlaylistViews(manifest).map((view) => ({
    summary: summaryFromView(view),
    occurrences: occurrencesFromView(manifest, view),
  }));
}

/** Reconstructs the complete API Playlist from its immutable source occurrence snapshot. */
export function reconstructOfflinePlaylist(
  manifest: OfflineManifest,
  expectedScope: string,
  playlistIdValue: unknown,
): Playlist | null {
  assertAccountScope(manifest, expectedScope);
  const view = viewForId(manifest, playlistIdValue);
  return view === null ? null : playlistFromView(view);
}

/** Returns the reconstructed playlist together with per-occurrence local availability evidence. */
export function getOfflinePlaylistBrowseDetail(
  manifest: OfflineManifest,
  expectedScope: string,
  playlistIdValue: unknown,
): OfflinePlaylistBrowseDetail | null {
  assertAccountScope(manifest, expectedScope);
  const view = viewForId(manifest, playlistIdValue);
  if (view === null) return null;
  return {
    playlist: playlistFromView(view),
    occurrences: occurrencesFromView(manifest, view),
    offline: evidence(view),
  };
}
