import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  decodeHistoryPageWire,
  deleteHistoryEntry,
  deleteHistoryRange,
  getHistoryPage,
  HISTORY_PAGE_SIZE,
  HistoryContractError,
  mapHistoryPageWire,
} from './api';

const request = vi.hoisted(() => vi.fn());
vi.mock('../api/generatedOperationClient', () => ({ requestGeneratedOperation: request }));

const wireEntry = {
  play_id: 41,
  played_at: '2026-11-30T20:43:00Z',
  id: 3135556,
  title: ' Harder, Better ',
  artist: 'Daft Punk',
  artist_id: 27,
  artists: [{ id: 27, name: 'Daft Punk' }],
  album: 'Discovery',
  album_id: '302127',
  cover: 'https://cdn.example/cover.jpg',
  duration_sec: 224,
};

type Options = { request: unknown; decode: (value: unknown) => unknown; signal?: AbortSignal };

function lastCall(): [string, Options] {
  return request.mock.calls.at(-1) as [string, Options];
}

describe('history api decoder', () => {
  it('decodes a page and maps ids to canonical strings', () => {
    const page = mapHistoryPageWire(
      decodeHistoryPageWire({ items: [wireEntry], next_cursor: 'abc' }),
    );
    expect(page).toEqual({
      items: [
        {
          play_id: 41,
          played_at: '2026-11-30T20:43:00Z',
          id: '3135556',
          title: 'Harder, Better',
          artist: 'Daft Punk',
          artist_id: '27',
          artists: [{ id: '27', name: 'Daft Punk' }],
          album: 'Discovery',
          album_id: '302127',
          cover: 'https://cdn.example/cover.jpg',
          duration_sec: 224,
        },
      ],
      next_cursor: 'abc',
    });
  });

  it('accepts optional legacy fields and a missing cursor as the last page', () => {
    const page = mapHistoryPageWire(
      decodeHistoryPageWire({
        items: [{ play_id: 1, played_at: '2026-11-30T20:43:00+00:00', id: '9', title: 'X' }],
      }),
    );
    expect(page.next_cursor).toBeNull();
    expect(page.items[0]).toMatchObject({ artist: '', artists: [], cover: '', duration_sec: 0 });
  });

  it.each([
    ['not an object', [], /HistoryPage: must be an object/],
    ['items missing', { next_cursor: null }, /HistoryPage.items: must be an array/],
    ['empty cursor', { items: [], next_cursor: '' }, /next_cursor/],
    ['zero play id', { items: [{ ...wireEntry, play_id: 0 }] }, /play_id/],
    ['naive timestamp', { items: [{ ...wireEntry, played_at: '2026-11-30T20:43:00' }] }, /offset/],
    ['garbage timestamp', { items: [{ ...wireEntry, played_at: 'gestern' }] }, /played_at/],
    ['negative duration', { items: [{ ...wireEntry, duration_sec: -1 }] }, /duration_sec/],
    ['too many items', { items: Array.from({ length: 101 }, () => wireEntry) }, /at most 100/],
  ])('rejects %s loudly', (_label, value, message) => {
    expect(() => decodeHistoryPageWire(value)).toThrow(HistoryContractError);
    expect(() => decodeHistoryPageWire(value)).toThrow(message);
  });

  it('rejects a page that repeats a play id and an entry without track id', () => {
    expect(() =>
      mapHistoryPageWire(decodeHistoryPageWire({ items: [wireEntry, wireEntry] })),
    ).toThrow(/duplicate play_id 41/);
    expect(() =>
      mapHistoryPageWire(decodeHistoryPageWire({ items: [{ ...wireEntry, id: ' ' }] })),
    ).toThrow(/must not be empty/);
  });
});

describe('history api requests', () => {
  beforeEach(() => {
    request.mockReset();
  });

  it('requests the first page without cursor or empty search', async () => {
    request.mockResolvedValue({ items: [], next_cursor: null });
    const signal = new AbortController().signal;
    await expect(getHistoryPage({ cursor: null, q: '  ' }, signal)).resolves.toEqual({
      items: [],
      next_cursor: null,
    });
    const [operation, options] = lastCall();
    expect(operation).toBe('get_history_api_me_history_get');
    expect(options.request).toEqual({ query: { limit: HISTORY_PAGE_SIZE } });
    expect(options.signal).toBe(signal);
    expect(options.decode).toBe(decodeHistoryPageWire);
  });

  it('passes the opaque cursor and the search text through untouched', async () => {
    request.mockResolvedValue({ items: [], next_cursor: null });
    await getHistoryPage({ cursor: 'MjAyNi0xMS0zMFQyMDo0MzowMCswMDowMHw0MQ==', q: ' daft ', limit: 20 });
    expect(lastCall()[1].request).toEqual({
      query: { limit: 20, cursor: 'MjAyNi0xMS0zMFQyMDo0MzowMCswMDowMHw0MQ==', q: 'daft' },
    });
  });

  it('refuses invalid paging input before any request', async () => {
    await expect(getHistoryPage({ cursor: '', q: '' })).rejects.toThrow(/cursor/);
    await expect(getHistoryPage({ cursor: null, q: '', limit: 101 })).rejects.toThrow(/page size/);
    expect(request).not.toHaveBeenCalled();
  });

  it('deletes one entry by play id and expects no content', async () => {
    request.mockResolvedValue(undefined);
    await deleteHistoryEntry(41);
    const [operation, options] = lastCall();
    expect(operation).toBe('delete_history_entry_api_me_history__play_id__delete');
    expect(options.request).toEqual({ path: { play_id: 41 } });
    expect(() => options.decode({})).toThrow(/204/);
    await expect(deleteHistoryEntry(0)).rejects.toThrow(/positive/);
  });

  it('deletes a range with UTC ISO bounds and returns the count', async () => {
    request.mockResolvedValue({ deleted: 3 });
    await expect(
      deleteHistoryRange(new Date('2026-12-02T09:00:00Z'), new Date('2026-12-02T10:00:00Z')),
    ).resolves.toBe(3);
    const [operation, options] = lastCall();
    expect(operation).toBe('delete_history_range_api_me_history_delete');
    expect(options.request).toEqual({
      query: { since: '2026-12-02T09:00:00.000Z', until: '2026-12-02T10:00:00.000Z' },
    });
    expect(options.decode({ deleted: 2 })).toEqual({ deleted: 2 });
    expect(() => options.decode({ deleted: -1 })).toThrow(/deleted/);
    await expect(
      deleteHistoryRange(new Date('2026-12-02T10:00:00Z'), new Date('2026-12-02T10:00:00Z')),
    ).rejects.toThrow(/after its start/);
  });
});
