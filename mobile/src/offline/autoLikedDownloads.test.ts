import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '../api/types';

const runtime = vi.hoisted(() => ({
  downloadLikedTracksAutoOffline: vi.fn(),
  removeLikedAutoDownloadsOffline: vi.fn(),
}));
const registry = vi.hoisted(() => ({ snapshot: null as unknown }));
const browse = vi.hoisted(() => ({ refreshLikedAutoBrowse: vi.fn(async () => undefined) }));

vi.mock('./runtime', () => runtime);
vi.mock('./likedBrowseRefresh', () => browse);
vi.mock('./registry', () => ({ getOfflineSnapshot: () => registry.snapshot }));

import {
  attachIndividualDownloadedTrack,
  attachLikedAutoDownloadedTrack,
  createEmptyOfflineManifest,
  decodeOfflineManifest,
  removeIndividualDownload,
  removeLikedAutoDownload,
  type OfflineManifest,
} from './model';
import {
  autoLikedExclusionsStorageKey,
  autoLikedProgress,
  autoLikedStorageKey,
  clearAutoLikedExclusions,
  decodeAutoLikedExclusions,
  decodeAutoLikedSettings,
  decodeLegacyAutoLikedSettings,
  excludeAutoLikedTrack,
  getAutoLikedSnapshot,
  hydrateAutoLikedSettings,
  legacyAutoLikedStorageKey,
  planAutoLikedSync,
  requestAutoLikedSync,
  resetAutoLikedForTests,
  retryAutoLikedFailures,
  setAutoLikedSettings,
} from './autoLikedDownloads';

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

describe('liked-auto ownership in the offline manifest', () => {
  it('releasing the liked-auto owner never deletes an explicit download', () => {
    let manifest = createEmptyOfflineManifest(SCOPE);
    manifest = attachIndividualDownloadedTrack(manifest, track(1), 100, AT);
    manifest = attachLikedAutoDownloadedTrack(manifest, track(1), 100, AT);
    manifest = attachLikedAutoDownloadedTrack(manifest, track(2), 200, AT);

    const first = removeLikedAutoDownload(manifest, '1');
    expect(first.orphanedFiles).toEqual([]);
    expect(first.manifest.tracks['1']?.individualDownload).toBe(true);
    expect(first.manifest.tracks['1']?.likedAutoDownload).toBeUndefined();

    const second = removeLikedAutoDownload(first.manifest, '2');
    expect(second.orphanedFiles).toEqual(['2.mp3']);
    expect(second.manifest.tracks['2']).toBeUndefined();
  });

  it('keeps a liked-auto file when the explicit download is removed', () => {
    let manifest = createEmptyOfflineManifest(SCOPE);
    manifest = attachLikedAutoDownloadedTrack(manifest, track(3), 300, AT);
    manifest = attachIndividualDownloadedTrack(manifest, track(3), 300, AT);
    const removal = removeIndividualDownload(manifest, '3');
    expect(removal.orphanedFiles).toEqual([]);
    expect(removal.manifest.tracks['3']?.likedAutoDownload).toBe(true);
  });

  it('round-trips liked-auto ownership through the persisted manifest', () => {
    const manifest = attachLikedAutoDownloadedTrack(
      createEmptyOfflineManifest(SCOPE), track(4), 400, AT,
    );
    const decoded = decodeOfflineManifest(JSON.stringify(manifest), SCOPE);
    expect(decoded.tracks['4']).toMatchObject({ likedAutoDownload: true, individualDownload: false });
  });
});

describe('planAutoLikedSync', () => {
  const settings = { enabled: true };

  it('downloads new likes, releases unliked auto files, skips recorded failures', () => {
    let manifest = createEmptyOfflineManifest(SCOPE);
    manifest = attachLikedAutoDownloadedTrack(manifest, track(1), 100, AT);
    manifest = attachLikedAutoDownloadedTrack(manifest, track(9), 900, AT);
    manifest = attachIndividualDownloadedTrack(manifest, track(2), 200, AT);
    const plan = planAutoLikedSync(
      manifest,
      [track(1), track(2), track(3), track(5)],
      settings,
      new Set(['5']),
    );
    expect(plan.download.map((item) => item.id)).toEqual(['2', '3']);
    expect(plan.release).toEqual(['9']);
  });

  it('releases every auto owner when disabled and nothing without loaded likes', () => {
    const manifest = attachLikedAutoDownloadedTrack(
      createEmptyOfflineManifest(SCOPE), track(1), 100, AT,
    );
    expect(planAutoLikedSync(manifest, null, { ...settings, enabled: false }).release).toEqual(['1']);
    expect(planAutoLikedSync(manifest, null, settings)).toEqual({ download: [], release: [] });
  });

  it('never downloads excluded likes and releases a re-attached auto owner', () => {
    let manifest = createEmptyOfflineManifest(SCOPE);
    manifest = attachLikedAutoDownloadedTrack(manifest, track(1), 100, AT);
    const plan = planAutoLikedSync(
      manifest,
      [track(1), track(2), track(3)],
      settings,
      new Set(),
      new Set(['1', '3']),
    );
    expect(plan.download.map((item) => item.id)).toEqual(['2']);
    expect(plan.release).toEqual(['1']);
    // Without loaded likes only the exclusions are released.
    expect(planAutoLikedSync(manifest, null, settings, new Set(), new Set(['1'])).release)
      .toEqual(['1']);
  });

  it('counts liked songs with any verified file for the progress line', () => {
    expect(autoLikedProgress(new Set(['1', '3']), [track(1), track(2), track(1), track(3)]))
      .toEqual({ offline: 2, total: 3 });
  });
});

