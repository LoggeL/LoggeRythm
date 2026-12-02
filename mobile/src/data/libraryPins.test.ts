/* eslint-disable import/first */
import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ request: vi.fn() }));

vi.mock('../api/generatedOperationClient', () => ({
  requestGeneratedOperation: mocks.request,
}));

import { ApiError } from '../api/error';
import { queryKeys } from './queryKeys';
import {
  createLibraryPinOrderMutationOptions,
  createLibraryPinToggleMutationOptions,
  decodeLibraryPins,
  getLibraryPins,
  isLibraryItemPinned,
  libraryPinFailureMessage,
  libraryPinLimitReached,
  libraryPinRef,
  MAX_LIBRARY_PINS,
  orderedLibraryPins,
  pinLibraryItem,
  pinnedItemIds,
  reorderLibraryPins,
  unpinLibraryItem,
  withLibraryPinsOrdered,
  withLibraryPinToggled,
  type LibraryPin,
  type LibraryPinsApi,
} from './libraryPins';

const SCOPE = 'account-7';

function pin(kind: LibraryPin['kind'], itemId: string, position: number, title = itemId): LibraryPin {
  return { kind, item_id: itemId, position, title, subtitle: '', cover: null, item_count: null };
}

const playlist = pin('playlist', '12', 0, 'Morgens');
const album = pin('album', '302127', 1, 'Discovery');
const liked = pin('liked', 'liked', 2, 'Lieblingstitel');
const snapshot = { title: 'Daft Punk', subtitle: '', cover: null, item_count: null };

function queryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function fakeApi(overrides: Partial<LibraryPinsApi> = {}): LibraryPinsApi {
  return {
    getLibraryPins: vi.fn(async () => []),
    pinLibraryItem: vi.fn(async () => []),
    unpinLibraryItem: vi.fn(async () => []),
    reorderLibraryPins: vi.fn(async () => []),
    ...overrides,
  };
}

beforeEach(() => {
  mocks.request.mockReset();
});

describe('library pin decoding and API', () => {
  it('decodes the server list and fails loudly on a bad kind', () => {
    expect(
      decodeLibraryPins([
        { kind: 'artist', item_id: '27', position: 0, title: 'Daft Punk', subtitle: '', cover: null },
      ]),
    ).toEqual([
      { kind: 'artist', item_id: '27', position: 0, title: 'Daft Punk', subtitle: '', cover: null, item_count: null },
    ]);
    expect(() =>
      decodeLibraryPins([{ kind: 'track', item_id: '1', position: 0, title: 'x', subtitle: '' }]),
    ).toThrow('LibraryPin[0].kind must be one of');
    expect(() => decodeLibraryPins({})).toThrow('must be an array');
  });

  it('validates refs before they reach a URL', () => {
    expect(libraryPinRef('playlist', 12)).toEqual({ kind: 'playlist', item_id: '12' });
    expect(libraryPinRef('liked', 'liked')).toEqual({ kind: 'liked', item_id: 'liked' });
    expect(() => libraryPinRef('liked', '1')).toThrow('item_id "liked"');
    expect(() => libraryPinRef('album', 'abc')).toThrow('numeric id');
  });

  it('lists, pins, unpins and reorders through the generated operations', async () => {
    const wire = [{ ...playlist }];
    mocks.request.mockImplementation(
      async (_id: string, options: { decode: (value: unknown) => unknown }) => options.decode(wire),
    );
    await expect(getLibraryPins()).resolves.toEqual([playlist]);
    await pinLibraryItem({ kind: 'album', item_id: '302127' });
    await unpinLibraryItem({ kind: 'liked', item_id: 'liked' });
    await reorderLibraryPins([{ kind: 'playlist', item_id: '12' }]);
    expect(mocks.request.mock.calls.map(([id, options]) => [id, options.request])).toEqual([
      ['list_pins_api_me_library_pins_get', {}],
      ['pin_item_api_me_library_pins__kind___item_id__put', { path: { kind: 'album', item_id: '302127' } }],
      ['unpin_item_api_me_library_pins__kind___item_id__delete', { path: { kind: 'liked', item_id: 'liked' } }],
      ['reorder_pins_api_me_library_pins_order_put', { body: { pins: [{ kind: 'playlist', item_id: '12' }] } }],
    ]);
  });
});

