import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '../api/types';
import type { AuthenticatedRequestAuthority } from '../api/client';
import { musicRepository } from './repositories';

const endpoints = vi.hoisted(() => ({
  searchTracks: vi.fn(),
  searchLyrics: vi.fn(),
  getKaraokeSongs: vi.fn(),
  getKaraokeData: vi.fn(),
  createKaraokeJam: vi.fn(),
  karaokeTurn: vi.fn(),
  searchAlbums: vi.fn(),
  searchArtists: vi.fn(),
  searchPlaylists: vi.fn(),
  getCharts: vi.fn(),
  getHomeMixes: vi.fn(),
  getPersonalMixes: vi.fn(),
  getDaypartMix: vi.fn(),
  getBecauseYouListened: vi.fn(),
  getHomeChartCollections: vi.fn(),
  getReleaseRadar: vi.fn(),
  getMood: vi.fn(),
  getGenres: vi.fn(),
  getGenre: vi.fn(),
  getNewReleases: vi.fn(),
  getTrack: vi.fn(),
  getTrackAudioMeta: vi.fn(),
  getAlbum: vi.fn(),
  getArtist: vi.fn(),
  getArtistProfile: vi.fn(),
  getArtistTop: vi.fn(),
  getArtistAlbums: vi.fn(),
  getArtistRelated: vi.fn(),
  getGenreProfile: vi.fn(),
  getGenreChart: vi.fn(),
  getShelfKeys: vi.fn(),
  getShelfItems: vi.fn(),
  getAdminDeezerStatus: vi.fn(),

  getArtistAbout: vi.fn(),
  getRadio: vi.fn(),
  getSeededRadio: vi.fn(),
  recordPlay: vi.fn(),
  getPlaylists: vi.fn(),
  getPublicPlaylists: vi.fn(),
  getPlaylist: vi.fn(),
  getPlaylistRecommendations: vi.fn(),
  createPlaylist: vi.fn(),
  updatePlaylist: vi.fn(),
  deletePlaylist: vi.fn(),
  addToPlaylist: vi.fn(),
  removeFromPlaylist: vi.fn(),
  reorderPlaylistTracks: vi.fn(),
  removePlaylistEntry: vi.fn(),
  reorderPlaylistEntries: vi.fn(),
  removePlaylistEntries: vi.fn(),
  addTracksBulk: vi.fn(),
  setPlaylistVisibility: vi.fn(),
  setPlaylistCollaborative: vi.fn(),
  searchPlaylistInviteCandidates: vi.fn(),
  getPlaylistOutgoingInvitations: vi.fn(),
  invitePlaylistCollaborator: vi.fn(),
  withdrawPlaylistInvitation: vi.fn(),
  getMyPlaylistInvitations: vi.fn(),
  acceptPlaylistInvitation: vi.fn(),
  declinePlaylistInvitation: vi.fn(),
  removePlaylistCollaborator: vi.fn(),
  leavePlaylist: vi.fn(),
  getPlaylistSyncManifest: vi.fn(),
  getPlaylistDuplicates: vi.fn(),
  checkPlaylistAddDuplicates: vi.fn(),
  deduplicatePlaylist: vi.fn(),
  createPlaylistBlend: vi.fn(),
  getPlaylistFolders: vi.fn(),
  createPlaylistFolder: vi.fn(),
  renamePlaylistFolder: vi.fn(),
  deletePlaylistFolder: vi.fn(),
  movePlaylistToFolder: vi.fn(),
  removePlaylistFromFolder: vi.fn(),
  reorderPlaylistFolders: vi.fn(),
  reorderFolderPlaylists: vi.fn(),
  getLikes: vi.fn(),
  likeTrack: vi.fn(),
  unlikeTrack: vi.fn(),
  unlikeTracks: vi.fn(),
  getFollowingArtists: vi.fn(),
  followingContains: vi.fn(),
  followArtist: vi.fn(),
  unfollowArtist: vi.fn(),
  getPublicProfile: vi.fn(),
  getStats: vi.fn(),
  getStatsInsights: vi.fn(),
  fetchWrappedYears: vi.fn(),
  fetchWrappedExhibition: vi.fn(),
  getPersonalArtistStats: vi.fn(),
  getPersonalTrackStats: vi.fn(),
  getSocialActivity: vi.fn(),
  updateMe: vi.fn(),
  deleteMe: vi.fn(),
  getPlaybackSettings: vi.fn(),
  updatePlaybackSettings: vi.fn(),
  deleteDiagnosticEvents: vi.fn(),
  listPasskeys: vi.fn(),
  startPasskeyRegistration: vi.fn(),
  finishPasskeyRegistration: vi.fn(),
  renamePasskey: vi.fn(),
  deletePasskey: vi.fn(),
  startImportJob: vi.fn(),
  getImportJobs: vi.fn(),
  getImportJob: vi.fn(),
  deleteImportJob: vi.fn(),
  getDeezerPlaylist: vi.fn(),
  getLyrics: vi.fn(),
  getLyricsTranslation: vi.fn(),
  getCachedTrackIds: vi.fn(),
  preloadTrack: vi.fn(),
  preloadTracksBatch: vi.fn(),
  getTrackPlayCounts: vi.fn(),
  createParty: vi.fn(),
  getActiveParty: vi.fn(),
  getParty: vi.fn(),
  joinParty: vi.fn(),
  partyAddTrack: vi.fn(),
  partyRemoveTrack: vi.fn(),
  partyReorder: vi.fn(),
  partySetCurrent: vi.fn(),
  partySetPlayback: vi.fn(),
  partyUpdateSettings: vi.fn(),
  leaveParty: vi.fn(),
  endParty: vi.fn(),
  partyKickMember: vi.fn(),
  getPartyCachedTrackIds: vi.fn(),
  savePartyAsPlaylist: vi.fn(),
  transferPartyHost: vi.fn(),
  fillPartyAutoDj: vi.fn(),
  reactInParty: vi.fn(),
  voteSkipPartyTrack: vi.fn(),
  createConnectTicket: vi.fn(),
  getConnectState: vi.fn(),
  getAdminUsers: vi.fn(),
  approveAdminUser: vi.fn(),
  deleteAdminUser: vi.fn(),
  getAdminStatus: vi.fn(),
  getAdminStorage: vi.fn(),
  cleanupAdminStorage: vi.fn(),
  getAdminInvites: vi.fn(),
  createAdminInvite: vi.fn(),
  getAdminUsage: vi.fn(),
  getAdminUserUsage: vi.fn(),
}));

