import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Playlist } from '../api/types';
import { syncPlaylistWithManifest } from './playlistSync';

const mocks = vi.hoisted(() => ({
  manifest: vi.fn(),
  latest: vi.fn(),
  download: vi.fn(),
  save: vi.fn(),
  record: vi.fn(async () => true),
}));
vi.mock('../data', () => ({ musicRepository: { getPlaylistSyncManifest: mocks.manifest, getPlaylist: mocks.latest } }));
vi.mock('./runtime', () => ({ downloadPlaylistForOffline: mocks.download }));
vi.mock('./lyricsCache', () => ({ saveOfflineLyricsBatch: mocks.save }));
vi.mock('./downloadSettings', () => ({ assertDownloadNetworkAllowed: async () => undefined }));
vi.mock('../player/nativeAudioCraft', () => ({ recordBackgroundDiagnostic: mocks.record }));

const playlist = {
  id: 7, name: 'Mix', revision: 3,
  tracks: ['1', '2', '3'].map((id, i) => ({ id, playlist_entry_id: i + 10 })),
} as Playlist;
const entry = { lines: [], synced: true, source: null, ai_generated: false };
const manifest = {
  playlist_id: 7, revision: 3, track_count: 3,
  tracks: playlist.tracks.map(({ id, playlist_entry_id }) => ({ deezer_id: id, playlist_entry_id })),
  lyrics: { 1: entry, 2: entry, 3: entry },
};

describe('syncPlaylistWithManifest', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.manifest.mockResolvedValue(manifest);
    mocks.latest.mockResolvedValue(playlist);
    mocks.save.mockResolvedValue([]);
  });

  it('saves the lyrics in one batch, then downloads the audio', async () => {
    await syncPlaylistWithManifest('scope', playlist);
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith('scope', { 1: entry, 2: entry, 3: entry });
    expect(mocks.download).toHaveBeenCalledExactlyOnceWith('scope', playlist);
    expect(mocks.latest).not.toHaveBeenCalled();
    expect(mocks.record).not.toHaveBeenCalled();
  });

  it('reloads a stale playlist once and checks duplicate occurrences and order', async () => {
    const changed = { ...playlist, revision: 4, tracks: [playlist.tracks[0]!, playlist.tracks[1]!, { id: '1', playlist_entry_id: 19 }] };
    mocks.latest.mockResolvedValue(changed);
    mocks.manifest.mockResolvedValue({
      ...manifest, revision: 4, lyrics: { 1: entry, 2: entry },
      tracks: [manifest.tracks[0], manifest.tracks[1], { deezer_id: '1', playlist_entry_id: 19 }],
    });
    const refresh = vi.fn();
    await syncPlaylistWithManifest('scope', playlist, () => true, refresh);
    expect(refresh).toHaveBeenCalledExactlyOnceWith(changed);
    expect(mocks.latest).toHaveBeenCalledExactlyOnceWith(7);
    expect(mocks.download).toHaveBeenCalledExactlyOnceWith('scope', changed);
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith('scope', { 1: entry, 2: entry });
  });

  it('does not stamp a different revision or occurrence order with the current download', async () => {
    for (const bad of [
      { ...manifest, revision: 5 },
      { ...manifest, tracks: [...manifest.tracks].reverse() },
      { ...manifest, tracks: manifest.tracks.map(t => ({ ...t, playlist_entry_id: 61 })) },
    ]) {
      mocks.manifest.mockResolvedValue(bad);
      await expect(syncPlaylistWithManifest('scope', playlist)).rejects.toThrow('changed');
    }
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it('rejects the wrong playlist, count, or a foreign lyric before touching the local copy', async () => {
    for (const bad of [{ playlist_id: 100 }, { track_count: 9 }, { lyrics: { 99: entry } }]) {
      mocks.manifest.mockResolvedValue({ ...manifest, ...bad });
      await expect(syncPlaylistWithManifest('scope', playlist)).rejects.toThrow('manifest');
    }
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it('rechecks the session after fetching a fresher copy', async () => {
    let active = true;
    mocks.latest.mockImplementationOnce(async () => { active = false; return playlist; });
    await syncPlaylistWithManifest('scope', { ...playlist, revision: 1 }, () => active);
    expect(mocks.latest).toHaveBeenCalledOnce();
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.download).not.toHaveBeenCalled();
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
