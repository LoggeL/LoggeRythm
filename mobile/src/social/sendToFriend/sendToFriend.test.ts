/* eslint-disable import/first */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  shareTrack: vi.fn(),
  shareAlbum: vi.fn(),
  sharePlaylist: vi.fn(),
}));

vi.mock('../../api/generatedOperationClient', () => ({
  requestGeneratedOperation: mocks.request,
}));
vi.mock('../../share/outboundShare', () => ({
  shareTrack: mocks.shareTrack,
  shareAlbum: mocks.shareAlbum,
  sharePlaylist: mocks.sharePlaylist,
}));

import type { Track } from '../../api/types';
import {
  decodeInbox,
  getInbox,
  markInboxRead,
  markInboxReadAll,
  newestInboxId,
  searchUsers,
  sendItem,
} from './api';
import { buildSendRequest, shareTargetLink } from './shareTarget';

const track: Track = {
  id: '3135556',
  title: 'Harder, Better, Faster, Stronger',
  artist: 'Daft Punk',
  artist_id: '27',
  artists: [{ id: '27', name: 'Daft Punk' }],
  album: 'Discovery',
  album_id: '302127',
  cover: 'https://example.test/cover.jpg',
  duration_sec: 224,
  preview_url: null,
  rank: 0,
  release_date: '',
};

describe('send to friend', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('builds a track request with the full track and a trimmed message', () => {
    expect(buildSendRequest({ kind: 'track', track }, [4, 7], '  Hör mal!  ')).toEqual({
      recipient_ids: [4, 7],
      item_type: 'track',
      item_id: '3135556',
      title: 'Harder, Better, Faster, Stronger',
      subtitle: 'Daft Punk',
      cover_url: 'https://example.test/cover.jpg',
      track,
      message: 'Hör mal!',
    });
    expect(buildSendRequest({ kind: 'track', track }, [4], '   ').message).toBeNull();
  });

  it('builds album and playlist requests and refuses invalid ones loudly', () => {
    const album = buildSendRequest(
      { kind: 'album', albumId: '302127', title: 'Discovery', artist: 'Daft Punk', cover: null },
      [2],
      '',
    );
    expect(album).toMatchObject({ item_type: 'album', item_id: '302127', track: null });
    const playlist = buildSendRequest(
      { kind: 'playlist', playlistId: 12, title: 'Sommer', owner: 'Logge', cover: '/api/covers/12.jpg' },
      [2],
      '',
    );
    expect(playlist).toMatchObject({ item_type: 'playlist', item_id: '12', subtitle: 'Logge' });
    expect(() => buildSendRequest({ kind: 'track', track }, [], '')).toThrow('at least one recipient');
    expect(() =>
      buildSendRequest(
        { kind: 'album', albumId: 'abc', title: 'x', artist: '', cover: null },
        [1],
        '',
      ),
    ).toThrow('invalid id');
  });

  it('keeps sharing the link through the system sheet per item kind', async () => {
    await shareTargetLink({ kind: 'playlist', playlistId: 5, title: 'Mix', owner: '', cover: null });
    expect(mocks.sharePlaylist).toHaveBeenCalledWith(5, 'Mix');
    await shareTargetLink({ kind: 'track', track });
    expect(mocks.shareTrack).toHaveBeenCalledWith(track);
  });

  it('sends through the generated contract operation', async () => {
    mocks.request.mockImplementation(async (_op: string, opts: { decode: (v: unknown) => unknown }) =>
      opts.decode({ sent: 2 }),
    );
    await expect(sendItem(buildSendRequest({ kind: 'track', track }, [1, 2], ''))).resolves.toBe(2);
    expect(mocks.request.mock.calls[0][0]).toBe('send_item_api_inbox_post');
    expect(mocks.request.mock.calls[0][1].request.body.recipient_ids).toEqual([1, 2]);
  });

  it('decodes the inbox strictly and marks items read', async () => {
    const wire = {
      unread_count: 1,
      items: [
        {
          id: 9,
          sender: { id: 3, display_name: 'Alice', avatar_url: null },
          item_type: 'track',
          item_id: track.id,
          title: track.title,
          subtitle: 'Daft Punk',
          cover_url: null,
          track,
          message: 'Hör dir das an!',
          created_at: '2026-12-02T10:00:00Z',
          read: false,
        },
      ],
    };
    mocks.request.mockImplementation(async (_op: string, opts: { decode: (v: unknown) => unknown }) =>
      opts.decode(wire),
    );
    const inbox = await getInbox();
    expect(inbox.unread_count).toBe(1);
    expect(inbox.items[0].track?.id).toBe(track.id);
    expect(inbox.items[0].sender.display_name).toBe('Alice');

    expect(() =>
      decodeInbox({ ...wire, items: [{ ...wire.items[0], track: null }] }),
    ).toThrow('track is required');

    mocks.request.mockImplementation(async (_op: string, opts: { decode: (v: unknown) => unknown }) =>
      opts.decode({ unread_count: 0 }),
    );
    await expect(markInboxRead([9])).resolves.toBe(0);
    await expect(markInboxRead([])).rejects.toThrow('at least one');
  });

  it('marks everything up to the newest listed item read, also beyond the listed page', async () => {
    // Regression: the unread count included items older than the 50 listed ones, which could
    // never be marked read item by item, so the badge stuck.
    mocks.request.mockImplementation(async (_op: string, opts: { decode: (v: unknown) => unknown }) =>
      opts.decode({ unread_count: 1 }),
    );
    expect(newestInboxId([{ id: 4 }, { id: 12 }, { id: 7 }])).toBe(12);
    expect(newestInboxId([])).toBeNull();
    await expect(markInboxReadAll(12)).resolves.toBe(1);
    expect(mocks.request).toHaveBeenCalledWith(
      'mark_inbox_read_all_api_inbox_read_all_post',
      expect.objectContaining({ request: { body: { up_to_id: 12 } } }),
    );
    await expect(markInboxReadAll(0)).rejects.toThrow('positive inbox item id');
  });

  it('searches people with the trimmed query and decodes both follow flags', async () => {
    mocks.request.mockImplementationOnce(
      async (_operation: string, options: { decode: (value: unknown) => unknown }) =>
        options.decode([
          { id: 3, display_name: 'Jörg', avatar_url: null, following: true, follows_you: false },
        ]),
    );
    await expect(searchUsers('  jö  ')).resolves.toEqual([
      { id: 3, display_name: 'Jörg', avatar_url: null, following: true, follows_you: false },
    ]);
    expect(mocks.request).toHaveBeenCalledWith(
      'search_users_api_users_get',
      expect.objectContaining({ request: { query: { q: 'jö' } } }),
    );
    await expect(searchUsers(' x ')).rejects.toThrow('at least 2 characters');
  });
});