describe('auto-liked settings', () => {
  it('defaults to off and rejects corrupt values loudly', () => {
    expect(decodeAutoLikedSettings(null, 'k')).toEqual({ enabled: false });
    expect(decodeAutoLikedSettings('{"enabled":true}', 'k')).toEqual({ enabled: true });
    expect(() => decodeAutoLikedSettings('{"enabled":1}', 'k')).toThrow(/Invalid/);
    // The feature-specific Wi-Fi flag is gone from the v2 shape.
    expect(() => decodeAutoLikedSettings('{"enabled":true,"wifiOnly":true}', 'k')).toThrow(/Invalid/);
    expect(decodeLegacyAutoLikedSettings('{"enabled":true,"wifiOnly":false}', 'k'))
      .toEqual({ enabled: true });
    expect(() => decodeLegacyAutoLikedSettings('{"enabled":true}', 'k')).toThrow(/Invalid legacy/);
  });

  it('migrates the v1 setting (enabled + own Wi-Fi flag) to v2 and drops the v1 key', async () => {
    resetAutoLikedForTests();
    const legacyKey = legacyAutoLikedStorageKey(SCOPE);
    const storage = memoryStorage({ [legacyKey]: '{"enabled":true,"wifiOnly":true}' });
    expect(await hydrateAutoLikedSettings(SCOPE, storage)).toEqual({ enabled: true });
    expect(storage.data[autoLikedStorageKey(SCOPE)]).toBe('{"enabled":true}');
    expect(storage.data).not.toHaveProperty(legacyKey);
    expect(getAutoLikedSnapshot().settings).toEqual({ enabled: true });
  });

  it('keeps v2 over a leftover v1 key and removes the leftover', async () => {
    resetAutoLikedForTests();
    const legacyKey = legacyAutoLikedStorageKey(SCOPE);
    const storage = memoryStorage({
      [autoLikedStorageKey(SCOPE)]: '{"enabled":false}',
      [legacyKey]: '{"enabled":true,"wifiOnly":true}',
    });
    expect(await hydrateAutoLikedSettings(SCOPE, storage)).toEqual({ enabled: false });
    expect(storage.data).not.toHaveProperty(legacyKey);
  });

  it('fails loudly on a corrupt v1 value instead of dropping it', async () => {
    resetAutoLikedForTests();
    const legacyKey = legacyAutoLikedStorageKey(SCOPE);
    const storage = memoryStorage({ [legacyKey]: '{"enabled":"yes"}' });
    await expect(hydrateAutoLikedSettings(SCOPE, storage)).rejects.toThrow(/Invalid legacy/);
    expect(storage.data[legacyKey]).toBe('{"enabled":"yes"}');
    expect(getAutoLikedSnapshot().settingsError).toBe(true);
  });

  it('decodes exclusions strictly', () => {
    expect(decodeAutoLikedExclusions(null, 'k')).toEqual([]);
    expect(decodeAutoLikedExclusions('["9","3"]', 'k')).toEqual(['3', '9']);
    expect(() => decodeAutoLikedExclusions('{}', 'k')).toThrow(/Invalid/);
    expect(() => decodeAutoLikedExclusions('[3]', 'k')).toThrow(/Invalid/);
    expect(() => decodeAutoLikedExclusions('["3","3"]', 'k')).toThrow(/duplicate/);
  });
});

