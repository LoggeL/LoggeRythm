import type { MediaItem } from './player';
import { describe, expect, it } from 'vitest';
import type { Track } from '../api/types';
import {
  ALBUM_POSITION_EXTRA,
  mediaItemToTrack,
  mediaItemUsesExplicitDownload,
  trackToMediaItem,
} from './mediaItem';

const track: Track = {
  id: '123',
  title: 'Native boundary',
  artist: 'Bridge Artist',
  artist_id: '456',
  artists: [
    { id: '456', name: 'Bridge Artist' },
    { id: '789', name: 'Guest Artist' },
  ],
  album: 'Bridge Album',
  album_id: '789',
  cover: 'https://images.test/cover.jpg',
  duration_sec: 180,
  preview_url: null,
  rank: 1,
  release_date: '2026-07-15',
};

it('resolves server-relative covers of saved lyric hits while preserving the original track', () => {
  const saved = { ...track, cover: '/api/tracks/123/cover' };
  const item = trackToMediaItem(saved, 'https://api.test/', {});
  expect(item.artworkUrl).toBe('https://api.test/api/tracks/123/cover');
  expect(mediaItemToTrack(item)?.cover).toBe(saved.cover);
});

describe('trackToMediaItem album position', () => {
  it('stores the album position extra the native gapless policy reads', () => {
    const item = trackToMediaItem(track, 'https://api.test', {}, {
      albumPosition: { albumId: '789', index: 3 },
    });
    expect(item.extras?.[ALBUM_POSITION_EXTRA]).toEqual({ albumId: '789', index: 3 });
    expect(trackToMediaItem(track, 'https://api.test', {}).extras).not.toHaveProperty(ALBUM_POSITION_EXTRA);
  });

  it('refuses an invalid or foreign album position', () => {
    expect(() => trackToMediaItem(track, 'https://api.test', {}, {
      albumPosition: { albumId: '789', index: -1 },
    })).toThrow(/invalid album position/);
    expect(() => trackToMediaItem(track, 'https://api.test', {}, {
      albumPosition: { albumId: '999', index: 0 },
    })).toThrow(/cannot sit at a position of album 999/);
  });
});

describe('mediaItemToTrack', () => {
  it('round-trips ordinary JavaScript Track metadata', () => {
    const item = trackToMediaItem(track, 'https://api.test', { Cookie: 'session=test' });

    expect(item.artist).toBe('Bridge Artist, Guest Artist');
    expect(mediaItemToTrack(item)).toEqual(track);
    expect(mediaItemUsesExplicitDownload(item)).toBe(false);
  });

  it('normalizes Android JSON null sentinels before recovered tracks reach likes', () => {
    const item = {
      mediaId: 'queue:1:123',
      url: 'https://api.test/api/tracks/123/stream',
      extras: {
        track: {
          ...track,
          loudness_gain_db: 'null',
          loudness_lufs: 'null',
          loudness_peak: 'null',
        },
      },
    } as unknown as MediaItem;

    expect(mediaItemToTrack(item)).toMatchObject({
      loudness_gain_db: null,
      loudness_lufs: null,
      loudness_peak: null,
    });
  });

  it('publishes a bounded loudness-normalization gain for native playback', () => {
    const item = trackToMediaItem(
      { ...track, loudness_lufs: -8, loudness_peak: 0.95 },
      'https://api.test',
      { Cookie: 'session=test' },
    );

    expect(item.extras?.loudnessNormalization).toMatchObject({
      targetLufs: -14,
      gainDb: -6,
      source: 'metadata',
    });
  });

  it('builds a header-free local source only from an explicit file URI', () => {
    const item = trackToMediaItem(track, 'https://api.test', { Cookie: 'session=test' }, {
      explicitDownloadUri: 'file:///data/user/0/top.logge.loggerythm/no_backup/123.mp3',
    });

    expect(item.url).toEqual({
      uri: 'file:///data/user/0/top.logge.loggerythm/no_backup/123.mp3',
    });
    expect(item.extras?.explicitDownload).toBe(true);
    expect(mediaItemUsesExplicitDownload(item)).toBe(true);
    expect(JSON.stringify(item.url)).not.toContain('Cookie');
  });

  it('rejects a remote URI presented as a verified explicit download', () => {
    expect(() => trackToMediaItem(track, 'https://api.test', {}, {
      explicitDownloadUri: 'https://attacker.test/123.mp3',
    })).toThrow('must use an app-private file URI');
  });

  it('rejects non-array artist metadata', () => {
    const item = {
      mediaId: 'queue:1:123',
      url: 'https://api.test/api/tracks/123/stream',
      extras: {
        track: {
          ...track,
          artists: { 0: { id: '456', name: 'Bridge Artist' } },
        },
      },
    } as unknown as MediaItem;

    expect(() => mediaItemToTrack(item)).toThrow('contains invalid Track metadata');
  });
});
