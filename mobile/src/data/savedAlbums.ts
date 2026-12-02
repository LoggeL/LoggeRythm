import { mutationOptions, type QueryClient, type QueryKey } from '@tanstack/react-query';
import { requestGeneratedOperation } from '../api/generatedOperationClient';
import type {
  GeneratedApiResponse,
  SavedAlbumInWire,
} from '../api/generated/contract';
import type { AlbumDetail, DeezerId } from '../api/types';
import { libraryPinsMutationScope } from './libraryPins';
import { queryKeys, type QueryScope } from './queryKeys';

/** One album in the account's library ("Gespeicherte Alben"), newest first by default. */
export interface SavedAlbum {
  id: string;
  title: string;
  artist: string;
  artist_id: string;
  cover: string;
  release_date: string;
  track_count: number;
  /** ISO timestamp of the first save. */
  saved_at: string;
}

/** The metadata snapshot the server stores with a saved album. */
export type SavedAlbumInput = Omit<SavedAlbum, 'saved_at'>;

export type SavedAlbumSort = 'recent' | 'alpha' | 'artist';

/** Mirrors the server's `/contains` limit; larger batches are a programming error. */
export const SAVED_ALBUMS_CONTAINS_MAX_IDS = 100;

type JsonObject = Record<string, unknown>;

function object(value: unknown, path: string): JsonObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${path} must be an object`);
  }
  return value as JsonObject;
}

function string(value: unknown, path: string): string {
  if (typeof value !== 'string') throw new Error(`${path} must be a string`);
  return value;
}

function nonEmptyString(value: unknown, path: string): string {
  const text = string(value, path);
  if (text.trim().length === 0) throw new Error(`${path} must not be empty`);
  return text;
}

function count(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${path} must be a non-negative integer`);
  }
  return value;
}

function normalizedAlbumId(albumId: DeezerId, label = 'saved album id'): string {
  const value = String(albumId).trim();
  if (!/^\d+$/.test(value)) {
    throw new Error(`${label} must be a numeric Deezer id, got ${JSON.stringify(albumId)}`);
  }
  return value;
}

export function decodeSavedAlbum(value: unknown, path = 'SavedAlbum'): SavedAlbum {
  const raw = object(value, path);
  return {
    id: normalizedAlbumId(nonEmptyString(raw.id, `${path}.id`), `${path}.id`),
    title: string(raw.title, `${path}.title`),
    artist: string(raw.artist, `${path}.artist`),
    artist_id: string(raw.artist_id, `${path}.artist_id`),
    cover: string(raw.cover, `${path}.cover`),
    release_date: string(raw.release_date, `${path}.release_date`),
    track_count: count(raw.track_count, `${path}.track_count`),
    saved_at: nonEmptyString(raw.saved_at, `${path}.saved_at`),
  };
}

export function decodeSavedAlbums(value: unknown): SavedAlbum[] {
  if (!Array.isArray(value)) throw new Error('SavedAlbum[] must be an array');
  return value.map((item, index) => decodeSavedAlbum(item, `SavedAlbum[${index}]`));
}

export function decodeSavedAlbumsContains(value: unknown): Record<string, boolean> {
  const raw = object(value, 'SavedAlbumsContains');
  const decoded: Record<string, boolean> = {};
  for (const [id, saved] of Object.entries(raw)) {
    if (typeof saved !== 'boolean') {
      throw new Error(`SavedAlbumsContains.${id} must be a boolean`);
    }
    decoded[id] = saved;
  }
  return decoded;
}

function decodeNoContent(value: unknown): undefined {
  if (value !== undefined) throw new Error('Expected an empty 204 response');
  return undefined;
}

