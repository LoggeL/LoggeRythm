import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HomeShelf, Track } from '../api/types';

const runtime = vi.hoisted(() => ({
  downloadMixTracksAutoOffline: vi.fn(),
  removeMixAutoDownloadsOffline: vi.fn(),
}));
const registry = vi.hoisted(() => ({ snapshot: null as unknown }));

vi.mock('./runtime', () => runtime);
vi.mock('./mixBrowseRefresh', () => ({ refreshMixAutoBrowse: vi.fn() }));
vi.mock('./registry', () => ({ getOfflineSnapshot: () => registry.snapshot }));

import {
  attachIndividualDownloadedTrack,
  attachLikedAutoDownloadedTrack,
  attachMixAutoDownloadedTrack,
  createEmptyOfflineManifest,
  decodeOfflineManifest,
  removeMixAutoDownload,
  type OfflineManifest,
} from './model';
import {
  AUTO_OFFLINE_EXCLUDED_MIX_KEYS,
  autoMixKeptStorageKey,
  autoMixProgress,
  autoMixStorageKey,
  decodeAutoMixSettings,
  decodeKeptMixes,
  getAutoMixSnapshot,
  hydrateAutoMixSettings,
  mergeKeptMixSources,
  offlinePlayableMixShelves,
  planAutoMixSync,
  requestAutoMixSync,
  resetAutoMixForTests,
  retryAutoMixFailures,
  setAutoMixSettings,
  type KeptMixes,
} from './autoMixDownloads';

const SCOPE = 'https://music.example::user:7';
const AT = '2026-12-01T10:00:00.000Z';

function track(id: number): Track {
  return {
    id: String(id),
    title: `Song ${id}`,
    artist: 'Artist',
    artist_id: '9',
    artists: [{ id: '9', name: 'Artist' }],
    album: 'Album',
    album_id: '8',
    cover: 'https://img.test/cover.jpg',
    duration_sec: 180,
    preview_url: null,
    rank: 7,
    release_date: '2026-01-01',
  };
}

function shelf(key: string, ids: number[]): HomeShelf {
  return { key, title: `Mix ${key}`, subtitle: '', cover: 'https://img.test/mix.jpg', tracks: ids.map(track) };
}

function kept(sources: KeptMixes['sources']): KeptMixes {
  return { savedAt: AT, sources };
}

function memoryStorage(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return {
    data,
    getItem: vi.fn(async (key: string) => data[key] ?? null),
    setItem: vi.fn(async (key: string, value: string) => { data[key] = value; }),
    removeItem: vi.fn(async (key: string) => { delete data[key]; }),
  };
}

function offlineSnapshot(manifest: OfflineManifest) {
  return { hydrated: true, scope: SCOPE, manifest };
}

describe('mix-auto ownership in the offline manifest', () => {
  it('releasing the mix-auto owner keeps files owned by a download, liked-auto or playlist', () => {
    let manifest = createEmptyOfflineManifest(SCOPE);
    manifest = attachIndividualDownloadedTrack(manifest, track(1), 100, AT);
    manifest = attachMixAutoDownloadedTrack(manifest, track(1), 100, AT);
    manifest = attachLikedAutoDownloadedTrack(manifest, track(2), 200, AT);
    manifest = attachMixAutoDownloadedTrack(manifest, track(2), 200, AT);
    manifest = attachMixAutoDownloadedTrack(manifest, track(3), 300, AT);

    let removal = removeMixAutoDownload(manifest, '1');
    expect(removal.orphanedFiles).toEqual([]);
    expect(removal.manifest.tracks['1']?.individualDownload).toBe(true);
    removal = removeMixAutoDownload(removal.manifest, '2');
    expect(removal.orphanedFiles).toEqual([]);
    expect(removal.manifest.tracks['2']?.likedAutoDownload).toBe(true);
    expect(removal.manifest.tracks['2']?.mixAutoDownload).toBeUndefined();
    removal = removeMixAutoDownload(removal.manifest, '3');
    expect(removal.orphanedFiles).toEqual(['3.mp3']);
  });

  it('round-trips mix-auto ownership through the persisted manifest', () => {
    const manifest = attachMixAutoDownloadedTrack(createEmptyOfflineManifest(SCOPE), track(4), 400, AT);
    const decoded = decodeOfflineManifest(JSON.stringify(manifest), SCOPE);
    expect(decoded.tracks['4']).toMatchObject({ mixAutoDownload: true, individualDownload: false });
    expect(decoded.tracks['4']?.likedAutoDownload).toBeUndefined();
  });
});

