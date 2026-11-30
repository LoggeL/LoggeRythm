import { describe, expect, it } from 'vitest';
import type { Playlist, Track } from '../api/types';
import {
  attachDownloadedTrack,
  beginPlaylistDownload,
  createEmptyOfflineManifest,
  settlePlaylistDownload,
} from './model';
import {
  getOfflinePlaylistBrowseDetail,
  listOfflinePlaylistSummaries,
  reconstructOfflinePlaylist,
} from './browse';

const scope = 'https://music.test::user:7';
const firstTime = '2026-07-16T12:00:00.000Z';
const secondTime = '2026-07-16T13:00:00.000Z';

function track(id: string, title = `Track ${id}`): Track {
  return {
    id,
    title,
    artist: `Artist ${id}`,
    artist_id: '9',
    artists: [
      { id: '9', name: `Artist ${id}` },
      { id: '8', name: `Guest ${id}` },
    ],
    album: `Album ${id}`,
    album_id: '7',
    cover: `https://img.test/${id}.jpg`,
    duration_sec: 100 + Number(id),
    preview_url: `https://preview.test/${id}.mp3`,
    rank: 10_000 + Number(id),
    release_date: '2026-07-16',
  };
}

function playlist(id: number, name: string, tracks: Track[]): Playlist {
  return {
    id,
    name,
    description: `${name} description`,
    cover_url: `https://img.test/playlist-${id}.jpg`,
    is_public: true,
    is_owner: true,
    owner_id: null,
    owner_name: 'Offline owner',
    owner_avatar_url: null,
    is_collaborative: false,
    is_collaborator: false,
    can_edit_tracks: false,
    collaborators: [],
    collaborator_count: 0,
    is_blend: false,
    blend_members: [],
    revision: 0,
    tracks,
  };
}

