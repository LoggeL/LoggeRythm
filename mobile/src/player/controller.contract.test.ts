import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Event, RepeatMode, type MediaItem } from './player';
import type { Track } from '../api/types';
import type { AuthenticatedRequestAuthority } from '../api/client';
import {
  addToQueue,
  cycleRepeat,
  handleBackgroundPlaybackEvent,
  isContextShuffleEnabled,
  playNext,
  playSmartShuffle,
  playTrackRow,
  playTrackWithRadio,
  playTracks,
  prepareRadioPlaybackCompletionItems,
  prev,
  resetControllerState,
  setPlaybackEventDrainerForTests,
  toggleShuffle,
  TrackRadioError,
} from './controller';
import type { RadioPlaybackEvent } from './playbackEventJournal';
import { isRecommendationQueueItem } from '../hidden/playback';
import { mediaItemUsesExplicitDownload } from './mediaItem';
import {
  queueContextOf,
  queueIsRadioSeedOf,
  queueIsRecommendationOf,
  queueOriginOf,
  queueOriginalContextOrderOf,
  queueStableIdOf,
  withQueueOrigin,
  withQueueProductMetadata,
  withQueueRecommendation,
} from './queueContract';

const mocks = vi.hoisted(() => ({
  queue: [] as MediaItem[],
  activeIndex: null as number | null,
  position: 0,
  playing: false,
  shuffle: false,
  repeatMode: undefined as unknown as RepeatMode,
  autoRadio: false,
  isAutoRadioEnabled: vi.fn(),
  getQueue: vi.fn(),
  getActiveMediaItem: vi.fn(),
  getActiveMediaItemIndex: vi.fn(),
  startQueue: vi.fn(),
  activeConnectRouter: vi.fn(),
  replaceMediaItem: vi.fn(),
  insertMediaItem: vi.fn(),
  addMediaItem: vi.fn(),
  addMediaItems: vi.fn(),
  play: vi.fn(),
  pause: vi.fn(),
  isPlaying: vi.fn(),
  getProgress: vi.fn(),
  seekTo: vi.fn(),
  skipToPrevious: vi.fn(),
  isShuffleEnabled: vi.fn(),
  setShuffleEnabled: vi.fn(),
  moveMediaItem: vi.fn(),
  reorderUpcomingItems: vi.fn(),
  getRepeatMode: vi.fn(),
  setRepeatMode: vi.fn(),
  setQueuePersistenceState: vi.fn(),
  getApiBase: vi.fn(),
  authenticatedHeadersFor: vi.fn(),
  offlineUriForTrack: vi.fn(),
  getRadio: vi.fn(),
  recordPlay: vi.fn(),
  invalidateListeningStats: vi.fn(),
  getQueryData: vi.fn(),
  clearPlayerError: vi.fn(),
  drainPlaybackEvents: vi.fn(),
  mapMediaItemToNativeQueueItem: vi.fn(),
}));

vi.mock('./player', async () => {
  const { Event, RepeatMode } = await import('./playerPort');
  return {
    default: {
      getQueue: mocks.getQueue,
      getActiveMediaItem: mocks.getActiveMediaItem,
      getActiveMediaItemIndex: mocks.getActiveMediaItemIndex,
      startQueue: mocks.startQueue,
      replaceMediaItem: mocks.replaceMediaItem,
      insertMediaItem: mocks.insertMediaItem,
      addMediaItem: mocks.addMediaItem,
      addMediaItems: mocks.addMediaItems,
      play: mocks.play,
      pause: mocks.pause,
      isPlaying: mocks.isPlaying,
      getProgress: mocks.getProgress,
      seekTo: mocks.seekTo,
      skipToPrevious: mocks.skipToPrevious,
      isShuffleEnabled: mocks.isShuffleEnabled,
      setShuffleEnabled: mocks.setShuffleEnabled,
      moveMediaItem: mocks.moveMediaItem,
      reorderUpcomingItems: mocks.reorderUpcomingItems,
      getRepeatMode: mocks.getRepeatMode,
      setRepeatMode: mocks.setRepeatMode,
      setQueuePersistenceState: mocks.setQueuePersistenceState,
      isAutoRadioEnabled: mocks.isAutoRadioEnabled,
    },
    Event,
    RepeatMode,
    mapMediaItemToNativeQueueItem: mocks.mapMediaItemToNativeQueueItem,
  };
});
vi.mock('../connect/activeConnect', () => ({ activeConnectRouter: mocks.activeConnectRouter }));
vi.mock('../config', () => ({ getApiBase: mocks.getApiBase }));
vi.mock('../api/client', () => ({
  authenticatedHeadersFor: mocks.authenticatedHeadersFor,
  authoritativeSessionInvalidationFor: vi.fn(() => null),
  captureAuthenticatedRequestAuthority: vi.fn(),
  isAuthenticatedRequestAuthorityError: vi.fn(() => false),
}));
vi.mock('../offline/registry', () => ({ offlineUriForTrack: mocks.offlineUriForTrack }));
vi.mock('../data/queryClient', () => ({
  invalidateListeningStats: mocks.invalidateListeningStats,
  musicQueryClient: { getQueryData: mocks.getQueryData },
}));
vi.mock('../data/repositories', () => ({
  musicRepository: {
    getRadio: mocks.getRadio,
    recordPlay: mocks.recordPlay,
    preloadTrack: vi.fn(),
  },
}));
vi.mock('./errors', () => ({
  clearPlayerError: mocks.clearPlayerError,
  reportPlayerError: vi.fn(),
  UserFacingPlayerError: Error,
}));

function track(id: string): Track {
  return {
    id,
    title: `Track ${id}`,
    artist: 'Contract Artist',
    artist_id: '10',
    artists: [{ id: '10', name: 'Contract Artist' }],
    album: 'Contract Album',
    album_id: '20',
    cover: '',
    duration_sec: 180,
    preview_url: null,
    rank: 1,
    release_date: '2026-07-15',
  };
}

function explicitUri(id: string): string {
  return `file:///data/user/0/top.logge.loggerythm/no_backup/loggerythm_explicit_downloads/v1/scopes/${'a'.repeat(64)}/audio/${id}.mp3`;
}

function media(id: string, origin: 'manual' | 'context' = 'context', radio = false): MediaItem {
  const value = track(id);
  return withQueueOrigin(
    {
      mediaId: `fixture:${id}`,
      url: `https://music.test/api/tracks/${id}/stream`,
      title: value.title,
      extras: { track: value, radio },
    },
    origin,
  );
}

const ids = () => mocks.queue.map((item) => (item.extras?.track as Track).id);

