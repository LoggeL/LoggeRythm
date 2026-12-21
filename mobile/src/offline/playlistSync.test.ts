import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Playlist } from '../api/types';
import { syncPlaylistWithManifest } from './playlistSync';

const mocks = vi.hoisted(() => ({
  manifest: vi.fn(),
  download: vi.fn(),
  save: vi.fn(),
  record: vi.fn(async () => true),
}));
vi.mock('../data', () => ({ musicRepository: { getPlaylistSyncManifest: mocks.manifest } }));
vi.mock('./runtime', () => ({ downloadPlaylistForOffline: mocks.download }));
vi.mock('./lyricsCache', () => ({ saveOfflineLyricsBatch: mocks.save }));
vi.mock('./downloadSettings', () => ({ assertDownloadNetworkAllowed: async () => undefined }));
vi.mock('../player/nativeAudioCraft', () => ({ recordBackgroundDiagnostic: mocks.record }));

const playlist = { id: 7, name: 'Mix', tracks: [] } as unknown as Playlist;
const entry = { lines: [], synced: true, source: null, ai_generated: false };

describe('syncPlaylistWithManifest', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.manifest.mockResolvedValue({ lyrics: { 1: entry, 2: entry, 3: entry } });
    mocks.save.mockResolvedValue([]);
  });

  it('saves the lyrics in one batch, then downloads the audio', async () => {
    await syncPlaylistWithManifest('scope', playlist);
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith('scope', { 1: entry, 2: entry, 3: entry });
    expect(mocks.download).toHaveBeenCalledExactlyOnceWith('scope', playlist);
    expect(mocks.record).not.toHaveBeenCalled();
  });

  it('downloads the audio although a track failed, and reports the collected failures', async () => {
    mocks.save.mockResolvedValue([
      { trackId: '2', error: new Error('disk full') },
      { trackId: '3', error: new Error('row broken') },
    ]);
    await syncPlaylistWithManifest('scope', playlist);
    expect(mocks.download).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(mocks.record).toHaveBeenCalledExactlyOnceWith('offline-lyrics-save-failed', {
      message: 'Error: 2 of 3 offline lyrics not saved <- Error: disk full',
    }));
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('2 (disk full); 3 (row broken)'));
  });

  it('downloads the audio although the whole lyrics store failed, and reports it', async () => {
    mocks.save.mockRejectedValue(new Error('index unreadable'));
    await syncPlaylistWithManifest('scope', playlist);
    expect(mocks.download).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(mocks.record).toHaveBeenCalledWith('offline-lyrics-save-failed', {
      message: 'Error: none of 3 offline lyrics saved <- Error: index unreadable',
    }));
  });

  it('still fails when the audio download fails', async () => {
    mocks.download.mockRejectedValueOnce(new Error('no space'));
    await expect(syncPlaylistWithManifest('scope', playlist)).rejects.toThrow('no space');
  });

  it('stops without touching anything once the account changed', async () => {
    await syncPlaylistWithManifest('scope', playlist, () => false);
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.download).not.toHaveBeenCalled();
  });
});
