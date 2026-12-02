import type { QueryClient } from '@tanstack/react-query';
import type {
  AddedTracksResult,
  Playlist,
  PlaylistCreateRequest,
  PlaylistFolder,
  PlaylistOutgoingInvitation,
  PlaylistSummary,
  PlaylistUpdateRequest,
  Track,
} from '../api/types';
import { playlistEntryId } from '../api/types';
import type { QueryScope } from './queryKeys';
import { queryKeys } from './queryKeys';

export interface PlaylistCacheSnapshot {
  detail: Playlist | undefined;
  owned: PlaylistSummary[] | undefined;
  public: PlaylistSummary[] | undefined;
  outgoingInvitations?: {
    captured: true;
    value: PlaylistOutgoingInvitation[] | undefined;
  };
}

export interface CreatePlaylistWithTrackRepository {
  createPlaylist(request: PlaylistCreateRequest): Promise<PlaylistSummary>;
  addToPlaylist(id: number, track: Track): Promise<void>;
  deletePlaylist(id: number): Promise<void>;
}

export interface CreatePlaylistWithTracksRepository {
  createPlaylist(request: PlaylistCreateRequest): Promise<PlaylistSummary>;
  addTracksBulk(id: number, tracks: Track[]): Promise<AddedTracksResult>;
  deletePlaylist(id: number): Promise<void>;
}

type DetailTransform = (playlist: Playlist) => Playlist;
type SummaryTransform = (playlist: PlaylistSummary) => PlaylistSummary;

function keys(scope: QueryScope, id: number) {
  return {
    detail: queryKeys.playlists.detail(scope, id),
    owned: queryKeys.playlists.owned(scope),
    public: queryKeys.playlists.public(scope),
  };
}

async function beginOptimisticPlaylistChange(
  client: QueryClient,
  scope: QueryScope,
  id: number,
  transformDetail: DetailTransform,
  transformSummary: SummaryTransform = (summary) => summary,
): Promise<PlaylistCacheSnapshot> {
  const queryKey = keys(scope, id);
  await Promise.all([
    client.cancelQueries({ queryKey: queryKey.detail, exact: true }),
    client.cancelQueries({ queryKey: queryKey.owned, exact: true }),
    client.cancelQueries({ queryKey: queryKey.public, exact: true }),
  ]);

  const snapshot: PlaylistCacheSnapshot = {
    detail: client.getQueryData<Playlist>(queryKey.detail),
    owned: client.getQueryData<PlaylistSummary[]>(queryKey.owned),
    public: client.getQueryData<PlaylistSummary[]>(queryKey.public),
  };

  if (snapshot.detail !== undefined) {
    client.setQueryData<Playlist>(queryKey.detail, transformDetail(snapshot.detail));
  }
  for (const listKey of [queryKey.owned, queryKey.public]) {
    client.setQueryData<PlaylistSummary[]>(listKey, (current) =>
      current?.map((summary) =>
        summary.id === id ? transformSummary(summary) : summary,
      ),
    );
  }
  return snapshot;
}

export function restorePlaylistCache(
  client: QueryClient,
  scope: QueryScope,
  id: number,
  snapshot: PlaylistCacheSnapshot,
): void {
  const queryKey = keys(scope, id);
  if (snapshot.detail === undefined) client.removeQueries({ queryKey: queryKey.detail, exact: true });
  else client.setQueryData(queryKey.detail, snapshot.detail);

  if (snapshot.owned === undefined) client.removeQueries({ queryKey: queryKey.owned, exact: true });
  else client.setQueryData(queryKey.owned, snapshot.owned);

  if (snapshot.public === undefined) client.removeQueries({ queryKey: queryKey.public, exact: true });
  else client.setQueryData(queryKey.public, snapshot.public);

  if (snapshot.outgoingInvitations?.captured === true) {
    const invitationsKey = queryKeys.playlists.outgoingInvitations(scope, id);
    if (snapshot.outgoingInvitations.value === undefined) {
      client.removeQueries({ queryKey: invitationsKey, exact: true });
    } else {
      client.setQueryData(invitationsKey, snapshot.outgoingInvitations.value);
    }
  }
}