describe('auto-liked exclusions', () => {
  beforeEach(() => {
    runtime.downloadLikedTracksAutoOffline.mockReset();
    runtime.removeLikedAutoDownloadsOffline.mockReset();
    browse.refreshLikedAutoBrowse.mockClear();
  });

  it('persists an exclusion, releases the auto owner and undoes it with a fresh pass', async () => {
    resetAutoLikedForTests({ fetchNetState: async () => ({ type: 'wifi' }) });
    const storage = memoryStorage();
    await hydrateAutoLikedSettings(SCOPE, storage);
    await setAutoLikedSettings(SCOPE, { enabled: true }, storage);
    registry.snapshot = offlineSnapshot(createEmptyOfflineManifest(SCOPE));
    runtime.downloadLikedTracksAutoOffline.mockResolvedValue({ failures: [], requested: 1 });

    await excludeAutoLikedTrack(SCOPE, '2', storage);
    expect(storage.data[autoLikedExclusionsStorageKey(SCOPE)]).toBe('["2"]');
    expect(runtime.removeLikedAutoDownloadsOffline).toHaveBeenCalledWith(SCOPE, ['2']);
    expect(browse.refreshLikedAutoBrowse).toHaveBeenCalledTimes(1);
    expect(getAutoLikedSnapshot().excludedTrackIds).toEqual(['2']);

    await requestAutoLikedSync(SCOPE, [track(1), track(2)]);
    expect(runtime.downloadLikedTracksAutoOffline.mock.calls.at(-1)?.[2]).toEqual([track(1)]);

    // Survives a restart.
    resetAutoLikedForTests({ fetchNetState: async () => ({ type: 'wifi' }) });
    await hydrateAutoLikedSettings(SCOPE, storage);
    expect(getAutoLikedSnapshot().excludedTrackIds).toEqual(['2']);

    await requestAutoLikedSync(SCOPE, [track(1), track(2)]);
    await clearAutoLikedExclusions(SCOPE, storage);
    expect(storage.data[autoLikedExclusionsStorageKey(SCOPE)]).toBe('[]');
    expect(getAutoLikedSnapshot().excludedTrackIds).toEqual([]);
    await requestAutoLikedSync(SCOPE, [track(1), track(2)]);
    expect(runtime.downloadLikedTracksAutoOffline.mock.calls.at(-1)?.[2])
      .toEqual([track(1), track(2)]);
  });

  it('fails loudly on corrupt persisted exclusions', async () => {
    resetAutoLikedForTests();
    const storage = memoryStorage({ [autoLikedExclusionsStorageKey(SCOPE)]: 'nope' });
    await expect(hydrateAutoLikedSettings(SCOPE, storage)).rejects.toThrow(/exclusions/);
    expect(getAutoLikedSnapshot().settingsError).toBe(true);
  });
});

