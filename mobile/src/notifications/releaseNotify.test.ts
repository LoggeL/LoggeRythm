import { describe, expect, it, vi } from 'vitest';
import type { ReleaseRadarEntry } from '../api/types';

import {
  decodeReleaseNotifyState,
  planReleaseNotifications,
  releaseNotifyStorageKey,
} from './releaseNotify';
import {
  checkNewReleases,
  releaseNotificationBatch,
  runReleaseNotifyHeadlessTask,
  type ReleaseNotifyDeps,
} from './releaseNotifyRuntime';

vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }));
vi.mock('../api/client', () => ({ hasSession: vi.fn(), hydrateApiBaseFromStoredSession: vi.fn() }));
vi.mock('../api/endpoints', () => ({ getReleaseRadar: vi.fn(), me: vi.fn() }));
vi.mock('../config', () => ({ getCurrentApiBase: vi.fn() }));
vi.mock('../data/queryClient', () => ({ musicCacheScope: vi.fn() }));
vi.mock('../localization/localeStorage', () => ({ readPersistedLocale: vi.fn() }));
vi.mock('../player/nativeAudioCraft', () => ({
  finishReleaseNotifyRun: vi.fn(),
  postReleaseNotifications: vi.fn(),
}));

const NOW = new Date(2026, 11, 2, 12, 0, 0);

function entry(
  id: number,
  albumId: number,
  album: string,
  kind: 'followed' | 'played' = 'followed',
  releaseDate = '2026-12-01',
): ReleaseRadarEntry {
  return {
    track: {
      id: String(id), title: `T${id}`, artist: 'Track Artist', artist_id: 1, artists: [], album, album_id: albumId,
      cover: '', duration_sec: 100, preview_url: null, rank: 0, release_date: releaseDate,
    },
    radar_reason: { kind, artist_id: '9', artist_name: 'Künstlerin', play_count: 0 },
  };
}

describe('planReleaseNotifications', () => {
  const radar = [entry(1, 10, 'Album A'), entry(2, 10, 'Album A'), entry(3, 11, 'Single B'), entry(4, 12, 'Played', 'played')];

  it('seeds without notifying on the first run', () => {
    const plan = planReleaseNotifications(radar, null, NOW);
    expect(plan.seeded).toBe(true);
    expect(plan.releases).toEqual([]);
    expect(plan.nextState.notifiedAlbumIds).toEqual(['10', '11', '12']);
  });

  it('remembers every visible album even when the feed exceeds the history budget', () => {
    const feed = Array.from({ length: 620 }, (_, i) => entry(i + 1, i + 1, 'Album ' + i));
    const { nextState } = planReleaseNotifications(feed, null, NOW);
    expect(nextState.notifiedAlbumIds).toHaveLength(620);
    const repeated = planReleaseNotifications([...feed].reverse(), nextState, NOW);
    expect(repeated.releases).toEqual([]);
    const smaller = planReleaseNotifications(feed.slice(0, 5), repeated.nextState, NOW);
    expect(smaller.nextState.notifiedAlbumIds).toHaveLength(500);
    const persisted = decodeReleaseNotifyState(JSON.stringify(smaller.nextState));
    expect(planReleaseNotifications(feed, persisted, NOW).releases).toEqual([]);
    expect(planReleaseNotifications([], persisted, new Date(2026, 11, 12)).nextState.recent).toEqual({});
    expect(planReleaseNotifications(feed.slice(0, 5), smaller.nextState, NOW).releases).toEqual([]);
  });

  it('notifies each new followed album once and remembers it', () => {
    const plan = planReleaseNotifications(radar, { version: 1, notifiedAlbumIds: ['10'] }, NOW);
    expect(plan.releases).toEqual([{ albumId: '11', album: 'Single B', artist: 'Künstlerin' }]);
    expect(plan.nextState.notifiedAlbumIds).toEqual(['10', '11', '12']);
    expect(planReleaseNotifications(radar, plan.nextState, NOW).releases).toEqual([]);
  });

  it('does not announce an album already in the radar when its artist gets followed', () => {
    // Weeks in the radar because of plays …
    const seen = planReleaseNotifications([entry(4, 12, 'Played', 'played', '2026-11-30')], {
      version: 1,
      notifiedAlbumIds: [],
    }, NOW);
    expect(seen.releases).toEqual([]);
    // … then the listener follows the artist: same album, now with reason "followed".
    const followed = planReleaseNotifications([entry(4, 12, 'Played', 'followed', '2026-11-30')], seen.nextState, NOW);
    expect(followed.releases).toEqual([]);
  });

  it('announces only releases of the last week, not the radar’s 90 days', () => {
    const state = { version: 1 as const, notifiedAlbumIds: [] };
    const plan = planReleaseNotifications([
      entry(1, 20, 'Vor 80 Tagen', 'followed', '2026-09-13'),
      entry(2, 21, 'Vor 8 Tagen', 'followed', '2026-11-24'),
      entry(3, 22, 'Vor 7 Tagen', 'followed', '2026-11-25'),
      entry(4, 23, 'Heute', 'followed', '2026-12-02'),
    ], state, NOW);
    expect(plan.releases.map((release) => release.albumId)).toEqual(['22', '23']);
    // The old ones are remembered too, so they never come up later.
    expect(plan.nextState.notifiedAlbumIds).toEqual(['20', '21', '22', '23']);
  });

  it('fails loudly for a followed album without a release date', () => {
    expect(() => planReleaseNotifications([entry(1, 30, 'Kaputt', 'followed', '')], {
      version: 1,
      notifiedAlbumIds: [],
    }, NOW)).toThrow(/album 30 has no valid release_date/);
  });

  it('rejects a corrupt saved state instead of reseeding silently', () => {
    expect(() => decodeReleaseNotifyState('{"version":1}')).toThrow(/notifiedAlbumIds/);
    expect(() => decodeReleaseNotifyState('nope')).toThrow(/not valid JSON/);
    expect(decodeReleaseNotifyState(null)).toBeNull();
  });
});

