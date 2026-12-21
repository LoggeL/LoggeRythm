import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DaypartMix, Playlist, Track } from '../api/types';
import { currentDaypart } from '../data/daypart';
import { musicQueryClient } from '../data/queryClient';
import { musicQueries } from '../data/queryOptions';
import { strings } from '../localization';
import { mapBrowseTreeToNative } from './nativePlayerPort';
import { clearPlayerNotice, getPlayerNotice, reportPlayerNotice } from './notices';

import {
  attachDownloadedTrack,
  attachMixAutoDownloadedTrack,
  beginPlaylistDownload,
  createEmptyOfflineManifest,
  settlePlaylistDownload,
} from '../offline/model';
import {
  getOfflineSnapshot,
  offlineUriForTrack,
  publishOfflineManifest,
  resetOfflineSnapshot,
} from '../offline/registry';
import {
  BrowseTreePublicationCancelledError,
  PARTIAL_PUBLICATION_WAIT_MS,
  buildOfflineDownloadsBrowseCategory,
  clearBrowseTree,
  daypartMixBrowseItems,
  personalMixBrowseItems,
  playlistBrowseItems,
  publishBrowseTree,
  refreshBrowseTree,
  refreshOfflineBrowseTree,
} from './browseTree';
import { setTvModeOverride } from '../tv/tvEnvironment';

vi.mock('react-native', () => ({
  NativeEventEmitter: class {},
  NativeModules: {},
  Platform: { OS: 'android', isTV: false },
}));

const mocks = vi.hoisted(() => ({
  setBrowseTree: vi.fn(),
  authenticatedHeadersFor: vi.fn(),
  getApiBase: vi.fn(),
  getLikes: vi.fn(),
  getPlaylists: vi.fn(),
  getPlaylistFolders: vi.fn(),
  getPlaylist: vi.fn(),
  getStats: vi.fn(),
  getPersonalMixes: vi.fn(),
  getDaypartMix: vi.fn(),
  getHomeMixes: vi.fn(),
  getReleaseRadar: vi.fn(),
  getMood: vi.fn(),
  connectivityStatus: 'unknown' as 'unknown' | 'online' | 'offline',
}));

vi.mock('./player', () => ({
  default: { setBrowseTree: mocks.setBrowseTree },
}));
vi.mock('../api/client', () => ({
  authenticatedHeadersFor: mocks.authenticatedHeadersFor,
}));
vi.mock('../config', () => ({ getApiBase: mocks.getApiBase }));
vi.mock('../connectivity/store', () => ({
  getConnectivitySnapshot: () => ({ status: mocks.connectivityStatus, showRecovery: false }),
}));
vi.mock('../data/repositories', () => ({
  musicRepository: {
    getLikes: mocks.getLikes,
    getPlaylists: mocks.getPlaylists,
    getPlaylistFolders: mocks.getPlaylistFolders,
    getPlaylist: mocks.getPlaylist,
    getStats: mocks.getStats,
    getPersonalMixes: mocks.getPersonalMixes,
    getDaypartMix: mocks.getDaypartMix,
    getHomeMixes: mocks.getHomeMixes,
    getReleaseRadar: mocks.getReleaseRadar,
    getMood: mocks.getMood,
  },
}));

const track: Track = {
  id: '3135556',
  title: 'Example',
  artist: 'Artist',
  artist_id: '42',
  artists: [
    { id: '42', name: 'Artist' },
    { id: '43', name: 'Guest' },
  ],
  album: 'Album',
  album_id: '302127',
  cover: '',
  duration_sec: 180,
  preview_url: null,
  rank: 0,
  release_date: '',
};

const offlineScope = 'https://music.example.test::user:7';
const offlineDirectory = `file:///data/user/0/top.logge.loggerythm/no_backup/`
  + `loggerythm_explicit_downloads/v1/scopes/${'a'.repeat(64)}/audio/`;
const offlineTime = '2026-07-16T12:00:00.000Z';

/** A Tagesmix for the device's current daypart (the car node refuses another daypart's mix). */
function daypartMix(overrides: Partial<DaypartMix> = {}): DaypartMix {
  const available = overrides.available ?? true;
  const now = currentDaypart(new Date(), Intl.DateTimeFormat().resolvedOptions().timeZone);
  return {
    key: 'daypart',
    title: 'Dein Freitagabend',
    subtitle: available ? 'Mit Artist und mehr' : '',
    cover: '',
    tracks: available ? [track] : [],
    available,
    reason: available ? null : 'Zu wenig Hörverlauf für diese Tageszeit',
    daypart: now.daypart,
    weekday: now.weekday,
    day_class: now.dayClass,
    valid_until: '2026-12-04T22:00:00+01:00',
    ...overrides,
  };
}

function offlinePlaylist(): Playlist {
  return {
    id: 7,
    name: 'Cold duplicates',
    description: 'Exact source snapshot',
    cover_url: 'https://img.example.test/playlist.jpg',
    is_public: false,
    is_owner: true,
    owner_id: 7,
    owner_name: 'Offline owner',
    owner_avatar_url: null,
    is_collaborative: false,
    is_collaborator: false,
    can_edit_tracks: true,
    collaborators: [],
    collaborator_count: 0,
    is_blend: false,
    blend_members: [],
    revision: 0,
    tracks: [
      { ...track, title: 'First captured title', rank: 1 },
      { ...track, id: '3135557', title: 'Failed occurrence', rank: 2 },
      { ...track, title: 'Repeated captured title', rank: 3 },
    ],
  };
}

function seedPartialOfflinePlaylist(): void {
  const source = offlinePlaylist();
  let manifest = beginPlaylistDownload(
    createEmptyOfflineManifest(offlineScope),
    source,
    offlineTime,
  );
  manifest = attachDownloadedTrack(manifest, source.id, source.tracks[0], 4_096, offlineTime);
  manifest = settlePlaylistDownload(manifest, source, offlineTime, [{
    trackId: '3135557',
    code: 'network-timeout',
    retryable: true,
  }]);
  publishOfflineManifest({
    manifest,
    directoryUri: offlineDirectory,
    trackUris: { [track.id]: `${offlineDirectory}${track.id}.mp3` },
    availableDiskBytes: 1_000_000,
  });
}