vi.mock('../api/endpoints', () => endpoints);
const savedAlbums = vi.hoisted(() => ({
  getSavedAlbums: vi.fn(),
  savedAlbumsContains: vi.fn(),
}));
vi.mock('./savedAlbums', () => savedAlbums);

describe('music repository wiring', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('wires saved albums to their own API module', async () => {
    const controller = new AbortController();
    savedAlbums.getSavedAlbums.mockResolvedValueOnce([]);
    await musicRepository.getSavedAlbums?.(controller.signal);
    expect(savedAlbums.getSavedAlbums).toHaveBeenCalledExactlyOnceWith(controller.signal);
    expect(musicRepository.savedAlbumsContains).toBe(savedAlbums.savedAlbumsContains);
  });

  it('preserves identity wiring for every non-migrated endpoint', () => {
    for (const name of Object.keys(endpoints).filter(
      (candidate) => candidate !== 'searchAlbums' && candidate !== 'getStats',
    ) as (keyof typeof endpoints)[]) {
      expect(musicRepository[name]).toBe(endpoints[name]);
    }
  });

  it('maps generated stats wire data at the repository boundary and forwards cancellation', async () => {
    endpoints.getStats.mockResolvedValue({
      total_plays: 1,
      top_tracks: [{ key: 7, label: 'Track', count: 1 }],
      top_artists: [{ key: 8, label: 'Artist', count: 1 }],
      recent: [{ id: 7, title: 'Track' }],
      total_plays_month: 0,
      top_tracks_month: [],
      top_artists_month: [],
    });
    const signal = new AbortController().signal;

    await expect(musicRepository.getStats(signal)).resolves.toStrictEqual({
      total_plays: 1,
      top_tracks: [{ key: '7', label: 'Track', sublabel: '', cover: '', count: 1 }],
      top_artists: [{ key: '8', label: 'Artist', sublabel: '', cover: '', count: 1 }],
      recent: [{
        id: '7',
        title: 'Track',
        artist: '',
        artist_id: '',
        artists: [],
        album: '',
        album_id: '',
        cover: '',
        duration_sec: 0,
      }],
      total_plays_month: 0,
      top_tracks_month: [],
      top_artists_month: [],
    });
    expect(musicRepository.getStats).not.toBe(endpoints.getStats);
    expect(endpoints.getStats).toHaveBeenCalledExactlyOnceWith(signal);
  });

  it('maps album search wire rows while forwarding query and AbortSignal exactly', async () => {
    endpoints.searchAlbums.mockResolvedValue([
      {
        id: '11',
        title: 'Track title',
        album_id: 42,
        album: 'Album title',
        artist: 'Artist',
        cover: '',
        duration_sec: 180,
        preview_url: null,
        rank: 10,
        release_date: '',
      },
    ]);
    const signal = new AbortController().signal;

    await expect(musicRepository.searchAlbums('Kraftwerk', signal)).resolves.toStrictEqual([
      {
        id: '42',
        title: 'Album title',
        artistName: 'Artist',
        artworkUrl: null,
      },
    ]);
    expect(musicRepository.searchAlbums).not.toBe(endpoints.searchAlbums);
    expect(endpoints.searchAlbums).toHaveBeenCalledOnce();
    expect(endpoints.searchAlbums).toHaveBeenCalledWith('Kraftwerk', signal);
  });

  it('wires headless player operations with exact identity, cancellation, and timeouts', async () => {
    const tracks: Track[] = [{
      id: '99',
      title: 'Similar track',
      artist: 'Similar artist',
      artist_id: '9',
      artists: [{ id: '9', name: 'Similar artist' }],
      album: 'Similar album',
      album_id: '19',
      cover: '',
      duration_sec: 180,
      preview_url: null,
      rank: 1,
      release_date: '2026-07-16',
    }];
    endpoints.getRadio.mockResolvedValue(tracks);
    endpoints.preloadTrack.mockResolvedValue(undefined);
    endpoints.recordPlay.mockResolvedValue(undefined);
    const signal = new AbortController().signal;
    const played = tracks[0];
    const authority = Object.freeze({}) as AuthenticatedRequestAuthority;

    await expect(
      musicRepository.getRadio('42', signal, 4_000, authority),
    ).resolves.toBe(tracks);
    await expect(
      musicRepository.preloadTrack('42', { signal, timeoutMs: 2_500 }),
    ).resolves.toBeUndefined();
    const eventId = '123e4567-e89b-42d3-a456-426614174000';
    await expect(
      musicRepository.recordPlay(played, 4_000, eventId, authority, 1_784_230_000_000),
    ).resolves.toBeUndefined();
    expect(musicRepository.getRadio).toBe(endpoints.getRadio);
    expect(musicRepository.preloadTrack).toBe(endpoints.preloadTrack);
    expect(musicRepository.recordPlay).toBe(endpoints.recordPlay);
    expect(endpoints.getRadio).toHaveBeenCalledOnce();
    expect(endpoints.getRadio).toHaveBeenCalledWith('42', signal, 4_000, authority);
    expect(endpoints.preloadTrack).toHaveBeenCalledWith('42', { signal, timeoutMs: 2_500 });
    expect(endpoints.recordPlay).toHaveBeenCalledWith(
      played,
      4_000,
      eventId,
      authority,
      1_784_230_000_000,
    );
  });
});