describe('cold offline playlist browse selectors', () => {
  it('lists API-shaped summaries with sorted status, occurrence, size, and failure evidence', () => {
    const older = playlist(1, 'Older complete', [track('10')]);
    const newer = playlist(2, 'Newer partial', [track('20'), track('21'), track('20')]);
    let manifest = beginPlaylistDownload(createEmptyOfflineManifest(scope), older, firstTime);
    manifest = attachDownloadedTrack(manifest, older.id, older.tracks[0], 1_000, firstTime);
    manifest = settlePlaylistDownload(manifest, older, firstTime);
    manifest = beginPlaylistDownload(manifest, newer, secondTime);
    manifest = attachDownloadedTrack(manifest, newer.id, newer.tracks[0], 2_000, secondTime);
    manifest = settlePlaylistDownload(manifest, newer, secondTime, [{
      trackId: '21',
      code: 'network-timeout',
      retryable: true,
    }]);

    expect(listOfflinePlaylistSummaries(manifest, scope)).toEqual([
      {
        id: 2,
        name: 'Newer partial',
        description: 'Newer partial description',
        cover_url: 'https://img.test/playlist-2.jpg',
        is_public: true,
        track_count: 3,
        owner_id: null,
        owner_name: 'Offline owner',
        owner_avatar_url: null,
        is_collaborative: false,
        is_owner: true,
        is_collaborator: false,
        can_edit_tracks: false,
        collaborator_count: 0,
        is_blend: false,
        blend_members: [],
        offline: {
          status: 'partial',
          downloadedOccurrences: 2,
          failedOccurrences: 1,
          pendingOccurrences: 0,
          totalOccurrences: 3,
          sizeBytes: 2_000,
          failures: [{
            trackId: '21',
            code: 'network-timeout',
            retryable: true,
            failedAt: secondTime,
          }],
          failedTrackIds: ['21'],
          pendingTrackIds: [],
          completedAt: null,
          updatedAt: secondTime,
        },
      },
      expect.objectContaining({
        id: 1,
        name: 'Older complete',
        track_count: 1,
        offline: expect.objectContaining({
          status: 'complete',
          downloadedOccurrences: 1,
          totalOccurrences: 1,
          sizeBytes: 1_000,
        }),
      }),
    ]);
  });

  it('reconstructs exact ordered duplicate source occurrences with their full metadata', () => {
    const firstOccurrence = track('70', 'Original title');
    const unavailable = track('71', 'Unavailable but still browsable');
    const repeatedOccurrence = {
      ...track('70', 'Metadata captured at repeated position'),
      rank: 99_999,
    };
    const source = playlist(7, 'Cold partial', [
      firstOccurrence,
      unavailable,
      repeatedOccurrence,
    ]);
    const unrelated = playlist(8, 'Other snapshot', [track('80', 'Must not leak')]);
    let manifest = beginPlaylistDownload(createEmptyOfflineManifest(scope), source, firstTime);
    manifest = attachDownloadedTrack(manifest, source.id, firstOccurrence, 7_000, firstTime);
    manifest = settlePlaylistDownload(manifest, source, secondTime, [{
      trackId: '71',
      code: 'file-missing',
      retryable: true,
    }]);
    manifest = beginPlaylistDownload(manifest, unrelated, secondTime);
    manifest = attachDownloadedTrack(manifest, unrelated.id, unrelated.tracks[0], 8_000, secondTime);
    manifest = settlePlaylistDownload(manifest, unrelated, secondTime);

    const reconstructed = reconstructOfflinePlaylist(manifest, scope, 7);
    expect(reconstructed).toEqual(source);
    expect(reconstructed?.tracks.map(({ id, title, rank }) => ({ id, title, rank }))).toEqual([
      { id: '70', title: 'Original title', rank: 10_070 },
      { id: '71', title: 'Unavailable but still browsable', rank: 10_071 },
      { id: '70', title: 'Metadata captured at repeated position', rank: 99_999 },
    ]);
    expect(reconstructed?.tracks.some(({ id }) => id === '80')).toBe(false);

    reconstructed!.tracks[0].artists[0].name = 'Caller mutation';
    expect(manifest.playlists['7'].sourceTracks[0].track.artists[0].name).toBe('Artist 70');
  });

  it('exposes downloaded, failed, and pending evidence per exact occurrence', () => {
    const source = playlist(3, 'Occurrence evidence', [
      track('30'),
      track('31'),
      track('30', 'Repeated 30'),
    ]);
    let manifest = beginPlaylistDownload(createEmptyOfflineManifest(scope), source, firstTime);
    manifest = attachDownloadedTrack(manifest, source.id, source.tracks[0], 3_000, firstTime);

    const pending = getOfflinePlaylistBrowseDetail(manifest, scope, '3');
    expect(pending?.occurrences.map(({ position, track: value, availability, failure }) => ({
      position,
      id: value.id,
      availability,
      failure,
    }))).toEqual([
      { position: 0, id: '30', availability: 'downloaded', failure: null },
      { position: 1, id: '31', availability: 'pending', failure: null },
      { position: 2, id: '30', availability: 'downloaded', failure: null },
    ]);

    manifest = settlePlaylistDownload(manifest, source, secondTime, [{
      trackId: '31',
      code: 'download-rejected',
      retryable: false,
    }]);
    const settled = getOfflinePlaylistBrowseDetail(manifest, scope, 3);
    expect(settled?.occurrences[1]).toEqual(expect.objectContaining({
      position: 1,
      availability: 'failed',
      failure: {
        trackId: '31',
        code: 'download-rejected',
        retryable: false,
        failedAt: secondTime,
      },
    }));
    expect(settled?.playlist.tracks).toEqual(source.tracks);
  });

  it('returns null for unknown or invalid IDs and rejects cross-account reads', () => {
    const source = playlist(4, 'Known', [track('40')]);
    const manifest = beginPlaylistDownload(createEmptyOfflineManifest(scope), source, firstTime);

    expect(reconstructOfflinePlaylist(manifest, scope, '999')).toBeNull();
    expect(reconstructOfflinePlaylist(manifest, scope, '../4')).toBeNull();
    expect(getOfflinePlaylistBrowseDetail(manifest, scope, null)).toBeNull();
    expect(() => listOfflinePlaylistSummaries(
      manifest,
      'https://music.test::user:8',
    )).toThrow('another account scope');
    expect(() => reconstructOfflinePlaylist(manifest, ' ', 4)).toThrow('non-empty exact string');
  });

  it('reconstructs wire-shaped tracks with their loudness metadata for offline playback', () => {
    // The API serialises the loudness fields on every track, usually as null.
    const measured: Track = {
      ...track('50'),
      loudness_gain_db: -6.5,
      loudness_lufs: -9.25,
      loudness_peak: 0.98,
    };
    const unmeasured: Track = {
      ...track('51'),
      loudness_gain_db: null,
      loudness_lufs: null,
      loudness_peak: null,
    };
    const source = playlist(5, 'Wire shaped', [measured, unmeasured]);
    let manifest = beginPlaylistDownload(createEmptyOfflineManifest(scope), source, firstTime);
    manifest = attachDownloadedTrack(manifest, source.id, measured, 5_000, firstTime);
    manifest = attachDownloadedTrack(manifest, source.id, unmeasured, 5_100, firstTime);
    manifest = settlePlaylistDownload(manifest, source, firstTime);

    const reconstructed = reconstructOfflinePlaylist(manifest, scope, 5);
    expect(reconstructed?.tracks).toEqual([measured, unmeasured]);
    expect(Object.keys(reconstructed?.tracks[1] ?? {})).toEqual(
      expect.arrayContaining(['loudness_gain_db', 'loudness_lufs', 'loudness_peak']),
    );
    expect(getOfflinePlaylistBrowseDetail(manifest, scope, 5)?.occurrences.map(
      ({ track: value }) => value,
    )).toEqual([measured, unmeasured]);
  });

  it('preserves collaborative metadata and track attribution offline while keeping can_edit_tracks false', () => {
    const attributedTrack: Track = {
      ...track('60'),
      added_by: { id: 9, display_name: 'Jule', avatar_url: '/api/users/9/avatar' },
      added_at: '2026-11-24T09:00:00Z',
    };
    const source: Playlist = {
      ...playlist(6, 'Shared Offline', [attributedTrack]),
      is_owner: false,
      owner_id: 9,
      owner_avatar_url: '/api/users/9/avatar',
      is_collaborative: true,
      is_collaborator: true,
      can_edit_tracks: true,
      collaborator_count: 2,
    };
    let manifest = beginPlaylistDownload(createEmptyOfflineManifest(scope), source, firstTime);
    manifest = attachDownloadedTrack(manifest, source.id, attributedTrack, 6_000, firstTime);
    manifest = settlePlaylistDownload(manifest, source, firstTime);

    const summary = listOfflinePlaylistSummaries(manifest, scope)[0];
    expect(summary).toMatchObject({
      owner_id: 9,
      owner_avatar_url: '/api/users/9/avatar',
      is_collaborative: true,
      is_collaborator: true,
      collaborator_count: 2,
      can_edit_tracks: false,
    });
    const reconstructed = reconstructOfflinePlaylist(manifest, scope, 6);
    expect(reconstructed).toMatchObject({
      owner_id: 9,
      is_collaborative: true,
      is_collaborator: true,
      can_edit_tracks: false,
      collaborator_count: 2,
    });
    expect(reconstructed?.tracks[0].added_by).toEqual({
      id: 9,
      display_name: 'Jule',
      avatar_url: '/api/users/9/avatar',
    });
    expect(reconstructed?.tracks[0].added_at).toBe('2026-11-24T09:00:00Z');
  });
});

