import { describe, expect, it, vi } from 'vitest';
import type { ReleaseRadarEntry } from '../api/types';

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

function entry(
  id: number,
  albumId: number,
  album: string,
  kind: 'followed' | 'played' = 'followed',
): ReleaseRadarEntry {
  return {
    track: {
      id: String(id), title: `T${id}`, artist: 'Track Artist', artist_id: 1, artists: [], album, album_id: albumId,
      cover: '', duration_sec: 100, preview_url: null, rank: 0, release_date: '2026-12-01',
    },
    radar_reason: { kind, artist_id: '9', artist_name: 'Künstlerin', play_count: 0 },
  };
}

describe('planReleaseNotifications', () => {
  const radar = [entry(1, 10, 'Album A'), entry(2, 10, 'Album A'), entry(3, 11, 'Single B'), entry(4, 12, 'Played', 'played')];

  it('seeds without notifying on the first run', () => {
    const plan = planReleaseNotifications(radar, null);
    expect(plan.seeded).toBe(true);
    expect(plan.releases).toEqual([]);
    expect(plan.nextState.notifiedAlbumIds).toEqual(['10', '11']);
  });

  it('notifies each new followed album once and remembers it', () => {
    const plan = planReleaseNotifications(radar, { version: 1, notifiedAlbumIds: ['10'] });
    expect(plan.releases).toEqual([{ albumId: '11', album: 'Single B', artist: 'Künstlerin' }]);
    expect(plan.nextState.notifiedAlbumIds).toEqual(['10', '11']);
    expect(planReleaseNotifications(radar, plan.nextState).releases).toEqual([]);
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
