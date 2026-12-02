import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '../../api/types';
import { installActiveConnectRouter } from '../../connect/activeConnect';
import { IDLE_CONNECT_SNAPSHOT } from '../../connect/connectModel';
import { IDLE_PARTY_SNAPSHOT, installActivePartyRouter } from '../../party/activeParty';
import { queueBatchRoute } from '../trackActions';
import { filterAndSortPlaylistTracks } from './PlaylistFilterSortBar';
import {
  allVisibleSelected,
  EMPTY_SELECTION,
  pruneSelection,
  queueBatchPlan,
  QueueBatchError,
  runQueueBatch,
  selectAllVisible,
  selectedTracksInOrder,
  selectionKey,
  selectionRemoval,
  toggleSelection,
} from './selectionModel';

const player = vi.hoisted(() => ({
  playNext: vi.fn(async (_track: Track) => undefined),
  addToQueue: vi.fn(async (_track: Track) => undefined),
  startRadio: vi.fn(async () => undefined),
  getQueueSnapshot: vi.fn(() => ({ activeIndex: null })),
}));

vi.mock('../../player/controller', () => player);

vi.mock('react-native', () => ({
  AccessibilityInfo: { announceForAccessibility: vi.fn() },
  Platform: { OS: 'android' },
  ToastAndroid: { show: vi.fn(), SHORT: 0 },
  ActivityIndicator: 'ActivityIndicator',
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View',
}));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../ui', () => ({}));

function track(id: string, title: string, entryId?: number): Track {
  return {
    id,
    title,
    artist: 'Artist',
    artist_id: '1',
    artists: [{ id: '1', name: 'Artist' }],
    album: 'Album',
    album_id: '2',
    cover: '',
    duration_sec: 180,
    preview_url: null,
    rank: 0,
    release_date: '',
    ...(entryId === undefined ? {} : { playlist_entry_id: entryId }),
  };
}

const party = {
  following: false,
  calls: [] as string[],
  fail: null as Error | null,
};
installActivePartyRouter({
  subscribe: () => () => undefined,
  getSnapshot: () => IDLE_PARTY_SNAPSHOT,
  activePartyCode: () => (party.following ? 'ABC123' : null),
  isHost: () => false,
  isFollowingParty: () => party.following,
  isControlOnly: () => false,
  canControlPlayback: () => false,
  addTrack: async (t: Track, insert) => {
    if (party.fail !== null) throw party.fail;
    party.calls.push(`${String(insert)}:${String(t.playlist_entry_id)}`);
  },
  controlTogglePlay: vi.fn(async () => undefined),
  controlNext: vi.fn(async () => undefined),
  controlPrev: vi.fn(async () => undefined),
  controlSeek: vi.fn(async () => undefined),
  leave: vi.fn(async () => undefined),
  end: vi.fn(async () => undefined),
  reset: vi.fn(),
});

const connect = { controllingRemote: false, calls: [] as string[] };
installActiveConnectRouter({
  subscribe: () => () => undefined,
  getSnapshot: () => IDLE_CONNECT_SNAPSHOT,
  isControllingRemote: () => connect.controllingRemote,
  activeDevice: () => null,
  remotePlayback: () => null,
  transferPlayback: vi.fn(async () => undefined),
  sendCommand: async (action, payload) => {
    const queued = (payload as { track: Track }).track;
    connect.calls.push(`${action}:${String(queued.playlist_entry_id)}`);
  },
  reset: vi.fn(),
});

// The same song twice (entries 11 and 13) plus two others.
const playlist = [
  track('42', 'Alpha', 11),
  track('7', 'Beta', 12),
  track('42', 'Alpha', 13),
  track('9', 'Gamma', 14),
];