export function optimisticallyUpdatePlaylist(
  client: QueryClient,
  scope: QueryScope,
  id: number,
  patch: PlaylistUpdateRequest,
): Promise<PlaylistCacheSnapshot> {
  const applyPatch = <T extends Playlist | PlaylistSummary>(playlist: T): T => ({
    ...playlist,
    ...(typeof patch.name === 'string' ? { name: patch.name } : {}),
    ...(typeof patch.description === 'string' ? { description: patch.description } : {}),
  });
  return beginOptimisticPlaylistChange(
    client,
    scope,
    id,
    applyPatch,
    applyPatch,
  );
}

export function optimisticallySetPlaylistVisibility(
  client: QueryClient,
  scope: QueryScope,
  id: number,
  isPublic: boolean,
): Promise<PlaylistCacheSnapshot> {
  return beginOptimisticPlaylistChange(
    client,
    scope,
    id,
    (playlist) => ({ ...playlist, is_public: isPublic }),
    (summary) => ({ ...summary, is_public: isPublic }),
  );
}

export async function optimisticallySetPlaylistCollaborative(
  client: QueryClient,
  scope: QueryScope,
  id: number,
  isCollaborative: boolean,
): Promise<PlaylistCacheSnapshot> {
  const invitationsKey = queryKeys.playlists.outgoingInvitations(scope, id);
  let previousInvitations: PlaylistOutgoingInvitation[] | undefined;
  if (!isCollaborative) {
    await client.cancelQueries({ queryKey: invitationsKey, exact: true });
    previousInvitations = client.getQueryData<PlaylistOutgoingInvitation[]>(invitationsKey);
  }
  const snapshot = await beginOptimisticPlaylistChange(
    client,
    scope,
    id,
    (playlist) => ({
      ...playlist,
      is_collaborative: isCollaborative,
      can_edit_tracks: playlist.is_owner || (playlist.is_collaborator && isCollaborative),
    }),
    (summary) => ({
      ...summary,
      is_collaborative: isCollaborative,
      can_edit_tracks: summary.is_owner || (summary.is_collaborator && isCollaborative),
    }),
  );
  if (!isCollaborative) {
    // Disabling collaboration withdraws every pending invitation server-side;
    // clear them immediately so re-enabling cannot flash withdrawn invitations.
    client.setQueryData<PlaylistOutgoingInvitation[]>(invitationsKey, []);
    return {
      ...snapshot,
      outgoingInvitations: { captured: true, value: previousInvitations },
    };
  }
  return snapshot;
}

export function optimisticallyRemovePlaylistTrack(
  client: QueryClient,
  scope: QueryScope,
  id: number,
  entryId: number,
): Promise<PlaylistCacheSnapshot> {
  let removed = 0;
  return beginOptimisticPlaylistChange(
    client,
    scope,
    id,
    (playlist) => {
      const index = playlist.tracks.findIndex(
        (track) => playlistEntryId(track) === entryId,
      );
      if (index < 0) throw new Error(`Playlist does not contain entry ${String(entryId)}`);
      const tracks = [...playlist.tracks];
      tracks.splice(index, 1);
      removed = 1;
      return { ...playlist, tracks };
    },
    (summary) => ({
      ...summary,
      track_count: Math.max(0, summary.track_count - removed),
    }),
  );
}

/** Optimistic multi-select removal; every entry must be in the cached playlist. */
export function optimisticallyRemovePlaylistTracks(
  client: QueryClient,
  scope: QueryScope,
  id: number,
  entryIds: readonly number[],
): Promise<PlaylistCacheSnapshot> {
  const doomed = new Set(entryIds);
  if (doomed.size !== entryIds.length) {
    throw new Error('Playlist removal repeats an entry');
  }
  let removed = 0;
  return beginOptimisticPlaylistChange(
    client,
    scope,
    id,
    (playlist) => {
      const tracks = playlist.tracks.filter((track) => !doomed.has(playlistEntryId(track)));
      removed = playlist.tracks.length - tracks.length;
      if (removed !== doomed.size) {
        throw new Error(
          `Playlist does not contain ${doomed.size - removed} of ${doomed.size} entries to remove`,
        );
      }
      return { ...playlist, tracks };
    },
    (summary) => ({
      ...summary,
      track_count: Math.max(0, summary.track_count - removed),
    }),
  );
}