export async function getSavedAlbums(
  signal?: AbortSignal,
  sort: SavedAlbumSort = 'recent',
): Promise<SavedAlbum[]> {
  let decoded: SavedAlbum[] | null = null;
  await requestGeneratedOperation('list_saved_albums_api_me_albums_get', {
    request: { query: { sort } },
    signal,
    decode: (value) => {
      const albums = decodeSavedAlbums(value);
      decoded = albums;
      return albums as GeneratedApiResponse<'list_saved_albums_api_me_albums_get'>;
    },
  });
  if (decoded === null) throw new Error('GET /api/me/albums finished without a decoded body');
  return decoded;
}

export async function savedAlbumsContains(
  ids: readonly DeezerId[],
  signal?: AbortSignal,
): Promise<Record<string, boolean>> {
  if (ids.length === 0) return {};
  if (ids.length > SAVED_ALBUMS_CONTAINS_MAX_IDS) {
    throw new Error(
      `savedAlbumsContains accepts at most ${SAVED_ALBUMS_CONTAINS_MAX_IDS} ids, got ${ids.length}`,
    );
  }
  const normalized = ids.map((id) => normalizedAlbumId(id));
  return requestGeneratedOperation('saved_albums_contains_api_me_albums_contains_get', {
    request: { query: { ids: normalized.join(',') } },
    signal,
    decode: decodeSavedAlbumsContains,
  });
}

export function saveAlbum(album: SavedAlbumInput): Promise<void> {
  const body: SavedAlbumInWire = {
    title: album.title,
    artist: album.artist,
    artist_id: album.artist_id,
    cover: album.cover,
    release_date: album.release_date,
    track_count: album.track_count,
  };
  return requestGeneratedOperation('save_album_api_me_albums__album_id__put', {
    request: { path: { album_id: normalizedAlbumId(album.id) }, body },
    decode: decodeNoContent,
  });
}

export function unsaveAlbum(albumId: DeezerId): Promise<void> {
  return requestGeneratedOperation('unsave_album_api_me_albums__album_id__delete', {
    request: { path: { album_id: normalizedAlbumId(albumId) } },
    decode: decodeNoContent,
  });
}

/** The snapshot saved from a loaded album detail; an album without a title cannot be saved. */
export function savedAlbumInputFromDetail(detail: AlbumDetail): SavedAlbumInput {
  const title = detail.title.trim();
  if (title.length === 0) throw new Error(`Album ${String(detail.id)} has no title to save`);
  return {
    id: normalizedAlbumId(detail.id, 'album detail id'),
    title,
    artist: detail.artist,
    artist_id: String(detail.artist_id).trim(),
    cover: detail.cover,
    release_date: detail.release_date,
    track_count: Math.max(detail.nb_tracks, detail.tracks.length),
  };
}

export interface SavedAlbumsApi {
  saveAlbum(album: SavedAlbumInput): Promise<void>;
  unsaveAlbum(albumId: DeezerId): Promise<void>;
}

const defaultSavedAlbumsApi: SavedAlbumsApi = { saveAlbum, unsaveAlbum };

export function withAlbumSaved(
  current: readonly SavedAlbum[],
  album: SavedAlbumInput,
  nextSaved: boolean,
  savedAt: string,
): SavedAlbum[] {
  const albumId = normalizedAlbumId(album.id);
  const rest = current.filter((item) => item.id !== albumId);
  if (!nextSaved) return rest;
  const existing = current.find((item) => item.id === albumId);
  // The API lists newest saves first; a re-save keeps its original position.
  if (existing !== undefined) {
    return current.map((item) =>
      item.id === albumId ? { ...album, id: albumId, saved_at: existing.saved_at } : item,
    );
  }
  return [{ ...album, id: albumId, saved_at: savedAt }, ...rest];
}

export function savedAlbumsContainsKeyIncludes(
  queryKey: QueryKey,
  scope: QueryScope,
  albumId: DeezerId,
): boolean {
  const listKey = queryKeys.savedAlbums(scope);
  const normalizedId = normalizedAlbumId(albumId);
  if (queryKey.length !== listKey.length + 2) return false;
  if (!listKey.every((part, index) => queryKey[index] === part)) return false;
  if (queryKey[listKey.length] !== 'contains') return false;
  const ids = queryKey[listKey.length + 1];
  return Array.isArray(ids) && ids.some((id) => String(id) === normalizedId);
}