describe('release notify runtime', () => {
  function deps(overrides: Partial<ReleaseNotifyDeps> = {}): ReleaseNotifyDeps & { store: Map<string, string> } {
    const store = new Map<string, string>();
    return {
      store,
      prepare: async () => undefined,
      hasSession: async () => true,
      accountScope: async () => 'https://music.test::user:7',
      fetchRadar: async () => [entry(1, 10, 'Album A'), entry(3, 11, 'Single B')],
      readState: async (key) => store.get(key) ?? null,
      writeState: async (key, value) => { store.set(key, value); },
      post: async (releases) => releases.length,
      now: () => NOW,
      ...overrides,
    };
  }

  it('seeds, then posts only new releases with album deep links', async () => {
    const post = vi.fn(async (releases: unknown[]) => releases.length);
    const d = deps({ post });
    expect(await checkNewReleases(d)).toEqual({ kind: 'seeded', remembered: 2 });
    expect(post).not.toHaveBeenCalled();
    d.fetchRadar = async () => [entry(1, 10, 'Album A'), entry(5, 13, 'Neues Album')];
    expect(await checkNewReleases(d)).toEqual({ kind: 'checked', posted: 1 });
    const batch = releaseNotificationBatch(post.mock.calls[0]![0] as never);
    expect(batch.items).toEqual([
      { albumId: '13', title: 'Neu von Künstlerin', text: 'Neues Album', url: 'loggerythm://album/13' },
    ]);
    expect(d.store.has(releaseNotifyStorageKey('https://music.test::user:7'))).toBe(true);
  });

  it('drops a late radar response after an account switch or sign-out', async () => {
    const post = vi.fn(async (releases: unknown[]) => releases.length);
    const d = deps({ post });
    await checkNewReleases(d);
    const before = [...d.store.entries()];
    d.fetchRadar = async () => {
      d.accountScope = async () => 'https://music.test::user:8';
      return [entry(2, 20, 'Private')];
    };
    await expect(checkNewReleases(d)).rejects.toThrow(/account changed/);
    d.fetchRadar = async () => {
      d.hasSession = async () => false;
      return [entry(2, 20, 'Private')];
    };
    expect(await checkNewReleases(d)).toEqual({ kind: 'no-session' });
    expect(post).not.toHaveBeenCalled();
    expect([...d.store.entries()]).toEqual(before);
  });

  it('does not save state when posting fails, and reports retry with the error', async () => {
    const d = deps();
    await checkNewReleases(d);
    d.fetchRadar = async () => [entry(5, 13, 'Neu')];
    d.post = async () => { throw new Error('POST_NOTIFICATIONS is not granted'); };
    const before = [...d.store.values()];
    const finish = vi.fn(async () => true);
    await expect(runReleaseNotifyHeadlessTask({ runId: 'r1' }, d, finish)).rejects.toThrow(/not granted/);
    expect(finish).toHaveBeenCalledExactlyOnceWith('r1', 'retry', 'Error: POST_NOTIFICATIONS is not granted');
    expect([...d.store.values()]).toEqual(before);
  });

  it('reports done without a session', async () => {
    const finish = vi.fn(async () => true);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await runReleaseNotifyHeadlessTask({ runId: 'r2' }, deps({ hasSession: async () => false }), finish);
    expect(finish).toHaveBeenCalledExactlyOnceWith('r2', 'done', null);
  });
});