describe('kept mixes', () => {
  it('replaces loaded sources, keeps unloaded ones and drops sources that are gone', () => {
    const previous = kept([
      { key: 'personal', shelves: [shelf('on-repeat', [1, 2])] },
      { key: 'mixes:weekly', shelves: [shelf('weekly', [3])] },
      { key: 'mixes:chill', shelves: [shelf('chill', [4])] },
    ]);
    const next = mergeKeptMixSources(previous, {
      sources: [
        { key: 'personal', shelves: [shelf('on-repeat', [2, 5]), shelf('empty', [])] },
        { key: 'mixes:weekly', shelves: null },
      ],
      retainUnlisted: false,
    });
    expect(next).toEqual([
      { key: 'personal', shelves: [shelf('on-repeat', [2, 5])] },
      { key: 'mixes:weekly', shelves: [shelf('weekly', [3])] },
    ]);
  });

  it('never keeps the Tagesmix offline, wherever it shows up', () => {
    expect(AUTO_OFFLINE_EXCLUDED_MIX_KEYS.has('daypart')).toBe(true);
    const next = mergeKeptMixSources(null, {
      sources: [
        { key: 'personal', shelves: [shelf('daypart', [1, 2]), shelf('on-repeat', [3])] },
        { key: 'mixes:daypart', shelves: [shelf('daypart', [4])] },
      ],
      retainUnlisted: false,
    });
    expect(next).toEqual([{ key: 'personal', shelves: [shelf('on-repeat', [3])] }]);
  });

  it('retains unlisted sources while the mixes index is unknown', () => {
    const previous = kept([{ key: 'mixes:chill', shelves: [shelf('chill', [4])] }]);
    expect(mergeKeptMixSources(previous, {
      sources: [{ key: 'personal', shelves: null }],
      retainUnlisted: true,
    })).toEqual(previous.sources);
  });

  it('decodes persisted mixes strictly', () => {
    const key = autoMixKeptStorageKey(SCOPE);
    const value = kept([{ key: 'personal', shelves: [shelf('on-repeat', [1])] }]);
    expect(decodeKeptMixes(JSON.stringify(value), key)).toEqual(value);
    expect(decodeKeptMixes(null, key)).toBeNull();
    expect(() => decodeKeptMixes('{"savedAt":"x","sources":[]}', key)).toThrow(/savedAt/);
    expect(() => decodeKeptMixes('[]', key)).toThrow(/Invalid persisted offline mixes/);
    expect(() => decodeAutoMixSettings('{"enabled":"yes"}', autoMixStorageKey(SCOPE))).toThrow();
    expect(decodeAutoMixSettings(null, autoMixStorageKey(SCOPE))).toEqual({ enabled: false });
  });

  it('counts mix tracks with any verified file and offers only downloaded tracks offline', () => {
    const value = kept([
      { key: 'personal', shelves: [shelf('on-repeat', [1, 2])] },
      { key: 'mixes:weekly', shelves: [shelf('weekly', [2, 3]), shelf('on-repeat', [9])] },
    ]);
    expect(autoMixProgress(new Set(['2', '3']), value)).toEqual({ offline: 2, total: 3 });
    expect(offlinePlayableMixShelves(value, new Set(['2']))).toEqual([
      shelf('on-repeat', [2]),
      shelf('weekly', [2]),
    ]);
  });
});