function radioJournalEvent(item: MediaItem, generation = 33): RadioPlaybackEvent {
  const value = item.extras?.track as Track;
  return {
    schemaVersion: 1,
    eventId: '123e4567-e89b-42d3-a456-426614174002',
    type: 'RADIO',
    createdAtMs: 1_784_230_000_000,
    attempt: 0,
    track: {
      id: value.id,
      title: value.title,
      artist: value.artist,
      artistId: value.artist_id,
      artists: value.artists,
      album: value.album,
      albumId: value.album_id,
      durationSec: value.duration_sec,
      rank: value.rank,
      releaseDate: value.release_date,
    },
    activeMediaId: item.mediaId!,
    queueGeneration: generation,
  };
}

describe('controller Phase-0 queue contract', () => {
  let restorePlaybackEventDrainer = (): void => undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.queue = [];
    mocks.activeIndex = null;
    mocks.position = 0;
    mocks.playing = false;
    mocks.shuffle = false;
    mocks.repeatMode = RepeatMode.Off;
    mocks.autoRadio = false;
    mocks.isAutoRadioEnabled.mockImplementation(() => mocks.autoRadio);
    mocks.getQueue.mockImplementation(() => [...mocks.queue]);
    mocks.getActiveMediaItem.mockImplementation(() =>
      mocks.activeIndex === null ? null : (mocks.queue[mocks.activeIndex] ?? null),
    );
    mocks.getActiveMediaItemIndex.mockImplementation(() => mocks.activeIndex);
    mocks.activeConnectRouter.mockReturnValue(null);
    mocks.startQueue.mockImplementation(async (items: MediaItem[], index: number) => {
      mocks.queue = [...items];
      mocks.activeIndex = index;
      mocks.playing = true;
    });
    mocks.replaceMediaItem.mockImplementation((index: number, item: MediaItem) => { mocks.queue[index] = item; });
    mocks.insertMediaItem.mockImplementation((index: number, item: MediaItem) => {
      mocks.queue.splice(index, 0, item);
    });
    mocks.addMediaItem.mockImplementation((item: MediaItem) => mocks.queue.push(item));
    mocks.addMediaItems.mockImplementation((items: MediaItem[]) => mocks.queue.push(...items));
    mocks.play.mockImplementation(() => {
      mocks.playing = true;
    });
    mocks.pause.mockImplementation(() => {
      mocks.playing = false;
    });
    mocks.isPlaying.mockImplementation(() => mocks.playing);
    mocks.getProgress.mockImplementation(() => ({
      position: mocks.position,
      duration: 180,
      buffered: 180,
      cached: 180,
    }));
    mocks.seekTo.mockImplementation((position: number) => {
      mocks.position = position;
    });
    mocks.skipToPrevious.mockImplementation(() => {
      if (mocks.activeIndex !== null && mocks.activeIndex > 0) mocks.activeIndex -= 1;
    });
    mocks.isShuffleEnabled.mockImplementation(() => mocks.shuffle);
    mocks.setShuffleEnabled.mockImplementation((enabled: boolean) => {
      mocks.shuffle = enabled;
    });
    mocks.moveMediaItem.mockImplementation((fromIndex: number, toIndex: number) => {
      const [moved] = mocks.queue.splice(fromIndex, 1);
      if (moved) mocks.queue.splice(toIndex, 0, moved);
    });
    mocks.reorderUpcomingItems.mockImplementation(async (ids: readonly string[]) => {
      const head = mocks.queue.splice(0, (mocks.activeIndex ?? -1) + 1);
      const upcoming = new Map(mocks.queue.map((entry) => [entry.mediaId, entry]));
      mocks.queue.splice(0, mocks.queue.length, ...head, ...ids.map((id) => upcoming.get(id)!));
    });
    mocks.getRepeatMode.mockImplementation(() => mocks.repeatMode);
    mocks.setRepeatMode.mockImplementation((mode: RepeatMode) => {
      mocks.repeatMode = mode;
    });
    mocks.getApiBase.mockResolvedValue('https://music.test');
    mocks.authenticatedHeadersFor.mockResolvedValue({ Cookie: 'sf_session=test' });
    mocks.offlineUriForTrack.mockReturnValue(null);
    mocks.getRadio.mockResolvedValue([]);
    mocks.recordPlay.mockResolvedValue(undefined);
    mocks.invalidateListeningStats.mockResolvedValue(undefined);
    mocks.drainPlaybackEvents.mockResolvedValue({ claimed: 0, completed: 0, retried: 0 });
    mocks.mapMediaItemToNativeQueueItem.mockImplementation((item: MediaItem) => {
      const source = typeof item.url === 'object' && item.url !== null
        ? String(item.url.uri)
        : String(item.url);
      return {
        id: item.mediaId!,
        url: source,
        title: item.title,
        extras: item.extras,
      };
    });
    restorePlaybackEventDrainer = setPlaybackEventDrainerForTests({
      drain: mocks.drainPlaybackEvents,
    });
    resetControllerState();
  });

  afterEach(() => {
    restorePlaybackEventDrainer();
    vi.restoreAllMocks();
  });

  it('creates context queues with authenticated media and starts at the requested index', async () => {
    await playTracks([track('a'), track('b'), track('c')], 1, {
      context: { type: 'playlist', id: 'playlist-42', label: 'Road-trip mix' },
    });

    expect(ids()).toEqual(['a', 'b', 'c']);
    expect(mocks.activeIndex).toBe(1);
    expect(mocks.queue.map(queueOriginOf)).toEqual(['context', 'context', 'context']);
    expect(mocks.queue.map(queueContextOf)).toEqual([
      { type: 'playlist', id: 'playlist-42', label: 'Road-trip mix' },
      { type: 'playlist', id: 'playlist-42', label: 'Road-trip mix' },
      { type: 'playlist', id: 'playlist-42', label: 'Road-trip mix' },
    ]);
    expect(mocks.queue[0].url).toEqual({
      uri: 'https://music.test/api/tracks/a/stream',
      headers: { Cookie: 'sf_session=test' },
    });
    expect(mocks.startQueue).toHaveBeenCalledOnce();
    expect(mocks.play).not.toHaveBeenCalled();
  });

  it('starts fresh shuffle at zero with all other occurrences ahead and restores canonical order', async () => {
    vi.spyOn(Math, 'random').mockReturnValueOnce(0.99999).mockReturnValue(0);
    const tracks = [track('a'), track('b'), track('a'), track('last')];
    await playTracks(tracks, 0, {
      context: { type: 'album', id: '20', label: 'Contract Album' },
      shuffleAll: true,
    });

    expect(mocks.activeIndex).toBe(0);
    expect(ids()).toEqual(['last', 'b', 'a', 'a']);
    expect(mocks.queue.map(queueOriginalContextOrderOf)).toEqual([3, 1, 2, 0]);
    expect(new Set(mocks.queue.map(queueStableIdOf)).size).toBe(4);
    expect(mocks.queue[0].extras?.albumPosition).toEqual({ albumId: '20', index: 3 });
    expect(isContextShuffleEnabled()).toBe(true);
    expect(mocks.setQueuePersistenceState).toHaveBeenLastCalledWith({
      contextShuffleEnabled: true,
      contextShuffleRestoreOrder: [3, 1, 2].map((i) => queueStableIdOf(mocks.queue[i])),
    });
    await expect(toggleShuffle()).resolves.toBe(false);
    expect(ids()).toEqual(['last', 'a', 'b', 'a']);
    expect(mocks.queue.map(queueOriginalContextOrderOf)).toEqual([3, 0, 1, 2]);
    expect(tracks.map((t) => t.id)).toEqual(['a', 'b', 'a', 'last']);
  });

  it('keeps strict offline shuffle on this device and maps each occurrence to its own file', async () => {
    const sendCommand = vi.fn();
    mocks.activeConnectRouter.mockReturnValue({ isControllingRemote: () => true, sendCommand });
    mocks.offlineUriForTrack.mockImplementation((id: string) => explicitUri(id));
    vi.spyOn(Math, 'random').mockReturnValue(0.99999);
    await playTracks([track('a'), track('b'), track('c')], 0, {
      context: { type: 'playlist', id: '41', label: 'Offline playlist' },
      requireExplicitDownloads: true,
      shuffleAll: true,
    });
    expect(mocks.queue.map((item) => item.url)).toEqual([
      { uri: explicitUri('c') }, { uri: explicitUri('a') }, { uri: explicitUri('b') },
    ]);
    expect(mocks.activeIndex).toBe(0);
    expect(mocks.authenticatedHeadersFor).not.toHaveBeenCalled();
    expect(sendCommand).not.toHaveBeenCalled();
  });

  it('preserves the paused old queue and its shuffle settings when native rejects a start', async () => {
    const context = { type: 'playlist' as const, id: '41', label: 'Original' };
    await playTracks([track('old')], 0, { context, shuffleAll: true });
    mocks.playing = false;
    mocks.setQueuePersistenceState.mockClear();
    mocks.startQueue.mockRejectedValueOnce(new Error('queue rejected'));

    await expect(playTracks([track('new')], 0, { context })).rejects.toThrow('queue rejected');
    expect(ids()).toEqual(['old']);
    expect(mocks.playing).toBe(false);
    expect(mocks.play).not.toHaveBeenCalled();
    expect(isContextShuffleEnabled()).toBe(true);
    expect(mocks.setQueuePersistenceState).not.toHaveBeenCalled();
  });

  it.each([false, true])('pins shuffle to the remote device after acknowledgement with a local queue = %s', async (paused) => {
    if (paused) {
      mocks.queue = [media('paused')];
      mocks.activeIndex = 0;
    }
    let accept!: () => void;
    const sendCommand = vi.fn().mockReturnValueOnce(new Promise<void>((resolve) => { accept = resolve; }));
    mocks.activeConnectRouter.mockReturnValue({
      isControllingRemote: () => true,
      activeDevice: () => ({ device_id: 'speaker' }),
      sendCommand,
    });
    vi.spyOn(Math, 'random').mockReturnValue(0.99999);
    const tracks = [track('a'), track('b'), track('last')];
    const started = playTracks(tracks, 0, {
      context: { type: 'album', id: '20', label: 'Album' },
      shuffleAll: true,
    });
    expect(sendCommand.mock.calls).toEqual([['play_tracks', {
      tracks: [tracks[2], tracks[0], tracks[1]], start_index: 0, queue_context: 'Album',
    }, 'speaker']]);
    accept();
    await started;
    expect(sendCommand).toHaveBeenCalledTimes(2);
    expect(sendCommand).toHaveBeenLastCalledWith('set_shuffle', { shuffle: true }, 'speaker');
    expect(mocks.startQueue).not.toHaveBeenCalled();
    expect(mocks.setQueuePersistenceState).not.toHaveBeenCalled();
    expect(mocks.getQueue).not.toHaveBeenCalled();
    expect(ids()).toEqual(paused ? ['paused'] : []);
    expect(mocks.playing).toBe(false);
  });

  it.each(['reject', 'transfer'])('never shuffles the wrong remote queue after %s', async (reason) => {
    const activeDevice = vi.fn().mockReturnValueOnce({ device_id: 'speaker' }).mockReturnValue({ device_id: 'tv' });
    const sendCommand = vi.fn();
    if (reason === 'reject') sendCommand.mockRejectedValueOnce(new Error('Queue denied'));
    mocks.activeConnectRouter.mockReturnValue({ isControllingRemote: () => true, activeDevice, sendCommand });
    await expect(playTracks([track('a')], 0, {
      context: { type: 'album', id: '20', label: 'Album' },
      shuffleAll: true,
    })).rejects.toThrow(reason === 'reject' ? 'Queue denied' : 'active Connect device changed');
    expect(sendCommand).toHaveBeenCalledOnce();
    expect(mocks.startQueue).not.toHaveBeenCalled();
    expect(mocks.setQueuePersistenceState).not.toHaveBeenCalled();
  });

  it('tags album queue items with their album position for gapless album playback', async () => {
    const foreign = { ...track('guest'), album_id: '99' };
    await playTracks([track('a'), track('b'), foreign], 0, {
      context: { type: 'album', id: '20', label: 'Contract Album' },
    });
    expect(mocks.queue.map((item) => item.extras?.albumPosition)).toEqual([
      { albumId: '20', index: 0 },
      { albumId: '20', index: 1 },
      undefined,
    ]);

    await playTracks([track('a'), track('b')], 0, {
      context: { type: 'playlist', id: 'playlist-42', label: 'Road-trip mix' },
    });
    expect(mocks.queue.map((item) => item.extras?.albumPosition)).toEqual([undefined, undefined]);
  });

  it('starts a wholly explicit-download queue without auth or compatibility preflight', async () => {
    mocks.offlineUriForTrack.mockImplementation((id: string) => explicitUri(id));

    await playTracks([track('a'), track('b'), track('c')], 1, {
      context: { type: 'playlist', id: 'offline-42', label: 'Offline mix' },
    });

    expect(mocks.getApiBase).not.toHaveBeenCalled();
    expect(mocks.authenticatedHeadersFor).not.toHaveBeenCalled();
    expect(mocks.queue.map((item) => item.url)).toEqual([
      { uri: explicitUri('a') },
      { uri: explicitUri('b') },
      { uri: explicitUri('c') },
    ]);
    expect(mocks.queue.every(mediaItemUsesExplicitDownload)).toBe(true);
    expect(mocks.queue.map(queueOriginOf)).toEqual(['context', 'context', 'context']);
    expect(mocks.activeIndex).toBe(1);
  });

  it('assembles a required-explicit queue locally without crossing the network boundary', async () => {
    mocks.offlineUriForTrack.mockImplementation((id: string) => explicitUri(id));

    await playTracks([track('a'), track('b'), track('a')], 2, {
      context: { type: 'playlist', id: 'offline-only-42', label: 'Offline only' },
      requireExplicitDownloads: true,
    });

    expect(mocks.offlineUriForTrack.mock.calls.map(([id]) => id)).toEqual(['a', 'b', 'a']);
    expect(mocks.getApiBase).not.toHaveBeenCalled();
    expect(mocks.authenticatedHeadersFor).not.toHaveBeenCalled();
    expect(mocks.queue.map((item) => item.url)).toEqual([
      { uri: explicitUri('a') },
      { uri: explicitUri('b') },
      { uri: explicitUri('a') },
    ]);
    expect(mocks.queue.every(mediaItemUsesExplicitDownload)).toBe(true);
    expect(mocks.activeIndex).toBe(2);
  });

  it('fails closed when the registry is cleared immediately before required-explicit playback', async () => {
    const staleSelection = [track('local'), track('removed')];
    mocks.queue = [media('existing')];
    mocks.activeIndex = 0;

    // The caller selected a playlist while both files were present. Removal
    // wins immediately before the controller assembles the native queue.
    mocks.offlineUriForTrack.mockImplementation((id: string) => explicitUri(id));
    expect(staleSelection.every((value) => mocks.offlineUriForTrack(value.id) !== null)).toBe(true);
    mocks.offlineUriForTrack.mockClear();
    mocks.offlineUriForTrack.mockImplementation((id: string) =>
      id === 'removed' ? null : explicitUri(id),
    );

    await expect(
      playTracks(staleSelection, 0, {
        context: { type: 'playlist', id: 'offline-only-removed', label: 'Stale offline' },
        requireExplicitDownloads: true,
      }),
    ).rejects.toThrow(
      'Offline-only playback requires a verified explicit download for every selected track',
    );

    expect(mocks.offlineUriForTrack.mock.calls.map(([id]) => id)).toEqual([
      'local',
      'removed',
    ]);
    expect(mocks.getApiBase).not.toHaveBeenCalled();
    expect(mocks.authenticatedHeadersFor).not.toHaveBeenCalled();
    expect(mocks.startQueue).not.toHaveBeenCalled();
    expect(mocks.play).not.toHaveBeenCalled();
    expect(ids()).toEqual(['existing']);
    expect(mocks.activeIndex).toBe(0);
  });

  it('authenticates once for only the remote members of a hybrid queue', async () => {
    mocks.offlineUriForTrack.mockImplementation((id: string) =>
      id === 'local' ? explicitUri(id) : null,
    );

    await playTracks([track('local'), track('remote-1'), track('remote-2')], 0, {
      context: { type: 'playlist', id: 'hybrid-42', label: 'Hybrid mix' },
    });

    expect(mocks.getApiBase).toHaveBeenCalledOnce();
    expect(mocks.authenticatedHeadersFor).toHaveBeenCalledOnce();
    expect(mocks.queue[0].url).toEqual({ uri: explicitUri('local') });
    expect(mocks.queue.slice(1).map((item) => item.url)).toEqual([
      {
        uri: 'https://music.test/api/tracks/remote-1/stream',
        headers: { Cookie: 'sf_session=test' },
      },
      {
        uri: 'https://music.test/api/tracks/remote-2/stream',
        headers: { Cookie: 'sf_session=test' },
      },
    ]);
    expect(mocks.queue.map(mediaItemUsesExplicitDownload)).toEqual([true, false, false]);
  });

  it('starts the selected download promptly during a stalled mixed-queue preflight', async () => {
    vi.useFakeTimers();
    try {
      let finish!: (headers: Record<string, string>) => void;
      mocks.authenticatedHeadersFor.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
      mocks.offlineUriForTrack.mockImplementation((id: string) => id.startsWith('local') ? explicitUri(id) : null);
      const pending = playTracks([track('local-a'), track('remote'), track('local-b'), track('local-a')], 2, {
        context: { type: 'liked', id: 'my-likes', label: 'Liked' },
      });
      await vi.advanceTimersByTimeAsync(250);
      expect(mocks.startQueue).toHaveBeenCalledOnce();
      await pending;
      expect(ids()).toEqual(['local-a', 'local-b', 'local-a']);
      expect(mocks.activeIndex).toBe(1);
      expect(mocks.queue.every(mediaItemUsesExplicitDownload)).toBe(true);
      finish({ Cookie: 'sf_session=late' });
      await vi.advanceTimersByTimeAsync(2_000);
      expect(mocks.startQueue).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not let an earlier remote request replace a later local selection', async () => {
    let finish!: (headers: Record<string, string>) => void;
    mocks.authenticatedHeadersFor.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const context = { type: 'liked', id: 'likes', label: 'Liked' } as const;
    const remote = playTracks([track('remote')], 0, { context });
    await vi.waitFor(() => expect(mocks.authenticatedHeadersFor).toHaveBeenCalledOnce());
    mocks.offlineUriForTrack.mockReturnValue(explicitUri('local'));
    await playTracks([track('local')], 0, { context });
    finish({ Cookie: 'sf_session=late' });
    await remote;
    expect(ids()).toEqual(['local']);
    expect(mocks.startQueue).toHaveBeenCalledOnce();
  });

  it('resumes a queued stream from the newer download without losing the position or the queue', async () => {
    mocks.queue = [media('active'), media('other')];
    mocks.position = 2;
    mocks.activeIndex = 0;
    mocks.offlineUriForTrack.mockReturnValue(explicitUri('active'));
    await playTrackRow([track('active')], 0, {
      context: { type: 'liked', id: 'likes', label: 'Liked' },
    });
    expect(mocks.replaceMediaItem).toHaveBeenCalledOnce();
    expect(mocks.queue[0]).toMatchObject({
      mediaId: 'fixture:active', url: { uri: explicitUri('active') }, extras: { explicitDownload: true },
    });
    expect(mocks.queue[0].url).not.toHaveProperty('headers');
    expect(ids()).toEqual(['active', 'other']);
    expect(mocks.seekTo).toHaveBeenCalledWith(2);
    expect(mocks.play).toHaveBeenCalledOnce();
    expect(mocks.authenticatedHeadersFor).not.toHaveBeenCalled();
  });

  it('keeps repeated Recently Heard events distinct in their exact history order', async () => {
    await playTracks([track('repeat'), track('middle'), track('repeat')], 2, {
      context: { type: 'recent', id: 'user-42', label: 'Recently Heard' },
    });

    expect(ids()).toEqual(['repeat', 'middle', 'repeat']);
    expect(mocks.activeIndex).toBe(2);
    expect(new Set(mocks.queue.map(queueStableIdOf)).size).toBe(3);
    expect(mocks.queue.map(queueContextOf)).toEqual([
      { type: 'recent', id: 'user-42', label: 'Recently Heard' },
      { type: 'recent', id: 'user-42', label: 'Recently Heard' },
      { type: 'recent', id: 'user-42', label: 'Recently Heard' },
    ]);
  });

  it('toggles or resumes an active row without replacing its queue', async () => {
    const tracks = [track('active'), track('other')];
    mocks.queue = [media('active'), media('other')];
    mocks.activeIndex = 0;
    mocks.playing = true;

    await expect(
      playTrackRow(tracks, 0, {
        context: { type: 'search', id: 'active', label: 'Search: active' },
      }),
    ).resolves.toBe('toggled-current');
    expect(mocks.pause).toHaveBeenCalledOnce();
    expect(mocks.startQueue).not.toHaveBeenCalled();
    expect(mocks.authenticatedHeadersFor).not.toHaveBeenCalled();

    mocks.pause.mockClear();
    mocks.play.mockClear();
    await expect(
      playTrackRow(tracks, 0, {
        context: { type: 'search', id: 'active', label: 'Search: active' },
      }),
    ).resolves.toBe('toggled-current');
    expect(mocks.play).toHaveBeenCalledOnce();
    expect(mocks.startQueue).not.toHaveBeenCalled();
  });

  it('starts a fresh context when a row is not the active catalog track', async () => {
    mocks.queue = [media('active')];
    mocks.activeIndex = 0;

    await expect(
      playTrackRow([track('active'), track('other')], 1, {
        context: { type: 'search', id: 'other', label: 'Search: other' },
      }),
    ).resolves.toBe('started-context');

    expect(ids()).toEqual(['active', 'other']);
    expect(mocks.activeIndex).toBe(1);
    expect(mocks.startQueue).toHaveBeenCalledOnce();
    expect(mocks.authenticatedHeadersFor).toHaveBeenCalledOnce();
  });

  it.each([
    ['Play next', playNext],
    ['Add to queue', addToQueue],
  ])('%s replaces an inactive queue with a visible playing manual item', async (_label, action) => {
    mocks.queue = [media('stale')];
    mocks.activeIndex = null;

    await action(track('manual'));

    expect(ids()).toEqual(['manual']);
    expect(mocks.activeIndex).toBe(0);
    expect(queueOriginOf(mocks.queue[0])).toBe('manual');
    expect(mocks.startQueue).toHaveBeenCalledOnce();
    expect(mocks.play).not.toHaveBeenCalled();
  });

  it('puts Play next at the front and ordinary additions at the manual tail', async () => {
    mocks.queue = [
      media('active', 'context', true),
      media('manual-old', 'manual', true),
      media('context-1', 'context', true),
      media('context-2', 'context', true),
    ];
    mocks.activeIndex = 0;

    await playNext(track('next'));
    await addToQueue(track('added-1'));
    await addToQueue(track('added-2'));

    expect(ids()).toEqual([
      'active',
      'next',
      'manual-old',
      'added-1',
      'added-2',
      'context-1',
      'context-2',
    ]);
    expect(mocks.queue.map(queueOriginOf)).toEqual([
      'context',
      'manual',
      'manual',
      'manual',
      'manual',
      'context',
      'context',
    ]);
    expect(mocks.queue.slice(1, 5).every((item) => item.extras?.radio === true)).toBe(true);
    expect(mocks.setShuffleEnabled).not.toHaveBeenCalled();
  });

  it('inserts local manual items without touching auth and preserves manual priority', async () => {
    mocks.queue = [
      media('active'),
      media('manual-old', 'manual'),
      media('context-tail'),
    ];
    mocks.activeIndex = 0;
    mocks.offlineUriForTrack.mockImplementation((id: string) => explicitUri(id));

    await playNext(track('local-next'));
    await addToQueue(track('local-added'));

    expect(mocks.getApiBase).not.toHaveBeenCalled();
    expect(mocks.authenticatedHeadersFor).not.toHaveBeenCalled();
    expect(ids()).toEqual([
      'active',
      'local-next',
      'manual-old',
      'local-added',
      'context-tail',
    ]);
    expect(mocks.queue.slice(1, 4).map(queueOriginOf)).toEqual([
      'manual',
      'manual',
      'manual',
    ]);
    expect(mediaItemUsesExplicitDownload(mocks.queue[1])).toBe(true);
    expect(mediaItemUsesExplicitDownload(mocks.queue[3])).toBe(true);
    expect(mocks.queue[1].url).toEqual({ uri: explicitUri('local-next') });
    expect(mocks.queue[3].url).toEqual({ uri: explicitUri('local-added') });
  });

  it('gives repeated manual track additions distinct persisted stable ids', async () => {
    mocks.queue = [media('active')];
    mocks.activeIndex = 0;

    await addToQueue(track('repeat'));
    await addToQueue(track('repeat'));

    const stableIds = mocks.queue.slice(1).map(queueStableIdOf);
    expect(new Set(stableIds).size).toBe(2);
    expect(ids()).toEqual(['active', 'repeat', 'repeat']);
  });

  it('rejects an already-corrupt primary/secondary order before native mutation', async () => {
    mocks.queue = [media('active'), media('context'), media('stranded', 'manual')];
    mocks.activeIndex = 0;

    await expect(addToQueue(track('new'))).rejects.toThrow('Manual queue priority is invalid');
    expect(mocks.insertMediaItem).not.toHaveBeenCalled();
    expect(mocks.addMediaItem).not.toHaveBeenCalled();
  });

  it('implements the three-second Previous rule exactly', () => {
    mocks.queue = [media('a'), media('b')];
    mocks.activeIndex = 1;
    mocks.position = 3.01;
    prev();
    expect(mocks.seekTo).toHaveBeenLastCalledWith(0);
    expect(mocks.skipToPrevious).not.toHaveBeenCalled();

    mocks.seekTo.mockClear();
    mocks.position = 3;
    prev();
    expect(mocks.skipToPrevious).toHaveBeenCalledOnce();
    expect(mocks.activeIndex).toBe(0);

    mocks.position = 1;
    prev();
    expect(mocks.seekTo).toHaveBeenLastCalledWith(0);
  });

  it('advances repeat mode with exactly one native setter call', () => {
    expect(cycleRepeat()).toBe(RepeatMode.All);
    expect(mocks.setRepeatMode).toHaveBeenCalledTimes(1);
    expect(mocks.setRepeatMode).toHaveBeenCalledWith(RepeatMode.All);
  });

  it('shuffles only context while preserving manual priority, then restores order', async () => {
    mocks.queue = [
      media('active'),
      media('manual', 'manual'),
      media('context-1'),
      media('context-2'),
      media('context-3'),
    ];
    mocks.activeIndex = 0;

    await expect(toggleShuffle(undefined, () => 0)).resolves.toBe(true);
    expect(ids()).toEqual(['active', 'manual', 'context-2', 'context-3', 'context-1']);
    expect(isContextShuffleEnabled()).toBe(true);
    expect(mocks.shuffle).toBe(false);
    expect(mocks.setShuffleEnabled).not.toHaveBeenCalled();

    await expect(toggleShuffle()).resolves.toBe(false);
    expect(ids()).toEqual(['active', 'manual', 'context-1', 'context-2', 'context-3']);
    expect(isContextShuffleEnabled()).toBe(false);
  });

  it('reorders a long queue with one native command', async () => {
    mocks.queue = [media('active'), ...Array.from({ length: 500 }, (_, i) => media(`song-${i}`))];
    mocks.activeIndex = 0;
    const before = ids();

    await expect(toggleShuffle()).resolves.toBe(true);

    expect(mocks.reorderUpcomingItems).toHaveBeenCalledOnce();
    expect(mocks.moveMediaItem).not.toHaveBeenCalled();
    expect(ids()).not.toEqual(before);
    expect([...ids()].sort()).toEqual([...before].sort());
  });

  it('keeps order and mode when native refuses the new order, in both directions', async () => {
    mocks.queue = [media('active'), media('one'), media('two'), media('three')];
    mocks.activeIndex = 0;
    mocks.reorderUpcomingItems.mockRejectedValueOnce(new Error('queue-reorder-stale'));

    await expect(toggleShuffle(undefined, () => 0)).rejects.toThrow('queue-reorder-stale');
    expect(ids()).toEqual(['active', 'one', 'two', 'three']);
    expect(isContextShuffleEnabled()).toBe(false);
    expect(mocks.setQueuePersistenceState).not.toHaveBeenCalled();

    await toggleShuffle(undefined, () => 0);
    const shuffled = ids();
    mocks.setQueuePersistenceState.mockClear();
    mocks.reorderUpcomingItems.mockRejectedValueOnce(new Error('queue-reorder-stale'));
    await expect(toggleShuffle()).rejects.toThrow('queue-reorder-stale');
    expect(ids()).toEqual(shuffled);
    expect(isContextShuffleEnabled()).toBe(true);
    expect(mocks.setQueuePersistenceState).not.toHaveBeenCalled();
  });

  it('never marks a queue as shuffled that took over while native was reordering', async () => {
    mocks.queue = [media('active'), media('one'), media('two')];
    mocks.activeIndex = 0;
    let accept!: () => void;
    mocks.reorderUpcomingItems.mockImplementationOnce(() => new Promise<void>((resolve) => {
      accept = resolve;
    }));
    const toggling = toggleShuffle(undefined, () => 0);

    await playTracks([track('new-1'), track('new-2')], 0, {
      context: { type: 'album', id: '9', label: 'New' },
    });
    accept();

    await expect(toggling).rejects.toThrow('another queue took over');
    expect(isContextShuffleEnabled()).toBe(false);
    expect(ids()).toEqual(['new-1', 'new-2']);
  });

  it('deduplicates radio against the post-request native queue and response duplicates', async () => {
    let resolveRadio!: (tracks: Track[]) => void;
    mocks.queue = [media('seed', 'context', true)];
    mocks.activeIndex = 0;
    mocks.getRadio.mockReturnValueOnce(new Promise((resolve) => {
      resolveRadio = resolve;
    }));

    const pending = prepareRadioPlaybackCompletionItems(
      radioJournalEvent(mocks.queue[0]),
      4_000,
    );
    await vi.waitFor(() => expect(mocks.getRadio).toHaveBeenCalledOnce());
    expect(mocks.getRadio).toHaveBeenCalledWith('seed', undefined, 4_000);
    mocks.queue.push(media('arrived-during-request', 'manual', true));
    resolveRadio([
      track('arrived-during-request'),
      track('new-1'),
      track('new-1'),
      track('new-2'),
    ]);
    const completion = await pending;

    expect(ids()).toEqual(['seed', 'arrived-during-request']);
    expect(completion.map((item) => (item.extras?.track as Track).id)).toEqual([
      'new-1',
      'new-2',
    ]);
    expect(completion.map((item) => item.extras?.queueOrigin)).toEqual([
      'context',
      'context',
    ]);
    expect(mocks.addMediaItems).not.toHaveBeenCalled();
  });

  it('continues a finished album as its own track radio when Autoplay is on', async () => {
    const album = { type: 'album' as const, id: 'album-1', label: 'Album One' };
    const albumItem = (id: string, order: number) => withQueueProductMetadata(
      media(id, 'context', false),
      { origin: 'context', context: album, originalContextOrder: order, stableId: `album:${id}` },
    );
    mocks.queue = [albumItem('a1', 0), albumItem('a2', 1)];
    mocks.activeIndex = 1;
    mocks.autoRadio = true;
    mocks.getRadio.mockResolvedValueOnce([track('a1'), track('r1'), track('r2')]);

    const completion = await prepareRadioPlaybackCompletionItems(
      radioJournalEvent(mocks.queue[1]),
      4_000,
    );

    expect(mocks.getRadio).toHaveBeenCalledWith('a2', undefined, 4_000);
    expect(completion.map((item) => (item.extras?.track as Track).id)).toEqual(['r1', 'r2']);
    expect(completion.every((item) => item.extras?.radio === false)).toBe(true);
    const continuation = { ...media('r1'), extras: completion[0].extras };
    mocks.queue = [continuation];
    mocks.activeIndex = 0;
    mocks.autoRadio = false;
    await expect(prepareRadioPlaybackCompletionItems(radioJournalEvent(continuation), 4_000))
      .resolves.toEqual([]);
    expect(mocks.getRadio).toHaveBeenCalledTimes(1);
    expect(completion.map((item) => item.extras?.queueContextType)).toEqual(['radio', 'radio']);
    expect(completion[0].extras?.queueContextLabel).toContain('Track a2');
  });

  it('never extends a non-radio queue with Autoplay off, repeat on, or inside a party', async () => {
    const plain = media('plain', 'context', false);
    mocks.queue = [plain];
    mocks.activeIndex = 0;

    mocks.autoRadio = false;
    await expect(prepareRadioPlaybackCompletionItems(radioJournalEvent(plain), 4_000))
      .resolves.toEqual([]);

    mocks.autoRadio = true;
    mocks.repeatMode = RepeatMode.All;
    await expect(prepareRadioPlaybackCompletionItems(radioJournalEvent(plain), 4_000))
      .resolves.toEqual([]);

    mocks.repeatMode = RepeatMode.Off;
    const partyItem = withQueueProductMetadata(media('party', 'context', false), {
      origin: 'context',
      context: { type: 'party', id: 'ABC', label: 'Party' },
      originalContextOrder: 0,
      stableId: 'party:ABC:1',
    });
    mocks.queue = [partyItem];
    await expect(prepareRadioPlaybackCompletionItems(radioJournalEvent(partyItem), 4_000))
      .resolves.toEqual([]);
    expect(mocks.getRadio).not.toHaveBeenCalled();
  });

  it('binds RADIO discovery and stream headers to the claim request authority', async () => {
    const authority = Object.freeze({}) as AuthenticatedRequestAuthority;
    mocks.queue = [media('seed', 'context', true)];
    mocks.activeIndex = 0;
    mocks.getRadio.mockResolvedValueOnce([track('new-1')]);

    await prepareRadioPlaybackCompletionItems(
      radioJournalEvent(mocks.queue[0]),
      4_000,
      authority,
    );

    expect(mocks.getRadio).toHaveBeenCalledExactlyOnceWith(
      'seed',
      undefined,
      4_000,
      authority,
    );
    expect(mocks.authenticatedHeadersFor)
      .toHaveBeenCalledExactlyOnceWith('https://music.test', authority);
  });

  it('routes transition bookkeeping only through the durable coalesced drain', async () => {
    const active = media('active', 'context', false);
    mocks.queue = [active];
    mocks.activeIndex = 0;

    await handleBackgroundPlaybackEvent({
      type: Event.MediaItemTransition,
      item: active,
      index: 0,
    });
    expect(mocks.drainPlaybackEvents).toHaveBeenCalledOnce();
    expect(mocks.recordPlay).not.toHaveBeenCalled();
    expect(mocks.invalidateListeningStats).not.toHaveBeenCalled();

    mocks.drainPlaybackEvents.mockRejectedValueOnce(new Error('journal unavailable'));
    await expect(handleBackgroundPlaybackEvent({
      type: Event.MediaItemTransition,
      item: active,
      index: 0,
    })).resolves.toBeUndefined();
  });

  it('does not append stale radio results after a native Android Auto queue replacement', async () => {
    let resolveRadio!: (tracks: Track[]) => void;
    const seed = media('seed', 'context', true);
    mocks.queue = [seed];
    mocks.activeIndex = 0;
    mocks.getRadio.mockReturnValueOnce(new Promise((resolve) => {
      resolveRadio = resolve;
    }));

    const pending = prepareRadioPlaybackCompletionItems(
      radioJournalEvent(seed),
      4_000,
    );
    await vi.waitFor(() => expect(mocks.getRadio).toHaveBeenCalledOnce());
    mocks.queue = [media('auto-selection', 'context', false)];
    resolveRadio([track('stale')]);
    await expect(pending).resolves.toEqual([]);

    expect(ids()).toEqual(['auto-selection']);
    expect(mocks.addMediaItems).not.toHaveBeenCalled();
  });

  it('deduplicates a tapped search track radio queue while retaining the seed first', async () => {
    mocks.getRadio.mockResolvedValueOnce([
      track('seed'),
      track('a'),
      track('a'),
      track('b'),
    ]);

    await playTrackWithRadio(track('seed'));

    expect(mocks.getRadio).toHaveBeenCalledWith('seed');
    expect(ids()).toEqual(['seed', 'a', 'b']);
    expect(mocks.queue.every((item) => item.extras?.radio === true)).toBe(true);
    expect(mocks.queue.every((item) => queueOriginOf(item) === 'context')).toBe(true);
  });

  it('starts a tapped track before its radio request resolves, then appends the radio', async () => {
    mocks.queue = [media('old-1'), media('old-2')];
    mocks.activeIndex = 0;
    let resolveRadio: (tracks: Track[]) => void = () => undefined;
    mocks.getRadio.mockReturnValueOnce(new Promise<Track[]>((resolve) => {
      resolveRadio = resolve;
    }));

    const started = playTrackWithRadio(track('seed'));
    await vi.waitFor(() => expect(mocks.getRadio).toHaveBeenCalledWith('seed'));

    // The seed already plays alone; no other search result became the queue.
    expect(ids()).toEqual(['seed']);
    expect(mocks.activeIndex).toBe(0);
    expect(mocks.startQueue).toHaveBeenCalledOnce();
    expect(mocks.play).not.toHaveBeenCalled();
    expect(mocks.queue[0].extras?.radio).toBe(true);
    expect(queueContextOf(mocks.queue[0])).toEqual(
      expect.objectContaining({ type: 'radio', id: 'seed' }),
    );

    resolveRadio([track('seed'), track('a'), track('a'), track('b')]);
    await expect(started).resolves.toBe('started-radio');

    expect(ids()).toEqual(['seed', 'a', 'b']);
    expect(mocks.addMediaItems).toHaveBeenCalledOnce();
    expect(mocks.queue.every((item) => item.extras?.radio === true)).toBe(true);
    expect(mocks.queue.every((item) => queueOriginOf(item) === 'context')).toBe(true);
    expect(mocks.queue.map((item) => queueContextOf(item)?.id)).toEqual(['seed', 'seed', 'seed']);
    expect(new Set(mocks.queue.map(queueStableIdOf)).size).toBe(3);
  });

  it('marks only the tapped seed as an explicit choice, not the radio after it', async () => {
    mocks.getRadio.mockResolvedValueOnce([track('a'), track('b')]);

    await expect(playTrackWithRadio(track('seed'))).resolves.toBe('started-radio');

    expect(ids()).toEqual(['seed', 'a', 'b']);
    expect(mocks.queue.map(queueIsRadioSeedOf)).toEqual([true, false, false]);
    // „Nicht interessiert" keeps the searched song playing but skips its radio songs.
    expect(mocks.queue.map(isRecommendationQueueItem)).toEqual([false, true, true]);
  });

  it('never marks a radio seed for station, mood or album queues', async () => {
    await playTracks([track('s1'), track('s2')], 0, {
      radio: true,
      context: { type: 'radio', id: 'station:flow', label: 'Flow' },
    });
    expect(mocks.queue.map(queueIsRadioSeedOf)).toEqual([false, false]);
    expect(mocks.queue.map(isRecommendationQueueItem)).toEqual([true, true]);
  });

  it('treats Smart Shuffle suggestions in a playlist queue as recommendations', () => {
    const context = { type: 'playlist' as const, id: '7', label: 'Mix' };
    const own = withQueueProductMetadata(media('own'), { origin: 'context', context, originalContextOrder: 0, stableId: 'own-0' });
    const suggested = withQueueRecommendation(
      withQueueProductMetadata(media('sug'), { origin: 'context', context, originalContextOrder: 1, stableId: 'sug-1' }),
    );
    expect([own, suggested].map(isRecommendationQueueItem)).toEqual([false, true]);
  });

  it('passes the requested lyric offset to the native start, before attaching radio', async () => {
    mocks.getRadio.mockResolvedValueOnce([track('other')]);
    await playTrackWithRadio(track('seed'), 23.75);
    expect(mocks.startQueue).toHaveBeenCalledWith(expect.any(Array), 0, 23.75);
    expect(mocks.seekTo).not.toHaveBeenCalled();
    expect(ids()).toEqual(['seed', 'other']);
  });

  it('seeks to repeated lines on the current queue, including zero, without toggling it off', async () => {
    mocks.queue = [media('earlier'), media('seed'), media('wish')];
    mocks.activeIndex = 1;
    mocks.playing = false;
    await expect(playTrackWithRadio(track('seed'), 95)).resolves.toBe('sought-current');
    expect(mocks.play).toHaveBeenCalledOnce();
    await playTrackWithRadio(track('seed'), 0);
    expect(mocks.seekTo.mock.calls).toEqual([[95], [0]]);
    expect(mocks.pause).not.toHaveBeenCalled();
    expect(ids()).toEqual(['earlier', 'seed', 'wish']);
    expect(mocks.getRadio).not.toHaveBeenCalled();
    await expect(playTrackWithRadio(track('seed'), 181)).rejects.toThrow('timestamp');
  });

  it('keeps the play/pause toggle when the tapped track is already active', async () => {
    mocks.queue = [media('seed'), media('other')];
    mocks.activeIndex = 0;
    mocks.playing = true;

    await expect(playTrackWithRadio(track('seed'))).resolves.toBe('toggled-current');

    expect(mocks.pause).toHaveBeenCalledOnce();
    expect(mocks.startQueue).not.toHaveBeenCalled();
    expect(mocks.getRadio).not.toHaveBeenCalled();
    expect(ids()).toEqual(['seed', 'other']);
  });

  it('keeps the seed playing but rejects loudly when the radio cannot be loaded', async () => {
    mocks.getRadio.mockRejectedValueOnce(new Error('radio 503'));

    const failure = playTrackWithRadio(track('seed'));

    await expect(failure).rejects.toBeInstanceOf(TrackRadioError);
    await expect(failure).rejects.toThrow('Track radio for seed could not be loaded: radio 503');
    expect(ids()).toEqual(['seed']);
    expect(mocks.playing).toBe(true);
  });

  it('rejects loudly when the radio has no track beyond the seed', async () => {
    mocks.getRadio.mockResolvedValueOnce([track('seed')]);

    await expect(playTrackWithRadio(track('seed'))).rejects.toThrow(
      'Track radio for seed returned no new tracks',
    );
    expect(ids()).toEqual(['seed']);
  });

  it('does not append a stale radio after a newer queue replaced the seed', async () => {
    let resolveRadio: (tracks: Track[]) => void = () => undefined;
    mocks.getRadio.mockReturnValueOnce(new Promise<Track[]>((resolve) => {
      resolveRadio = resolve;
    }));

    const started = playTrackWithRadio(track('seed'));
    await vi.waitFor(() => expect(mocks.getRadio).toHaveBeenCalledOnce());
    await playTracks([track('album-1'), track('album-2')], 0, {
      context: { type: 'album', id: 'album', label: 'Album' },
    });
    resolveRadio([track('a')]);

    await expect(started).resolves.toBe('started-radio');
    expect(ids()).toEqual(['album-1', 'album-2']);
    expect(mocks.addMediaItems).not.toHaveBeenCalled();
  });

  it('leaves the queue alone when the native radio extension appended first', async () => {
    let resolveRadio: (tracks: Track[]) => void = () => undefined;
    mocks.getRadio.mockReturnValueOnce(new Promise<Track[]>((resolve) => {
      resolveRadio = resolve;
    }));

    const started = playTrackWithRadio(track('seed'));
    await vi.waitFor(() => expect(mocks.getRadio).toHaveBeenCalledOnce());
    const nativeRadio = withQueueProductMetadata(media('native', 'context', true), {
      origin: 'context',
      context: queueContextOf(mocks.queue[0]),
      originalContextOrder: 1,
      stableId: 'context:radio:seed:1:native',
    });
    mocks.queue.push(nativeRadio);
    resolveRadio([track('a')]);

    await expect(started).resolves.toBe('started-radio');
    expect(ids()).toEqual(['seed', 'native']);
    expect(mocks.addMediaItems).not.toHaveBeenCalled();
  });

  it('forwards cached TrackAudioMeta crossfade cues into queued MediaItems', async () => {
    mocks.getQueryData.mockImplementation((key: unknown) => {
      if (Array.isArray(key) && key.includes('audio-meta') && key.includes('42')) {
        return {
          deezer_id: '42',
          peaks: [0.3, 0.7],
          loudness_lufs: -10,
          loudness_gain_db: -4,
          loudness_peak: 0.95,
          bpm: 120,
          duration_sec: 180,
          intro_end_sec: 9.5,
          outro_start_sec: 166.2,
          analyzed_at: '2026-11-25T00:00:00Z',
        };
      }
      return undefined;
    });

    await playTracks([track('42'), track('43')], 0, {
      context: { type: 'album', id: 'album-1', label: 'Album 1' },
    });

    expect(mocks.queue[0]?.extras?.crossfade).toEqual({
      introEndSec: 9.5,
      outroStartSec: 166.2,
    });
    expect(mocks.queue[1]?.extras?.crossfade).toBeUndefined();
  });

  it('starts Smart Shuffle with one marked suggestion after every three playlist songs', async () => {
    const playlist = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(track);
    const suggestions = [track('r1'), track('r2'), track('r3')];

    // A random source just below 1 keeps Fisher-Yates at the identity order.
    await playSmartShuffle(playlist, suggestions, {
      context: { type: 'playlist', id: '42', label: 'Road-trip mix' },
      random: () => 0.999999,
    });

    expect(ids()).toEqual(['a', 'b', 'c', 'r1', 'd', 'e', 'f', 'r2', 'g']);
    expect(mocks.queue.map(queueIsRecommendationOf)).toEqual([
      false, false, false, true, false, false, false, true, false,
    ]);
    expect(mocks.queue.every((item) => queueContextOf(item)?.id === '42')).toBe(true);
    expect(mocks.activeIndex).toBe(0);
    expect(mocks.startQueue).toHaveBeenCalledOnce();
    expect(mocks.play).not.toHaveBeenCalled();
    expect(isContextShuffleEnabled()).toBe(true);

    // Shuffle off restores the playlist order; the queued suggestions follow it.
    await expect(toggleShuffle()).resolves.toBe(false);
    expect(ids()).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'r1', 'r2']);
  });

  it('refuses Smart Shuffle without suggestions instead of starting an unmarked queue', async () => {
    await expect(
      playSmartShuffle([track('a')], [], {
        context: { type: 'playlist', id: '42', label: 'Road-trip mix' },
      }),
    ).rejects.toThrow('Smart Shuffle needs at least one suggestion');
    expect(mocks.startQueue).not.toHaveBeenCalled();
  });
});