describe('selectionModel', () => {
  it('toggles a key on and off without mutating the input', () => {
    const key = selectionKey('playlist', playlist[1]);
    const on = toggleSelection(EMPTY_SELECTION, key);
    expect([...on]).toEqual(['entry:12']);
    expect(EMPTY_SELECTION.size).toBe(0);
    expect(toggleSelection(on, key).size).toBe(0);
  });

  it('keys playlist rows by occurrence so duplicates are selected independently', () => {
    const first = selectionKey('playlist', playlist[0]);
    const second = selectionKey('playlist', playlist[2]);
    expect(first).toBe('entry:11');
    expect(second).toBe('entry:13');
    const selection = toggleSelection(EMPTY_SELECTION, second);
    expect(selection.has(first)).toBe(false);
    expect(selectedTracksInOrder('playlist', playlist, selection)).toEqual([playlist[2]]);
    expect(selectionKey('liked', playlist[0])).toBe('track:42');
    expect(() => selectionKey('playlist', track('1', 'No entry'))).toThrow(/stable positive entry id/);
  });

  it('"Alle auswählen" selects only the visible rows of the filter, keeping earlier picks', () => {
    const earlier = toggleSelection(EMPTY_SELECTION, 'entry:12');
    const visible = filterAndSortPlaylistTracks(playlist, 'alpha', 'custom').map((row) =>
      selectionKey('playlist', row.track));
    expect(visible).toEqual(['entry:11', 'entry:13']);

    const all = selectAllVisible(earlier, visible);
    expect([...all].sort()).toEqual(['entry:11', 'entry:12', 'entry:13']);
    expect(all.has('entry:14')).toBe(false);
    expect(allVisibleSelected(all, visible)).toBe(true);
    expect(allVisibleSelected(earlier, visible)).toBe(false);
    expect(allVisibleSelected(all, [])).toBe(false);
  });

  it('prunes rows that disappeared and keeps identity when nothing changed', () => {
    const selection = new Set(['entry:11', 'entry:99']);
    const keys = playlist.map((row) => selectionKey('playlist', row));
    expect([...pruneSelection(selection, keys)]).toEqual(['entry:11']);
    const intact = new Set(['entry:12']);
    expect(pruneSelection(intact, keys)).toBe(intact);
  });

  it('returns the selected tracks in list order, not in tap order', () => {
    let selection = toggleSelection(EMPTY_SELECTION, 'entry:14');
    selection = toggleSelection(selection, 'entry:11');
    selection = toggleSelection(selection, 'entry:13');
    expect(selectedTracksInOrder('playlist', playlist, selection).map((t) => t.playlist_entry_id))
      .toEqual([11, 13, 14]);
    const byTitle = filterAndSortPlaylistTracks(playlist, '', 'title').map((row) => row.track);
    expect(selectedTracksInOrder('playlist', byTitle, selection).map((t) => t.title))
      .toEqual(['Alpha', 'Alpha', 'Gamma']);
    expect(() => selectedTracksInOrder('playlist', playlist, new Set(['entry:99'])))
      .toThrow(/only 0 are in the list/);
  });

  it('builds the removal ids per kind and enforces the server limit', () => {
    expect(selectionRemoval('playlist', [playlist[0], playlist[2]]))
      .toEqual({ kind: 'playlist', entryIds: [11, 13] });
    expect(selectionRemoval('liked', [playlist[1]])).toEqual({ kind: 'liked', deezerIds: ['7'] });
    expect(() => selectionRemoval('liked', [])).toThrow(/Nothing selected/);
    const many = Array.from({ length: 501 }, (_, i) => track(String(i), 'T', i + 1));
    expect(() => selectionRemoval('playlist', many)).toThrow(/At most 500/);
  });

  it('plans queue calls so the tracks land in list order', () => {
    const [a, b, c] = playlist;
    expect(queueBatchPlan('append', [a, b, c], false)).toEqual([a, b, c]);
    expect(queueBatchPlan('next', [a, b, c], false)).toEqual([c, b, a]);
    // Idle queue: the first track starts playback, the rest follow it.
    expect(queueBatchPlan('next', [a, b, c], true)).toEqual([a, c, b]);
  });

  it('runs the queue batch through the single-track APIs and reports partial failures', async () => {
    const calls: string[] = [];
    const deps = {
      playNext: vi.fn(async (t: Track) => {
        calls.push(`next:${String(t.playlist_entry_id)}`);
      }),
      addToQueue: vi.fn(async (t: Track) => {
        calls.push(`add:${String(t.playlist_entry_id)}`);
      }),
      queueIdle: () => false,
    };
    await expect(runQueueBatch('next', playlist.slice(0, 3), deps)).resolves.toBe(3);
    await expect(runQueueBatch('append', playlist.slice(0, 2), deps)).resolves.toBe(2);
    expect(calls).toEqual(['next:13', 'next:12', 'next:11', 'add:11', 'add:12']);

    deps.addToQueue.mockImplementationOnce(async () => undefined);
    deps.addToQueue.mockRejectedValueOnce(new Error('source unavailable'));
    const failure = await runQueueBatch('append', playlist, deps).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(QueueBatchError);
    expect(failure).toMatchObject({ done: 1, total: 4 });
    expect((failure as Error).message).toContain('source unavailable');
    await expect(runQueueBatch('next', [], deps)).rejects.toThrow(/Nothing selected/);
  });
  describe('queue batch routing', () => {
    afterEach(() => {
      party.following = false;
      party.calls = [];
      party.fail = null;
      connect.controllingRemote = false;
      connect.calls = [];
      vi.clearAllMocks();
    });

    function expectNoLocalPlayerCalls() {
      expect(player.playNext).not.toHaveBeenCalled();
      expect(player.addToQueue).not.toHaveBeenCalled();
      expect(player.getQueueSnapshot).not.toHaveBeenCalled();
    }

    it('adds the batch to the followed Jam, "next" in reverse so the Jam keeps list order', async () => {
      party.following = true;
      // Connect is ignored while a Jam is followed, like the single-track sheet.
      connect.controllingRemote = true;
      const route = queueBatchRoute();
      expect(route.target).toBe('party');
      await expect(runQueueBatch('next', playlist.slice(0, 3), route)).resolves.toBe(3);
      await expect(runQueueBatch('append', playlist.slice(0, 2), route)).resolves.toBe(2);
      expect(party.calls).toEqual(['next:13', 'next:12', 'next:11', 'end:11', 'end:12']);
      expect(connect.calls).toEqual([]);
      expectNoLocalPlayerCalls();
    });

    it('sends the batch to the controlled Connect device, "next" in reverse', async () => {
      connect.controllingRemote = true;
      const route = queueBatchRoute();
      expect(route.target).toBe('connect');
      await expect(runQueueBatch('next', playlist.slice(0, 3), route)).resolves.toBe(3);
      await expect(runQueueBatch('append', playlist.slice(0, 2), route)).resolves.toBe(2);
      expect(connect.calls).toEqual([
        'queue_play_next:13',
        'queue_play_next:12',
        'queue_play_next:11',
        'queue_add:11',
        'queue_add:12',
      ]);
      expect(party.calls).toEqual([]);
      expectNoLocalPlayerCalls();
    });

    it('reports a partial Jam batch with its count', async () => {
      party.following = true;
      party.fail = new Error('party closed');
      const failure = await runQueueBatch('append', playlist, queueBatchRoute())
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(QueueBatchError);
      expect(failure).toMatchObject({ done: 0, total: 4 });
      expect((failure as Error).message).toContain('party closed');
      expectNoLocalPlayerCalls();
    });

    it('uses the local queue and its idle state otherwise', async () => {
      const route = queueBatchRoute();
      expect(route.target).toBe('local');
      const [a, b, c] = playlist;
      await expect(runQueueBatch('next', [a, b, c], route)).resolves.toBe(3);
      expect(player.getQueueSnapshot).toHaveBeenCalledTimes(1);
      expect(player.playNext.mock.calls.map(([t]) => t)).toEqual([a, c, b]);
      expect(party.calls).toEqual([]);
      expect(connect.calls).toEqual([]);
    });
  });
});