/** Reorder by stable occurrence identity; duplicate catalog IDs stay independent. */
export function tracksInPlaylistEntryOrder(
  tracks: readonly Track[],
  orderedEntryIds: readonly number[],
): Track[] {
  if (orderedEntryIds.length !== tracks.length) {
    throw new Error('Playlist reorder must include every track exactly once');
  }
  const byEntryId = new Map<number, Track>();
  for (const track of tracks) {
    const entryId = playlistEntryId(track);
    if (byEntryId.has(entryId)) {
      throw new Error(`Playlist contains duplicate entry ${String(entryId)}`);
    }
    byEntryId.set(entryId, track);
  }

  const requested = new Set<number>();
  const reordered = orderedEntryIds.map((entryId) => {
    if (requested.has(entryId)) {
      throw new Error(`Playlist reorder repeats entry ${String(entryId)}`);
    }
    requested.add(entryId);
    const track = byEntryId.get(entryId);
    if (track === undefined) {
      throw new Error(`Playlist reorder contains unknown entry ${String(entryId)}`);
    }
    return track;
  });
  if (requested.size !== byEntryId.size) {
    throw new Error('Playlist reorder omitted one or more track occurrences');
  }
  return reordered;
}

export function optimisticallyReorderPlaylistTracks(
  client: QueryClient,
  scope: QueryScope,
  id: number,
  orderedEntryIds: readonly number[],
): Promise<PlaylistCacheSnapshot> {
  return beginOptimisticPlaylistChange(client, scope, id, (playlist) => ({
    ...playlist,
    tracks: tracksInPlaylistEntryOrder(playlist.tracks, orderedEntryIds),
  }));
}

export function optimisticallyAddPlaylistTrack(
  client: QueryClient,
  scope: QueryScope,
  id: number,
  track: Track,
): Promise<PlaylistCacheSnapshot> {
  let added = false;
  return beginOptimisticPlaylistChange(
    client,
    scope,
    id,
    (playlist) => {
      if (playlist.tracks.some((item) => item.id === track.id)) return playlist;
      added = true;
      return { ...playlist, tracks: [...playlist.tracks, track] };
    },
    (summary) => ({
      ...summary,
      track_count: summary.track_count + (added ? 1 : 0),
    }),
  );
}

/**
 * Append only catalog IDs not already present in a loaded detail cache. If the
 * detail is absent, leave summary counts untouched because the server may
 * already contain some of the import; invalidation will reconcile it.
 */
export function optimisticallyAddPlaylistTracks(
  client: QueryClient,
  scope: QueryScope,
  id: number,
  tracks: readonly Track[],
): Promise<PlaylistCacheSnapshot> {
  let added: Track[] = [];
  return beginOptimisticPlaylistChange(
    client,
    scope,
    id,
    (playlist) => {
      const existing = new Set(playlist.tracks.map((track) => track.id));
      added = tracks.filter((track) => {
        if (existing.has(track.id)) return false;
        existing.add(track.id);
        return true;
      });
      if (added.length === 0) return playlist;
      return {
        ...playlist,
        cover_url: playlist.cover_url || added.find((track) => track.cover)?.cover || null,
        tracks: [...playlist.tracks, ...added],
      };
    },
    (summary) => ({
      ...summary,
      cover_url: summary.cover_url || added.find((track) => track.cover)?.cover || null,
      track_count: summary.track_count + added.length,
    }),
  );
}

/** Playlist details that are already cached for this account; never starts a request. */
export function cachedPlaylistDetails(client: QueryClient, scope: QueryScope): Playlist[] {
  return client
    .getQueriesData<Playlist>({ queryKey: queryKeys.playlists.details(scope) })
    .flatMap(([, playlist]) => (playlist === undefined ? [] : [playlist]));
}

export interface CachedPlaylistDetailsStore {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => readonly Playlist[];
}

/**
 * `useSyncExternalStore` source over the cached playlist details. It observes
 * the cache without mounting query observers, so reading it neither fetches
 * nor keeps a playlist alive. The snapshot keeps its identity until a detail
 * is added, replaced or removed.
 */
export function createCachedPlaylistDetailsStore(
  client: QueryClient,
  scope: QueryScope,
): CachedPlaylistDetailsStore {
  let snapshot: readonly Playlist[] = [];
  return {
    subscribe: (listener) => client.getQueryCache().subscribe(listener),
    getSnapshot: () => {
      const next = cachedPlaylistDetails(client, scope);
      if (
        next.length !== snapshot.length
        || next.some((playlist, index) => playlist !== snapshot[index])
      ) {
        snapshot = next;
      }
      return snapshot;
    },
  };
}

