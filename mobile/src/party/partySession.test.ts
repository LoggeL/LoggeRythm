import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/error';
import type { PartyState, PartyTrack } from '../api/types';
import { strings } from '../localization';
import { PlaybackState, type PlayerSnapshot } from '../player/playerPort';
import type { PartyQueueSyncResult, PartyQueueTarget } from '../player/controller';
import type { PartyStreamHandlers } from './partyStream';
import {
  PARTY_BROADCAST_INTERVAL_MS,
  PARTY_BROADCAST_KEEPALIVE_MS,
  PARTY_FOLLOW_INTERVAL_MS,
  PARTY_RECONNECT_DELAYS_MS,
  PARTY_STREAM_SILENCE_MS,
  PARTY_STREAM_WATCHDOG_INTERVAL_MS,
  PartySession,
  type PartySessionDependencies,
} from './partySession';

function entry(id: number, overrides: Partial<PartyTrack> = {}): PartyTrack {
  return {
    id,
    deezer_id: String(id * 100),
    title: `Song ${id}`,
    artist: 'Artist',
    artist_id: '1',
    artists: [{ id: '1', name: 'Artist' }],
    album: 'Album',
    album_id: '2',
    cover: '',
    duration_sec: 200,
    added_by: 'Host',
    added_by_member: 'u:1',
    added_by_avatar_url: null,
    is_stored: true,
    load_state: 'ready',
    load_error: null,
    ...overrides,
  };
}

function party(overrides: Partial<PartyState> = {}): PartyState {
  return {
    code: 'ABC123',
    name: 'Friday',
    host_name: 'Host',
    is_host: false,
    current_index: 0,
    is_playing: true,
    position_sec: 10,
    playback_updated_at: '2026-11-20T12:00:00Z',
    server_time: '2026-11-20T12:00:05Z',
    guests_can_control: false,
    playback_changed_by: 'u:1',
    playback_revision: 1,
    ended: false,
    members: [
      { key: 'u:1', name: 'Host', avatar_url: null, is_guest: false, is_host: true },
      { key: 'u:2', name: 'Me', avatar_url: null, is_guest: false, is_host: false },
    ],
    tracks: [entry(1), entry(2), entry(3)],
    viewer_key: 'u:2',
    viewer_name: 'Me',
    viewer_is_guest: false,
    ...overrides,
  };
}

const NOW = Date.parse('2026-11-20T12:00:05Z');

function snapshot(overrides: Partial<PlayerSnapshot> = {}): PlayerSnapshot {
  return {
    revision: 1,
    isSetup: true,
    queue: [{ mediaId: 'x', url: 'u' }] as PlayerSnapshot['queue'],
    activeIndex: 0,
    playbackState: PlaybackState.Ready,
    isPlaying: true,
    progress: { position: 15, duration: 200, buffered: 0, cached: 0 },
    repeatMode: 'off' as PlayerSnapshot['repeatMode'],
    shuffleEnabled: false,
    autoRadioEnabled: false,
    volume: 1,
    sleepTimer: null as unknown as PlayerSnapshot['sleepTimer'],
    queuePersistence: { contextShuffleEnabled: false, contextShuffleRestoreOrder: [] },
    ...overrides,
  };
}

