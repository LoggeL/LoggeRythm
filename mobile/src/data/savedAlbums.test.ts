/* eslint-disable import/first */
import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ request: vi.fn() }));

vi.mock('../api/generatedOperationClient', () => ({
  requestGeneratedOperation: mocks.request,
}));

import type { AlbumDetail } from '../api/types';
import { createLibraryPinToggleMutationOptions, type LibraryPinsApi } from './libraryPins';
import { queryKeys } from './queryKeys';
import {
  createSavedAlbumToggleMutationOptions,
  decodeSavedAlbum,
  decodeSavedAlbums,
  decodeSavedAlbumsContains,
  getSavedAlbums,
  saveAlbum,
  savedAlbumInputFromDetail,
  savedAlbumsContains,
  savedAlbumsContainsKeyIncludes,
  unsaveAlbum,
  withAlbumSaved,
  type SavedAlbum,
  type SavedAlbumInput,
  type SavedAlbumsApi,
} from './savedAlbums';

const wire = {
  id: '302127',
  title: 'Discovery',
  artist: 'Daft Punk',
  artist_id: '27',
  cover: 'https://cdn.example.test/discovery.jpg',
  release_date: '2001-03-07',
  track_count: 14,
  saved_at: '2026-12-01T10:00:00',
};

const older: SavedAlbum = { ...wire, id: '11', title: 'Homework', saved_at: '2026-11-01T10:00:00' };

const input: SavedAlbumInput = {
  id: '302127',
  title: 'Discovery',
  artist: 'Daft Punk',
  artist_id: '27',
  cover: 'https://cdn.example.test/discovery.jpg',
  release_date: '2001-03-07',
  track_count: 14,
};

const NOW = new Date('2026-12-02T12:00:00.000Z');

function queryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function mutation(
  client: QueryClient,
  api: SavedAlbumsApi,
  callbacks: {
    onMutationError?: (error: unknown, nextSaved: boolean) => void;
    onMutationSuccess?: (nextSaved: boolean) => void;
  } = {},
) {
  return client.getMutationCache().build(
    client,
    createSavedAlbumToggleMutationOptions({
      queryClient: client,
      scope: 'account-7',
      album: input,
      api,
      now: () => NOW,
      ...callbacks,
    }),
  );
}

beforeEach(() => {
  mocks.request.mockReset();
});

describe('saved album decoders', () => {
  it('decodes the server list shape', () => {
    expect(decodeSavedAlbums([wire])).toEqual([wire]);
    expect(decodeSavedAlbum(wire)).toEqual(wire);
  });

  it('fails loudly with the offending path on a malformed album', () => {
    expect(() => decodeSavedAlbums({})).toThrow('SavedAlbum[] must be an array');
    expect(() => decodeSavedAlbums([{ ...wire, track_count: -1 }]))
      .toThrow('SavedAlbum[0].track_count must be a non-negative integer');
    expect(() => decodeSavedAlbums([wire, { ...wire, title: null }]))
      .toThrow('SavedAlbum[1].title must be a string');
    expect(() => decodeSavedAlbum({ ...wire, id: 'abc' })).toThrow('numeric Deezer id');
    expect(() => decodeSavedAlbum({ ...wire, saved_at: '' })).toThrow('saved_at must not be empty');
  });

  it('decodes the contains map and rejects non-boolean values', () => {
    expect(decodeSavedAlbumsContains({ '1': true, '2': false })).toEqual({ '1': true, '2': false });
    expect(() => decodeSavedAlbumsContains({ '1': 'yes' }))
      .toThrow('SavedAlbumsContains.1 must be a boolean');
    expect(() => decodeSavedAlbumsContains([])).toThrow('SavedAlbumsContains must be an object');
  });
});