describe('Android Auto browse-tree publication', () => {
  const published = () => mocks.setBrowseTree.mock.calls.at(-1)![0] as import('./player').BrowseCategory[];
  const category = (id: string) => published().find((row) => row.mediaId === id);
  afterEach(() => clearPlayerNotice());
  beforeEach(async () => {
    await clearBrowseTree();
    resetOfflineSnapshot();
    publishOfflineManifest({
      manifest: createEmptyOfflineManifest(offlineScope),
      directoryUri: offlineDirectory,
      trackUris: {},
      availableDiskBytes: 1_000_000,
    });
    vi.resetAllMocks();
    musicQueryClient.clear();
    const defaults = musicQueryClient.getDefaultOptions();
    musicQueryClient.setDefaultOptions({ ...defaults, queries: { ...defaults.queries, retry: false } });
    mocks.connectivityStatus = 'unknown';
    mocks.getApiBase.mockResolvedValue('https://music.example.test');
    mocks.authenticatedHeadersFor.mockResolvedValue({ Cookie: 'sf_session=test' });
    mocks.getLikes.mockResolvedValue([]);
    mocks.getPlaylists.mockResolvedValue([]);
    mocks.getPlaylistFolders.mockResolvedValue([]);
    mocks.getPlaylist.mockRejectedValue(new Error('getPlaylist should not be called'));
    mocks.getStats.mockResolvedValue({ recent: [] });
    mocks.getPersonalMixes.mockResolvedValue([]);
    mocks.getDaypartMix.mockResolvedValue(daypartMix({ available: false }));
    mocks.getHomeMixes.mockResolvedValue([]);
    mocks.getReleaseRadar.mockResolvedValue([]);
    mocks.getMood.mockResolvedValue([]);
  });

  it('publishes absolute playlist and track covers without fetching a playlist detail', async () => {
    mocks.getPlaylists.mockResolvedValueOnce([{ id: 7, name: 'Night Drive', cover_url: '/api/playlists/7/cover?v=123' }]);
    mocks.getLikes.mockResolvedValueOnce([{ ...track, cover: '/api/tracks/3135556/cover' }]);
    await refreshBrowseTree();
    expect(category('library:playlists')?.items[0]).toMatchObject({
      mediaId: 'catalog:playlist:7', children: [], artworkUrl: 'https://music.example.test/api/playlists/7/cover?v=123',
    });
    expect(category('library:liked')?.items[0].artworkUrl).toBe('https://music.example.test/api/tracks/3135556/cover');
    expect(mocks.getPlaylist).not.toHaveBeenCalled();
  });

  it('resolves downloaded playlist covers from the persisted account without auth or network', () => {
    const playlist = { ...offlinePlaylist(), cover_url: '/api/playlists/7/cover?v=123' };
    let manifest = beginPlaylistDownload(createEmptyOfflineManifest(offlineScope), playlist, offlineTime);
    manifest = attachDownloadedTrack(manifest, playlist.id, playlist.tracks[0], 4096, offlineTime);
    publishOfflineManifest({
      manifest,
      directoryUri: offlineDirectory,
      trackUris: { [track.id]: `${offlineDirectory}${track.id}.mp3` },
      availableDiskBytes: 1_000_000,
    });
    const category = buildOfflineDownloadsBrowseCategory(
      getOfflineSnapshot(), offlineUriForTrack,
      { downloadsTitle: 'Downloads', downloadedProgress: () => 'Downloaded' },
    );
    expect(category?.items[0].artworkUrl)
      .toBe('https://music.example.test/api/playlists/7/cover?v=123');
    expect(() => mapBrowseTreeToNative([category!])).not.toThrow();
    expect(mocks.getApiBase).not.toHaveBeenCalled();
    expect(mocks.authenticatedHeadersFor).not.toHaveBeenCalled();
  });

  it('gives a TV the session credentials but loads no car library', async () => {
    setTvModeOverride(true);
    try {
      await publishBrowseTree();
    } finally {
      setTvModeOverride(null);
    }

    expect(mocks.setBrowseTree).toHaveBeenCalledTimes(1);
    expect(mocks.setBrowseTree).toHaveBeenCalledWith([], expect.objectContaining({
      headers: expect.anything(),
    }));
    expect(mocks.getLikes).not.toHaveBeenCalled();
    expect(mocks.getPlaylists).not.toHaveBeenCalled();
    expect(mocks.getDaypartMix).not.toHaveBeenCalled();
  });

  it('clears only the car-library notice after a successful retry', async () => {
    reportPlayerNotice('bookkeeping', 'auto-library-refresh', 'Auto failed', 'Retry');
    mocks.setBrowseTree.mockRejectedValueOnce(new Error('Native unavailable'));
    await expect(refreshBrowseTree()).rejects.toThrow('Native unavailable');
    expect(getPlayerNotice()?.dedupeKey).toBe('auto-library-refresh');
    await refreshBrowseTree();
    expect(getPlayerNotice()).toBeNull();

    reportPlayerNotice('bookkeeping', 'record-play', 'History failed', 'Retry');
    await refreshBrowseTree();
    expect(getPlayerNotice()?.dedupeKey).toBe('record-play');
  });

  it('builds exact duplicate offline occurrences without auth, network, or cache claims', () => {
    seedPartialOfflinePlaylist();
    const copy = {
      downloadsTitle: 'Downloads',
      downloadedProgress: (downloaded: number, total: number) =>
        `${downloaded} of ${total} downloaded`,
    };
    const category = buildOfflineDownloadsBrowseCategory(
      getOfflineSnapshot(),
      offlineUriForTrack,
      copy,
    );

    expect(category).toMatchObject({
      mediaId: 'library:downloads',
      title: 'Downloads',
      items: [{
        mediaId: 'download-playlist:7',
        title: 'Cold duplicates',
        artist: '2 of 3 downloaded',
        children: [
          {
            mediaId: `download:7:0:${track.id}`,
            title: 'First captured title',
            url: { uri: `${offlineDirectory}${track.id}.mp3` },
            mimeType: 'audio/mpeg',
            extras: {
              radio: false,
              explicitDownload: true,
              track: expect.objectContaining({ title: 'First captured title', rank: 1 }),
            },
          },
          {
            mediaId: `download:7:2:${track.id}`,
            title: 'Repeated captured title',
            url: { uri: `${offlineDirectory}${track.id}.mp3` },
            extras: {
              radio: false,
              explicitDownload: true,
              track: expect.objectContaining({ title: 'Repeated captured title', rank: 3 }),
            },
          },
        ],
      }],
    });
    expect(category?.items[0].children).toHaveLength(2);
    expect(category?.items[0].children?.some(({ title }) => title === 'Failed occurrence'))
      .toBe(false);
    expect(buildOfflineDownloadsBrowseCategory(
      getOfflineSnapshot(),
      offlineUriForTrack,
      copy,
    )).toEqual(category);
    expect(mocks.getApiBase).not.toHaveBeenCalled();
    expect(mocks.authenticatedHeadersFor).not.toHaveBeenCalled();
    expect(mocks.getLikes).not.toHaveBeenCalled();
    expect(mocks.getPlaylists).not.toHaveBeenCalled();
  });

  it('offers kept mixes in Downloads with only their verified offline tracks', () => {
    const manifest = attachMixAutoDownloadedTrack(
      createEmptyOfflineManifest(offlineScope), track, 4096, offlineTime,
    );
    publishOfflineManifest({
      manifest,
      directoryUri: offlineDirectory,
      trackUris: { [track.id]: `${offlineDirectory}${track.id}.mp3` },
      availableDiskBytes: 1_000_000,
    });
    const missing = { ...track, id: '999' };
    const category = buildOfflineDownloadsBrowseCategory(
      getOfflineSnapshot(),
      offlineUriForTrack,
      { downloadsTitle: 'Downloads', offlineMixSubtitle: 'Offline mix', downloadedProgress: () => 'x' },
      [
        { key: 'on-repeat', title: 'On Repeat', subtitle: '', cover: '', tracks: [missing, track] },
        { key: 'weekly', title: 'Weekly', subtitle: '', cover: '', tracks: [missing] },
      ],
    );
    expect(category?.items).toHaveLength(1);
    expect(category?.items[0]).toMatchObject({
      mediaId: 'download-mix:on-repeat',
      title: 'On Repeat',
      artist: 'Offline mix',
      mediaType: 'playlist',
      children: [{
        mediaId: `download-mix:on-repeat:1:${track.id}`,
        url: { uri: `${offlineDirectory}${track.id}.mp3` },
        extras: { explicitDownload: true },
      }],
    });
    expect(() => mapBrowseTreeToNative([category!])).not.toThrow();
  });

  it('rejects a cross-account manifest before resolving any local URI', () => {
    seedPartialOfflinePlaylist();
    const snapshot = getOfflineSnapshot();
    const resolver = vi.fn(() => `${offlineDirectory}${track.id}.mp3`);

    expect(buildOfflineDownloadsBrowseCategory(
      { ...snapshot, scope: 'https://music.example.test::user:8' },
      resolver,
      { downloadsTitle: 'Downloads', downloadedProgress: () => 'unreachable' },
    )).toBeNull();
    expect(resolver).not.toHaveBeenCalled();
  });

  it('publishes only verified downloads on known-offline startup without touching auth', async () => {
    seedPartialOfflinePlaylist();
    mocks.connectivityStatus = 'offline';

    await publishBrowseTree();

    expect(mocks.getApiBase).not.toHaveBeenCalled();
    expect(mocks.authenticatedHeadersFor).not.toHaveBeenCalled();
    expect(mocks.getLikes).not.toHaveBeenCalled();
    expect(mocks.getPlaylists).not.toHaveBeenCalled();
    expect(mocks.setBrowseTree).toHaveBeenCalledExactlyOnceWith([
      expect.objectContaining({
        mediaId: 'library:downloads',
        items: [expect.objectContaining({
          mediaId: 'download-playlist:7',
          children: expect.arrayContaining([
            expect.objectContaining({ url: { uri: `${offlineDirectory}${track.id}.mp3` } }),
          ]),
        })],
      }),
    ]);
  });

  it('prefers verified local offline URIs in Liked/Playlist nodes while keeping non-downloaded tracks online', async () => {
    seedPartialOfflinePlaylist();
    mocks.connectivityStatus = 'online';
    const remoteOnlyTrack: Track = { ...track, id: '999999', title: 'Remote Only' };
    mocks.getLikes.mockResolvedValueOnce([track, remoteOnlyTrack]);

    await publishBrowseTree();

    const categories = mocks.setBrowseTree.mock.calls.at(-1)?.[0];
    expect(categories.map(({ mediaId }: { mediaId: string }) => mediaId)).toEqual([
      'library:home', 'library:liked', 'library:radio',
      'library:downloads',
    ]);
    expect(categories[1].items[0]).toMatchObject({
      url: { uri: `${offlineDirectory}${track.id}.mp3` },
      mimeType: 'audio/mpeg',
      extras: { radio: false, track, explicitDownload: true },
    });
    expect(categories[1].items[1]).toMatchObject({
      url: {
        uri: `https://music.example.test/api/tracks/${remoteOnlyTrack.id}/stream`,
        headers: { Cookie: 'sf_session=test' },
      },
      extras: { radio: false, track: remoteOnlyTrack },
    });
    expect(categories[1].items[1].extras.explicitDownload).toBeUndefined();
    expect(categories[3].items[0].children[0].extras.explicitDownload).toBe(true);
  });

  it('refreshes local Downloads without repeating auth or remote repository reads', async () => {
    seedPartialOfflinePlaylist();
    mocks.connectivityStatus = 'online';
    mocks.getLikes.mockResolvedValueOnce([track]);
    await publishBrowseTree();
    const calls = {
      base: mocks.getApiBase.mock.calls.length,
      auth: mocks.authenticatedHeadersFor.mock.calls.length,
      likes: mocks.getLikes.mock.calls.length,
      playlists: mocks.getPlaylists.mock.calls.length,
    };

    await refreshOfflineBrowseTree();

    expect(mocks.getApiBase).toHaveBeenCalledTimes(calls.base);
    expect(mocks.authenticatedHeadersFor).toHaveBeenCalledTimes(calls.auth);
    expect(mocks.getLikes).toHaveBeenCalledTimes(calls.likes);
    expect(mocks.getPlaylists).toHaveBeenCalledTimes(calls.playlists);
    expect(mocks.setBrowseTree.mock.calls.at(-1)?.[0].map(
      ({ mediaId }: { mediaId: string }) => mediaId,
    )).toEqual(['library:home', 'library:liked', 'library:radio', 'library:downloads']);
  });

  it('rebinds retained Likes, Recent, and mix songs to current ownership on every index commit', async () => {
    seedPartialOfflinePlaylist();
    mocks.getLikes.mockResolvedValueOnce([track]);
    mocks.getStats.mockResolvedValueOnce({ recent: [track] });
    mocks.getPersonalMixes.mockResolvedValueOnce([
      { key: 'on-repeat', title: 'Repeat', subtitle: '', cover: '', tracks: [track] },
    ]);
    await publishBrowseTree();
    const songs = () => [
      category('library:liked')!.items[0],
      category('library:home')!.items[0].children![0],
      category('library:home')!.items[1].children![0],
    ];
    const assertLocal = () => songs().forEach((item) => {
      expect(item.url).toEqual({ uri: offlineUriForTrack(track.id) });
      expect(item.extras?.explicitDownload).toBe(true);
    });
    assertLocal();
    publishOfflineManifest({
      manifest: createEmptyOfflineManifest(offlineScope),
      directoryUri: offlineDirectory,
      trackUris: {},
      availableDiskBytes: 1_000_000,
    });
    await refreshOfflineBrowseTree();
    expect(category('library:downloads')).toBeUndefined();
    expect(mocks.setBrowseTree.mock.calls.at(-1)?.[2]).toBe('catalog:');
    for (const item of songs()) {
      expect(item.url).toEqual({
        uri: `https://music.example.test/api/tracks/${track.id}/stream`,
        headers: { Cookie: 'sf_session=test' },
      });
      expect(item.extras?.explicitDownload).toBeUndefined();
    }
    // A new owner appears during an independent partial library update.
    seedPartialOfflinePlaylist();
    await refreshBrowseTree('playlists');
    assertLocal();
    expect(mocks.getLikes).toHaveBeenCalledOnce();
    expect(mocks.getPersonalMixes).toHaveBeenCalledOnce();
  });

  it.each([999, 1000, 1001, 15001])('publishes the final range of %i likes alongside a large playlist library', async (size) => {
    mocks.getLikes.mockResolvedValueOnce(Array.from({ length: size }, (_, i) => ({ ...track, id: String(i + 1) })));
    mocks.getPlaylists.mockResolvedValueOnce(Array.from({ length: 1_001 }, (_, i) => ({ id: i + 1, name: `List ${i + 1}` })));
    await publishBrowseTree();
    const native = mapBrowseTreeToNative(published());
    const liked = category('library:liked')!.items;
    expect(liked[0].children![0].mediaId).toBe('liked:0:1');
    const start = Math.floor((size - 1) / 100) * 100;
    expect(liked.at(-1)?.mediaId).toBe(`catalog:likes:${start}:${size - start}`);
    expect(category('library:playlists')?.items.at(-1)?.children?.at(-1)?.mediaId).toBe('catalog:playlist:1001');
    expect(category('library:radio')?.items).toHaveLength(4);
    expect(JSON.stringify(native).length).toBeLessThan(2_000_000);
  });

  it('labels categories that exceed the encrypted index budget without displacing other sections', async () => {
    mocks.getPlaylists.mockResolvedValueOnce(Array.from({ length: 6_000 }, (_, i) => ({ id: i + 1, name: `List ${i + 1}` })));
    mocks.getLikes.mockResolvedValueOnce([track]);
    await publishBrowseTree();
    const playlists = category('library:playlists')!;
    const visible = playlists.items.reduce((total, page) => total + page.children!.length, 0);
    expect(visible).toBeGreaterThan(0);
    expect(visible).toBeLessThan(5000);
    expect(playlists.title).toContain(strings.player.autoBrowseLimited(visible, 6000));
    const lastPage = playlists.items.at(-1)!;
    expect(lastPage.title).toBe(strings.player.autoBrowseRange(visible - lastPage.children!.length + 1, visible));
    expect(category('library:liked')?.items).toHaveLength(1);
    expect(category('library:radio')?.items).toHaveLength(4);
    expect(() => mapBrowseTreeToNative(published())).not.toThrow();
  });

  it('publishes local fallback nodes but still reports an unknown-connectivity remote failure', async () => {
    seedPartialOfflinePlaylist();
    mocks.getLikes.mockRejectedValueOnce(new Error('likes endpoint unavailable'));

    await expect(publishBrowseTree()).rejects.toThrow('likes endpoint unavailable');

    expect(category('library:downloads')).toBeDefined();
    expect(category('library:liked')).toBeUndefined();
  });

  it('rejects a directly cancelled publication with an explicit cancellation type', async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(publishBrowseTree(controller.signal)).rejects.toBeInstanceOf(
      BrowseTreePublicationCancelledError,
    );
    expect(mocks.setBrowseTree).not.toHaveBeenCalled();
  });

  it('treats a superseded refresh as expected while the replacement joins its requests', async () => {
    let deliver!: (rows: Track[]) => void;
    mocks.getLikes.mockImplementationOnce(() => new Promise<Track[]>((resolve) => { deliver = resolve; }));

    const superseded = refreshBrowseTree();
    await vi.waitFor(() => expect(mocks.getLikes).toHaveBeenCalledTimes(1));
    const replacement = refreshBrowseTree();
    await expect(superseded).resolves.toBeUndefined();
    deliver([track]);

    await expect(replacement).resolves.toBeUndefined();
    expect(mocks.getLikes).toHaveBeenCalledTimes(1);
    expect(category('library:liked')?.items).toHaveLength(1);
    expect(category('library:radio')).toBeDefined();
  });

  it('cancels an old-account publication before deleting the native tree', async () => {
    mocks.getLikes.mockImplementationOnce(() => new Promise<Track[]>(() => undefined));

    const publishing = refreshBrowseTree();
    await vi.waitFor(() => expect(mocks.getLikes).toHaveBeenCalledTimes(1));
    await clearBrowseTree();

    await expect(publishing).resolves.toBeUndefined();
    expect(mocks.setBrowseTree).toHaveBeenLastCalledWith([]);
  });

  it('still rejects real publication failures', async () => {
    mocks.getLikes.mockRejectedValueOnce(new Error('likes endpoint unavailable'));

    await expect(refreshBrowseTree()).rejects.toThrow('likes endpoint unavailable');
    expect(category('library:radio')).toBeDefined();
  });

  it('publishes what has arrived after a bounded wait and the slow section once it settles', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let deliver!: (rows: Track[]) => void;
    mocks.getLikes.mockImplementationOnce(() => new Promise<Track[]>((resolve) => { deliver = resolve; }));
    mocks.getPlaylists.mockResolvedValueOnce([{ id: 7, name: 'Available' }, { id: 8, name: 'Second' }]);
    try {
      const pending = publishBrowseTree();
      await vi.advanceTimersByTimeAsync(PARTIAL_PUBLICATION_WAIT_MS - 1);
      expect(mocks.setBrowseTree).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1);
      expect(mocks.setBrowseTree).toHaveBeenCalledTimes(2);
      expect(category('library:playlists')?.items).toHaveLength(2);
      expect(category('library:liked')).toBeUndefined();
      expect(mocks.getPlaylist).not.toHaveBeenCalled();
      deliver([track]);
      await pending;
      expect(category('library:liked')?.items).toHaveLength(1);
      expect(mocks.setBrowseTree).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('publishes twice at startup when every section loads quickly', async () => {
    mocks.getLikes.mockResolvedValueOnce([track]);
    mocks.getStats.mockResolvedValueOnce({ recent: [track] });
    await refreshBrowseTree();
    expect(mocks.setBrowseTree).toHaveBeenCalledTimes(2);
  });

  it('publishes one change to a known library once', async () => {
    await refreshBrowseTree();
    mocks.setBrowseTree.mockClear();
    mocks.getLikes.mockResolvedValueOnce([track]);
    await refreshBrowseTree('likes');
    expect(mocks.setBrowseTree).toHaveBeenCalledOnce();
    expect(mocks.setBrowseTree.mock.calls[0][2]).toBe('catalog:likes:');
    expect(category('library:liked')?.items).toHaveLength(1);
  });

  it('drops the native pages of a changed section even when its list fails to load', async () => {
    await refreshBrowseTree();
    mocks.setBrowseTree.mockClear();
    mocks.getLikes.mockRejectedValueOnce(new Error('likes timeout'));
    await expect(refreshBrowseTree('likes')).rejects.toThrow('likes timeout');
    expect(mocks.setBrowseTree).toHaveBeenCalledOnce();
    expect(mocks.setBrowseTree.mock.calls[0][2]).toBe('catalog:likes:');
  });

  it('shares requests with the screens at startup but reloads after a library change', async () => {
    mocks.getLikes.mockResolvedValue([track]);
    const onScreen = musicQueryClient.fetchQuery(musicQueries.likes(offlineScope));
    await refreshBrowseTree();
    await onScreen;
    expect(mocks.getLikes).toHaveBeenCalledTimes(1);

    mocks.getLikes.mockResolvedValue([track, { ...track, id: '2' }]);
    await refreshBrowseTree('likes');
    expect(mocks.getLikes).toHaveBeenCalledTimes(2);
    expect(category('library:liked')?.items).toHaveLength(2);
    expect(musicQueryClient.getQueryData(musicQueries.likes(offlineScope).queryKey)).toHaveLength(2);
  });

  it('retains the last successful index on error and removes deleted playlists after a retry', async () => {
    mocks.getPlaylists.mockResolvedValueOnce([{ id: 7, name: 'Retained' }, { id: 8, name: 'Deleted' }]);
    await refreshBrowseTree();
    mocks.getPlaylists.mockRejectedValueOnce(new Error('index unavailable'));
    await expect(refreshBrowseTree('playlists')).rejects.toThrow('index unavailable');
    expect(category('library:playlists')?.items).toHaveLength(2);
    mocks.getPlaylists.mockResolvedValueOnce([{ id: 7, name: 'Retained' }]);
    await refreshBrowseTree('playlists');
    expect(category('library:playlists')?.items.map((item) => item.mediaId)).toEqual(['catalog:playlist:7']);
    expect(mocks.getLikes).toHaveBeenCalledTimes(1);
    expect(mocks.getStats).toHaveBeenCalledTimes(1);
  });

  it('never treats a missing account scope as permission to retain a previous tree', async () => {
    await publishBrowseTree();
    resetOfflineSnapshot();
    await expect(publishBrowseTree()).rejects.toThrow('active library account');
    await refreshOfflineBrowseTree();
    expect(published()).toEqual([]);
  });

  it('does not announce successful publication before native acknowledgement', async () => {
    let acknowledge!: () => void;
    mocks.setBrowseTree.mockImplementationOnce(() => new Promise<void>((resolve) => {
      acknowledge = resolve;
    }));
    let settled = false;
    const publishing = publishBrowseTree().then(() => { settled = true; });
    await vi.waitFor(() => expect(mocks.setBrowseTree).toHaveBeenCalledOnce());
    expect(settled).toBe(false);
    acknowledge();
    await publishing;
    expect(settled).toBe(true);
  });

  it('preserves newly acknowledged remote nodes during a concurrent download refresh', async () => {
    let acknowledge!: () => void;
    mocks.getLikes.mockResolvedValueOnce([track]);
    mocks.setBrowseTree.mockImplementationOnce(() => new Promise<void>((resolve) => {
      acknowledge = resolve;
    }));
    const publishing = publishBrowseTree();
    await vi.waitFor(() => expect(mocks.setBrowseTree).toHaveBeenCalledOnce());
    const offlineRefresh = refreshOfflineBrowseTree();
    acknowledge();
    await Promise.all([publishing, offlineRefresh]);
    expect(category('library:liked')?.items).toHaveLength(1);
  });

  it('reports native publication failure instead of caching it as a usable remote tree', async () => {
    mocks.getLikes.mockResolvedValueOnce([track]);
    mocks.setBrowseTree.mockRejectedValueOnce(new Error('native browse rejected'));
    await expect(publishBrowseTree()).rejects.toThrow('native browse rejected');
    await refreshOfflineBrowseTree();
    expect(published()).toEqual([]);
  });

  it('encodes stream path segments before publishing native browse items', async () => {
    mocks.getLikes.mockResolvedValueOnce([{ ...track, id: '12/../private?x=1#fragment' }]);

    await publishBrowseTree();

    expect(category('library:liked')?.items[0].url).toEqual({
      uri: 'https://music.example.test/api/tracks/12%2F..%2Fprivate%3Fx%3D1%23fragment/stream',
      headers: { Cookie: 'sf_session=test' },
    });
  });

  it('publishes German category names and keeps playlists browsable before their tracks load', async () => {
    mocks.getLikes.mockResolvedValueOnce([track]);
    mocks.getPlaylists.mockResolvedValueOnce([{ id: 7, name: 'Night Drive' }]);
    await publishBrowseTree();
    expect(published().map((row) => row.title)).toEqual([strings.player.autoHome, strings.player.autoLikedSongs,
      strings.player.autoPlaylists, strings.player.autoRadio]);
    expect(category('library:liked')?.items[0]).toMatchObject({ artist: 'Artist, Guest', extras: { track } });
    expect(category('library:playlists')?.items[0]).toMatchObject({ mediaId: 'catalog:playlist:7', title: 'Night Drive', children: [] });
  });

  it('publishes individual downloaded songs inside library:downloads -> download-songs:all', () => {
    const manifest = createEmptyOfflineManifest(offlineScope);
    manifest.tracks[track.id] = {
      track,
      fileName: `${track.id}.mp3`,
      sizeBytes: 4096,
      ownerPlaylistIds: [],
      individualDownload: true,
      downloadedAt: offlineTime,
    };
    publishOfflineManifest({
      manifest,
      directoryUri: offlineDirectory,
      trackUris: { [track.id]: `${offlineDirectory}${track.id}.mp3` },
      availableDiskBytes: 1_000_000,
    });

    const category = buildOfflineDownloadsBrowseCategory(
      getOfflineSnapshot(),
      offlineUriForTrack,
      {
        downloadsTitle: strings.player.autoDownloads,
        downloadedSongsTitle: strings.player.autoDownloadedSongs,
        downloadedProgress: strings.player.autoDownloadedProgress,
      },
    );

    expect(category).toMatchObject({
      mediaId: 'library:downloads',
      items: [
        {
          mediaId: 'download-songs:all',
          title: strings.player.autoDownloadedSongs,
          children: [
            {
              mediaId: `download-song:0:${track.id}`,
              title: track.title,
              url: { uri: `${offlineDirectory}${track.id}.mp3` },
              mimeType: 'audio/mpeg',
              extras: { explicitDownload: true },
            },
          ],
        },
      ],
    });
  });

  it('lists songs kept only by "Lieblingstitel automatisch offline" in download-songs:all', () => {
    const manifest = createEmptyOfflineManifest(offlineScope);
    manifest.tracks[track.id] = {
      track,
      fileName: `${track.id}.mp3`,
      sizeBytes: 4096,
      ownerPlaylistIds: [],
      individualDownload: false,
      likedAutoDownload: true,
      downloadedAt: offlineTime,
    };
    publishOfflineManifest({
      manifest,
      directoryUri: offlineDirectory,
      trackUris: { [track.id]: `${offlineDirectory}${track.id}.mp3` },
      availableDiskBytes: 1_000_000,
    });

    const category = buildOfflineDownloadsBrowseCategory(
      getOfflineSnapshot(),
      offlineUriForTrack,
      {
        downloadsTitle: strings.player.autoDownloads,
        downloadedSongsTitle: strings.player.autoDownloadedSongs,
        downloadedProgress: strings.player.autoDownloadedProgress,
      },
    );

    expect(category?.items).toHaveLength(1);
    expect(category?.items[0]).toMatchObject({
      mediaId: 'download-songs:all',
      children: [{
        mediaId: `download-song:0:${track.id}`,
        url: { uri: `${offlineDirectory}${track.id}.mp3` },
      }],
    });
  });

  it('publishes recent songs and the native authenticated folder index without loading radio, radar or mixes', async () => {
    mocks.getStats.mockResolvedValueOnce({ recent: [{ ...track, played_at: offlineTime }] });
    await publishBrowseTree();
    const native = mapBrowseTreeToNative(published());
    expect(native.root.children?.[0]).toMatchObject({ id: 'library:home', contentStyleBrowsable: 'grid' });
    expect(category('library:home')?.items.map((item) => item.mediaId)).toEqual([
      'home:recent', 'catalog:mix:weekly', 'catalog:mix:chill', 'catalog:mix:discover', 'catalog:radar',
    ]);
    expect(category('library:radio')?.items).toHaveLength(4);
    expect(native.root.children?.[1]?.children?.[0]).toMatchObject({ id: 'catalog:mood:chill', mediaType: 'radio_station' });
    expect(mocks.setBrowseTree.mock.calls.at(-1)?.[1]).toMatchObject({ origin: 'https://music.example.test', accountScope: 'user:7' });
    for (const fetch of [mocks.getPlaylist, mocks.getHomeMixes, mocks.getReleaseRadar, mocks.getMood]) {
      expect(fetch).not.toHaveBeenCalled();
    }
  });

  it('inlines every personal mix the server returned after recent plays, in server order', async () => {
    mocks.getStats.mockResolvedValueOnce({ recent: [{ ...track, played_at: offlineTime }] });
    mocks.getPersonalMixes.mockResolvedValueOnce([
      { key: 'on-repeat', title: 'Auf Dauerschleife', subtitle: '', cover: '/api/tracks/3135556/cover', tracks: [track] },
      { key: 'forgotten-favorites', title: 'Wiederentdeckt', subtitle: '', cover: '', tracks: [track] },
      { key: 'unheard-cuts', title: 'Ungehört', subtitle: '', cover: '', tracks: [track] },
    ]);
    await publishBrowseTree();
    const home = category('library:home');
    expect(home?.items.map((item) => item.mediaId)).toEqual([
      'home:recent', 'home:personal:on-repeat', 'home:personal:forgotten-favorites', 'home:personal:unheard-cuts',
      'catalog:mix:weekly', 'catalog:mix:chill', 'catalog:mix:discover', 'catalog:radar',
    ]);
    expect(home?.items.map((item) => item.title).slice(1, 3)).toEqual(['Auf Dauerschleife', 'Wiederentdeckt']);
    expect(home?.items[1]).toMatchObject({
      mediaType: 'playlist',
      artworkUrl: 'https://music.example.test/api/tracks/3135556/cover',
      children: [{
        mediaId: `personal:on-repeat:0:${track.id}`,
        url: { uri: `https://music.example.test/api/tracks/${track.id}/stream` },
      }],
    });
    // The whole tree passes the native mapping (unique ids, depth, shapes).
    expect(() => mapBrowseTreeToNative(published())).not.toThrow();
  });

  it('appends the Tagesmix after the personal mixes as home:personal:daypart', async () => {
    mocks.getPersonalMixes.mockResolvedValueOnce([
      { key: 'on-repeat', title: 'Auf Dauerschleife', subtitle: '', cover: '', tracks: [track] },
    ]);
    mocks.getDaypartMix.mockResolvedValueOnce(daypartMix());
    await publishBrowseTree();
    expect(mocks.getDaypartMix).toHaveBeenCalledWith(Intl.DateTimeFormat().resolvedOptions().timeZone, expect.any(AbortSignal));
    const home = category('library:home');
    expect(home?.items.map((item) => item.mediaId)).toEqual([
      'home:personal:on-repeat', 'home:personal:daypart',
      'catalog:mix:weekly', 'catalog:mix:chill', 'catalog:mix:discover', 'catalog:radar',
    ]);
    expect(home?.items[1]).toMatchObject({
      title: 'Dein Freitagabend',
      mediaType: 'playlist',
      children: [{ mediaId: `personal:daypart:0:${track.id}` }],
    });
    expect(() => mapBrowseTreeToNative(published())).not.toThrow();
  });

  it('refetches a Tagesmix the server built for the previous daypart at the boundary', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const zone = vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
      ...new Intl.DateTimeFormat().resolvedOptions(),
      timeZone: 'Europe/Berlin',
    });
    try {
      // 17:00:01 in Berlin on a Friday: the device is in the evening, the server clock still
      // reads 16:59:59 and builds the afternoon mix first.
      vi.setSystemTime(new Date('2026-12-04T16:00:01Z'));
      mocks.getDaypartMix
        .mockResolvedValueOnce(daypartMix({ title: 'Dein Freitagnachmittag', daypart: 'afternoon', weekday: 5 }))
        .mockResolvedValueOnce(daypartMix({ title: 'Dein Freitagabend', daypart: 'evening', weekday: 5 }));
      const published = publishBrowseTree();
      await vi.advanceTimersByTimeAsync(2_000);
      await published;
      expect(mocks.getDaypartMix).toHaveBeenCalledTimes(2);
      expect(category('library:home')?.items.find((item) => item.mediaId === 'home:personal:daypart'))
        .toMatchObject({ title: 'Dein Freitagabend' });
    } finally {
      zone.mockRestore();
      vi.useRealTimers();
    }
  });

  it('gives an unavailable Tagesmix no folder', () => {
    expect(daypartMixBrowseItems(
      daypartMix({ available: false }),
      (row, mediaId) => ({ mediaId, title: row.title }),
      () => undefined,
    )).toEqual([]);
  });

  it('keeps the last Tagesmix and the personal mixes when the Tagesmix fails', async () => {
    mocks.getPersonalMixes.mockResolvedValue([
      { key: 'on-repeat', title: 'Auf Dauerschleife', subtitle: '', cover: '', tracks: [track] },
    ]);
    mocks.getDaypartMix.mockResolvedValueOnce(daypartMix());
    await refreshBrowseTree();
    mocks.getDaypartMix.mockRejectedValueOnce(new Error('daypart mix HTTP 500'));
    await expect(refreshBrowseTree('mixes')).rejects.toThrow('Daypart mix: daypart mix HTTP 500');
    expect(category('library:home')?.items.map((item) => item.mediaId).slice(0, 2)).toEqual([
      'home:personal:on-repeat', 'home:personal:daypart',
    ]);
  });

  it('gives a personal mix the server left out or sent empty no folder', () => {
    const items = personalMixBrowseItems(
      [
        { key: 'forgotten-favorites', title: 'Wiederentdeckt', subtitle: '', cover: '', tracks: [] },
        { key: 'on-repeat', title: 'Auf Dauerschleife', subtitle: '', cover: '', tracks: [track] },
      ],
      (row, mediaId) => ({ mediaId, title: row.title }),
      () => undefined,
    );
    expect(items.map((item) => item.mediaId)).toEqual(['home:personal:on-repeat']);
  });

  it('rejects a personal mix key the server returned twice instead of publishing duplicate ids', () => {
    const shelf = { key: 'on-repeat', title: 'Auf Dauerschleife', subtitle: '', cover: '', tracks: [track] };
    expect(() => personalMixBrowseItems([shelf, shelf], (row, mediaId) => ({ mediaId, title: row.title }), () => undefined))
      .toThrow('Personal mix on-repeat was returned twice');
  });

  it('keeps the last personal mixes and reports the failure when they cannot be loaded', async () => {
    mocks.getPersonalMixes.mockResolvedValueOnce([
      { key: 'on-repeat', title: 'Auf Dauerschleife', subtitle: '', cover: '', tracks: [track] },
    ]);
    await refreshBrowseTree();
    mocks.getPersonalMixes.mockRejectedValueOnce(new Error('personal mixes HTTP 503'));
    await expect(refreshBrowseTree('mixes')).rejects.toThrow('Personal mixes: personal mixes HTTP 503');
    expect(category('library:home')?.items.map((item) => item.mediaId)).toContain('home:personal:on-repeat');
  });

  it('builds playlist folders first with their playlists inside and no top-level duplicates', () => {
    const playlists = [
      { id: 1, name: 'Loose', cover_url: '/covers/1.jpg' },
      { id: 2, name: 'Filed A', cover_url: null },
      { id: 3, name: 'Filed B', cover_url: '/covers/3.jpg' },
      { id: 4, name: 'Other folder', cover_url: null },
    ] as never[];
    const folders = [
      { id: 10, name: 'Roadtrip', position: 0, playlist_ids: [2, 3], created_at: offlineTime },
      { id: 11, name: 'Leer', position: 1, playlist_ids: [], created_at: offlineTime },
      { id: 12, name: 'Sport', position: 2, playlist_ids: [4, 99], created_at: offlineTime },
    ];
    const items = playlistBrowseItems(playlists, folders, (cover) => (cover ? `https://music.example.test${cover}` : undefined));
    expect(items.map((item) => item.mediaId)).toEqual(['playlist-folder:10', 'playlist-folder:12', 'catalog:playlist:1']);
    expect(items[0]).toMatchObject({
      title: 'Roadtrip',
      artist: strings.player.autoFolderPlaylists(2),
      mediaType: 'folder_playlists',
      artworkUrl: 'https://music.example.test/covers/3.jpg',
      children: [
        { mediaId: 'catalog:playlist:2', title: 'Filed A', children: [] },
        { mediaId: 'catalog:playlist:3', title: 'Filed B', children: [] },
      ],
    });
    expect(items[1].children?.map((child) => child.mediaId)).toEqual(['catalog:playlist:4']);
  });

  it('publishes playlist folders inside the Playlists node through the native mapping', async () => {
    mocks.getPlaylists.mockResolvedValueOnce([{ id: 7, name: 'Night Drive' }, { id: 8, name: 'Morning' }]);
    mocks.getPlaylistFolders.mockResolvedValueOnce([
      { id: 3, name: 'Pendeln', position: 0, playlist_ids: [8], created_at: offlineTime },
    ]);
    await publishBrowseTree();
    expect(category('library:playlists')?.items.map((item) => item.mediaId)).toEqual(['playlist-folder:3', 'catalog:playlist:7']);
    const native = mapBrowseTreeToNative(published());
    const playlistsNode = native.root.children?.find((node) => node.id === 'library:playlists');
    expect(playlistsNode?.children?.[0]?.children?.[0]).toMatchObject({ id: 'catalog:playlist:8' });
    expect(mocks.getPlaylistFolders).toHaveBeenCalledOnce();
  });

  it('reports a folder load failure instead of publishing an empty or unfiled Playlists node', async () => {
    mocks.getPlaylists.mockResolvedValue([{ id: 7, name: 'Night Drive' }, { id: 8, name: 'Morning' }]);
    mocks.getPlaylistFolders.mockResolvedValueOnce([
      { id: 3, name: 'Pendeln', position: 0, playlist_ids: [8], created_at: offlineTime },
    ]);
    await refreshBrowseTree();
    mocks.getPlaylistFolders.mockRejectedValueOnce(new Error('folders HTTP 500'));
    await expect(refreshBrowseTree('playlists')).rejects.toThrow('Playlists: folders HTTP 500');
    expect(category('library:playlists')?.items.map((item) => item.mediaId)).toEqual(['playlist-folder:3', 'catalog:playlist:7']);
  });

  it('publishes no Playlists node at all when the first folder load fails', async () => {
    mocks.getPlaylists.mockResolvedValueOnce([{ id: 7, name: 'Night Drive' }]);
    mocks.getPlaylistFolders.mockRejectedValueOnce(new Error('folders HTTP 500'));
    await expect(publishBrowseTree()).rejects.toThrow('folders HTTP 500');
    expect(category('library:playlists')).toBeUndefined();
  });

  it('reports independent index failures while keeping healthy categories', async () => {
    mocks.getLikes.mockResolvedValueOnce([track]);
    mocks.getPlaylists.mockRejectedValueOnce(new Error('playlists timeout'));
    mocks.getStats.mockRejectedValueOnce(new Error('stats HTTP 503'));
    const message = await publishBrowseTree().then(() => '', (error: Error) => error.message);
    expect(message).toContain('playlists timeout');
    expect(message).toContain('stats HTTP 503');
    expect(category('library:liked')?.items).toHaveLength(1);
  });
});