function harness(initialActive: number | null = 1) {
  const timers: { callback: () => void; ms: number; interval: boolean; cleared: boolean }[] = [];
  const playerListeners = new Set<() => void>();
  const streams: PartyStreamHandlers[] = [];
  const state = {
    snapshot: snapshot(),
    activeItemId: initialActive,
    now: NOW,
  };
  const onTracksStored = vi.fn();
  const onPartyCodeChange = vi.fn();
  const deps = {
    repository: {
      getActiveParty: vi.fn(async (): Promise<PartyState | null> => null),
      joinParty: vi.fn(async () => party()),
      getParty: vi.fn(async () => party()),
      leaveParty: vi.fn(async () => undefined),
      endParty: vi.fn(async () => undefined),
      partyUpdateSettings: vi.fn(async (_code: string, patch: { name?: string; guests_can_control?: boolean }) =>
        party({ is_host: true, viewer_key: 'u:1', ...patch }),
      ),
      partyKickMember: vi.fn(async () => undefined),
      partyAddTrack: vi.fn(async () => undefined),
      partySetCurrent: vi.fn(async () => undefined),
      partySetPlayback: vi.fn(async () => undefined),
    },
    openStream: vi.fn(async (_code: string, handlers: PartyStreamHandlers) => {
      streams.push(handlers);
      return vi.fn();
    }),
    player: {
      subscribe: vi.fn((listener: () => void) => {
        playerListeners.add(listener);
        return () => playerListeners.delete(listener);
      }),
      getSnapshot: vi.fn(() => state.snapshot),
      play: vi.fn(),
      pause: vi.fn(),
      seekTo: vi.fn(),
    },
    releaseQueue: vi.fn(async () => undefined),
    syncQueue: vi.fn(async (_target: PartyQueueTarget): Promise<PartyQueueSyncResult> => 'replaced'),
    activePartyItemId: vi.fn(() => state.activeItemId),
    now: vi.fn(() => state.now),
    setTimeout: vi.fn((callback: () => void, ms: number) => {
      const timer = { callback, ms, interval: false, cleared: false };
      timers.push(timer);
      return timer;
    }),
    clearTimeout: vi.fn((handle: unknown) => {
      (handle as { cleared: boolean }).cleared = true;
    }),
    setInterval: vi.fn((callback: () => void, ms: number) => {
      const timer = { callback, ms, interval: true, cleared: false };
      timers.push(timer);
      return timer;
    }),
    clearInterval: vi.fn((handle: unknown) => {
      (handle as { cleared: boolean }).cleared = true;
    }),
    onTracksStored,
    onPartyCodeChange,
  } satisfies PartySessionDependencies;
  const session = new PartySession(deps);
  const tick = (ms: number) => {
    for (const timer of timers.filter((candidate) => candidate.ms === ms && !candidate.cleared)) {
      timer.callback();
      if (!timer.interval) timer.cleared = true;
    }
  };
  const playerChanged = () => {
    for (const listener of [...playerListeners]) listener();
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  return { session, deps, state, streams, timers, tick, playerChanged, settle };
}

describe('PartySession', () => {
  beforeEach(() => vi.clearAllMocks());

  it('streams karaoke turns without publishing, detaching or replacing personal playback', async () => {
    const h = harness(null);
    const song = { track_id: '13', title: 'Moon', artist: 'Test' };
    const next = { id: '1', singer: 'Me', singer_key: 'u:2', song };
    const room = { revision: 1, songs: [song], current: null, queue: [next] };
    const state = party({ karaoke: room, current_index: -1, is_playing: false, tracks: [] });
    h.session.enter(state.code, state);
    await h.settle();
    h.playerChanged();
    h.tick(PARTY_BROADCAST_INTERVAL_MS);
    h.tick(PARTY_FOLLOW_INTERVAL_MS);
    h.streams[0].onState({ ...state, karaoke: { ...room, revision: 2, current: next, queue: [] } });
    h.session.receiveKaraoke(state);
    await h.settle();
    expect(h.session.getSnapshot().party?.karaoke?.current).toEqual(next);
    expect(h.session.getSnapshot().detached).toBe(false);
    expect(h.session.isFollowingParty()).toBe(false);
    expect(h.deps.syncQueue).not.toHaveBeenCalled();
    expect(h.deps.repository.partySetPlayback).not.toHaveBeenCalled();
    expect(h.deps.player.pause).not.toHaveBeenCalled();
    expect(h.deps.player.play).not.toHaveBeenCalled();
  });

  it('joins, opens the live stream and mirrors the party into the player', async () => {
    const h = harness();
    h.session.enter('ABC123');
    expect(h.session.getSnapshot()).toMatchObject({ code: 'ABC123', phase: 'joining' });
    await h.settle();

    expect(h.deps.repository.joinParty).toHaveBeenCalledWith('ABC123');
    expect(h.deps.openStream).toHaveBeenCalledWith('ABC123', expect.any(Object));
    expect(h.session.getSnapshot()).toMatchObject({ phase: 'live', error: null, detached: false });
    expect(h.deps.syncQueue).toHaveBeenCalledWith(expect.objectContaining({
      code: 'ABC123',
      label: 'Friday',
      currentIndex: 0,
      playing: true,
      // A follower starts where the host is now: 10 s + 5 s since the broadcast.
      startPosition: 15,
      keepLocalPlayState: false,
    }));
    expect(h.session.isFollowingParty()).toBe(true);
  });

  it('shows why joining failed and joins again on retry', async () => {
    const h = harness();
    h.deps.repository.joinParty.mockRejectedValueOnce(
      new ApiError(404, JSON.stringify({ detail: 'Party not found' }), 'not found'),
    );
    h.session.enter('ABC123');
    await h.settle();
    expect(h.session.getSnapshot()).toMatchObject({
      phase: 'join-failed',
      error: strings.party.joinFailed('Party not found'),
    });
    expect(h.deps.openStream).not.toHaveBeenCalled();

    h.session.retryJoin();
    await h.settle();
    expect(h.session.getSnapshot().phase).toBe('live');
  });

  it('marks the party stale when the stream closes and reconnects with back-off', async () => {
    const h = harness();
    h.session.enter('ABC123');
    await h.settle();
    h.streams[0].onClosed(new Error('Netz weg'));
    expect(h.session.getSnapshot()).toMatchObject({
      phase: 'stale',
      error: strings.party.loadFailed('Netz weg'),
    });
    h.tick(PARTY_RECONNECT_DELAYS_MS[0]);
    await h.settle();
    expect(h.deps.openStream).toHaveBeenCalledTimes(2);

    h.streams[1].onState(party({ current_index: 1 }));
    expect(h.session.getSnapshot()).toMatchObject({ phase: 'live', error: null });
    expect(h.session.getSnapshot().party?.current_index).toBe(1);
  });

  it.each([403, 404])('stops reconnecting on a terminal HTTP %i stream response', async (status) => {
    const h = harness();
    h.session.enter('ABC123');
    await h.settle();
    const previousQueue = h.deps.syncQueue.mock.calls[0][0];
    h.streams[0].onClosed(new ApiError(status, '{}', 'access ended'));
    h.tick(PARTY_RECONNECT_DELAYS_MS[0]);
    expect(h.session.getSnapshot()).toMatchObject({
      phase: 'idle',
      party: null,
      code: null,
      endedCode: 'ABC123',
      endedNotice: status === 404 ? strings.party.unavailableNotice : strings.party.accessLostNotice,
    });
    expect(previousQueue.isCurrent?.()).toBe(false);
    expect(h.session.isFollowingParty()).toBe(false);
    expect(h.deps.onPartyCodeChange).toHaveBeenLastCalledWith(null);
    expect(h.deps.player.pause).toHaveBeenCalledOnce();
    expect(h.deps.openStream).toHaveBeenCalledOnce();
    expect(h.timers.every((timer) => timer.cleared)).toBe(true);

    h.deps.repository.joinParty.mockResolvedValueOnce(party({ code: 'NEW123' }));
    h.session.enter('NEW123');
    await h.settle();
    h.streams[0].onState(party());
    expect(h.session.getSnapshot()).toMatchObject({ phase: 'live', code: 'NEW123', endedNotice: null });
  });

  it.each(['reload', 'leave', 'end'] as const)('ends a deleted Jam after an offline %s returned 404', async (method) => {
    const h = harness();
    h.session.enter('ABC123', party({ is_host: method === 'end' }));
    await h.settle();
    h.streams[0].onClosed(new Error('offline'));
    const error = new ApiError(404, '{}', 'Party not found');
    const request = { reload: 'getParty', leave: 'leaveParty', end: 'endParty' } as const;
    h.deps.repository[request[method]].mockRejectedValueOnce(error);
    await expect(h.session[method]()).rejects.toBe(error);
    expect(h.session.getSnapshot().endedNotice).toBe(strings.party.unavailableNotice);
    expect(h.session.isFollowingParty()).toBe(false);
    h.tick(PARTY_RECONNECT_DELAYS_MS[0]);
    expect(h.deps.openStream).toHaveBeenCalledOnce();
  });

  it('surfaces account expiration through the authenticated client, separately from a guest kick', async () => {
    const h = harness();
    h.session.enter('ABC123');
    await h.settle();
    h.deps.repository.getParty.mockRejectedValueOnce(new ApiError(401, '{}', 'expired'));
    h.streams[0].onClosed(new ApiError(401, '{}', 'stream rejected'));
    await h.settle();
    expect(h.deps.repository.getParty).toHaveBeenCalledWith('ABC123');
    expect(h.session.getSnapshot().endedNotice).toBe(strings.party.accountExpiredNotice);
    expect(h.session.isFollowingParty()).toBe(false);
    h.tick(PARTY_RECONNECT_DELAYS_MS[0]);
    expect(h.deps.openStream).toHaveBeenCalledOnce();
  });

  it('keeps a transient error retryable and never mistakes a missing member or lost host role for a missing room', async () => {
    const h = harness();
    h.session.enter('ABC123', party({ is_host: true, viewer_key: 'u:1' }));
    await h.settle();
    h.deps.repository.endParty.mockRejectedValueOnce(new ApiError(403, '{}', 'host only'));
    await expect(h.session.end()).rejects.toThrow('host only');
    h.deps.repository.partyKickMember.mockRejectedValueOnce(new ApiError(404, '{}', 'member missing'));
    await expect(h.session.kickMember('u:2')).rejects.toThrow('member missing');
    h.streams[0].onClosed(new ApiError(503, '{}', 'overloaded'));
    h.deps.repository.getParty.mockRejectedValueOnce(new ApiError(503, '{}', 'busy'));
    await expect(h.session.reload()).rejects.toThrow('busy');
    expect(h.session.getSnapshot()).toMatchObject({ phase: 'stale', endedNotice: null });
    h.tick(PARTY_RECONNECT_DELAYS_MS[0]);
    await h.settle();
    h.streams[1].onState(party());
    expect(h.session.getSnapshot()).toMatchObject({ phase: 'live', endedNotice: null });
  });

  it('disconnects only this device without reviving the room after an in-flight restore', async () => {
    const h = harness(null);
    h.session.enter('ABC123');
    await h.settle();
    h.playerChanged();
    expect(h.session.getSnapshot().detached).toBe(true);
    h.deps.repository.getActiveParty.mockResolvedValue(party());
    const restore = h.session.restoreActive();
    h.streams[0].onClosed(new Error('offline'));
    h.session.disconnectHere();
    h.session.dismissEndedNotice();
    await expect(restore).resolves.toBeNull();
    await expect(h.session.restoreActive()).resolves.toBeNull();
    expect(h.session.getSnapshot()).toMatchObject({ phase: 'idle', party: null, endedNotice: null });
    expect(h.deps.player.pause).not.toHaveBeenCalled();
    expect(h.deps.repository.leaveParty).not.toHaveBeenCalled();
    expect(h.deps.repository.endParty).not.toHaveBeenCalled();
    expect(h.deps.openStream).toHaveBeenCalledOnce();
  });

  it('reports a failed player sync instead of hiding it', async () => {
    const h = harness();
    h.deps.syncQueue.mockRejectedValueOnce(new Error('native queue refused'));
    h.session.enter('ABC123');
    await h.settle();
    await h.settle();
    expect(h.session.getSnapshot().playbackError).toBe(strings.party.syncFailed('native queue refused'));
  });

  it('as host broadcasts skips and play/pause, and ticks the position', async () => {
    const h = harness(1);
    const created = party({ is_host: true, viewer_key: 'u:1' });
    h.session.enter('ABC123', created);
    await h.settle();
    expect(h.deps.repository.joinParty).not.toHaveBeenCalled();
    expect(h.deps.syncQueue).toHaveBeenCalledWith(expect.objectContaining({ keepLocalPlayState: true }));

    // The track ended and the player moved on to entry 2.
    h.state.activeItemId = 2;
    h.playerChanged();
    expect(h.deps.repository.partySetCurrent).toHaveBeenCalledWith('ABC123', 1);

    // Paused locally.
    h.state.snapshot = snapshot({ isPlaying: false, progress: { position: 33, duration: 200, buffered: 0, cached: 0 } });
    h.playerChanged();
    expect(h.deps.repository.partySetPlayback).toHaveBeenLastCalledWith('ABC123', {
      is_playing: false,
      position_sec: 33,
    });

    // Buffering is not a pause.
    h.state.snapshot = snapshot({ isPlaying: false, playbackState: PlaybackState.Buffering });
    h.playerChanged();
    expect(h.deps.repository.partySetPlayback).toHaveBeenLastCalledWith('ABC123', {
      is_playing: true,
      position_sec: 15,
    });

    h.deps.repository.partySetPlayback.mockClear();
    h.state.activeItemId = 1;
    h.tick(PARTY_BROADCAST_INTERVAL_MS);
    expect(h.deps.repository.partySetPlayback).toHaveBeenCalledOnce();
  });

  it('as host stays quiet while guests can extrapolate and speaks up on seeks, stalls and keep-alive', async () => {
    const h = harness(1);
    h.session.enter('ABC123', party({ is_host: true, viewer_key: 'u:1' }));
    await h.settle();
    const position = (seconds: number, overrides: Partial<PlayerSnapshot> = {}) =>
      snapshot({ progress: { position: seconds, duration: 200, buffered: 0, cached: 0 }, ...overrides });

    // The first tick establishes the baseline.
    h.state.snapshot = position(15);
    h.tick(PARTY_BROADCAST_INTERVAL_MS);
    expect(h.deps.repository.partySetPlayback).toHaveBeenCalledOnce();

    // Playing on as extrapolated: no request.
    for (let second = 3; second <= 27; second += 3) {
      h.state.now = NOW + second * 1000;
      h.state.snapshot = position(15 + second);
      h.tick(PARTY_BROADCAST_INTERVAL_MS);
    }
    expect(h.deps.repository.partySetPlayback).toHaveBeenCalledOnce();

    // Keep-alive after 30 s of nothing new.
    h.state.now = NOW + PARTY_BROADCAST_KEEPALIVE_MS;
    h.state.snapshot = position(15 + PARTY_BROADCAST_KEEPALIVE_MS / 1000);
    h.tick(PARTY_BROADCAST_INTERVAL_MS);
    expect(h.deps.repository.partySetPlayback).toHaveBeenCalledTimes(2);

    // A seek is a discontinuity the intent check never sees.
    h.state.now += 3_000;
    h.state.snapshot = position(120);
    h.tick(PARTY_BROADCAST_INTERVAL_MS);
    expect(h.deps.repository.partySetPlayback).toHaveBeenLastCalledWith('ABC123', {
      is_playing: true,
      position_sec: 120,
    });
    expect(h.deps.repository.partySetPlayback).toHaveBeenCalledTimes(3);

    // A buffering stall: still "playing", but the position stops advancing.
    h.state.now += 3_000;
    h.state.snapshot = position(120, { isPlaying: false, playbackState: PlaybackState.Buffering });
    h.tick(PARTY_BROADCAST_INTERVAL_MS);
    expect(h.deps.repository.partySetPlayback).toHaveBeenCalledTimes(4);

    // Paused: a paused position does not drift, so nothing until the keep-alive.
    h.state.snapshot = position(120, { isPlaying: false });
    h.playerChanged();
    expect(h.deps.repository.partySetPlayback).toHaveBeenCalledTimes(5);
    h.state.now += 20_000;
    h.tick(PARTY_BROADCAST_INTERVAL_MS);
    expect(h.deps.repository.partySetPlayback).toHaveBeenCalledTimes(5);
  });

  it('as host measures drift against the server-held baseline, so stalls across a no-op keep-alive add up', async () => {
    const h = harness(1);
    // Server baseline: 10 s at 12:00:00, playing, last stated by this host.
    h.session.enter('ABC123', party({ is_host: true, viewer_key: 'u:1' }));
    await h.settle();
    const position = (seconds: number) =>
      snapshot({ progress: { position: seconds, duration: 200, buffered: 0, cached: 0 } });

    // On the server's extrapolation: the first tick only restates it (a server no-op).
    h.state.snapshot = position(15);
    h.tick(PARTY_BROADCAST_INTERVAL_MS);
    expect(h.deps.repository.partySetPlayback).toHaveBeenCalledOnce();

    // A 1.2 s stall: inside the tolerance, nothing to send.
    h.state.now = NOW + 3_000;
    h.state.snapshot = position(18 - 1.2);
    h.tick(PARTY_BROADCAST_INTERVAL_MS);
    expect(h.deps.repository.partySetPlayback).toHaveBeenCalledOnce();

    // The keep-alive restates 1.2 s behind; the server ignores it and keeps its baseline.
    h.state.now = NOW + PARTY_BROADCAST_KEEPALIVE_MS;
    h.state.snapshot = position(45 - 1.2);
    h.tick(PARTY_BROADCAST_INTERVAL_MS);
    expect(h.deps.repository.partySetPlayback).toHaveBeenCalledTimes(2);

    // A second 1.2 s stall: 2.4 s off what guests extrapolate, so it is sent.
    h.state.now += 3_000;
    h.state.snapshot = position(48 - 2.4);
    h.tick(PARTY_BROADCAST_INTERVAL_MS);
    expect(h.deps.repository.partySetPlayback).toHaveBeenCalledTimes(3);
    expect(h.deps.repository.partySetPlayback).toHaveBeenLastCalledWith('ABC123', {
      is_playing: true,
      position_sec: 48 - 2.4,
    });
  });

  it('as host keeps a stored broadcast as baseline until its frame arrives, then follows the frame', async () => {
    const h = harness(1);
    h.session.enter('ABC123', party({ is_host: true, viewer_key: 'u:1' }));
    await h.settle();
    const position = (seconds: number) =>
      snapshot({ progress: { position: seconds, duration: 200, buffered: 0, cached: 0 } });
    h.state.snapshot = position(15);
    h.tick(PARTY_BROADCAST_INTERVAL_MS);

    // Seek to 120: sent; the frame has not arrived yet, so the old one must not
    // make the next tick resend.
    h.state.now = NOW + 3_000;
    h.state.snapshot = position(120);
    h.tick(PARTY_BROADCAST_INTERVAL_MS);
    expect(h.deps.repository.partySetPlayback).toHaveBeenCalledTimes(2);
    h.state.now = NOW + 6_000;
    h.state.snapshot = position(123);
    h.tick(PARTY_BROADCAST_INTERVAL_MS);
    expect(h.deps.repository.partySetPlayback).toHaveBeenCalledTimes(2);

    // The server stored it at 12:00:08 and its frame arrives.
    h.streams[0].onState(party({
      is_host: true,
      viewer_key: 'u:1',
      position_sec: 120,
      playback_updated_at: '2026-11-20T12:00:08Z',
      server_time: '2026-11-20T12:00:11Z',
      playback_revision: 2,
    }));
    await h.settle();
    h.state.now = NOW + 9_000;
    h.state.snapshot = position(126);
    h.tick(PARTY_BROADCAST_INTERVAL_MS);
    expect(h.deps.repository.partySetPlayback).toHaveBeenCalledTimes(2);

    // Drift is now measured against that frame.
    h.state.now = NOW + 12_000;
    h.state.snapshot = position(127);
    h.tick(PARTY_BROADCAST_INTERVAL_MS);
    expect(h.deps.repository.partySetPlayback).toHaveBeenCalledTimes(3);
  });

  it('as host reads the server baseline on the server clock, so a skewed phone clock causes no resends', async () => {
    const h = harness(1);
    // The phone's clock runs an hour ahead of the server.
    const skew = 3_600_000;
    h.state.now = NOW + skew;
    h.session.enter('ABC123', party({ is_host: true, viewer_key: 'u:1' }));
    await h.settle();
    h.state.snapshot = snapshot({ progress: { position: 15, duration: 200, buffered: 0, cached: 0 } });
    h.tick(PARTY_BROADCAST_INTERVAL_MS);
    for (let second = 3; second <= 27; second += 3) {
      h.state.now = NOW + skew + second * 1000;
      h.state.snapshot = snapshot({ progress: { position: 15 + second, duration: 200, buffered: 0, cached: 0 } });
      h.tick(PARTY_BROADCAST_INTERVAL_MS);
    }
    expect(h.deps.repository.partySetPlayback).toHaveBeenCalledOnce();
  });

  it('refuses a party frame whose server_time is not a date', async () => {
    const h = harness(1);
    h.session.enter('ABC123', party({ is_host: true, viewer_key: 'u:1' }));
    await h.settle();
    expect(() => h.streams[0].onState(party({ server_time: '' }))).toThrow(
      'Party frame server_time "" is not a date',
    );
  });

  it('as host resends after a failed broadcast instead of waiting for the keep-alive', async () => {
    const h = harness(1);
    h.deps.repository.partySetPlayback.mockRejectedValueOnce(new ApiError(0, '', 'offline'));
    h.session.enter('ABC123', party({ is_host: true, viewer_key: 'u:1' }));
    await h.settle();
    h.tick(PARTY_BROADCAST_INTERVAL_MS);
    await h.settle();
    h.state.now += 3_000;
    h.state.snapshot = snapshot({ progress: { position: 18, duration: 200, buffered: 0, cached: 0 } });
    h.tick(PARTY_BROADCAST_INTERVAL_MS);
    expect(h.deps.repository.partySetPlayback).toHaveBeenCalledTimes(2);
  });

  it('never polls a healthy stream and reopens one that went silent', async () => {
    const h = harness();
    h.session.enter('ABC123');
    await h.settle();
    expect(h.deps.openStream).toHaveBeenCalledOnce();

    // Heartbeats keep the stream alive; no full GET is ever made for it.
    for (let elapsed = 15_000; elapsed <= 120_000; elapsed += 15_000) {
      h.state.now = NOW + elapsed;
      h.streams[0].onActivity();
      h.tick(PARTY_STREAM_WATCHDOG_INTERVAL_MS);
    }
    expect(h.deps.repository.getParty).not.toHaveBeenCalled();
    expect(h.deps.openStream).toHaveBeenCalledOnce();

    // Silent for longer than two heartbeats: reopen and say so.
    h.state.now += PARTY_STREAM_SILENCE_MS;
    h.tick(PARTY_STREAM_WATCHDOG_INTERVAL_MS);
    expect(h.session.getSnapshot()).toMatchObject({
      phase: 'stale',
      error: strings.party.loadFailed(strings.party.streamTimeout),
    });
    await h.settle();
    expect(h.deps.openStream).toHaveBeenCalledTimes(2);
    h.streams[1].onState(party());
    expect(h.session.getSnapshot()).toMatchObject({ phase: 'live', error: null });
    expect(h.deps.repository.getParty).not.toHaveBeenCalled();
  });

  it('surfaces a failed host broadcast', async () => {
    const h = harness(1);
    h.deps.repository.partySetPlayback.mockRejectedValue(new ApiError(0, '', 'offline'));
    h.session.enter('ABC123', party({ is_host: true }));
    await h.settle();
    h.tick(PARTY_BROADCAST_INTERVAL_MS);
    await h.settle();
    expect(h.session.getSnapshot().playbackError).toBe(
      strings.party.broadcastFailed(strings.party.serverUnreachable),
    );
  });

  it('pulls a follower back to the host’s play state and position', async () => {
    const h = harness(1);
    h.session.enter('ABC123');
    await h.settle();

    h.state.snapshot = snapshot({ isPlaying: false, progress: { position: 3, duration: 200, buffered: 0, cached: 0 } });
    h.tick(PARTY_FOLLOW_INTERVAL_MS);
    expect(h.deps.player.play).toHaveBeenCalledOnce();
    expect(h.deps.player.seekTo).toHaveBeenCalledWith(15);

    h.deps.player.seekTo.mockClear();
    h.state.snapshot = snapshot({ progress: { position: 15.5, duration: 200, buffered: 0, cached: 0 } });
    h.tick(PARTY_FOLLOW_INTERVAL_MS);
    expect(h.deps.player.seekTo).not.toHaveBeenCalled();

    // The follower skipped on its own: the next tick puts it back on the host's entry.
    h.deps.syncQueue.mockClear();
    h.state.activeItemId = 3;
    h.tick(PARTY_FOLLOW_INTERVAL_MS);
    expect(h.deps.syncQueue).toHaveBeenCalledOnce();
  });

  it('lets a follower play on when the finished entry was not advanced by the host', async () => {
    const h = harness(1);
    h.session.enter('ABC123');
    await h.settle();
    h.deps.syncQueue.mockClear();

    // Entry 1 (200 s, at 10 s when stored) is over; the player went on to entry 2.
    h.state.now = NOW + 186_000;
    h.state.activeItemId = 2;
    h.state.snapshot = snapshot({ activeIndex: 1, progress: { position: 1, duration: 200, buffered: 0, cached: 0 } });
    h.tick(PARTY_FOLLOW_INTERVAL_MS);
    h.tick(PARTY_FOLLOW_INTERVAL_MS);
    expect(h.deps.syncQueue).not.toHaveBeenCalled();
    expect(h.deps.player.seekTo).not.toHaveBeenCalled();

    // A frame that only changes the queue leaves the playing entry alone.
    h.streams[0].onState(party({
      server_time: '2026-11-20T12:03:11Z',
      tracks: [entry(1), entry(2), entry(3), entry(4)],
    }));
    await h.settle();
    expect(h.deps.syncQueue).toHaveBeenLastCalledWith(expect.objectContaining({
      currentIndex: 1,
      startPosition: 1,
      keepLocalPlayState: true,
    }));

    // The host is back on another entry: follow it again.
    h.streams[0].onState(party({
      current_index: 2,
      position_sec: 0,
      playback_revision: 2,
      playback_updated_at: '2026-11-20T12:03:11Z',
      server_time: '2026-11-20T12:03:11Z',
    }));
    await h.settle();
    expect(h.deps.syncQueue).toHaveBeenLastCalledWith(expect.objectContaining({
      currentIndex: 2,
      keepLocalPlayState: false,
    }));
  });

  it('controls the song a follower hears after the party fell behind', async () => {
    const h = harness(1);
    const behind = party({ guests_can_control: true, tracks: [entry(1), entry(2), entry(3), entry(4)] });
    h.deps.repository.joinParty.mockResolvedValue(behind);
    h.session.enter('ABC123');
    await h.settle();
    h.state.now = NOW + 186_000;
    h.state.activeItemId = 2;
    h.state.snapshot = snapshot({ activeIndex: 1, progress: { position: 12, duration: 200, buffered: 0, cached: 0 } });

    await h.session.controlTogglePlay();
    expect(h.deps.repository.partySetCurrent).toHaveBeenLastCalledWith('ABC123', 1);
    expect(h.deps.repository.partySetPlayback).toHaveBeenLastCalledWith('ABC123', { is_playing: false, position_sec: 12 });
    await h.session.controlNext();
    expect(h.deps.repository.partySetCurrent).toHaveBeenLastCalledWith('ABC123', 2);
    await h.session.controlPrev();
    expect(h.deps.repository.partySetCurrent).toHaveBeenLastCalledWith('ABC123', 1);
    await h.session.controlSeek(40);
    expect(h.deps.repository.partySetPlayback).toHaveBeenLastCalledWith('ABC123', { is_playing: true, position_sec: 40 });

    // In step with the party again, the controls leave the current entry alone.
    h.deps.repository.partySetCurrent.mockClear();
    h.state.activeItemId = 1;
    await h.session.controlTogglePlay();
    expect(h.deps.repository.partySetCurrent).not.toHaveBeenCalled();
  });

  it('detaches when other music starts and follows again on request', async () => {
    const h = harness(1);
    h.session.enter('ABC123');
    await h.settle();

    h.state.activeItemId = null;
    h.playerChanged();
    expect(h.session.getSnapshot().detached).toBe(true);
    expect(h.session.isFollowingParty()).toBe(false);

    h.deps.syncQueue.mockClear();
    h.tick(PARTY_FOLLOW_INTERVAL_MS);
    expect(h.deps.syncQueue).not.toHaveBeenCalled();

    h.session.rejoinPlayback();
    await h.settle();
    expect(h.session.getSnapshot().detached).toBe(false);
    expect(h.deps.syncQueue).toHaveBeenCalledOnce();
  });

  it('leaves only after the server confirmed it and stops every timer', async () => {
    const h = harness();
    h.session.enter('ABC123');
    await h.settle();
    h.deps.repository.leaveParty.mockRejectedValueOnce(new Error('503'));
    await expect(h.session.leave()).rejects.toThrow('503');
    expect(h.session.getSnapshot().code).toBe('ABC123');

    await h.session.leave();
    expect(h.session.getSnapshot()).toMatchObject({ code: null, party: null, phase: 'idle' });
    expect(h.timers.every((timer) => timer.cleared || !timer.interval)).toBe(true);
  });

  it('adds songs for everyone and refuses a frame of another party', async () => {
    const h = harness();
    h.session.enter('ABC123');
    await h.settle();
    const song = { ...entry(9) } as never;
    await h.session.addTrack(song);
    expect(h.deps.repository.partyAddTrack).toHaveBeenCalledWith('ABC123', song);

    expect(() => h.streams[0].onState(party({ code: 'ZZZ999' }))).toThrow(
      'Party frame for ZZZ999 arrived on the ABC123 session',
    );
  });

  it('auto-restores an active Jam and wires end, settings, kick, and play-next mutations', async () => {
    const h = harness();
    const active = party({ is_host: true, viewer_key: 'u:1', name: 'Friday' });
    h.deps.repository.getActiveParty.mockResolvedValueOnce(active);

    await expect(h.session.restoreActive()).resolves.toEqual(active);
    await h.settle();
    expect(h.session.getSnapshot()).toMatchObject({ code: 'ABC123', phase: 'live' });
    expect(h.deps.onPartyCodeChange).toHaveBeenCalledWith('ABC123');

    const song = { ...entry(9) } as never;
    await h.session.addTrack(song, 'next');
    expect(h.deps.repository.partyAddTrack).toHaveBeenCalledWith('ABC123', song, 'next');

    await h.session.updateSettings({ name: 'Renamed Jam', guests_can_control: true });
    expect(h.deps.repository.partyUpdateSettings).toHaveBeenCalledWith('ABC123', {
      name: 'Renamed Jam',
      guests_can_control: true,
    });
    expect(h.session.getSnapshot().party?.guests_can_control).toBe(true);

    await h.session.kickMember('u:2');
    expect(h.deps.repository.partyKickMember).toHaveBeenCalledWith('ABC123', 'u:2');

    await h.session.end();
    expect(h.deps.repository.endParty).toHaveBeenCalledWith('ABC123');
    expect(h.session.getSnapshot()).toMatchObject({ code: null, party: null, phase: 'idle' });
    expect(h.deps.onPartyCodeChange).toHaveBeenLastCalledWith(null);
  });

  it('allows shared playback controls when guests_can_control is enabled and applies remote overrides on the host', async () => {
    const follower = harness(1);
    follower.deps.repository.joinParty.mockResolvedValueOnce(party({ guests_can_control: false }));
    follower.session.enter('ABC123');
    await follower.settle();
    await expect(follower.session.controlTogglePlay()).rejects.toThrow(
      strings.party.controlledByHost('Host'),
    );

    follower.streams[0].onState(party({ guests_can_control: true, is_playing: true }));
    await follower.settle();
    await follower.session.controlTogglePlay();
    expect(follower.deps.repository.partySetPlayback).toHaveBeenCalledWith('ABC123', {
      is_playing: false,
      position_sec: 15,
    });
    await follower.session.controlNext();
    expect(follower.deps.repository.partySetCurrent).toHaveBeenCalledWith('ABC123', 1);
    await follower.session.controlSeek(42);
    expect(follower.deps.repository.partySetPlayback).toHaveBeenLastCalledWith('ABC123', {
      is_playing: true,
      position_sec: 42,
    });

    // Host applies a newer playback_revision authored by another participant instead of keeping local state.
    const host = harness(1);
    host.deps.syncQueue.mockResolvedValue('unchanged');
    host.session.enter(
      'ABC123',
      party({ is_host: true, viewer_key: 'u:1', guests_can_control: true, playback_revision: 1 }),
    );
    await host.settle();
    host.deps.syncQueue.mockClear();
    host.deps.player.pause.mockClear();
    host.deps.player.seekTo.mockClear();

    host.streams[0].onState(
      party({
        is_host: true,
        viewer_key: 'u:1',
        guests_can_control: true,
        is_playing: false,
        position_sec: 60,
        playback_changed_by: 'u:2',
        playback_revision: 2,
      }),
    );
    await host.settle();
    expect(host.deps.syncQueue).toHaveBeenCalledWith(expect.objectContaining({ keepLocalPlayState: false }));
    expect(host.deps.player.pause).toHaveBeenCalledOnce();
    expect(host.deps.player.seekTo).toHaveBeenCalledWith(60);
  });

  it('handles terminal ended frames, kicked removal, control-only mode, and stored-track invalidation', async () => {
    const h = harness(1);
    h.deps.repository.joinParty.mockResolvedValueOnce(
      party({ tracks: [entry(1, { is_stored: false, load_state: 'idle' })] }),
    );
    h.session.enter('ABC123');
    await h.settle();
    expect(h.deps.onTracksStored).not.toHaveBeenCalled();

    // Track transitions to stored -> notifies cache invalidator once.
    h.streams[0].onState(party({ tracks: [entry(1, { is_stored: true, load_state: 'ready' })] }));
    expect(h.deps.onTracksStored).toHaveBeenCalledWith(['100']);

    // Control-only pauses local audio and suppresses follow sync.
    h.session.setControlOnly(true);
    expect(h.deps.player.pause).toHaveBeenCalledOnce();
    expect(h.session.getSnapshot().controlOnly).toBe(true);
    await h.settle();
    expect(h.deps.releaseQueue).toHaveBeenCalledWith('ABC123');
    h.deps.syncQueue.mockClear();
    h.state.activeItemId = 999;
    h.tick(PARTY_FOLLOW_INTERVAL_MS);
    expect(h.deps.syncQueue).not.toHaveBeenCalled();

    // Host ends Jam -> clears session and surfaces loud notice.
    h.streams[0].onState(party({ ended: true }));
    expect(h.session.getSnapshot()).toMatchObject({
      code: null,
      party: null,
      phase: 'idle',
      endedNotice: strings.party.endedNotice,
    });
    h.session.dismissEndedNotice();
    expect(h.session.getSnapshot().endedNotice).toBeNull();

    // Kicked participant -> clears session and surfaces kicked notice.
    const kicked = harness(1);
    kicked.session.enter('ABC123');
    await kicked.settle();
    kicked.streams[0].onState(
      party({
        members: [{ key: 'u:1', name: 'Host', avatar_url: null, is_guest: false, is_host: true }],
      }),
    );
    expect(kicked.session.getSnapshot()).toMatchObject({
      code: null,
      party: null,
      phase: 'idle',
      endedNotice: strings.party.kickedNotice,
    });
  });

  it('ignores self-triggered SSE frames while leaving or ending so no stale endedNotice remains', async () => {
    // 1. Member leaves and SSE delivers the removal frame before leaveParty resolves.
    const leaving = harness(1);
    leaving.session.enter('ABC123');
    await leaving.settle();
    leaving.deps.repository.leaveParty.mockImplementationOnce(async () => {
      leaving.streams[0].onState(
        party({
          members: [{ key: 'u:1', name: 'Host', avatar_url: null, is_guest: false, is_host: true }],
        }),
      );
    });
    await leaving.session.leave();
    expect(leaving.session.getSnapshot()).toMatchObject({
      code: null,
      party: null,
      phase: 'idle',
      endedNotice: null,
    });

    // 2. Host ends Jam and SSE delivers ended=true before endParty resolves.
    const ending = harness(1);
    ending.session.enter('ABC123', party({ is_host: true, viewer_key: 'u:1' }));
    await ending.settle();
    ending.deps.repository.endParty.mockImplementationOnce(async () => {
      ending.streams[0].onState(party({ is_host: true, viewer_key: 'u:1', ended: true }));
    });
    await ending.session.end();
    expect(ending.session.getSnapshot()).toMatchObject({
      code: null,
      party: null,
      phase: 'idle',
      endedNotice: null,
    });

    // 3. Failed leave restores SSE frame processing and rejects loudly.
    const failing = harness(1);
    failing.session.enter('ABC123');
    await failing.settle();
    failing.deps.repository.leaveParty.mockRejectedValueOnce(new Error('503'));
    await expect(failing.session.leave()).rejects.toThrow('503');
    failing.streams[0].onState(party({ ended: true }));
    expect(failing.session.getSnapshot().endedNotice).toBe(strings.party.endedNotice);
  });
});
