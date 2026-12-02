import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '../api/types';
import {
  decodeHiddenItem,
  decodeHiddenItems,
  getHiddenItems,
  hiddenArtistTarget,
  hiddenTrackTarget,
  hideItem,
  unhideItem,
} from './api';
import { hideableId } from './ids';

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
}));

vi.mock('../api/generatedOperationClient', () => ({
  requestGeneratedOperation: mocks.request,
}));

const WIRE = {
  kind: 'track',
  id: '100',
  title: 'Midnight Signal',
  subtitle: 'Primary Artist',
  cover: null,
  hidden_at: '2026-12-01T10:00:00Z',
};

const track: Track = {
  id: '42',
  title: 'Midnight Signal',
  artist: 'Primary Artist',
  artist_id: 7,
  artists: [{ id: 7, name: 'Primary Artist' }, { id: 8, name: 'Feature' }],
  album: 'Parity',
  album_id: '9',
  cover: 'https://cdn.example.test/42.jpg',
  duration_sec: 185,
  preview_url: null,
  rank: 0,
  release_date: '',
};

describe('hidden item decoders', () => {
  it('decodes the server list', () => {
    expect(decodeHiddenItems([WIRE, { ...WIRE, kind: 'artist', id: '7', subtitle: '', cover: 'x' }]))
      .toEqual([WIRE, { ...WIRE, kind: 'artist', id: '7', subtitle: '', cover: 'x' }]);
  });

  it.each([
    [{ ...WIRE, kind: 'album' }, 'HiddenItem.kind must be one of: track, artist'],
    [{ ...WIRE, id: '' }, 'HiddenItem.id must not be empty'],
    [{ ...WIRE, title: 7 }, 'HiddenItem.title must be a string'],
    [{ ...WIRE, subtitle: undefined }, 'HiddenItem.subtitle must be a string'],
    [{ ...WIRE, cover: 3 }, 'HiddenItem.cover must be a string'],
    [{ ...WIRE, hidden_at: 'gestern' }, 'HiddenItem.hidden_at must be an ISO date-time'],
    [[], 'HiddenItem must be an object'],
  ])('rejects a malformed item loudly: %j', (value, message) => {
    expect(() => decodeHiddenItem(value)).toThrow(message);
  });

  it('names the failing index of a list', () => {
    expect(() => decodeHiddenItems([WIRE, { ...WIRE, kind: 'x' }])).toThrow('HiddenItems[1].kind');
    expect(() => decodeHiddenItems({ items: [] })).toThrow('HiddenItems must be an array');
  });
});

describe('hide targets', () => {
  it('snapshots a track and its primary artist', () => {
    expect(hiddenTrackTarget(track)).toEqual({
      kind: 'track',
      id: '42',
      title: 'Midnight Signal',
      subtitle: 'Primary Artist',
      cover: 'https://cdn.example.test/42.jpg',
    });
    expect(hiddenArtistTarget(track)).toEqual({
      kind: 'artist', id: '7', title: 'Primary Artist', subtitle: '', cover: null,
    });
  });

  it('refuses tracks without a hideable id instead of guessing', () => {
    expect(() => hiddenTrackTarget({ ...track, id: 'local:a.mp3' })).toThrow('no id that can be hidden');
    expect(() => hiddenArtistTarget({ ...track, artist_id: '' })).toThrow('no primary artist id');
    expect(hideableId(0)).toBeNull();
    expect(hideableId('1'.repeat(33))).toBeNull();
    expect(hideableId(' 12 ')).toBe('12');
  });
});

describe('hidden API calls', () => {
  beforeEach(() => {
    mocks.request.mockReset();
  });

  it('lists through the generated operation and returns the decoded items', async () => {
    mocks.request.mockImplementation(async (_id: string, options: { decode: (v: unknown) => unknown }) =>
      options.decode([WIRE]));
    await expect(getHiddenItems()).resolves.toEqual([WIRE]);
    expect(mocks.request.mock.calls[0][0]).toBe('list_hidden_api_me_hidden_get');
  });

  it('fails the list loudly on a malformed body', async () => {
    mocks.request.mockImplementation(async (_id: string, options: { decode: (v: unknown) => unknown }) =>
      options.decode([{ ...WIRE, kind: 'album' }]));
    await expect(getHiddenItems()).rejects.toThrow('HiddenItems[0].kind');
  });

  it('hides and unhides with the kind and id in the path', async () => {
    mocks.request.mockResolvedValue(undefined);
    await hideItem(hiddenTrackTarget(track));
    await unhideItem('artist', '7');
    expect(mocks.request.mock.calls[0][0]).toBe('hide_item_api_me_hidden__kind___item_id__put');
    expect(mocks.request.mock.calls[0][1].request).toEqual({
      path: { kind: 'track', item_id: '42' },
      body: { title: 'Midnight Signal', subtitle: 'Primary Artist', cover: 'https://cdn.example.test/42.jpg' },
    });
    expect(mocks.request.mock.calls[1][0]).toBe('unhide_item_api_me_hidden__kind___item_id__delete');
    expect(mocks.request.mock.calls[1][1].request).toEqual({ path: { kind: 'artist', item_id: '7' } });
    expect(() => mocks.request.mock.calls[1][1].decode({ unexpected: true })).toThrow('empty 204');
  });
});