describe('library pin model', () => {
  it('orders by position and groups pinned ids per kind', () => {
    const shuffled = [liked, playlist, album];
    expect(orderedLibraryPins(shuffled).map((p) => p.item_id)).toEqual(['12', '302127', 'liked']);
    expect([...pinnedItemIds(shuffled, 'playlist')]).toEqual(['12']);
    expect([...pinnedItemIds(shuffled, 'artist')]).toEqual([]);
    expect(isLibraryItemPinned(shuffled, { kind: 'album', item_id: '302127' })).toBe(true);
    expect(isLibraryItemPinned(undefined, { kind: 'album', item_id: '302127' })).toBe(false);
  });

  it('appends a new pin, removes one with renumbered positions and stays put at the limit', () => {
    const added = withLibraryPinToggled([playlist, album], { kind: 'artist', item_id: '27' }, true, snapshot);
    expect(added.map((p) => [p.item_id, p.position])).toEqual([['12', 0], ['302127', 1], ['27', 2]]);
    const removed = withLibraryPinToggled(added, { kind: 'album', item_id: '302127' }, false, snapshot);
    expect(removed.map((p) => [p.item_id, p.position])).toEqual([['12', 0], ['27', 1]]);

    const full = Array.from({ length: MAX_LIBRARY_PINS }, (_, i) => pin('playlist', String(i + 1), i));
    const ref = { kind: 'artist' as const, item_id: '27' };
    expect(libraryPinLimitReached(full, ref)).toBe(true);
    expect(libraryPinLimitReached(full, { kind: 'playlist', item_id: '1' })).toBe(false);
    expect(withLibraryPinToggled(full, ref, true, snapshot)).toEqual(full);
  });

  it('applies a complete order and rejects a partial one', () => {
    const next = withLibraryPinsOrdered([playlist, album, liked], [liked, playlist, album]);
    expect(next.map((p) => [p.kind, p.position])).toEqual([['liked', 0], ['playlist', 1], ['album', 2]]);
    expect(() => withLibraryPinsOrdered([playlist, album], [playlist])).toThrow('lists 1 pins');
    expect(() => withLibraryPinsOrdered([playlist, album], [playlist, playlist])).toThrow('exactly once');
  });

  it('shows the server limit message verbatim and falls back for other failures', () => {
    const limit = new ApiError(
      409,
      JSON.stringify({ detail: 'Du kannst höchstens 8 Einträge anheften' }),
      'HTTP 409',
    );
    expect(libraryPinFailureMessage(limit, 'Anheften fehlgeschlagen.')).toBe(
      'Du kannst höchstens 8 Einträge anheften',
    );
    const gone = new ApiError(404, JSON.stringify({ detail: 'Album 1 ist nicht in deiner Bibliothek.' }), '404');
    expect(libraryPinFailureMessage(gone, 'x')).toBe('Album 1 ist nicht in deiner Bibliothek.');
    expect(libraryPinFailureMessage(new ApiError(503, '', '503'), 'Fallback')).toBe('Fallback');
    expect(libraryPinFailureMessage(new Error('offline'), 'Fallback')).toBe('Fallback');
  });
});

describe('library pin mutations', () => {
  it('pins optimistically, then takes the server list', async () => {
    const client = queryClient();
    const key = queryKeys.library.pins(SCOPE);
    client.setQueryData(key, [playlist]);
    let finish: ((pins: LibraryPin[]) => void) | undefined;
    const serverPins = [playlist, { ...pin('artist', '27', 1, 'Daft Punk'), cover: 'https://x.test/a.jpg' }];
    const api = fakeApi({
      pinLibraryItem: vi.fn(() => new Promise<LibraryPin[]>((resolve) => { finish = resolve; })),
    });
    const onMutationSuccess = vi.fn();
    const pending = client.getMutationCache().build(
      client,
      createLibraryPinToggleMutationOptions({ queryClient: client, scope: SCOPE, api, onMutationSuccess }),
    ).execute({ ref: { kind: 'artist', item_id: '27' }, pinned: true, snapshot });

    await vi.waitFor(() => expect(api.pinLibraryItem).toHaveBeenCalledWith({ kind: 'artist', item_id: '27' }));
    expect(client.getQueryData<LibraryPin[]>(key)?.map((p) => p.item_id)).toEqual(['12', '27']);
    finish?.(serverPins);
    await pending;
    expect(client.getQueryData(key)).toEqual(serverPins);
    expect(onMutationSuccess).toHaveBeenCalledOnce();
  });

  it('rolls an unpin back and reports the failure', async () => {
    const client = queryClient();
    const key = queryKeys.library.pins(SCOPE);
    client.setQueryData(key, [playlist, album]);
    const failure = new Error('HTTP 503');
    let fail: ((error: Error) => void) | undefined;
    const api = fakeApi({
      unpinLibraryItem: vi.fn(() => new Promise<LibraryPin[]>((_resolve, reject) => { fail = reject; })),
    });
    const onMutationError = vi.fn();
    const toggle = { ref: { kind: 'album' as const, item_id: '302127' }, pinned: false, snapshot };
    const pending = client.getMutationCache().build(
      client,
      createLibraryPinToggleMutationOptions({ queryClient: client, scope: SCOPE, api, onMutationError }),
    ).execute(toggle);

    await vi.waitFor(() => expect(api.unpinLibraryItem).toHaveBeenCalled());
    expect(client.getQueryData<LibraryPin[]>(key)?.map((p) => p.item_id)).toEqual(['12']);
    fail?.(failure);
    await expect(pending).rejects.toBe(failure);
    expect(client.getQueryData(key)).toEqual([playlist, album]);
    expect(onMutationError).toHaveBeenCalledExactlyOnceWith(failure, toggle);
  });

  it('rolls a reorder back on a 409', async () => {
    const client = queryClient();
    const key = queryKeys.library.pins(SCOPE);
    client.setQueryData(key, [playlist, album]);
    const conflict = new ApiError(409, JSON.stringify({ detail: 'Die Reihenfolge …' }), '409');
    const api = fakeApi({ reorderLibraryPins: vi.fn(async () => { throw conflict; }) });
    const onMutationError = vi.fn();
    await expect(
      client.getMutationCache().build(
        client,
        createLibraryPinOrderMutationOptions({ queryClient: client, scope: SCOPE, api, onMutationError }),
      ).execute([album, playlist]),
    ).rejects.toBe(conflict);
    expect(client.getQueryData(key)).toEqual([playlist, album]);
    expect(onMutationError).toHaveBeenCalledWith(conflict, [album, playlist]);
  });

  it('does not invent a pin list that was never loaded', async () => {
    const client = queryClient();
    const api = fakeApi({ pinLibraryItem: vi.fn(async () => { throw new Error('offline'); }) });
    await expect(
      client.getMutationCache().build(
        client,
        createLibraryPinToggleMutationOptions({ queryClient: client, scope: SCOPE, api }),
      ).execute({ ref: { kind: 'liked', item_id: 'liked' }, pinned: true, snapshot }),
    ).rejects.toThrow('offline');
    expect(client.getQueryData(queryKeys.library.pins(SCOPE))).toBeUndefined();
  });
});