describe('requestAutoLikedSync', () => {
  beforeEach(() => {
    runtime.downloadLikedTracksAutoOffline.mockReset();
    runtime.removeLikedAutoDownloadsOffline.mockReset();
    browse.refreshLikedAutoBrowse.mockClear();
  });

  it('waits for Wi-Fi instead of downloading on mobile data when global Wi-Fi-only is on', async () => {
    resetAutoLikedForTests({ fetchNetState: async () => ({ type: 'cellular' }), isWifiOnly: () => true });
    const storage = memoryStorage();
    await hydrateAutoLikedSettings(SCOPE, storage);
    await setAutoLikedSettings(SCOPE, { enabled: true }, storage);
    registry.snapshot = offlineSnapshot(createEmptyOfflineManifest(SCOPE));

    await requestAutoLikedSync(SCOPE, [track(1)]);
    expect(runtime.downloadLikedTracksAutoOffline).not.toHaveBeenCalled();
    expect(getAutoLikedSnapshot().status).toBe('waiting-for-wifi');
    expect(browse.refreshLikedAutoBrowse).not.toHaveBeenCalled();
  });

  it('records per-track failures visibly and retries them on request', async () => {
    resetAutoLikedForTests({ fetchNetState: async () => ({ type: 'wifi' }) });
    const storage = memoryStorage();
    await hydrateAutoLikedSettings(SCOPE, storage);
    await setAutoLikedSettings(SCOPE, { enabled: true }, storage);
    registry.snapshot = offlineSnapshot(createEmptyOfflineManifest(SCOPE));
    runtime.downloadLikedTracksAutoOffline.mockResolvedValueOnce({
      failures: [{ trackId: '2', code: 'http-404', retryable: false }],
      requested: 2,
    });

    await requestAutoLikedSync(SCOPE, [track(1), track(2)]);
    expect(runtime.downloadLikedTracksAutoOffline).toHaveBeenCalledWith(
      SCOPE, '1', [track(1), track(2)],
    );
    expect(getAutoLikedSnapshot().failures).toEqual([{ trackId: '2', code: 'http-404' }]);
    expect(getAutoLikedSnapshot().status).toBe('error');
    // One of two files landed: the native liked node must be republished with its file:// URI.
    expect(browse.refreshLikedAutoBrowse).toHaveBeenCalledTimes(1);

    // The failed track is not retried automatically on the next pass ...
    runtime.downloadLikedTracksAutoOffline.mockResolvedValue({ failures: [], requested: 1 });
    await requestAutoLikedSync(SCOPE, [track(1), track(2)]);
    const lastCall = runtime.downloadLikedTracksAutoOffline.mock.calls.at(-1);
    expect(lastCall?.[2]).toEqual([track(1)]);

    // ... only when the listener asks for it.
    await retryAutoLikedFailures();
    expect(runtime.downloadLikedTracksAutoOffline.mock.calls.at(-1)?.[2])
      .toEqual([track(1), track(2)]);
    expect(getAutoLikedSnapshot().failures).toEqual([]);
    expect(getAutoLikedSnapshot().status).toBe('idle');
  });

  it('waits for Wi-Fi when the native job stops for lack of an unmetered network', async () => {
    resetAutoLikedForTests({ fetchNetState: async () => ({ type: 'wifi' }), isWifiOnly: () => true });
    const storage = memoryStorage();
    await hydrateAutoLikedSettings(SCOPE, storage);
    await setAutoLikedSettings(SCOPE, { enabled: true }, storage);
    registry.snapshot = offlineSnapshot(createEmptyOfflineManifest(SCOPE));
    runtime.downloadLikedTracksAutoOffline.mockResolvedValueOnce({
      failures: [{ trackId: '2', code: 'wifi-required', retryable: true }],
      requested: 2,
    });

    await requestAutoLikedSync(SCOPE, [track(1), track(2)]);
    expect(getAutoLikedSnapshot().failures).toEqual([]);
    expect(getAutoLikedSnapshot().status).toBe('waiting-for-wifi');
    expect(browse.refreshLikedAutoBrowse).toHaveBeenCalledTimes(1);

    runtime.downloadLikedTracksAutoOffline.mockRejectedValueOnce(
      Object.assign(new Error('Offline operation failed: wifi-required'), { code: 'wifi-required' }),
    );
    await requestAutoLikedSync(SCOPE, [track(1), track(2)]);
    expect(getAutoLikedSnapshot().status).toBe('waiting-for-wifi');
    expect(getAutoLikedSnapshot().failures).toEqual([]);
  });

  it('downloads on mobile data when global Wi-Fi-only is off', async () => {
    const fetchNetState = vi.fn(async () => ({ type: 'cellular' }));
    resetAutoLikedForTests({ fetchNetState, isWifiOnly: () => false });
    const storage = memoryStorage();
    await hydrateAutoLikedSettings(SCOPE, storage);
    await setAutoLikedSettings(SCOPE, { enabled: true }, storage);
    registry.snapshot = offlineSnapshot(createEmptyOfflineManifest(SCOPE));
    runtime.downloadLikedTracksAutoOffline.mockResolvedValueOnce({ failures: [], requested: 1 });
    await requestAutoLikedSync(SCOPE, [track(1)]);
    expect(fetchNetState).not.toHaveBeenCalled();
    expect(runtime.downloadLikedTracksAutoOffline)
      .toHaveBeenCalledWith(SCOPE, '1', [track(1)]);
    expect(getAutoLikedSnapshot().status).toBe('idle');
  });

  it('releases all liked-auto owners when the feature is turned off', async () => {
    resetAutoLikedForTests({ fetchNetState: async () => ({ type: 'wifi' }) });
    await hydrateAutoLikedSettings(SCOPE, memoryStorage());
    registry.snapshot = offlineSnapshot(attachLikedAutoDownloadedTrack(
      createEmptyOfflineManifest(SCOPE), track(1), 100, AT,
    ));
    await requestAutoLikedSync(SCOPE, null);
    expect(runtime.removeLikedAutoDownloadsOffline).toHaveBeenCalledWith(SCOPE, ['1']);
    expect(getAutoLikedSnapshot().status).toBe('off');
    expect(browse.refreshLikedAutoBrowse).toHaveBeenCalledTimes(1);
  });

  it('does not republish the liked node when every download of a pass failed', async () => {
    resetAutoLikedForTests({ fetchNetState: async () => ({ type: 'wifi' }) });
    const storage = memoryStorage();
    await hydrateAutoLikedSettings(SCOPE, storage);
    await setAutoLikedSettings(SCOPE, { enabled: true }, storage);
    registry.snapshot = offlineSnapshot(createEmptyOfflineManifest(SCOPE));
    runtime.downloadLikedTracksAutoOffline.mockRejectedValueOnce(new Error('network down'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await requestAutoLikedSync(SCOPE, [track(1)]);
    consoleError.mockRestore();
    expect(getAutoLikedSnapshot().status).toBe('error');
    expect(browse.refreshLikedAutoBrowse).not.toHaveBeenCalled();
  });
});