describe('saved album API', () => {
  it('lists, checks, saves and removes through the generated operations', async () => {
    mocks.request.mockImplementation(async (_operation, options) =>
      options.decode(
        _operation === 'list_saved_albums_api_me_albums_get'
          ? [wire]
          : _operation === 'saved_albums_contains_api_me_albums_contains_get'
            ? { '302127': true }
            : undefined,
      ),
    );

    await expect(getSavedAlbums()).resolves.toEqual([wire]);
    expect(mocks.request).toHaveBeenLastCalledWith(
      'list_saved_albums_api_me_albums_get',
      expect.objectContaining({ request: { query: { sort: 'recent' } } }),
    );

    await expect(savedAlbumsContains(['302127'])).resolves.toEqual({ '302127': true });
    expect(mocks.request).toHaveBeenLastCalledWith(
      'saved_albums_contains_api_me_albums_contains_get',
      expect.objectContaining({ request: { query: { ids: '302127' } } }),
    );

    await saveAlbum(input);
    expect(mocks.request).toHaveBeenLastCalledWith(
      'save_album_api_me_albums__album_id__put',
      expect.objectContaining({
        request: {
          path: { album_id: '302127' },
          body: {
            title: 'Discovery',
            artist: 'Daft Punk',
            artist_id: '27',
            cover: 'https://cdn.example.test/discovery.jpg',
            release_date: '2001-03-07',
            track_count: 14,
          },
        },
      }),
    );

    await unsaveAlbum('302127');
    expect(mocks.request).toHaveBeenLastCalledWith(
      'unsave_album_api_me_albums__album_id__delete',
      expect.objectContaining({ request: { path: { album_id: '302127' } } }),
    );
  });

  it('skips the request for no ids and rejects invalid ids or oversized batches', async () => {
    await expect(savedAlbumsContains([])).resolves.toEqual({});
    expect(mocks.request).not.toHaveBeenCalled();
    await expect(savedAlbumsContains(['x'])).rejects.toThrow('numeric Deezer id');
    const many = Array.from({ length: 101 }, (_, index) => String(index + 1));
    await expect(savedAlbumsContains(many)).rejects.toThrow('at most 100 ids');
    expect(() => unsaveAlbum('12a')).toThrow('numeric Deezer id');
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it('builds the saved snapshot from a loaded album detail', () => {
    const detail: AlbumDetail = {
      id: '302127',
      title: '  Discovery ',
      artist: 'Daft Punk',
      artist_id: 27,
      cover: 'https://cdn.example.test/discovery.jpg',
      release_date: '2001-03-07',
      nb_tracks: 14,
      tracks: [],
    };
    expect(savedAlbumInputFromDetail(detail)).toEqual(input);
    expect(() => savedAlbumInputFromDetail({ ...detail, title: ' ' })).toThrow('has no title');
  });
});

describe('saved album toggle mutation', () => {
  it('keeps newest saves first and re-saves in place', () => {
    expect(withAlbumSaved([older], input, true, NOW.toISOString())).toEqual([
      { ...input, saved_at: NOW.toISOString() },
      older,
    ]);
    const existing = { ...input, title: 'Old', saved_at: '2026-01-01T00:00:00' };
    expect(withAlbumSaved([older, existing], input, true, NOW.toISOString())).toEqual([
      older,
      { ...input, saved_at: '2026-01-01T00:00:00' },
    ]);
    expect(withAlbumSaved([older, { ...input, saved_at: 'x' }], input, false, 'y')).toEqual([older]);
  });

  it('recognises only contains batches for the same account and album', () => {
    expect(
      savedAlbumsContainsKeyIncludes(
        queryKeys.savedAlbumsContains('account-7', ['9', '302127']),
        'account-7',
        '302127',
      ),
    ).toBe(true);
    expect(
      savedAlbumsContainsKeyIncludes(
        queryKeys.savedAlbumsContains('account-8', ['302127']),
        'account-7',
        '302127',
      ),
    ).toBe(false);
    expect(
      savedAlbumsContainsKeyIncludes(queryKeys.savedAlbums('account-7'), 'account-7', '302127'),
    ).toBe(false);
  });

  it('flips the Library list and toggle optimistically before the server answers', async () => {
    const client = queryClient();
    const listKey = queryKeys.savedAlbums('account-7');
    const contains = queryKeys.savedAlbumsContains('account-7', ['302127']);
    client.setQueryData<SavedAlbum[]>(listKey, [older]);
    client.setQueryData(contains, { '302127': false });

    let finish: (() => void) | undefined;
    const api: SavedAlbumsApi = {
      saveAlbum: vi.fn(() => new Promise<void>((resolve) => { finish = resolve; })),
      unsaveAlbum: vi.fn(async () => undefined),
    };
    const onMutationSuccess = vi.fn();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const pending = mutation(client, api, { onMutationSuccess }).execute(true);

    await vi.waitFor(() => expect(api.saveAlbum).toHaveBeenCalledWith(input));
    expect(client.getQueryData(listKey)).toEqual([{ ...input, saved_at: NOW.toISOString() }, older]);
    expect(client.getQueryData(contains)).toEqual({ '302127': true });
    finish?.();
    await pending;

    expect(onMutationSuccess).toHaveBeenCalledExactlyOnceWith(true);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: listKey });
  });

  it('runs after a pending pin toggle of the account instead of racing it', async () => {
    const client = queryClient();
    let finishPin: (() => void) | undefined;
    const pinsApi: LibraryPinsApi = {
      getLibraryPins: vi.fn(async () => []),
      pinLibraryItem: vi.fn(() => new Promise<[]>((resolve) => { finishPin = () => resolve([]); })),
      unpinLibraryItem: vi.fn(async () => []),
      reorderLibraryPins: vi.fn(async () => []),
    };
    const api: SavedAlbumsApi = {
      saveAlbum: vi.fn(async () => undefined),
      unsaveAlbum: vi.fn(async () => undefined),
    };
    const pin = client.getMutationCache().build(
      client,
      createLibraryPinToggleMutationOptions({ queryClient: client, scope: 'account-7', api: pinsApi }),
    ).execute({
      ref: { kind: 'album', item_id: '302127' },
      pinned: true,
      snapshot: { title: 'Discovery', subtitle: 'Daft Punk', cover: null, item_count: 14 },
    });
    await vi.waitFor(() => expect(pinsApi.pinLibraryItem).toHaveBeenCalledOnce());

    const unsave = mutation(client, api).execute(false);
    // The PUT pin is still open: the DELETE save must wait in the shared scope.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(api.unsaveAlbum).not.toHaveBeenCalled();

    finishPin?.();
    await pin;
    await unsave;
    expect(api.unsaveAlbum).toHaveBeenCalledExactlyOnceWith('302127');
  });

  it('rolls the list and toggle back and reports the failed unsave', async () => {
    const client = queryClient();
    const listKey = queryKeys.savedAlbums('account-7');
    const contains = queryKeys.savedAlbumsContains('account-7', ['302127']);
    const savedEntry: SavedAlbum = { ...input, saved_at: '2026-11-30T09:00:00' };
    client.setQueryData<SavedAlbum[]>(listKey, [savedEntry, older]);
    client.setQueryData(contains, { '302127': true });

    const failure = new Error('HTTP 503');
    let fail: ((error: Error) => void) | undefined;
    const api: SavedAlbumsApi = {
      saveAlbum: vi.fn(async () => undefined),
      unsaveAlbum: vi.fn(() => new Promise<void>((_resolve, reject) => { fail = reject; })),
    };
    const onMutationError = vi.fn();
    const pending = mutation(client, api, { onMutationError }).execute(false);

    await vi.waitFor(() => expect(api.unsaveAlbum).toHaveBeenCalledWith('302127'));
    expect(client.getQueryData(listKey)).toEqual([older]);
    expect(client.getQueryData(contains)).toEqual({ '302127': false });
    fail?.(failure);
    await expect(pending).rejects.toBe(failure);

    expect(client.getQueryData(listKey)).toEqual([savedEntry, older]);
    expect(client.getQueryData(contains)).toEqual({ '302127': true });
    expect(onMutationError).toHaveBeenCalledExactlyOnceWith(failure, false);
  });

  it('does not invent a Library list that was never loaded', async () => {
    const client = queryClient();
    const api: SavedAlbumsApi = {
      saveAlbum: vi.fn(async () => { throw new Error('offline'); }),
      unsaveAlbum: vi.fn(async () => undefined),
    };
    const onMutationError = vi.fn();
    await expect(mutation(client, api, { onMutationError }).execute(true)).rejects.toThrow('offline');
    expect(client.getQueryData(queryKeys.savedAlbums('account-7'))).toBeUndefined();
    expect(onMutationError).toHaveBeenCalledOnce();
  });
});
