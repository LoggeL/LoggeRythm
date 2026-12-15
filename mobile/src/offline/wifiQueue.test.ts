import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WifiOnlyDownloadError } from './downloadSettings';
import { downloadOrQueue } from './wifiQueue';
import { runWifiDownload } from './wifiQueueTask';

const mock = vi.hoisted(() => ({
  current: vi.fn(), save: vi.fn(), toast: vi.fn(), finish: vi.fn(), session: vi.fn(), me: vi.fn(),
  batch: vi.fn(), single: vi.fn(), sync: vi.fn(), refresh: vi.fn(), playlist: vi.fn(),
}));
vi.mock('react-native', () => ({ NativeModules: {}, ToastAndroid: { show: mock.toast, LONG: 1 } }));
vi.mock('../localization', () => ({ strings: { profile: {
  wifiDownloadQueued: 'Download vorgemerkt. Startet automatisch im WLAN.', wifiRequiredError: 'WLAN',
} } }));
vi.mock('../player/nativeAudioCraft', () => ({
  enqueueWifiDownload: mock.save, finishWifiDownload: mock.finish,
}));
vi.mock('../api/client', () => ({ captureSessionGuard: async () => mock.current, hasSession: mock.session, hydrateApiBaseFromStoredSession: vi.fn() }));
vi.mock('../api/endpoints', () => ({ me: mock.me, getPlaylist: mock.playlist }));
vi.mock('../config', () => ({ getCurrentApiBase: () => 'https://music.test' }));
vi.mock('../data/queryClient', () => ({
  musicCacheScope: (base: string, id: number) => base + '::user:' + id,
}));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: { getItem: async () => null } }));
vi.mock('../components/library/autoBrowse', () => ({ refreshOfflineAutoBrowse: mock.refresh }));
vi.mock('../components/library/usePlaylistOffline', () => ({ syncPlaylistWithManifest: mock.sync }));
vi.mock('./runtime', () => ({
  downloadTrackForOffline: mock.single, downloadTracksBatchForOffline: mock.batch,
}));

const scope = 'https://music.test::user:7';
const job = { kind: 'playlist', scope, id: 8 } as const;
const task = (snapshot: object) => runWifiDownload({ runId: 'run', snapshot: JSON.stringify(snapshot) });

beforeEach(() => {
  vi.resetAllMocks();
  mock.save.mockResolvedValue(true);
  mock.current.mockReturnValue(true);
  mock.session.mockResolvedValue(true);
  mock.me.mockResolvedValue({ id: 7 });
});

describe('manual Wi-Fi downloads', () => {
  it('only confirms after native persistence succeeds', async () => {
    let commit!: () => void;
    mock.save.mockImplementation(() => new Promise(resolve => { commit = () => resolve(true); }));
    const result = downloadOrQueue(job, async () => { throw new WifiOnlyDownloadError(); });
    await vi.waitFor(() => expect(mock.save).toHaveBeenCalledWith(JSON.stringify(job)));
    expect(mock.toast).not.toHaveBeenCalled();
    commit();
    await expect(result).resolves.toBe('queued');
    expect(mock.toast).toHaveBeenCalledWith('Download vorgemerkt. Startet automatisch im WLAN.', 1);
  });

  it('does not confirm a rejected Android queue request', async () => {
    mock.save.mockRejectedValue(new Error('storage error'));
    await expect(downloadOrQueue(job, async () => { throw { code: 'wifi-required' }; }))
      .rejects.toThrow('storage error');
    expect(mock.toast).not.toHaveBeenCalled();
  });

  it('leaves normal downloads and other failures alone', async () => {
    await expect(downloadOrQueue(job, async () => {})).resolves.toBe('downloaded');
    await expect(downloadOrQueue(job, async () => { throw new Error('disk full'); }))
      .rejects.toThrow('disk full');
    expect(mock.save).not.toHaveBeenCalled();
  });

  it('downloads all 174 tracks in order and acknowledges after the last batch', async () => {
    const tracks = Array.from({ length: 174 }, (_, i) => ({ id: String(i + 1) }));
    await task({ kind: 'collection', scope, tracks, id: '1' });
    expect(mock.batch).toHaveBeenCalledTimes(7);
    expect(mock.batch.mock.calls.flatMap(call => call[2])).toEqual(tracks);
    expect(mock.finish).toHaveBeenCalledWith('run', 'done');
    expect(mock.finish.mock.invocationCallOrder[0]).toBeGreaterThan(mock.batch.mock.invocationCallOrder[6]!);
  });

  it('stops between batches when the account changes', async () => {
    const tracks = Array.from({ length: 174 }, (_, i) => ({ id: String(i + 1) }));
    mock.batch.mockImplementationOnce(async () => { mock.current.mockReturnValue(false); });
    await task({ kind: 'collection', scope, tracks, id: '1' });
    expect(mock.batch).toHaveBeenCalledTimes(1);
    expect(mock.refresh).not.toHaveBeenCalled();
  });

  it('rechecks the account and drops a stale job', async () => {
    mock.me.mockResolvedValue({ id: 8 });
    await task(job);
    expect(mock.playlist).not.toHaveBeenCalled();
    expect(mock.finish).toHaveBeenCalledWith('run', 'done');
  });

  it('fetches the playlist when Wi-Fi returns and retries an interrupted transfer', async () => {
    mock.playlist.mockResolvedValue({ id: 8 });
    mock.sync.mockRejectedValueOnce(new WifiOnlyDownloadError());
    await expect(task(job)).rejects.toThrow('WLAN');
    expect(mock.finish).toHaveBeenCalledWith('run', 'retry');
    await task(job);
    expect(mock.sync).toHaveBeenCalledWith(scope, { id: 8 }, mock.current);
    expect(mock.finish).toHaveBeenLastCalledWith('run', 'done');
  });
});