export function removeDeletedPlaylistFromCache(
  client: QueryClient,
  scope: QueryScope,
  id: number,
): void {
  const queryKey = keys(scope, id);
  client.removeQueries({ queryKey: queryKey.detail, exact: true });
  client.removeQueries({
    queryKey: queryKeys.playlists.outgoingInvitations(scope, id),
    exact: true,
  });
  client.removeQueries({ queryKey: queryKeys.playlists.inviteCandidatesRoot(scope, id) });
  for (const listKey of [queryKey.owned, queryKey.public]) {
    client.setQueryData<PlaylistSummary[]>(listKey, (current) =>
      current?.filter((playlist) => playlist.id !== id),
    );
  }
  // The server detaches a deleted or left playlist from its folder. A cached
  // folder still listing it would make the next folder reorder send a stale
  // set, which the server rejects with 400.
  client.setQueryData<PlaylistFolder[]>(queryKeys.playlists.folders(scope), (current) =>
    current?.map((folder) =>
      folder.playlist_ids.includes(id)
        ? { ...folder, playlist_ids: folder.playlist_ids.filter((entry) => entry !== id) }
        : folder,
    ),
  );
}

export async function invalidatePlaylistCaches(
  client: QueryClient,
  scope: QueryScope,
  id?: number,
): Promise<void> {
  const invalidations = [
    client.invalidateQueries({ queryKey: queryKeys.playlists.owned(scope), exact: true }),
    client.invalidateQueries({ queryKey: queryKeys.playlists.public(scope), exact: true }),
    // Pins show a playlist's name, cover and size, and a deleted or left
    // playlist is unpinned on the server.
    client.invalidateQueries({ queryKey: queryKeys.library.pins(scope), exact: true }),
    // Folders list their playlist ids, and the server drops a deleted or left
    // playlist from its folder.
    client.invalidateQueries({ queryKey: queryKeys.playlists.folders(scope), exact: true }),
  ];
  if (id !== undefined) {
    invalidations.push(
      client.invalidateQueries({
        queryKey: queryKeys.playlists.detail(scope, id),
        exact: true,
      }),
      client.invalidateQueries({
        queryKey: queryKeys.playlists.outgoingInvitations(scope, id),
        exact: true,
      }),
      client.invalidateQueries({
        queryKey: queryKeys.playlists.inviteCandidatesRoot(scope, id),
      }),
    );
  }
  await Promise.all(invalidations);
}

/**
 * The API has no combined create-and-add transaction. Compensating deletion
 * prevents a failed add from silently leaving an unintended empty playlist.
 */
export async function createPlaylistWithTrack(
  repository: CreatePlaylistWithTrackRepository,
  request: PlaylistCreateRequest,
  track: Track,
): Promise<PlaylistSummary> {
  const playlist = await repository.createPlaylist(request);
  try {
    await repository.addToPlaylist(playlist.id, track);
  } catch (error) {
    try {
      await repository.deletePlaylist(playlist.id);
    } catch {
      // Preserve the actionable add failure; later invalidation reconciles any
      // empty playlist left behind if compensating deletion also failed.
    }
    throw error;
  }
  return { ...playlist, track_count: Math.max(1, playlist.track_count) };
}

export interface CreatedPlaylistWithTracks {
  playlist: PlaylistSummary;
  added: number;
}

/**
 * Create a destination and bulk-add an import. The API has no transaction, so
 * a failed bulk write is compensated with deletion just like single-track
 * create-and-add. The original bulk error remains the actionable failure.
 */
export async function createPlaylistWithTracks(
  repository: CreatePlaylistWithTracksRepository,
  request: PlaylistCreateRequest,
  tracks: readonly Track[],
): Promise<CreatedPlaylistWithTracks> {
  if (tracks.length === 0) throw new Error('Cannot create an import playlist without tracks');
  const playlist = await repository.createPlaylist(request);
  try {
    const result = await repository.addTracksBulk(playlist.id, [...tracks]);
    return {
      playlist: {
        ...playlist,
        cover_url: playlist.cover_url || tracks.find((track) => track.cover)?.cover || null,
        track_count: result.added,
      },
      added: result.added,
    };
  } catch (error) {
    try {
      await repository.deletePlaylist(playlist.id);
    } catch {
      // Later invalidation reconciles a destination left by failed compensation.
    }
    throw error;
  }
}
