import { describe, expect, it, vi } from 'vitest';

vi.mock('../components/library/autoBrowse', () => ({ refreshOfflineAutoBrowse: vi.fn() }));
vi.mock('./runtime', () => ({
  downloadTracksBatchForOffline: vi.fn(),
  removeTracksBatchOffline: vi.fn(),
}));

import type { Track } from '../api/types';
import {
  attachIndividualDownloadedTrack,
  attachLikedAutoDownloadedTrack,
  createEmptyOfflineManifest,
} from './model';
import { collectionDownloadedCount } from './useTrackCollectionOffline';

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

describe('collectionDownloadedCount', () => {
  let manifest = createEmptyOfflineManifest(SCOPE);
  manifest = attachIndividualDownloadedTrack(manifest, track(1), 100, AT);
  manifest = attachLikedAutoDownloadedTrack(manifest, track(2), 200, AT);
  const snapshot = {
    hydrated: true,
    scope: SCOPE,
    manifest,
    downloadedTrackIds: new Set(['1', '2']),
  };

  it('counts auto-offline liked songs as downloaded for Liked Songs', () => {
    expect(collectionDownloadedCount(snapshot, SCOPE, ['1', '2', '3'], true)).toBe(2);
  });

  it('counts only explicit downloads for albums', () => {
    expect(collectionDownloadedCount(snapshot, SCOPE, ['1', '2', '3'], false)).toBe(1);
  });

  it('needs a verified file and the matching account', () => {
    expect(collectionDownloadedCount(
      { ...snapshot, downloadedTrackIds: new Set(['1']) }, SCOPE, ['1', '2'], true,
    )).toBe(1);
    expect(collectionDownloadedCount(snapshot, 'other', ['1', '2'], true)).toBe(0);
  });
});
