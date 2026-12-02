import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  removeOfflineTrack: vi.fn(async () => undefined),
  excludeAutoLikedTrack: vi.fn(async () => undefined),
}));
vi.mock('./runtime', () => ({ removeOfflineTrack: mocks.removeOfflineTrack }));
vi.mock('./autoLikedDownloads', () => ({ excludeAutoLikedTrack: mocks.excludeAutoLikedTrack }));

import { removeTrackDownload, trackDownloadOwners } from './trackDownloadRemoval';

const SCOPE = 'https://music.example::user:7';

describe('removeTrackDownload', () => {
  beforeEach(() => {
    mocks.removeOfflineTrack.mockClear();
    mocks.excludeAutoLikedTrack.mockClear();
  });

  it('excludes an auto-offline-only song instead of touching explicit ownership', async () => {
    await removeTrackDownload(SCOPE, '5', { individual: false, likedAuto: true });
    expect(mocks.excludeAutoLikedTrack).toHaveBeenCalledWith(SCOPE, '5');
    expect(mocks.removeOfflineTrack).not.toHaveBeenCalled();
  });

  it('releases both owners when the song is explicit and auto-offline', async () => {
    await removeTrackDownload(SCOPE, '6', { individual: true, likedAuto: true });
    expect(mocks.removeOfflineTrack).toHaveBeenCalledWith(SCOPE, '6');
    expect(mocks.excludeAutoLikedTrack).toHaveBeenCalledWith(SCOPE, '6');
  });

  it('fails loudly when nothing removable owns the song', async () => {
    await expect(removeTrackDownload(SCOPE, '7', { individual: false, likedAuto: false }))
      .rejects.toThrow(/no removable download owner/);
  });

  it('reads owners from a manifest entry', () => {
    expect(trackDownloadOwners(undefined)).toEqual({ individual: false, likedAuto: false });
    expect(trackDownloadOwners({
      track: {} as never,
      fileName: '1.mp3',
      sizeBytes: 1,
      ownerPlaylistIds: ['3'],
      individualDownload: false,
      likedAutoDownload: true,
      downloadedAt: '2026-12-01T10:00:00.000Z',
    })).toEqual({ individual: false, likedAuto: true });
  });
});