describe('offline blend browse', () => {
  const owner = { id: 3, display_name: 'Jule', avatar_url: '/api/users/3/avatar?v=2' };
  const partner = { id: 4, display_name: 'Mo', avatar_url: null };

  function downloaded(source: Playlist) {
    let manifest = beginPlaylistDownload(createEmptyOfflineManifest(scope), source, firstTime);
    manifest = attachDownloadedTrack(manifest, source.id, source.tracks[0], 4_000, firstTime);
    return settlePlaylistDownload(manifest, source, firstTime);
  }

  it('keeps the blend members on offline summaries and reconstructed playlists', () => {
    const source: Playlist = {
      ...playlist(11, 'Blend: Jule × Mo', [track('91')]),
      owner_id: 3,
      is_collaborative: true,
      is_blend: true,
      blend_members: [owner, partner],
    };
    const manifest = downloaded(source);

    expect(listOfflinePlaylistSummaries(manifest, scope)[0]).toMatchObject({
      is_blend: true,
      blend_members: [owner, partner],
    });
    const reconstructed = reconstructOfflinePlaylist(manifest, scope, 11);
    expect(reconstructed).toMatchObject({ is_blend: true, blend_members: [owner, partner] });
    // Browse output is a copy; mutating it cannot corrupt the manifest.
    if (reconstructed === null) throw new Error('expected the blend to reconstruct');
    reconstructed.blend_members[0].display_name = 'X';
    expect(manifest.playlists['11'].blend_members?.[0].display_name).toBe('Jule');
  });

  it('browses a snapshot taken before blends were flagged as a regular playlist', () => {
    const manifest = downloaded(playlist(12, 'Legacy', [track('92')]));
    const legacyEntry = { ...manifest.playlists['12'] };
    delete legacyEntry.is_blend;
    delete legacyEntry.blend_members;
    const legacy = { ...manifest, playlists: { '12': legacyEntry } };

    expect(listOfflinePlaylistSummaries(legacy, scope)[0]).toMatchObject({
      is_blend: false,
      blend_members: [],
    });
    expect(reconstructOfflinePlaylist(legacy, scope, 12)).toMatchObject({
      is_blend: false,
      blend_members: [],
    });
  });
});