interface SavedAlbumSnapshot {
  list: SavedAlbum[] | undefined;
  contains: [QueryKey, Record<string, boolean> | undefined][];
}

export interface SavedAlbumToggleDependencies {
  queryClient: QueryClient;
  scope: QueryScope;
  album: SavedAlbumInput;
  api?: SavedAlbumsApi;
  /** `nextSaved` is the state the failed toggle tried to reach. */
  onMutationError?: (error: unknown, nextSaved: boolean) => void;
  onMutationSuccess?: (nextSaved: boolean) => void;
  /** Injectable clock for the optimistic `saved_at`. */
  now?: () => Date;
}

export function savedAlbumMutationKey(scope: QueryScope, albumId: DeezerId) {
  return [...queryKeys.savedAlbums(scope), 'mutation', normalizedAlbumId(albumId)] as const;
}

/**
 * Optimistic save/unsave of one album: the AlbumScreen toggle and the Library
 * list flip at once; a failure restores both snapshots and is reported through
 * `onMutationError` so the screen shows it. The settle step reconciles with
 * the server either way.
 */
export function createSavedAlbumToggleMutationOptions({
  queryClient,
  scope,
  album,
  api = defaultSavedAlbumsApi,
  onMutationError,
  onMutationSuccess,
  now = () => new Date(),
}: SavedAlbumToggleDependencies) {
  const listKey = queryKeys.savedAlbums(scope);
  const albumId = normalizedAlbumId(album.id);
  const mutationKey = savedAlbumMutationKey(scope, albumId);
  const containsFilter = {
    queryKey: listKey,
    predicate: (query: { queryKey: QueryKey }) =>
      savedAlbumsContainsKeyIncludes(query.queryKey, scope, albumId),
  };

  return mutationOptions<void, unknown, boolean, SavedAlbumSnapshot>({
    mutationKey,
    // Unsaving also unpins the album on the server, so saves share the account's pin scope:
    // double taps and an AlbumScreen pin toggle run one after another, never as racing requests.
    scope: libraryPinsMutationScope(scope),
    mutationFn: async (nextSaved: boolean) => {
      if (nextSaved) await api.saveAlbum(album);
      else await api.unsaveAlbum(albumId);
    },
    onMutate: async (nextSaved) => {
      await queryClient.cancelQueries({ queryKey: listKey });
      const snapshot: SavedAlbumSnapshot = {
        list: queryClient.getQueryData<SavedAlbum[]>(listKey),
        contains: queryClient.getQueriesData<Record<string, boolean>>(containsFilter),
      };
      const savedAt = now().toISOString();
      queryClient.setQueryData<SavedAlbum[]>(listKey, (current) =>
        current === undefined ? undefined : withAlbumSaved(current, album, nextSaved, savedAt),
      );
      queryClient.setQueriesData<Record<string, boolean>>(containsFilter, (current) =>
        current === undefined ? undefined : { ...current, [albumId]: nextSaved },
      );
      return snapshot;
    },
    onError: (error, nextSaved, snapshot) => {
      if (snapshot !== undefined) {
        queryClient.setQueryData(listKey, snapshot.list);
        for (const [key, data] of snapshot.contains) queryClient.setQueryData(key, data);
      }
      onMutationError?.(error, nextSaved);
    },
    onSuccess: (_result, nextSaved) => {
      onMutationSuccess?.(nextSaved);
    },
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: listKey }),
        // Unsaving also unpins the album on the server.
        queryClient.invalidateQueries({ queryKey: queryKeys.library.pins(scope), exact: true }),
      ]),
  });
}
