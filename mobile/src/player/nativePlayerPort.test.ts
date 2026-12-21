import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  NATIVE_COMMAND_TRANSLATION,
  NATIVE_PLAYER_EVENT,
  NATIVE_PROGRESS_EVENT,
  NATIVE_SNAPSHOT_EVENT,
  createNativePlayerPort as createPort,
  mapBrowseTreeToNative,
  type LoggeRythmPlayerNativeModule,
  type NativePlayerEventEmitter,
  type NativePlayerPortDependencies,
} from './nativePlayerPort';
import {
  Event,
  PlaybackState,
  PlayerCommand,
  RepeatMode,
  type MediaItem,
  type RemoteControlConfig,
} from './playerPort';
import { mediaItemToTrack } from './mediaItem';
import { serializePersistablePlayerState } from './playerState';

vi.mock('react-native', () => ({
  NativeEventEmitter: class {},
  NativeModules: {},
}));

const reportFault = vi.fn<NativePlayerPortDependencies['reportFault']>();

function createNativePlayerPort(dependencies: Omit<NativePlayerPortDependencies, 'reportFault'>) {
  return createPort({ reportFault, ...dependencies });
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

class FakeEmitter implements NativePlayerEventEmitter {
  private readonly listeners = new Map<string, Set<(payload: unknown) => void>>();

  addListener(eventName: string, listener: (payload: unknown) => void) {
    const listeners = this.listeners.get(eventName) ?? new Set();
    listeners.add(listener);
    this.listeners.set(eventName, listeners);
    return { remove: () => listeners.delete(listener) };
  }

  emit(eventName: string, payload: unknown): void {
    this.listeners.get(eventName)?.forEach((listener) => listener(payload));
  }
}

function nativeModule(overrides: Partial<LoggeRythmPlayerNativeModule> = {}) {
  return {
    setup: vi.fn(async () => undefined),
    command: vi.fn(async () => undefined),
    setBrowseTree: vi.fn(async () => undefined),
    rotateSessionCookie: vi.fn(async () => undefined),
    clearPersistedState: vi.fn(async () => undefined),
    clearCache: vi.fn(async () => undefined),
    getSnapshot: vi.fn(async () => undefined),
    claimPlaybackEvents: vi.fn(async () => ''),
    ackPlaybackEvent: vi.fn(async () => undefined),
    retryPlaybackEvent: vi.fn(async () => undefined),
    completeRadioPlaybackEvent: vi.fn(async () => undefined),
    setNotificationFavoriteState: vi.fn(async () => undefined),
    addListener: vi.fn(),
    removeListeners: vi.fn(),
    ...overrides,
  } satisfies LoggeRythmPlayerNativeModule;
}

function remoteItem(id: string, cookie = `session=${id}-private`): MediaItem {
  return {
    mediaId: id,
    url: {
      uri: `https://loggerythm.test/api/tracks/${id}/stream`,
      headers: { Cookie: cookie },
    },
    title: `Track ${id}`,
    artist: 'Logge',
    albumTitle: 'Private Sessions',
    artworkUrl: 'https://loggerythm.test/cover.jpg',
    duration: 12.5,
    extras: {
      track: { id, title: `Track ${id}` },
      queueOrigin: 'context',
      sessionToken: `${id}-must-never-leave-public-state`,
      nested: { authorization_header: 'also-private', safe: true },
    },
  };
}

const SESSION_BINDING = {
  accountScope: 'user:7',
  origin: 'https://loggerythm.logge.top',
} as const;

function nativeSnapshot(
  ids: readonly string[],
  options: {
    currentIndex?: number | null;
    positionMs?: number;
    isPlaying?: boolean;
    extras?: Record<string, unknown>;
    queuePersistence?: unknown;
    shuffleEnabled?: unknown;
    autoRadioEnabled?: unknown;
    sleepTimer?: unknown;
    snapshotRevision?: number;
  } = {},
): string {
  const currentIndex = options.currentIndex === undefined ? 0 : options.currentIndex;
  return JSON.stringify({
    schemaVersion: 1,
    snapshotRevision: options.snapshotRevision ?? 1,
    playbackState: ids.length === 0 ? 'idle' : 'ready',
    playWhenReady: options.isPlaying ?? false,
    isPlaying: options.isPlaying ?? false,
    positionMs: options.positionMs ?? 0,
    durationMs: ids.length === 0 ? null : 12_500,
    bufferedPositionMs: ids.length === 0 ? 0 : 8_000,
    currentIndex,
    currentItemId: currentIndex === null || ids.length === 0 ? null : ids[currentIndex],
    repeatMode: 'off',
    queuePersistence: options.queuePersistence ?? {
      contextShuffleEnabled: false,
      contextShuffleRestoreOrder: [],
    },
    shuffleEnabled: options.shuffleEnabled ?? false,
    autoRadioEnabled: options.autoRadioEnabled ?? true,
    sleepTimer: options.sleepTimer ?? null,
    queue: ids.map((id) => ({
      id,
      title: `Native ${id}`,
      artist: 'Native Artist',
      album: 'Native Album',
      artworkUrl: 'https://loggerythm.test/native-cover.jpg',
      durationMs: 12_500,
      extras: options.extras ?? { track: { id }, queueOrigin: 'context' },
    })),
    errorCode: null,
  });
}

function nativeProgress(options: {
  snapshotRevision?: number;
  positionMs?: number;
  isPlaying?: boolean;
  currentIndex?: number | null;
  currentItemId?: string | null;
  queueLength?: number;
  sleepTimer?: unknown;
  extra?: Record<string, unknown>;
} = {}): { progressJson: string } {
  return {
    progressJson: JSON.stringify({
      schemaVersion: 1,
      snapshotRevision: options.snapshotRevision ?? 1,
      playbackState: 'ready',
      isPlaying: options.isPlaying ?? true,
      positionMs: options.positionMs ?? 0,
      durationMs: 12_500,
      bufferedPositionMs: 9_000,
      currentIndex: options.currentIndex === undefined ? 0 : options.currentIndex,
      currentItemId: options.currentItemId === undefined ? 'one' : options.currentItemId,
      queueLength: options.queueLength ?? 2,
      sleepTimer: options.sleepTimer ?? null,
      errorCode: null,
      ...options.extra,
    }),
  };
}

describe('NativeBackedPlayerPort', () => {
  let emitter: FakeEmitter;

  beforeEach(() => {
    emitter = new FakeEmitter();
    reportFault.mockReset();
  });

  it('covers the currently used player calls behind the first-party port', () => {
    const port = createNativePlayerPort({ nativeModule: nativeModule(), emitter });
    const currentCalls = [
      'addEventListener',
      'addMediaItem',
      'addMediaItems',
      'cancelSleepTimer',
      'clear',
      'clearCache',
      'clearPersistedQueue',
      'getActiveMediaItem',
      'getActiveMediaItemIndex',
      'getProgress',
      'getQueue',
      'getQueuePersistenceState',
      'getRepeatMode',
      'getSleepTimer',
      'insertMediaItem',
      'isPlaying',
      'isShuffleEnabled',
      'moveMediaItem',
      'pause',
      'play',
      'registerBackgroundEventHandler',
      'removeMediaItem',
      'removeMediaItems',
      'reorderUpcomingItems',
      'replaceMediaItem',
      'replaceQueue',
      'rotateSessionCookie',
      'seekTo',
      'setBrowseTree',
      'setCommands',
      'setMediaItem',
      'setMediaItems',
      'setNotificationFavoriteState',
      'setQueuePersistenceState',
      'setRepeatMode',
      'setShuffleEnabled',
      'setAutoRadioEnabled',
      'isAutoRadioEnabled',
      'setupPlayer',
      'skipToIndex',
      'skipToNext',
      'skipToPrevious',
      'sleepAfterMediaItemAtIndex',
      'sleepAfterTime',
      'startQueue',
    ] as const;

    expect(currentCalls).toHaveLength(45);
    currentCalls.forEach((name) => expect(typeof port[name], name).toBe('function'));
    expect(Object.keys(NATIVE_COMMAND_TRANSLATION)).toHaveLength(27);
    port.dispose();
  });

  it('reorders everything after the active item with one command that names the expected queue', async () => {
    const module = nativeModule();
    const port = createNativePlayerPort({ nativeModule: module, emitter });
    port.setMediaItems(['a', 'b', 'c', 'd'].map((id) => remoteItem(id)), 1);
    await port.flush();
    vi.mocked(module.command).mockClear();
    const heldC = port.getQueue()[2];
    vi.mocked(module.command).mockResolvedValueOnce({
      snapshotJson: nativeSnapshot(['a', 'b', 'd', 'c'], { currentIndex: 1, positionMs: 4_000 }),
    });

    const reordering = port.reorderUpcomingItems(['d', 'c']);
    expect(port.getQueue().map((item) => item.mediaId)).toEqual(['a', 'b', 'd', 'c']);
    expect(port.getQueue()[3]).toBe(heldC);
    await reordering;

    expect(module.command).toHaveBeenCalledExactlyOnceWith(
      'reorderUpcomingItems',
      JSON.stringify({ activeId: 'b', expectedUpcomingIds: ['c', 'd'], upcomingIds: ['d', 'c'] }),
    );
    expect(port.getQueue().map((item) => item.mediaId)).toEqual(['a', 'b', 'd', 'c']);
    expect(port.getActiveMediaItem()?.mediaId).toBe('b');
    port.dispose();
  });

  it('rejects a reorder native refused and shows the old order again', async () => {
    const module = nativeModule();
    const port = createNativePlayerPort({ nativeModule: module, emitter });
    port.setMediaItems(['a', 'b', 'c'].map((id) => remoteItem(id)), 0);
    await port.flush();
    vi.mocked(module.command).mockRejectedValueOnce({ code: 'queue-reorder-stale' });

    await expect(port.reorderUpcomingItems(['c', 'b'])).rejects.toThrow('native queue-reorder-stale');

    expect(port.getQueue().map((item) => item.mediaId)).toEqual(['a', 'b', 'c']);
    await expect(port.flush()).resolves.toBeUndefined();
    port.dispose();
  });

  it('does not send a reorder once the active item moved on, nor one with wrong members', async () => {
    const module = nativeModule();
    const port = createNativePlayerPort({ nativeModule: module, emitter });
    port.setMediaItems(['a', 'b', 'c'].map((id) => remoteItem(id)), 0);
    await port.flush();
    vi.mocked(module.command).mockClear();

    const reordering = port.reorderUpcomingItems(['c', 'b']);
    emitter.emit('LoggeRythmPlayerSnapshot', {
      snapshotJson: nativeSnapshot(['a', 'b', 'c'], { currentIndex: 1, snapshotRevision: 9 }),
    });
    await expect(reordering).rejects.toMatchObject({ code: 'reconciliation-conflict' });
    await expect(port.reorderUpcomingItems([])).rejects.toThrow('every upcoming queue item exactly once');
    await expect(port.reorderUpcomingItems(['a'])).rejects.toThrow('every upcoming queue item exactly once');

    expect(module.command).not.toHaveBeenCalled();
    expect(port.getQueue().map((item) => item.mediaId)).toEqual(['a', 'b', 'c']);
    port.dispose();
  });

  it('parses the URLs of a song once per entry into the queue, however long the queue is', async () => {
    let parses = 0;
    const NativeUrl = globalThis.URL;
    vi.stubGlobal('URL', class extends NativeUrl {
      constructor(value: string) {
        super(value);
        parses += 1;
      }
    });
    try {
      const module = nativeModule();
      const port = createNativePlayerPort({ nativeModule: module, emitter });
      const songs = Array.from({ length: 200 }, (_, index) => remoteItem(`song-${index}`));
      await port.startQueue(songs, 0);
      // Stream and cover URL.
      expect(parses).toBe(2 * songs.length);

      parses = 0;
      port.insertMediaItem(1, remoteItem('next'));
      port.addMediaItem(remoteItem('last'));
      port.replaceMediaItem(1, remoteItem('next', 'session=fresh'));
      await port.flush();
      expect(parses).toBe(2 * 3);
      expect(() => port.addMediaItem(remoteItem('song-7'))).toThrow('duplicate mediaId song-7');
      expect(() => port.replaceMediaItem(1, remoteItem('song-7'))).toThrow('duplicate mediaId song-7');
      expect(JSON.stringify(port.getSnapshot())).not.toMatch(/session=|must-never-leave/);
      const sent = JSON.parse(vi.mocked(module.command).mock.calls[0][1]);
      expect(sent.items[3].headers).toEqual({ Cookie: 'session=song-3-private' });
      port.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('rebinds the exact session once and restores commands before retrying an atomic start', async () => {
    const module = nativeModule();
    const port = createNativePlayerPort({ nativeModule: module, emitter });
    const rejected = vi.fn();
    port.addEventListener(Event.CommandRejected, rejected);
    await port.setupPlayer({ sessionBinding: SESSION_BINDING });
    await port.setCommands({ capabilities: [PlayerCommand.PlayPause] });
    vi.mocked(module.command).mockRejectedValueOnce({ code: 'player-session-not-ready' });
    const pending = port.startQueue([remoteItem('new')], 0);
    port.pause();
    await pending;
    await port.flush();
    expect(vi.mocked(module.setup).mock.calls).toEqual([[JSON.stringify(SESSION_BINDING)], [JSON.stringify(SESSION_BINDING)]]);
    expect(vi.mocked(module.command).mock.calls.map(([name]) => name)).toEqual([
      'setCommands', 'replaceQueue', 'setCommands', 'replaceQueue', 'pause',
    ]);
    expect(vi.mocked(module.command).mock.calls[0]).toEqual(vi.mocked(module.command).mock.calls[2]);
    expect(vi.mocked(module.command).mock.calls[1]).toEqual(vi.mocked(module.command).mock.calls[3]);
    expect(port.getActiveMediaItem()?.mediaId).toBe('new');
    expect(port.isPlaying()).toBe(false);
    expect(rejected).not.toHaveBeenCalled();
    port.dispose();
  });

  it('rotates the session cookie natively and in every source it sends again', async () => {
    const module = nativeModule();
    const port = createNativePlayerPort({ nativeModule: module, emitter });
    await port.setupPlayer({ sessionBinding: SESSION_BINDING });
    await port.startQueue([remoteItem('one', 'sf_session=old'), remoteItem('two', 'sf_session=old')], 0);

    const rotated = port.rotateSessionCookie({
      ...SESSION_BINDING, headers: { Cookie: 'sf_session=new' },
    });
    // Queued behind the rotation: the item comes from the port's own private sources.
    const again = port.startQueue([...port.getQueue()].reverse(), 0);
    await rotated;
    await again;

    expect(vi.mocked(module.rotateSessionCookie).mock.calls).toEqual([[JSON.stringify({
      ...SESSION_BINDING, headers: { Cookie: 'sf_session=new' },
    })]]);
    const sent = vi.mocked(module.command).mock.calls.at(-1)?.[1] ?? '';
    expect(sent).toContain('sf_session=new');
    expect(sent).not.toContain('sf_session=old');
    expect(port.getQueue().map(({ mediaId }) => mediaId)).toEqual(['two', 'one']);
    expect(JSON.stringify(port.getSnapshot())).not.toContain('sf_session');
    port.dispose();
  });

  it('refuses a cookie of another account and reports a native refusal', async () => {
    const module = nativeModule();
    const port = createNativePlayerPort({ nativeModule: module, emitter });
    await port.setupPlayer({ sessionBinding: SESSION_BINDING });
    const headers = { Cookie: 'sf_session=new' };

    await expect(port.rotateSessionCookie({ ...SESSION_BINDING, accountScope: 'user:8', headers }))
      .rejects.toMatchObject({ operation: 'rotateSessionCookie' });
    expect(module.rotateSessionCookie).not.toHaveBeenCalled();

    vi.mocked(module.rotateSessionCookie).mockRejectedValueOnce({ code: 'persisted-state-write-failed' });
    await expect(port.rotateSessionCookie({ ...SESSION_BINDING, headers })).rejects.toMatchObject({
      operation: 'rotateSessionCookie', nativeCode: 'persisted-state-write-failed',
    });
    port.dispose();
  });

  it('never loops or replays an edit when the session remains unavailable', async () => {
    const module = nativeModule();
    const port = createNativePlayerPort({ nativeModule: module, emitter });
    await port.setupPlayer({ sessionBinding: SESSION_BINDING });
    await port.setCommands({ capabilities: [PlayerCommand.PlayPause] });
    const rejected = vi.fn();
    port.addEventListener(Event.CommandRejected, rejected);
    vi.mocked(module.command).mockImplementation(async (name: string) => {
      if (name !== 'setCommands') throw { code: 'player-session-not-ready' };
    });
    await expect(port.startQueue([remoteItem('new')], 0)).rejects.toMatchObject({
      nativeCode: 'player-session-not-ready',
    });
    expect(rejected).toHaveBeenCalledOnce();
    port.play();
    await expect(port.flush()).rejects.toMatchObject({ operation: 'play' });
    expect(module.setup).toHaveBeenCalledTimes(2);
    expect(module.command).toHaveBeenCalledTimes(5);
    expect(port.getQueue()).toEqual([]);
    port.dispose();
  });

  it('cancels the pending retry as soon as account cleanup is requested', async () => {
    const module = nativeModule();
    const port = createNativePlayerPort({ nativeModule: module, emitter });
    await port.setupPlayer({ sessionBinding: SESSION_BINDING });
    await port.setCommands({ capabilities: [PlayerCommand.PlayPause] });
    const rebind = deferred<undefined>();
    vi.mocked(module.setup).mockImplementationOnce(() => rebind.promise);
    vi.mocked(module.command).mockRejectedValueOnce({ code: 'player-session-not-ready' });
    const pending = port.startQueue([remoteItem('departing')], 0);
    await vi.waitFor(() => expect(module.setup).toHaveBeenCalledTimes(2));
    const cleanup = port.clearPersistedQueue();
    rebind.resolve(undefined);
    await expect(pending).rejects.toMatchObject({ nativeCode: 'player-session-not-ready' });
    await cleanup;
    expect(module.command).toHaveBeenCalledTimes(2);
    expect(port.getQueue()).toEqual([]);
    port.dispose();
  });

  it('keeps a rejected atomic start from resuming the old song and reports its own failure once', async () => {
    const command = vi.fn(async (_name: string, _payload: string) => undefined);
    const port = createNativePlayerPort({ nativeModule: nativeModule({ command }), emitter });
    port.setMediaItem(remoteItem('old'));
    await port.flush();
    command.mockRejectedValueOnce(new Error('rejected replacement'));
    await expect(port.startQueue([remoteItem('new')], 0)).rejects.toMatchObject({
      operation: 'replaceQueue', code: 'native-rejected',
    });
    expect(port.getActiveMediaItem()?.mediaId).toBe('old');
    expect(port.isPlaying()).toBe(false);
    await expect(port.flush()).resolves.toBeUndefined();
    const oversized = Array.from({ length: 2001 }, (_, index) => remoteItem(String(index)));
    await expect(port.startQueue(oversized, 0)).rejects.toThrow('native limit of 2000 items');
    expect(port.getActiveMediaItem()?.mediaId).toBe('old');
    expect(port.isPlaying()).toBe(false);
    expect(command.mock.calls.map(([name]) => name)).toEqual(['setQueue', 'replaceQueue']);

    await port.startQueue([remoteItem('first'), remoteItem('second')], 1);
    expect(port.getActiveMediaItem()?.mediaId).toBe('second');
    expect(port.isPlaying()).toBe(true);
    expect(command.mock.calls.map(([name]) => name)).toEqual(['setQueue', 'replaceQueue', 'replaceQueue']);
    expect(JSON.parse(command.mock.calls[2][1])).toMatchObject({
      startIndex: 1, startPositionMs: 0, resume: true,
    });
    port.dispose();
  });

  it('announces shuffle after the fresh queue has been acknowledged even with one song', async () => {
    const port = createNativePlayerPort({ nativeModule: nativeModule(), emitter });
    const changes: boolean[] = [];
    port.addEventListener(Event.QueueChanged, () => {
      changes.push(port.getQueuePersistenceState().contextShuffleEnabled);
    });
    await port.startQueue([remoteItem('only')], 0);
    port.setQueuePersistenceState({ contextShuffleEnabled: true, contextShuffleRestoreOrder: [] });
    await port.flush();
    expect(changes).toEqual([false, true]);
    port.dispose();
  });

  it('cancels a pending Play when the queue it targets was rejected', async () => {
    const command = vi.fn(async (_name: string, _payload: string) => undefined);
    const port = createNativePlayerPort({ nativeModule: nativeModule({ command }), emitter });
    port.setMediaItem(remoteItem('old'));
    await port.flush();
    command.mockRejectedValueOnce(new Error('rejected replacement'));
    port.setMediaItems([remoteItem('new')]);
    port.play();
    await expect(port.flush()).rejects.toMatchObject({ operation: 'setMediaItems' });
    await expect(port.flush()).rejects.toMatchObject({ operation: 'play', code: 'reconciliation-conflict' });
    expect(command.mock.calls.map(([name]) => name)).toEqual(['setQueue', 'setQueue']);
    expect(port.getActiveMediaItem()?.mediaId).toBe('old');
    expect(port.isPlaying()).toBe(false);
    port.dispose();
  });

  it('keeps queue reads synchronous while serializing native commands', async () => {
    const resolvers: (() => void)[] = [];
    const module = nativeModule({
      command: vi.fn(() => new Promise<void>((resolve) => resolvers.push(resolve))),
    });
    const port = createNativePlayerPort({ nativeModule: module, emitter });

    port.setMediaItems([remoteItem('one')]);
    port.addMediaItem(remoteItem('two'));
    port.moveMediaItem(1, 0);

    expect(port.getQueue().map((item) => item.mediaId)).toEqual(['two', 'one']);
    expect(Object.isFrozen(port.getSnapshot())).toBe(true);
    expect(Object.isFrozen(port.getSnapshot().queue)).toBe(true);

    await vi.waitFor(() => expect(module.command).toHaveBeenCalledTimes(1));
    resolvers.shift()?.();
    await vi.waitFor(() => expect(module.command).toHaveBeenCalledTimes(2));
    resolvers.shift()?.();
    await vi.waitFor(() => expect(module.command).toHaveBeenCalledTimes(3));
    resolvers.shift()?.();
    await port.flush();

    expect(vi.mocked(module.command).mock.calls.map(([name]) => name)).toEqual([
      'setQueue',
      'addQueueItems',
      'moveQueueItem',
    ]);
    port.dispose();
  });

  it('retains private Cookie sources across granular replace, insert, and move commands', async () => {
    const module = nativeModule();
    const port = createNativePlayerPort({ nativeModule: module, emitter });
    port.setMediaItems([remoteItem('one', 'session=alpha'), remoteItem('two', 'session=beta')]);
    port.replaceMediaItem(1, remoteItem('two', 'session=beta-new'));
    port.insertMediaItem(1, remoteItem('three', 'session=gamma'));
    port.moveMediaItem(2, 0);
    await port.flush();

    const calls = vi.mocked(module.command).mock.calls.map(([name, payload]) => [
      name,
      JSON.parse(payload) as Record<string, unknown>,
    ]);
    expect(calls).toHaveLength(4);
    expect(calls[0][0]).toBe('setQueue');
    expect(calls[1]).toEqual([
      'replaceQueueItem',
      expect.objectContaining({
        index: 1,
        item: expect.objectContaining({ id: 'two', headers: { Cookie: 'session=beta-new' } }),
      }),
    ]);
    expect(calls[2]).toEqual([
      'addQueueItems',
      expect.objectContaining({
        index: 1,
        items: [expect.objectContaining({ id: 'three', headers: { Cookie: 'session=gamma' } })],
      }),
    ]);
    expect(calls[3]).toEqual(['moveQueueItem', { fromIndex: 2, toIndex: 0 }]);

    // A full setQueue rebuild still resolves the updated private Cookie from the vault.
    port.setMediaItems(port.getQueue());
    await port.flush();
    const rebuilt = JSON.parse(vi.mocked(module.command).mock.calls[4][1]) as {
      items: { id: string; headers?: { Cookie: string } }[];
    };
    expect(rebuilt.items).toEqual([
      expect.objectContaining({ id: 'two', headers: { Cookie: 'session=beta-new' } }),
      expect.objectContaining({ id: 'one', headers: { Cookie: 'session=alpha' } }),
      expect.objectContaining({ id: 'three', headers: { Cookie: 'session=gamma' } }),
    ]);

    const publicJson = JSON.stringify(port.getSnapshot());
    const persistedJson = serializePersistablePlayerState(port.getSnapshot());
    for (const text of [publicJson, persistedJson]) {
      expect(text).not.toContain('Cookie');
      expect(text).not.toContain('session=');
      expect(text).not.toContain('sessionToken');
      expect(text).not.toContain('authorization_header');
      expect(text).not.toContain('must-never-leave');
    }
    port.dispose();
  });

  it('rolls the private source vault back when a same-ID replacement is rejected', async () => {
    const command = vi.fn(async (_name: string, _payloadJson: string) => undefined);
    const module = nativeModule({ command });
    const port = createNativePlayerPort({ nativeModule: module, emitter });
    port.setMediaItem(remoteItem('one', 'session=original'));
    await port.flush();

    command.mockRejectedValueOnce(new Error('replacement rejected'));
    port.replaceMediaItem(0, remoteItem('one', 'session=rejected'));
    await expect(port.flush()).rejects.toMatchObject({ operation: 'replaceMediaItem' });

    port.addMediaItem(remoteItem('two', 'session=two'));
    await port.flush();
    port.setMediaItems(port.getQueue());
    await port.flush();
    const payload = JSON.parse(command.mock.calls.at(-1)?.[1] ?? '{}') as {
      items: { id: string; headers?: { Cookie: string } }[];
    };
    expect(payload.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'one', headers: { Cookie: 'session=original' } }),
      expect.objectContaining({ id: 'two', headers: { Cookie: 'session=two' } }),
    ]));
    expect(JSON.stringify(port.getSnapshot())).not.toContain('session=');
    port.dispose();
  });

  it('maps the exact Native-v1 snapshot schema into seconds and exact media IDs', async () => {
    const module = nativeModule({
      command: vi.fn(async (_name, payloadJson) => {
        const payload = JSON.parse(payloadJson) as { items: { id: string }[] };
        return {
          snapshotJson: nativeSnapshot(payload.items.map((item) => item.id), {
            currentIndex: 1,
            positionMs: 1_250,
            isPlaying: true,
            extras: {
              track: { id: 'safe' },
              access_token: 'must-be-redacted',
              nested: { passwordHash: 'also-redacted', safe: true },
            },
          }),
        };
      }),
    });
    const port = createNativePlayerPort({ nativeModule: module, emitter });
    port.setMediaItems([remoteItem('one'), remoteItem('two')], 1);
    await port.flush();

    expect(port.getActiveMediaItemIndex()).toBe(1);
    expect(port.getActiveMediaItem()?.mediaId).toBe('two');
    expect(port.getProgress()).toEqual({
      position: 1.25,
      duration: 12.5,
      buffered: 8,
      cached: 0,
    });
    expect(port.getPlaybackState()).toBe(PlaybackState.Ready);
    expect(port.isPlaying()).toBe(true);
    expect(JSON.stringify(port.getSnapshot())).not.toContain('must-be-redacted');
    expect(JSON.stringify(port.getSnapshot())).not.toContain('also-redacted');
    port.dispose();
  });

  it('never sends restored items without a rehydrated private source back to native', async () => {
    const command = vi.fn(async (_name: string, _payloadJson: string) => undefined);
    const port = createNativePlayerPort({
      nativeModule: nativeModule({ command }),
      emitter,
    });
    const rejected: unknown[] = [];
    port.addEventListener(Event.CommandRejected, (event) => rejected.push(event));
    emitter.emit(NATIVE_SNAPSHOT_EVENT, {
      snapshotJson: nativeSnapshot(['one', 'two'], { currentIndex: 0 }),
    });

    expect(port.getQueue().map((item) => ({ id: item.mediaId, title: item.title }))).toEqual([
      { id: 'one', title: 'Native one' },
      { id: 'two', title: 'Native two' },
    ]);
    expect(String(port.getQueue()[0].url)).toMatch(/^file:\/\/\/__loggerythm_source_unavailable__/);
    expect(String(port.getQueue()[0].url)).not.toContain('http');

    const expectSourceUnavailable = async (operation: () => void): Promise<void> => {
      const callsBefore = command.mock.calls.length;
      operation();
      await expect(port.flush()).rejects.toMatchObject({ code: 'source-unavailable' });
      expect(command).toHaveBeenCalledTimes(callsBefore);
    };

    // Full-queue or item-payload commands must never serialize display-only placeholders.
    await expectSourceUnavailable(() => port.setMediaItems(port.getQueue()));
    await expectSourceUnavailable(() => port.replaceQueue(port.getQueue(), 0, 0, false));
    await expect(port.startQueue(port.getQueue(), 0)).rejects.toMatchObject({
      operation: 'replaceQueue', code: 'source-unavailable',
    });
    await expect(port.flush()).resolves.toBeUndefined();
    await expectSourceUnavailable(() => port.replaceMediaItem(0, port.getQueue()[0]));
    expect(port.getQueue().map((item) => item.mediaId)).toEqual(['one', 'two']);
    expect(JSON.stringify(rejected)).not.toContain('__loggerythm_source_unavailable__');
    expect(JSON.stringify(rejected)).not.toContain('file:');

    // Granular mutations that do not re-upload restored sources work safely on restored
    // queues without ever serializing placeholder URLs back to native.
    port.addMediaItem(remoteItem('three'));
    port.moveMediaItem(2, 1);
    port.skipToIndex(1);
    await port.flush();
    expect(command).toHaveBeenCalledTimes(3);
    expect(command.mock.calls.map(([name]) => name)).toEqual([
      'addQueueItems',
      'moveQueueItem',
      'skipToIndex',
    ]);
    command.mock.calls.forEach(([_name, payloadJson]) => {
      expect(payloadJson).not.toContain('__loggerythm_source_unavailable__');
      expect(payloadJson).not.toContain('redacted.invalid');
    });
    port.dispose();
  });

  it('reconciles snapshot and event envelopes without exposing native details', () => {
    const port = createNativePlayerPort({ nativeModule: nativeModule(), emitter });
    const errors: unknown[] = [];
    port.addEventListener(Event.PlaybackError, (event) => errors.push(event));

    emitter.emit(NATIVE_SNAPSHOT_EVENT, {
      snapshotJson: nativeSnapshot(['native-one'], {
        extras: { safe: true, refreshToken: 'never-public' },
      }),
    });
    emitter.emit(NATIVE_PLAYER_EVENT, {
      eventJson: JSON.stringify({ schemaVersion: 1, type: 'error', code: 'player-error' }),
      headers: { Cookie: 'not-an-event-field' },
    });

    expect(port.getQueue().map((item) => item.mediaId)).toEqual(['native-one']);
    expect(port.getPlaybackState()).toBe(PlaybackState.Error);
    expect(errors).toContainEqual({ code: 'unknown', message: 'Playback failed' });
    emitter.emit(NATIVE_PLAYER_EVENT, {
      eventJson: JSON.stringify({ schemaVersion: 1, type: 'error', code: 'player-error',
        status: 429, retryAfterSeconds: 45, message: 'never-public' }),
    });
    expect(errors).toContainEqual({ code: 'unknown', message: 'Playback failed', status: 429, retryAfterSeconds: 45 });
    emitter.emit(NATIVE_PLAYER_EVENT, {
      eventJson: JSON.stringify({ schemaVersion: 1, type: 'error', code: 'player-error',
        category: 'network', message: 'never-public' }),
    });
    expect(errors).toContainEqual({ code: 'network', message: 'Playback failed' });
    expect(JSON.stringify({ errors, snapshot: port.getSnapshot() })).not.toContain('never-public');
    expect(JSON.stringify({ errors, snapshot: port.getSnapshot() })).not.toContain('Cookie');
    port.dispose();
  });

  it('passes the Media3 error code and name of a player error through, and reports wrong types while still recovering', () => {
    const port = createNativePlayerPort({ nativeModule: nativeModule(), emitter });
    const errors: unknown[] = [];
    port.addEventListener(Event.PlaybackError, (event) => errors.push(event));
    const emit = (fields: Record<string, unknown>) => emitter.emit(NATIVE_PLAYER_EVENT, {
      eventJson: JSON.stringify({
        schemaVersion: 1, type: 'error', code: 'player-error', category: 'network', ...fields,
      }),
    });

    emit({ errorCode: 2001, errorName: 'ERROR_CODE_IO_NETWORK_CONNECTION_FAILED' });
    expect(errors.at(-1)).toEqual({
      code: 'network',
      message: 'Playback failed',
      errorCode: 2001,
      errorName: 'ERROR_CODE_IO_NETWORK_CONNECTION_FAILED',
    });
    expect(reportFault).not.toHaveBeenCalled();
    for (const invalid of [{ errorCode: '2001' }, { errorName: 7 }]) {
      emit(invalid);
      expect(errors.at(-1)).toEqual({ code: 'network', message: 'Playback failed' });
    }
    expect(errors).toHaveLength(3);
    expect(reportFault).toHaveBeenCalledTimes(2);
    port.dispose();
  });

  it.each([
    ['player-operation-failed', 'player-operation-failed'],
    ['Cookie: session=secret', null],
    ['E_NATIVE', null],
  ])('keeps only a well-formed native rejection code (%s)', async (code, expected) => {
    const rejection = Object.assign(new Error('https://host.test/?token=secret'), { code });
    const port = createNativePlayerPort({
      nativeModule: nativeModule({
        command: vi.fn(async () => { throw rejection; }),
        getSnapshot: vi.fn(async () => { throw rejection; }),
        setNotificationFavoriteState: vi.fn(async () => { throw rejection; }),
      }),
      emitter,
    });
    const rejected: { nativeCode?: string }[] = [];
    port.addEventListener(Event.CommandRejected, (event) => rejected.push(event));

    port.setMediaItem(remoteItem('one'));
    const failure = await port.flush().then(
      () => { throw new Error('expected a rejection'); },
      (error: Error) => error,
    );
    expect(failure).toMatchObject({ operation: 'setMediaItem', nativeCode: expected });
    expect(failure.message).toBe(
      `Player command could not be applied (setMediaItem: native-rejected${
        expected === null ? '' : `, native ${expected}`
      })`,
    );
    expect(rejected[0]?.nativeCode).toBe(expected ?? undefined);
    await expect(port.setNotificationFavoriteState('queue:track:1', true)).rejects.toMatchObject({
      operation: 'setNotificationFavoriteState',
      nativeCode: expected,
    });
    expect(JSON.stringify(rejected)).not.toContain('secret');
    port.dispose();
  });

  it('publishes exact notification favorite state and decodes remote toggle requests', async () => {
    const module = nativeModule();
    const port = createNativePlayerPort({ nativeModule: module, emitter });
    const requests: unknown[] = [];
    port.addEventListener(Event.RemoteToggleFavorite, (event) => requests.push(event));

    await port.setNotificationFavoriteState('queue:track:42', false);
    expect(module.setNotificationFavoriteState).toHaveBeenCalledWith('queue:track:42', false);
    emitter.emit(NATIVE_PLAYER_EVENT, {
      eventJson: JSON.stringify({
        schemaVersion: 1,
        type: 'notification-favorite-request',
        itemId: 'queue:track:42',
        requestedLiked: true,
      }),
    });

    expect(requests).toEqual([{ mediaId: 'queue:track:42', requestedLiked: true }]);
    await expect(port.setNotificationFavoriteState('queue:track:42', null)).rejects.toThrow(
      'must both be null or set',
    );
    port.dispose();
  });

  it('does not publish product transitions for optimistic queue state or its native rejection', async () => {
    const module = nativeModule({
      command: vi.fn(async () => {
        throw new Error('native queue rejected');
      }),
    });
    const port = createNativePlayerPort({ nativeModule: module, emitter });
    const transitions: unknown[] = [];
    port.addEventListener(Event.MediaItemTransition, (event) => transitions.push(event));

    port.setMediaItem(remoteItem('one'));
    expect(port.getActiveMediaItem()?.mediaId).toBe('one');
    expect(transitions).toEqual([]);

    await expect(port.flush()).rejects.toMatchObject({
      operation: 'setMediaItem',
      code: 'native-rejected',
    });
    expect(port.getQueue()).toEqual([]);
    expect(transitions).toEqual([]);
    port.dispose();
  });

  it('publishes one transition only for one confirmed native transition event', () => {
    const port = createNativePlayerPort({ nativeModule: nativeModule(), emitter });
    const transitions: unknown[] = [];
    port.addEventListener(Event.MediaItemTransition, (event) => transitions.push(event));

    emitter.emit(NATIVE_SNAPSHOT_EVENT, {
      snapshotJson: nativeSnapshot(['one'], { currentIndex: 0 }),
    });
    expect(port.getActiveMediaItem()?.mediaId).toBe('one');
    expect(transitions).toEqual([]);

    emitter.emit(NATIVE_PLAYER_EVENT, {
      eventJson: JSON.stringify({
        schemaVersion: 1,
        type: 'media-item-transition',
        itemId: 'one',
        reason: 'auto',
      }),
    });

    expect(transitions).toHaveLength(1);
    expect(transitions[0]).toMatchObject({
      item: { mediaId: 'one' },
      index: 0,
      reason: 'auto',
    });
    port.dispose();
  });

  it('keeps confirmed repeat-one transitions for the same native item distinct', () => {
    const port = createNativePlayerPort({ nativeModule: nativeModule(), emitter });
    const transitions: unknown[] = [];
    port.addEventListener(Event.MediaItemTransition, (event) => transitions.push(event));
    emitter.emit(NATIVE_SNAPSHOT_EVENT, {
      snapshotJson: nativeSnapshot(['one'], { currentIndex: 0 }),
    });
    const repeatEvent = {
      eventJson: JSON.stringify({
        schemaVersion: 1,
        type: 'media-item-transition',
        itemId: 'one',
        reason: 'repeat',
      }),
    };

    emitter.emit(NATIVE_PLAYER_EVENT, repeatEvent);
    emitter.emit(NATIVE_PLAYER_EVENT, repeatEvent);

    expect(transitions).toHaveLength(2);
    expect(transitions).toEqual([
      expect.objectContaining({ index: 0, reason: 'repeat' }),
      expect.objectContaining({ index: 0, reason: 'repeat' }),
    ]);
    port.dispose();
  });

  it('routes a confirmed transition to either foreground or background, never both', () => {
    const port = createNativePlayerPort({ nativeModule: nativeModule(), emitter });
    const foreground: unknown[] = [];
    const background = vi.fn(async (_event: unknown) => undefined);
    port.addEventListener(Event.MediaItemTransition, (event) => foreground.push(event));
    port.registerBackgroundEventHandler(() => background);
    emitter.emit(NATIVE_SNAPSHOT_EVENT, {
      snapshotJson: nativeSnapshot(['one'], { currentIndex: 0 }),
    });
    const eventJson = JSON.stringify({
      schemaVersion: 1,
      type: 'media-item-transition',
      itemId: 'one',
      reason: 'auto',
    });

    emitter.emit(NATIVE_PLAYER_EVENT, { eventJson, background: true });
    expect(background).toHaveBeenCalledOnce();
    expect(foreground).toEqual([]);

    emitter.emit(NATIVE_PLAYER_EVENT, { eventJson, background: false });
    expect(background).toHaveBeenCalledOnce();
    expect(foreground).toHaveLength(1);
    port.dispose();
  });

  it('turns sanitized snapshot ticks into one progress event per relevant advance', () => {
    const port = createNativePlayerPort({
      nativeModule: nativeModule(),
      emitter,
      now: () => 123_456,
    });
    const progress: unknown[] = [];
    port.addEventListener(Event.PlaybackProgressUpdated, (event) => progress.push(event));

    emitter.emit(NATIVE_SNAPSHOT_EVENT, {
      snapshotJson: nativeSnapshot(['one'], { positionMs: 1_000, isPlaying: true }),
    });
    emitter.emit(NATIVE_SNAPSHOT_EVENT, {
      snapshotJson: nativeSnapshot(['one'], { positionMs: 1_000, isPlaying: true }),
    });
    emitter.emit(NATIVE_SNAPSHOT_EVENT, {
      snapshotJson: nativeSnapshot(['one'], { positionMs: 2_000, isPlaying: true }),
    });

    expect(progress).toEqual([
      { mediaId: 'one', position: 1, duration: 12.5, timestamp: 123_456 },
      { mediaId: 'one', position: 2, duration: 12.5, timestamp: 123_456 },
    ]);
    expect(JSON.stringify(progress)).not.toContain('Cookie');
    port.dispose();
  });

  it('applies the small progress payload without re-decoding or replacing the queue', () => {
    const module = nativeModule();
    const port = createNativePlayerPort({ nativeModule: module, emitter, now: () => 42 });
    const progress: unknown[] = [];
    port.addEventListener(Event.PlaybackProgressUpdated, (event) => progress.push(event));
    emitter.emit(NATIVE_SNAPSHOT_EVENT, {
      snapshotJson: nativeSnapshot(['one', 'two'], { positionMs: 1_000, isPlaying: true }),
    });
    const before = port.getSnapshot();

    emitter.emit(NATIVE_PROGRESS_EVENT, nativeProgress({
      positionMs: 2_500,
      sleepTimer: { type: 'time', remainingMs: 60_000, fadeOutMs: 5_000 },
    }));

    const after = port.getSnapshot();
    expect(after.queue).toBe(before.queue);
    expect(after.queuePersistence).toBe(before.queuePersistence);
    expect(after.progress).toEqual({ position: 2.5, duration: 12.5, buffered: 9, cached: 0 });
    expect(after.isPlaying).toBe(true);
    expect(after.sleepTimer).toEqual({ type: 'time', remainingSeconds: 60, fadeOutSeconds: 5 });
    expect(progress.at(-1)).toEqual({ mediaId: 'one', position: 2.5, duration: 12.5, timestamp: 42 });
    expect(module.getSnapshot).not.toHaveBeenCalled();
    port.dispose();
  });

  it('re-reads the full snapshot once when progress reports a newer native revision', async () => {
    const reread = deferred<unknown>();
    const module = nativeModule({ getSnapshot: vi.fn(() => reread.promise) });
    const port = createNativePlayerPort({ nativeModule: module, emitter });
    emitter.emit(NATIVE_SNAPSHOT_EVENT, {
      snapshotJson: nativeSnapshot(['one', 'two'], { isPlaying: true, snapshotRevision: 4 }),
    });

    // Same current item: the position is still applied while the queue is re-read.
    emitter.emit(NATIVE_PROGRESS_EVENT, nativeProgress({ snapshotRevision: 5, positionMs: 3_000 }));
    emitter.emit(NATIVE_PROGRESS_EVENT, nativeProgress({ snapshotRevision: 5, positionMs: 4_000 }));
    await Promise.resolve();
    expect(port.getSnapshot().progress.position).toBe(4);
    expect(module.getSnapshot).toHaveBeenCalledTimes(1);

    reread.resolve({
      snapshotJson: nativeSnapshot(['one', 'two', 'three'], {
        isPlaying: true,
        positionMs: 4_000,
        snapshotRevision: 6,
      }),
    });
    await port.flush();
    expect(port.getQueue().map((item) => item.mediaId)).toEqual(['one', 'two', 'three']);

    emitter.emit(NATIVE_PROGRESS_EVENT, nativeProgress({
      snapshotRevision: 6,
      positionMs: 5_000,
      queueLength: 3,
    }));
    await Promise.resolve();
    expect(port.getSnapshot().progress.position).toBe(5);
    expect(module.getSnapshot).toHaveBeenCalledTimes(1);
    port.dispose();
  });

  it('ignores a stale two-second update and a late failure of the previous stream', async () => {
    const module = nativeModule();
    const port = createNativePlayerPort({ nativeModule: module, emitter });
    const error = vi.fn();
    port.addEventListener(Event.PlaybackError, error);
    emitter.emit(NATIVE_SNAPSHOT_EVENT, {
      snapshotJson: nativeSnapshot(['one', 'two'], { snapshotRevision: 7, positionMs: 6_000, isPlaying: true }),
    });
    emitter.emit(NATIVE_PROGRESS_EVENT, nativeProgress({ snapshotRevision: 6, positionMs: 2_000 }));
    emitter.emit(NATIVE_SNAPSHOT_EVENT, {
      snapshotJson: nativeSnapshot(['one', 'two'], { snapshotRevision: 5, positionMs: 0 }),
    });
    emitter.emit(NATIVE_PLAYER_EVENT, {
      eventJson: JSON.stringify({
        schemaVersion: 1, type: 'error', itemId: 'old', code: 'player-error', errorCode: 1003,
      }),
    });
    await port.flush();
    expect(error).not.toHaveBeenCalled();
    expect(module.getSnapshot).not.toHaveBeenCalled();
    expect(port.isPlaying()).toBe(true);
    expect(port.getProgress().position).toBe(6);
    // Actual seeks still move backwards when the snapshot is current.
    emitter.emit(NATIVE_PROGRESS_EVENT, nativeProgress({ snapshotRevision: 7, positionMs: 1_000 }));
    expect(port.getProgress().position).toBe(1);
    port.dispose();
  });

  it('never applies a position to a different current item and re-reads the queue instead', async () => {
    const module = nativeModule({
      getSnapshot: vi.fn(async () => ({
        snapshotJson: nativeSnapshot(['one', 'two'], {
          currentIndex: 1,
          positionMs: 700,
          isPlaying: true,
          snapshotRevision: 2,
        }),
      })),
    });
    const port = createNativePlayerPort({ nativeModule: module, emitter });
    emitter.emit(NATIVE_SNAPSHOT_EVENT, {
      snapshotJson: nativeSnapshot(['one', 'two'], { positionMs: 9_000, isPlaying: true }),
    });

    emitter.emit(NATIVE_PROGRESS_EVENT, nativeProgress({
      currentIndex: 1,
      currentItemId: 'two',
      positionMs: 500,
    }));
    expect(port.getSnapshot().activeIndex).toBe(0);
    expect(port.getSnapshot().progress.position).toBe(9);

    await port.flush();
    expect(module.getSnapshot).toHaveBeenCalledTimes(1);
    expect(port.getSnapshot().activeIndex).toBe(1);
    expect(port.getSnapshot().progress.position).toBe(0.7);
    port.dispose();
  });

  it('reports malformed progress payloads with their cause and starts no recovery', () => {
    const port = createNativePlayerPort({ nativeModule: nativeModule(), emitter });
    emitter.emit(NATIVE_SNAPSHOT_EVENT, { snapshotJson: nativeSnapshot(['one', 'two']) });
    const errors: unknown[] = [];
    port.addEventListener(Event.PlaybackError, (event) => errors.push(event));

    emitter.emit(NATIVE_PROGRESS_EVENT, { snapshotJson: nativeSnapshot(['one', 'two']) });
    emitter.emit(NATIVE_PROGRESS_EVENT, nativeProgress({ extra: { queue: [] } }));
    emitter.emit(NATIVE_PROGRESS_EVENT, nativeProgress({ extra: { positionMs: -1 } }));
    emitter.emit(NATIVE_PROGRESS_EVENT, nativeProgress({ currentItemId: null }));

    expect(errors).toEqual([]);
    expect(reportFault.mock.calls.map(([{ source, error }]) => [source, (error as Error).message])).toEqual([
      ['progress', 'Native progress event is invalid'],
      ['progress', 'Native progress has invalid fields'],
      ['progress', 'progress positionMs must be a non-negative integer'],
      ['progress', 'Native progress index and item ID must both be null or non-null'],
    ]);
    expect(port.getSnapshot().progress.position).toBe(0);
    port.dispose();
  });

  it('reports unreadable events, command results and failed headless handlers', async () => {
    const module = nativeModule();
    const port = createNativePlayerPort({ nativeModule: module, emitter });
    const errors = vi.fn();
    port.addEventListener(Event.PlaybackError, errors);
    port.setMediaItem(remoteItem('one'));
    await port.flush();

    emitter.emit(NATIVE_PLAYER_EVENT, {
      eventJson: JSON.stringify({ schemaVersion: 1, type: 'from-a-newer-app' }),
    });
    vi.mocked(module.command).mockResolvedValueOnce({ snapshotJson: '{"schemaVersion":9}' });
    port.pause();
    await expect(port.flush()).rejects.toMatchObject({ code: 'reconciliation-conflict' });
    const handlerFailure = new Error('handler failed');
    port.registerBackgroundEventHandler(() => async () => {
      throw handlerFailure;
    });
    emitter.emit(NATIVE_PLAYER_EVENT, {
      background: true,
      eventJson: JSON.stringify({
        schemaVersion: 1, type: 'notification-favorite-request', itemId: 'one', requestedLiked: true,
      }),
    });
    await vi.waitFor(() => expect(reportFault).toHaveBeenCalledTimes(3));

    expect(reportFault.mock.calls.map(([fault]) => fault.source)).toEqual([
      'event', 'command-result', 'background-handler',
    ]);
    expect(reportFault.mock.calls[2][0].error).toBe(handlerFailure);
    expect(errors).not.toHaveBeenCalled();
    port.dispose();
  });

  it('rolls back rejected optimistic mutations and emits only a generic error', async () => {
    const module = nativeModule({
      command: vi.fn(async () => {
        throw new Error('Cookie: session=do-not-leak');
      }),
    });
    const port = createNativePlayerPort({ nativeModule: module, emitter });
    const rejected: unknown[] = [];
    port.addEventListener(Event.CommandRejected, (event) => rejected.push(event));

    port.setMediaItem(remoteItem('one'));
    expect(port.getQueue()).toHaveLength(1);
    await expect(port.flush()).rejects.toMatchObject({
      code: 'native-rejected',
      operation: 'setMediaItem',
    });

    expect(port.getQueue()).toHaveLength(0);
    expect(rejected).toEqual([{
      command: 'setMediaItem',
      code: 'native-rejected',
      message: 'Player command could not be applied',
    }]);
    expect(JSON.stringify(rejected)).not.toContain('session=do-not-leak');
    port.dispose();
  });

  it('keeps Media3 global shuffle disabled and rejects attempts to enable it', async () => {
    const module = nativeModule();
    const port = createNativePlayerPort({ nativeModule: module, emitter });

    expect(() => port.setShuffleEnabled(true)).toThrow('Native global shuffle cannot be enabled');
    port.setShuffleEnabled(false);
    await port.flush();

    expect(port.isShuffleEnabled()).toBe(false);
    expect(module.command).toHaveBeenCalledWith('setShuffleEnabled', '{"enabled":false}');
    port.dispose();
  });

  it('reads Autoplay from the native snapshot and sends the exact toggle command', async () => {
    const module = nativeModule();
    const port = createNativePlayerPort({ nativeModule: module, emitter });
    emitter.emit(NATIVE_SNAPSHOT_EVENT, {
      snapshotJson: nativeSnapshot(['one'], { autoRadioEnabled: true }),
    });
    expect(port.isAutoRadioEnabled()).toBe(true);

    port.setAutoRadioEnabled(false);
    expect(port.isAutoRadioEnabled()).toBe(false);
    await port.flush();
    expect(module.command).toHaveBeenCalledWith('setAutoRadioEnabled', '{"enabled":false}');
    expect(() => port.setAutoRadioEnabled('yes' as unknown as boolean))
      .toThrow('Autoplay state must be boolean');
    port.dispose();
  });

  it('rejects a native snapshot without an Autoplay state', () => {
    const port = createNativePlayerPort({ nativeModule: nativeModule(), emitter });
    emitter.emit(NATIVE_SNAPSHOT_EVENT, {
      snapshotJson: nativeSnapshot(['one'], { autoRadioEnabled: 'unknown' }),
    });
    expect(port.getQueue()).toEqual([]);
    port.dispose();
  });

  it('awaits the exact native remote-command acknowledgement without polluting flush', async () => {
    const registration = deferred<unknown>();
    const module = nativeModule({
      command: vi.fn((name) => name === 'setCommands'
        ? registration.promise
        : Promise.resolve(undefined)),
    });
    const port = createNativePlayerPort({ nativeModule: module, emitter });
    let settled = false;

    const pending = port.setCommands({
      capabilities: [PlayerCommand.PlayPause, PlayerCommand.Next],
      handling: 'native',
    }).then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);

    registration.resolve({ snapshotJson: nativeSnapshot([]) });
    await pending;

    expect(module.command).toHaveBeenCalledWith(
      'setCommands',
      '{"capabilities":["playPause","next"],"handling":"native"}',
    );
    await expect(port.flush()).resolves.toBeUndefined();
    port.dispose();
  });

  it('awaits native browse publication and reports rejection to its caller exactly once', async () => {
    const publication = deferred<unknown>();
    const module = nativeModule({ setBrowseTree: vi.fn(() => publication.promise) });
    const port = createNativePlayerPort({ nativeModule: module, emitter });
    let settled = false;
    const pending = port.setBrowseTree([]).then(() => { settled = true; });
    const rejected = expect(pending).rejects.toMatchObject({
      operation: 'setBrowseTree', code: 'native-rejected',
    });
    await Promise.resolve();
    expect(module.setBrowseTree).toHaveBeenCalledOnce();
    expect(settled).toBe(false);
    publication.reject(new Error('native persistence unavailable'));
    await rejected;
    await expect(port.flush()).resolves.toBeUndefined();
    port.dispose();
  });

  it('strictly rejects unsupported remote-command shapes before native dispatch', () => {
    const module = nativeModule();
    const port = createNativePlayerPort({ nativeModule: module, emitter });
    expect(() => port.setCommands({
      capabilities: [PlayerCommand.PlayPause, PlayerCommand.PlayPause],
      handling: 'native',
    })).toThrow('Remote capabilities must be unique');
    expect(() => port.setCommands({
      capabilities: [PlayerCommand.PlayPause],
      handling: 'js',
    })).toThrow('Remote command handling must be native');
    expect(() => port.setCommands({
      capabilities: [PlayerCommand.PlayPause],
      handling: 'native',
      forwardInterval: 15,
    } as RemoteControlConfig)).toThrow('unsupported fields');
    expect(module.command).not.toHaveBeenCalled();
    port.dispose();
  });

  it('wires native queue-persistence and sleep commands with their exact payloads', async () => {
    const module = nativeModule();
    const port = createNativePlayerPort({ nativeModule: module, emitter });

    expect(NATIVE_COMMAND_TRANSLATION.setQueuePersistenceState.support).toBe('vertical-slice');
    expect(NATIVE_COMMAND_TRANSLATION.sleepAfterTime.support).toBe('vertical-slice');
    expect(NATIVE_COMMAND_TRANSLATION.sleepAfterMediaItemAtIndex.support).toBe('vertical-slice');
    expect(NATIVE_COMMAND_TRANSLATION.cancelSleepTimer.support).toBe('vertical-slice');
    expect(NATIVE_COMMAND_TRANSLATION.setCommands.support).toBe('vertical-slice');
    expect(NATIVE_COMMAND_TRANSLATION.setShuffleEnabled.support).toBe('vertical-slice');

    port.setMediaItem(remoteItem('one'));
    port.setQueuePersistenceState({
      contextShuffleEnabled: true,
      contextShuffleRestoreOrder: ['one'],
    });
    port.sleepAfterTime(90, { fadeOutSeconds: 5 });
    port.sleepAfterMediaItemAtIndex(0);
    port.cancelSleepTimer();
    await port.flush();

    const calls = vi.mocked(module.command).mock.calls.slice(1).map(([name, payload]) => [
      name,
      JSON.parse(payload) as unknown,
    ]);
    expect(calls).toEqual([
      ['setQueuePersistenceState', {
        contextShuffleEnabled: true,
        contextShuffleRestoreOrder: ['one'],
      }],
      ['sleepAfterTime', { seconds: 90, fadeOutSeconds: 5 }],
      ['sleepAfterMediaItemAtIndex', { index: 0 }],
      ['cancelSleepTimer', {}],
    ]);
    expect(port.getSleepTimer()).toBeNull();
    port.dispose();
  });

  it('validates exact IDs, indexes, positions, URL schemes, and Cookie syntax synchronously', () => {
    const port = createNativePlayerPort({ nativeModule: nativeModule(), emitter });
    expect(() => port.setMediaItem({ ...remoteItem('one'), mediaId: 'not/allowed' })).toThrow(
      /1-128 characters/,
    );
    expect(() => port.setMediaItem({ ...remoteItem('one'), url: 'http://insecure.test/a' })).toThrow(
      /https: or file:/,
    );
    expect(() => port.setMediaItem({
      ...remoteItem('one'),
      url: { uri: 'https://safe.test/a', headers: { Authorization: 'Bearer secret' } },
    })).toThrow(/only one safe Cookie/);
    expect(() => port.setMediaItem({
      ...remoteItem('one'),
      url: { uri: 'https://safe.test/a', headers: { Cookie: 'a=b\r\nInjected: yes' } },
    })).toThrow(/only one safe Cookie/);
    expect(() => port.setMediaItems([remoteItem('same'), remoteItem('same')])).toThrow(
      /duplicate mediaId/,
    );
    expect(() => port.setMediaItem({ ...remoteItem('one'), url: 'file://remote-host/a.mp3' })).toThrow(
      /file URL must be local/,
    );
    expect(() => port.setMediaItem({ ...remoteItem('one'), url: 'file:///safe/a.mp3?token=x' })).toThrow(
      /file URL must be local/,
    );
    expect(() => port.setMediaItem({ ...remoteItem('one'), url: 'file:///safe/a.mp3#fragment' })).toThrow(
      /user info or a fragment/,
    );
    expect(() => port.setMediaItem({
      ...remoteItem('one'),
      url: { uri: 'file:///safe/a.mp3', headers: { Cookie: 'a=b' } },
    })).toThrow(/local file must not carry Cookie/);
    expect(() => port.seekTo(Number.POSITIVE_INFINITY)).toThrow(/finite/);
    expect(() => port.skipToIndex(0)).toThrow(/outside a 0-item queue/);
    expect(() => port.setMediaItem({ ...remoteItem('one'), url: 'file:///safe/a.mp3' })).not.toThrow();
    port.dispose();
  });

  it('uses the dedicated async setup, browse, persistence, and cache boundaries', async () => {
    const module = nativeModule({
      clearPersistedState: vi.fn(async () => ({ snapshotJson: nativeSnapshot([]) })),
    });
    const port = createNativePlayerPort({ nativeModule: module, emitter });
    await port.setupPlayer({
      sessionBinding: SESSION_BINDING,
      contentType: 'music',
      progressSync: {
        http: { url: 'https://safe.test/progress', headers: { Cookie: 'not-sent-by-setup' } },
      },
    });
    await port.setBrowseTree([]);
    await port.clearPersistedQueue();
    await port.clearCache();
    await port.flush();

    expect(module.setup).toHaveBeenCalledWith(JSON.stringify(SESSION_BINDING));
    expect(vi.mocked(module.setup).mock.calls[0][0]).not.toContain('progress');
    expect(vi.mocked(module.setup).mock.calls[0][0]).not.toContain('Cookie');
    expect(module.setBrowseTree).toHaveBeenCalledWith(JSON.stringify({
      root: {
        id: 'loggerythm:root',
        title: 'LoggeRythm',
        playable: false,
        children: [],
      },
    }));
    expect(module.clearPersistedState).toHaveBeenCalledOnce();
    expect(module.clearCache).toHaveBeenCalledOnce();
    expect(port.getSnapshot().isSetup).toBe(false);
    port.dispose();
  });

  it('accepts Media3\'s empty-timeline index sentinel during pre-setup cleanup only', async () => {
    const emptyTimeline = JSON.parse(nativeSnapshot([])) as Record<string, unknown>;
    emptyTimeline.currentIndex = 0;
    emptyTimeline.currentItemId = null;
    const module = nativeModule({
      clearPersistedState: vi.fn(async () => ({
        snapshotJson: JSON.stringify(emptyTimeline),
      })),
    });
    const port = createNativePlayerPort({ nativeModule: module, emitter });

    await expect(port.clearPersistedQueue()).resolves.toBeUndefined();

    expect(module.setup).not.toHaveBeenCalled();
    expect(port.getSnapshot()).toMatchObject({
      isSetup: false,
      queue: [],
      activeIndex: null,
      isPlaying: false,
    });
    port.dispose();
  });

  it('still rejects a nonzero empty-timeline index contradiction', async () => {
    const invalidEmptyTimeline = JSON.parse(nativeSnapshot([])) as Record<string, unknown>;
    invalidEmptyTimeline.currentIndex = 1;
    invalidEmptyTimeline.currentItemId = null;
    const module = nativeModule({
      clearPersistedState: vi.fn(async () => ({
        snapshotJson: JSON.stringify(invalidEmptyTimeline),
      })),
    });
    const port = createNativePlayerPort({ nativeModule: module, emitter });

    await expect(port.clearPersistedQueue()).rejects.toMatchObject({
      operation: 'clearPersistedQueue',
      code: 'native-rejected',
    });
    port.dispose();
  });

  it('strictly restores queue persistence, shuffle, and both native sleep timer shapes', () => {
    const port = createNativePlayerPort({ nativeModule: nativeModule(), emitter });

    emitter.emit(NATIVE_SNAPSHOT_EVENT, {
      snapshotJson: nativeSnapshot(['one', 'two'], {
        queuePersistence: {
          contextShuffleEnabled: true,
          contextShuffleRestoreOrder: ['stable:one', 'stable:two'],
        },
        shuffleEnabled: true,
        sleepTimer: { type: 'time', remainingMs: 12_500, fadeOutMs: 2_000 },
      }),
    });

    expect(port.getQueuePersistenceState()).toEqual({
      contextShuffleEnabled: true,
      contextShuffleRestoreOrder: ['stable:one', 'stable:two'],
    });
    expect(port.isShuffleEnabled()).toBe(true);
    expect(port.getSleepTimer()).toEqual({
      type: 'time',
      remainingSeconds: 12.5,
      fadeOutSeconds: 2,
    });

    emitter.emit(NATIVE_SNAPSHOT_EVENT, {
      snapshotJson: nativeSnapshot(['one', 'two'], {
        sleepTimer: { type: 'mediaItem', index: 1 },
      }),
    });
    expect(port.getSleepTimer()).toEqual({ type: 'mediaItem', index: 1 });
    port.dispose();
  });

  it('rejects missing or malformed required native persistence, shuffle, and timer fields', () => {
    const payload = (): Record<string, unknown> => (
      JSON.parse(nativeSnapshot(['one'])) as Record<string, unknown>
    );
    const withoutQueuePersistence = payload();
    delete withoutQueuePersistence.queuePersistence;
    const withoutShuffle = payload();
    delete withoutShuffle.shuffleEnabled;
    const withoutSleep = payload();
    delete withoutSleep.sleepTimer;
    const excessiveOrder = payload();
    excessiveOrder.queuePersistence = {
      contextShuffleEnabled: true,
      contextShuffleRestoreOrder: ['one', 'two'],
    };
    const disabledOrder = payload();
    disabledOrder.queuePersistence = {
      contextShuffleEnabled: false,
      contextShuffleRestoreOrder: ['one'],
    };
    const duplicateOrder = payload();
    duplicateOrder.queuePersistence = {
      contextShuffleEnabled: true,
      contextShuffleRestoreOrder: ['same', 'same'],
    };
    const invalidShuffle = payload();
    invalidShuffle.shuffleEnabled = 'false';
    const timerWithExtraField = payload();
    timerWithExtraField.sleepTimer = {
      type: 'time',
      remainingMs: 1_000,
      fadeOutMs: 0,
      privateValue: 'must-not-be-accepted',
    };
    const invalidFade = payload();
    invalidFade.sleepTimer = { type: 'time', remainingMs: 1_000, fadeOutMs: 86_400_001 };
    const invalidMediaIndex = payload();
    invalidMediaIndex.sleepTimer = { type: 'mediaItem', index: 1 };

    [
      withoutQueuePersistence,
      withoutShuffle,
      withoutSleep,
      excessiveOrder,
      disabledOrder,
      duplicateOrder,
      invalidShuffle,
      timerWithExtraField,
      invalidFade,
      invalidMediaIndex,
    ].forEach((invalid) => {
      const isolatedEmitter = new FakeEmitter();
      const port = createNativePlayerPort({ nativeModule: nativeModule(), emitter: isolatedEmitter });
      const errors: unknown[] = [];
      port.addEventListener(Event.PlaybackError, (event) => errors.push(event));

      isolatedEmitter.emit(NATIVE_SNAPSHOT_EVENT, { snapshotJson: JSON.stringify(invalid) });

      // Not a stream failure: no recovery event, but the cause is reported.
      expect(errors).toEqual([]);
      expect(reportFault).toHaveBeenCalledExactlyOnceWith({
        source: 'snapshot',
        error: expect.any(Error),
      });
      reportFault.mockClear();
      expect(port.getQueue()).toEqual([]);
      port.dispose();
    });
  });

  it.each([
    undefined,
    null,
    {},
    { accountScope: 'user:7', origin: SESSION_BINDING.origin, extra: true },
    { accountScope: 'account:7', origin: SESSION_BINDING.origin },
    { accountScope: 'user:0', origin: SESSION_BINDING.origin },
    { accountScope: 'user:01', origin: SESSION_BINDING.origin },
    { accountScope: 'user:9007199254740992', origin: SESSION_BINDING.origin },
    { accountScope: 'user:7', origin: 'http://loggerythm.logge.top' },
    { accountScope: 'user:7', origin: 'https://LOGGERYTHM.logge.top' },
    { accountScope: 'user:7', origin: 'https://loggerythm.logge.top/' },
    { accountScope: 'user:7', origin: 'https://loggerythm.logge.top:443' },
    { accountScope: 'user:7', origin: 'https://loggerythm.logge.top/path' },
    { accountScope: 'user:7', origin: `https://${'a'.repeat(506)}.test` },
  ])('rejects an invalid or non-exact native session binding: %j', (sessionBinding) => {
    const module = nativeModule();
    const port = createNativePlayerPort({ nativeModule: module, emitter });

    expect(() => port.setupPlayer({ sessionBinding } as never)).toThrow(
      'Player session binding is invalid',
    );
    expect(module.setup).not.toHaveBeenCalled();
    port.dispose();
  });

  it('keeps a binding reserved through setup failure and releases it only after cleanup', async () => {
    const firstSetup = deferred<void>();
    const setup = vi.fn()
      .mockReturnValueOnce(firstSetup.promise)
      .mockResolvedValueOnce(undefined);
    const cleanup = vi.fn()
      .mockRejectedValueOnce(new Error('cleanup rejected'))
      .mockResolvedValueOnce(undefined);
    const module = nativeModule({
      setup,
      clearPersistedState: cleanup,
    });
    const port = createNativePlayerPort({ nativeModule: module, emitter });

    const first = port.setupPlayer({ sessionBinding: SESSION_BINDING });
    expect(() => port.setupPlayer({
      sessionBinding: { ...SESSION_BINDING, accountScope: 'user:8' },
    })).toThrow('Player command could not be applied');
    firstSetup.reject(new Error('setup rejected'));
    await expect(first).rejects.toMatchObject({ operation: 'setupPlayer' });
    expect(() => port.setupPlayer({
      sessionBinding: { ...SESSION_BINDING, accountScope: 'user:8' },
    })).toThrow('Player command could not be applied');

    await expect(port.clearPersistedQueue()).rejects.toMatchObject({
      operation: 'clearPersistedQueue',
    });
    expect(() => port.setupPlayer({
      sessionBinding: { ...SESSION_BINDING, accountScope: 'user:8' },
    })).toThrow('Player command could not be applied');

    await expect(port.clearPersistedQueue()).resolves.toBeUndefined();
    expect(port.getSnapshot().isSetup).toBe(false);
    await expect(port.setupPlayer({
      sessionBinding: { ...SESSION_BINDING, accountScope: 'user:8' },
    })).resolves.toBeUndefined();
    expect(module.setup).toHaveBeenCalledTimes(2);
    port.dispose();
  });

  it('uses granular native mutations for live queue edits and index skips without setQueue or play', async () => {
    const module = nativeModule();
    const port = createNativePlayerPort({ nativeModule: module, emitter });
    port.setMediaItems([remoteItem('one'), remoteItem('two'), remoteItem('three')], 1);
    port.play();
    await port.flush();
    emitter.emit(NATIVE_SNAPSHOT_EVENT, {
      snapshotJson: nativeSnapshot(['one', 'two', 'three'], {
        currentIndex: 1,
        positionMs: 4_250,
        isPlaying: true,
      }),
    });
    vi.mocked(module.command).mockClear();

    // Add to queue, Play Next (insert after active), reorder, remove non-active, skipToIndex.
    port.addMediaItem(remoteItem('four'));
    port.insertMediaItem(2, remoteItem('next'));
    port.moveMediaItem(4, 2);
    port.removeMediaItem(0);
    port.removeMediaItems(2, 4);
    expect(port.getActiveMediaItem()?.mediaId).toBe('two');
    expect(port.getActiveMediaItemIndex()).toBe(0);
    expect(port.isPlaying()).toBe(true);
    expect(port.getPlaybackState()).toBe(PlaybackState.Ready);
    expect(port.getProgress()).toEqual({
      position: 4.25,
      duration: 12.5,
      buffered: 8,
      cached: 0,
    });

    port.skipToIndex(1);
    await port.flush();

    const calls = vi.mocked(module.command).mock.calls.map(([name, payload]) => [
      name,
      JSON.parse(payload) as Record<string, unknown>,
    ]);
    expect(calls.map(([name]) => name)).toEqual([
      'addQueueItems',
      'addQueueItems',
      'moveQueueItem',
      'removeQueueItems',
      'removeQueueItems',
      'skipToIndex',
    ]);
    expect(calls[0][1]).toMatchObject({ index: 3, items: [{ id: 'four' }] });
    expect(calls[1][1]).toMatchObject({ index: 2, items: [{ id: 'next' }] });
    expect(calls[2][1]).toEqual({ fromIndex: 4, toIndex: 2 });
    expect(calls[3][1]).toEqual({ fromIndex: 0, toIndex: 1 });
    expect(calls[4][1]).toEqual({ fromIndex: 2, toIndex: 4 });
    expect(calls[5][1]).toEqual({ index: 1 });
    // Never sends setQueue, stale startPositionMs, or redundant play for live queue edits.
    expect(calls.some(([name]) => name === 'setQueue' || name === 'play')).toBe(false);
    port.dispose();
  });

  it('keeps paused playback paused at the exact position across queue edits, and transitions intentionally on active removal', async () => {
    const module = nativeModule();
    const port = createNativePlayerPort({ nativeModule: module, emitter });
    port.setMediaItems([remoteItem('one'), remoteItem('two'), remoteItem('three')], 1);
    await port.flush();
    emitter.emit(NATIVE_SNAPSHOT_EVENT, {
      snapshotJson: nativeSnapshot(['one', 'two', 'three'], {
        currentIndex: 1,
        positionMs: 6_500,
        isPlaying: false,
      }),
    });
    vi.mocked(module.command).mockClear();

    port.insertMediaItem(0, remoteItem('zero'));
    port.insertMediaItem(3, remoteItem('play-next'));
    port.moveMediaItem(4, 3);
    port.removeMediaItem(0);
    expect(port.getActiveMediaItem()?.mediaId).toBe('two');
    expect(port.getActiveMediaItemIndex()).toBe(1);
    expect(port.isPlaying()).toBe(false);
    expect(port.getProgress()).toEqual({
      position: 6.5,
      duration: 12.5,
      buffered: 8,
      cached: 0,
    });

    // Removing the currently active item is an intentional track change to the next item at 0s.
    port.removeMediaItem(1);
    expect(port.getActiveMediaItem()?.mediaId).toBe('three');
    expect(port.getActiveMediaItemIndex()).toBe(1);
    expect(port.isPlaying()).toBe(false);
    expect(port.getProgress()).toEqual({
      position: 0,
      duration: 0,
      buffered: 0,
      cached: 0,
    });

    await port.flush();
    expect(vi.mocked(module.command).mock.calls.map(([name]) => name)).toEqual([
      'addQueueItems',
      'addQueueItems',
      'moveQueueItem',
      'removeQueueItems',
      'removeQueueItems',
    ]);
    port.dispose();
  });

  it('sends atomic replaceQueue with explicit resume flag and preserves active progress when unchanged', async () => {
    const module = nativeModule();
    const port = createNativePlayerPort({ nativeModule: module, emitter });
    port.setMediaItems([remoteItem('one'), remoteItem('two')], 1);
    port.play();
    await port.flush();
    emitter.emit(NATIVE_SNAPSHOT_EVENT, {
      snapshotJson: nativeSnapshot(['one', 'two'], {
        currentIndex: 1,
        positionMs: 7_200,
        isPlaying: true,
      }),
    });
    vi.mocked(module.command).mockClear();

    port.replaceQueue([remoteItem('two'), remoteItem('three')], 0, 7.2, false);
    expect(port.getActiveMediaItem()?.mediaId).toBe('two');
    expect(port.getActiveMediaItemIndex()).toBe(0);
    expect(port.isPlaying()).toBe(true);
    expect(port.getProgress()).toEqual({
      position: 7.2,
      duration: 12.5,
      buffered: 8,
      cached: 0,
    });

    await port.flush();
    expect(vi.mocked(module.command).mock.calls).toHaveLength(1);
    expect(vi.mocked(module.command).mock.calls[0][0]).toBe('replaceQueue');
    expect(JSON.parse(vi.mocked(module.command).mock.calls[0][1])).toMatchObject({
      startIndex: 0,
      startPositionMs: 7_200,
      resume: false,
      items: [{ id: 'two' }, { id: 'three' }],
    });
    port.dispose();
  });

  it('maps repeat mode to the exact v1 payload', async () => {
    const module = nativeModule();
    const port = createNativePlayerPort({ nativeModule: module, emitter });
    port.setRepeatMode(RepeatMode.All);
    await port.flush();
    expect(module.command).toHaveBeenCalledWith('setRepeatMode', '{"mode":"all"}');
    expect(port.getRepeatMode()).toBe(RepeatMode.All);
    port.dispose();
  });

  it('maps browse categories through a non-playable root with sanitized private leaf extras', () => {
    const tree = mapBrowseTreeToNative([{
      mediaId: 'library:likes',
      title: 'Liked songs',
      items: [{
        mediaId: 'liked:one',
        title: 'One',
        artist: 'Logge',
        albumTitle: 'Library Album',
        url: {
          uri: 'https://loggerythm.test/api/tracks/one/stream',
          headers: { Cookie: 'session=browse-private' },
        },
        duration: 2.5,
        extras: { track: { id: 'one' }, refreshToken: 'never-external' },
      }],
    }]);

    expect(tree).toEqual({
      root: {
        id: 'loggerythm:root',
        title: 'LoggeRythm',
        playable: false,
        children: [{
          id: 'library:likes',
          title: 'Liked songs',
          playable: false,
          children: [{
            id: 'liked:one',
            title: 'One',
            artist: 'Logge',
            album: 'Library Album',
            durationMs: 2_500,
            playable: true,
            url: 'https://loggerythm.test/api/tracks/one/stream',
            headers: { Cookie: 'session=browse-private' },
            extras: { track: { id: 'one' } },
          }],
        }],
      },
    });
    expect(JSON.stringify(tree)).not.toContain('never-external');
    expect(JSON.stringify(tree)).not.toContain('refreshToken');
  });

  it('keeps container browse nodes free of extras and omits absent leaf extras', () => {
    const tree = mapBrowseTreeToNative([{
      mediaId: 'library:playlists',
      title: 'Playlists',
      items: [{
        mediaId: 'playlist:one',
        title: 'One',
        artist: 'Owner',
        children: [{
          mediaId: 'playlist:one:0',
          title: 'Legacy leaf',
          url: 'https://loggerythm.test/api/tracks/legacy/stream',
        }],
      }],
    }]);
    const category = tree.root.children?.[0];
    const container = category?.children?.[0];
    expect(tree.root).not.toHaveProperty('extras');
    expect(category).not.toHaveProperty('extras');
    expect(container).not.toHaveProperty('extras');
    expect(container?.children?.[0]).not.toHaveProperty('extras');
  });

  it('keeps full Track metadata for car-selected browse leaves across native snapshots', async () => {
    const track = {
      id: '7',
      title: 'Car Track',
      artist: 'Logge',
      artists: [{ id: '1', name: 'Logge' }],
    };
    const module = nativeModule();
    const port = createNativePlayerPort({ nativeModule: module, emitter });
    await port.setupPlayer({ sessionBinding: SESSION_BINDING });
    await port.setBrowseTree([{
      mediaId: 'library:liked',
      title: 'Liked',
      items: [{
        mediaId: 'liked:0:7',
        title: 'Car Track',
        artist: 'Logge',
        url: {
          uri: 'https://loggerythm.logge.top/api/tracks/7/stream',
          headers: { Cookie: 'sf_session=browse-private' },
        },
        extras: { track, radio: false, sessionToken: 'never-native' },
      }],
    }]);
    const sent = vi.mocked(module.setBrowseTree).mock.calls[0][0];
    const sentLeaf = JSON.parse(sent).root.children[0].children[0];
    expect(sentLeaf.extras).toEqual({ track, radio: false });
    expect(sent).not.toContain('never-native');

    // An older native sidecar reports `{}`; the known same-account source wins.
    emitter.emit(NATIVE_SNAPSHOT_EVENT, {
      snapshotJson: nativeSnapshot(['liked:0:7'], { extras: {} }),
    });
    expect(mediaItemToTrack(port.getQueue()[0])).toEqual(track);
    expect(port.getQueue()[0].extras).toEqual({ track, radio: false });
    expect(JSON.stringify(port.getSnapshot())).not.toContain('browse-private');
    expect(JSON.stringify(port.getSnapshot())).not.toContain('never-native');

    // Native extras that are present remain authoritative.
    emitter.emit(NATIVE_SNAPSHOT_EVENT, {
      snapshotJson: nativeSnapshot(['liked:0:7'], {
        extras: { track: { ...track, title: 'Native Track' }, radio: false },
      }),
    });
    expect(mediaItemToTrack(port.getQueue()[0])?.title).toBe('Native Track');
    port.dispose();
  });

  it('restores a car-created queue cold from native private extras without a JS source', () => {
    const track = { id: '9', title: 'Restored', artist: 'Logge', artists: [] };
    const port = createNativePlayerPort({ nativeModule: nativeModule(), emitter });
    emitter.emit(NATIVE_SNAPSHOT_EVENT, {
      snapshotJson: nativeSnapshot(['liked:0:9'], { extras: { track, radio: false } }),
    });
    expect(mediaItemToTrack(port.getQueue()[0])).toEqual(track);

    emitter.emit(NATIVE_SNAPSHOT_EVENT, {
      snapshotJson: nativeSnapshot(['liked:1:9'], { extras: {} }),
    });
    // Without a known source, an empty native sidecar stays empty and fails loudly downstream.
    expect(port.getQueue()[0].extras).toEqual({});
    expect(() => mediaItemToTrack(port.getQueue()[0])).toThrow(/missing Track metadata/);
    port.dispose();
  });

  it('reuses frozen queue and active item references on progress-only 1s ticks while preserving cookie stripping', async () => {
    const module = nativeModule();
    const port = createNativePlayerPort({ nativeModule: module, emitter });
    await port.setupPlayer({ sessionBinding: SESSION_BINDING });
    const track = { id: '42', title: 'Steady', artist: 'Logge', artists: [{ id: '1', name: 'Logge' }] };
    port.setMediaItems([{
      mediaId: 'track:42',
      title: 'Steady',
      artist: 'Logge',
      url: {
        uri: 'https://loggerythm.logge.top/api/tracks/42/stream',
        headers: { Cookie: 'sf_session=secret-cookie' },
      },
      extras: { track, radio: false, token: 'never-public' },
    }], 0);
    await port.flush();

    emitter.emit(NATIVE_SNAPSHOT_EVENT, {
      snapshotJson: nativeSnapshot(['track:42'], {
        positionMs: 1_000,
        extras: { track, radio: false },
      }),
    });
    const firstSnapshot = port.getSnapshot();
    const firstActive = port.getActiveMediaItem();
    expect(Object.isFrozen(firstSnapshot.queue)).toBe(true);
    expect(Object.isFrozen(firstActive)).toBe(true);
    expect(JSON.stringify(firstSnapshot)).not.toContain('secret-cookie');
    expect(JSON.stringify(firstSnapshot)).not.toContain('never-public');

    emitter.emit(NATIVE_SNAPSHOT_EVENT, {
      snapshotJson: nativeSnapshot(['track:42'], {
        positionMs: 2_000,
        extras: { track, radio: false },
      }),
    });
    const secondSnapshot = port.getSnapshot();
    expect(secondSnapshot.progress.position).toBe(2);
    expect(secondSnapshot.queue).toBe(firstSnapshot.queue);
    expect(secondSnapshot.queue[0]).toBe(firstSnapshot.queue[0]);
    expect(port.getActiveMediaItem()).toBe(firstActive);
    expect(secondSnapshot.queuePersistence).toBe(firstSnapshot.queuePersistence);

    // A sensitive key or metadata change still goes through sanitization and updates the item ref.
    emitter.emit(NATIVE_SNAPSHOT_EVENT, {
      snapshotJson: nativeSnapshot(['track:42'], {
        positionMs: 3_000,
        extras: { track: { ...track, title: 'Steady (Live)' }, radio: false, secretToken: 'drop-me' },
      }),
    });
    const thirdSnapshot = port.getSnapshot();
    expect(thirdSnapshot.queue[0]).not.toBe(firstSnapshot.queue[0]);
    expect(mediaItemToTrack(thirdSnapshot.queue[0])?.title).toBe('Steady (Live)');
    expect(JSON.stringify(thirdSnapshot)).not.toContain('drop-me');
    port.dispose();
  });
});