describe('planAutoMixSync', () => {
  it('downloads new mix tracks, releases tracks that left every mix, skips failures', () => {
    let manifest = createEmptyOfflineManifest(SCOPE);
    manifest = attachMixAutoDownloadedTrack(manifest, track(1), 100, AT);
    manifest = attachMixAutoDownloadedTrack(manifest, track(9), 900, AT);
    manifest = attachLikedAutoDownloadedTrack(manifest, track(2), 200, AT);
    const plan = planAutoMixSync(
      manifest,
      kept([{ key: 'personal', shelves: [shelf('on-repeat', [1, 2, 3, 5])] }]),
      { enabled: true },
      new Set(['5']),
    );
    expect(plan.download.map((item) => item.id)).toEqual(['2', '3']);
    expect(plan.release).toEqual(['9']);
  });

  it('releases every mix-auto owner when disabled', () => {
    const manifest = attachMixAutoDownloadedTrack(createEmptyOfflineManifest(SCOPE), track(1), 100, AT);
    expect(planAutoMixSync(manifest, null, { enabled: false })).toEqual({ download: [], release: ['1'] });
  });
});

describe('auto-mix sync runner', () => {
  const refreshMixBrowse = vi.fn(async () => undefined);

  beforeEach(() => {
    runtime.downloadMixTracksAutoOffline.mockReset();
    runtime.removeMixAutoDownloadsOffline.mockReset();
    runtime.removeMixAutoDownloadsOffline.mockResolvedValue(undefined);
    refreshMixBrowse.mockClear();
  });

  async function enabledStore(deps: { wifi?: boolean; wifiOnly?: boolean } = {}) {
    const storage = memoryStorage();
    resetAutoMixForTests({
      storage,
      fetchNetState: async () => ({ type: deps.wifi === false ? 'cellular' : 'wifi' }),
      isWifiOnly: () => deps.wifiOnly ?? true,
      refreshMixBrowse,
      now: () => AT,
    });
    await hydrateAutoMixSettings(SCOPE, storage);
    expect(getAutoMixSnapshot().settings.enabled).toBe(false);
    await setAutoMixSettings(SCOPE, { enabled: true }, storage);
    return storage;
  }

  it('persists the mixes, downloads their tracks and refreshes the car mixes', async () => {
    const storage = await enabledStore();
    registry.snapshot = offlineSnapshot(createEmptyOfflineManifest(SCOPE));
    runtime.downloadMixTracksAutoOffline.mockResolvedValue({ failures: [], requested: 2 });

    await requestAutoMixSync(SCOPE, {
      sources: [{ key: 'personal', shelves: [shelf('on-repeat', [1, 2])] }],
      retainUnlisted: false,
    });
    expect(runtime.downloadMixTracksAutoOffline).toHaveBeenCalledWith(SCOPE, '1', [track(1), track(2)]);
    expect(decodeKeptMixes(storage.data[autoMixKeptStorageKey(SCOPE)] ?? null, 'k')?.sources)
      .toEqual([{ key: 'personal', shelves: [shelf('on-repeat', [1, 2])] }]);
    expect(getAutoMixSnapshot().status).toBe('idle');
    expect(refreshMixBrowse).toHaveBeenCalledTimes(1);
  });

  it('releases tracks that left the mix when it changes', async () => {
    await enabledStore();
    let manifest = createEmptyOfflineManifest(SCOPE);
    manifest = attachMixAutoDownloadedTrack(manifest, track(1), 100, AT);
    manifest = attachMixAutoDownloadedTrack(manifest, track(2), 200, AT);
    registry.snapshot = offlineSnapshot(manifest);
    runtime.downloadMixTracksAutoOffline.mockResolvedValue({ failures: [], requested: 1 });

    await requestAutoMixSync(SCOPE, {
      sources: [{ key: 'personal', shelves: [shelf('on-repeat', [2, 3])] }],
      retainUnlisted: false,
    });
    expect(runtime.removeMixAutoDownloadsOffline).toHaveBeenCalledWith(SCOPE, ['1']);
    expect(runtime.downloadMixTracksAutoOffline).toHaveBeenCalledWith(SCOPE, '3', [track(3)]);
  });

  it('waits for Wi-Fi on mobile data when global Wi-Fi-only is on', async () => {
    await enabledStore({ wifi: false, wifiOnly: true });
    registry.snapshot = offlineSnapshot(createEmptyOfflineManifest(SCOPE));
    await requestAutoMixSync(SCOPE, {
      sources: [{ key: 'personal', shelves: [shelf('on-repeat', [1])] }],
      retainUnlisted: false,
    });
    expect(runtime.downloadMixTracksAutoOffline).not.toHaveBeenCalled();
    expect(getAutoMixSnapshot().status).toBe('waiting-for-wifi');
  });

  it('downloads on mobile data when global Wi-Fi-only is off', async () => {
    await enabledStore({ wifi: false, wifiOnly: false });
    registry.snapshot = offlineSnapshot(createEmptyOfflineManifest(SCOPE));
    runtime.downloadMixTracksAutoOffline.mockResolvedValue({ failures: [], requested: 1 });
    await requestAutoMixSync(SCOPE, {
      sources: [{ key: 'personal', shelves: [shelf('on-repeat', [1])] }],
      retainUnlisted: false,
    });
    expect(runtime.downloadMixTracksAutoOffline).toHaveBeenCalledTimes(1);
  });

  it('records per-track failures visibly and retries them on request', async () => {
    await enabledStore();
    registry.snapshot = offlineSnapshot(createEmptyOfflineManifest(SCOPE));
    runtime.downloadMixTracksAutoOffline.mockResolvedValueOnce({
      failures: [{ trackId: '2', code: 'http-404', retryable: false }],
      requested: 2,
    });
    const sources = {
      sources: [{ key: 'personal', shelves: [shelf('on-repeat', [1, 2])] }],
      retainUnlisted: false,
    };
    await requestAutoMixSync(SCOPE, sources);
    expect(getAutoMixSnapshot().failures).toEqual([{ trackId: '2', code: 'http-404' }]);
    expect(getAutoMixSnapshot().status).toBe('error');

    runtime.downloadMixTracksAutoOffline.mockResolvedValue({ failures: [], requested: 1 });
    registry.snapshot = offlineSnapshot(
      attachMixAutoDownloadedTrack(createEmptyOfflineManifest(SCOPE), track(1), 100, AT),
    );
    await retryAutoMixFailures();
    expect(runtime.downloadMixTracksAutoOffline).toHaveBeenLastCalledWith(SCOPE, '2', [track(2)]);
    expect(getAutoMixSnapshot().status).toBe('idle');
  });

  it('turning it off releases every mix-auto owner and forgets the kept mixes', async () => {
    const storage = await enabledStore();
    registry.snapshot = offlineSnapshot(createEmptyOfflineManifest(SCOPE));
    runtime.downloadMixTracksAutoOffline.mockResolvedValue({ failures: [], requested: 1 });
    await requestAutoMixSync(SCOPE, {
      sources: [{ key: 'personal', shelves: [shelf('on-repeat', [1])] }],
      retainUnlisted: false,
    });
    registry.snapshot = offlineSnapshot(
      attachMixAutoDownloadedTrack(createEmptyOfflineManifest(SCOPE), track(1), 100, AT),
    );
    await setAutoMixSettings(SCOPE, { enabled: false }, storage);
    await requestAutoMixSync(SCOPE, null);
    expect(runtime.removeMixAutoDownloadsOffline).toHaveBeenCalledWith(SCOPE, ['1']);
    expect(storage.data[autoMixKeptStorageKey(SCOPE)]).toBeUndefined();
    expect(getAutoMixSnapshot()).toMatchObject({ status: 'off', kept: null });
  });

  it('fails loudly on a corrupt persisted setting', async () => {
    const storage = memoryStorage({ [autoMixStorageKey(SCOPE)]: 'nope' });
    resetAutoMixForTests({ storage });
    await expect(hydrateAutoMixSettings(SCOPE, storage)).rejects.toThrow(/auto-mix offline setting/);
    expect(getAutoMixSnapshot().settingsError).toBe(true);
  });
});
