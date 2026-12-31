import * as api from '../api/endpoints';
import type {
  AddedTracksResult,
  AdminInvite,
  AdminStatus,
  AdminStorageInfo,
  AdminUsageOverviewResponse,
  AdminUsageRange,
  AdminUser,
  AdminUserUsageDetailResponse,
  AlbumDetail,
  AlbumSummary,
  ArtistAbout,
  ArtistDetail,
  ArtistProfile,
  ArtistSummary,
  AudioQualityTier,
  BatchPreloadResponse,
  CachedTrackIds,
  ConnectState,
  ConnectTicket,
  DeezerPlaylistDetail,
  DeezerId,
  Genre,
  GenreDetail,
  DaypartMix,
  HomeShelf,
  KaraokeAction,
  KaraokeData,
  LyricHit,
  LyricsResponse,
  LyricsTranslationLanguage,
  LyricsTranslationResponse,
  PartyReaction,
  PartyState,
  PartyVoteSkipResult,
  Passkey,
  PasskeyCeremony,
  PlaybackSettings,
  DiagnosticEventsDeleted,
  Playlist,
  PlaylistBlendResult,
  PlaylistFolder,
  PlaylistDeduplicateResult,
  PlaylistAddDuplicateCheck,
  PlaylistAddOptions,
  PlaylistDuplicatesResponse,
  PlaylistEntryId,
  PlaylistCreateRequest,
  PlaylistIncomingInvitation,
  PlaylistInviteCandidate,
  PlaylistJoinResult,
  PlaylistListScope,
  PlaylistOutgoingInvitation,
  PlaylistSearchResult,
  PlaylistSummary,
  PlaylistSyncManifest,
  PlaylistUpdateRequest,
  PublicProfile,
  RadioSeedRequest,
  ReleaseRadarEntry,
  ImportJobDetail,
  ImportJobStatus,
  SocialActivityResponse,
  StatsInsightsRange,
  StorageCleanupResult,
  Track,
  TrackAudioMeta,
  TrackInput,
  TrackPlayCounts,
  TrackPlayQuery,
  User,
  UserStatsInsights,
} from '../api/types';
import type { WrappedYears } from '../api/wrappedExhibitionTypes';
import type { AlbumCard } from '../domain/catalog';
import type {
  PersonalArtistStats,
  PersonalTrackStats,
  UserStats,
} from '../domain/listeningStats';
import { mapAlbumSearchWire } from './mappers/albumSearch';
import { mapListeningStatsWire } from './mappers/listeningStats';
import * as savedAlbumsApi from './savedAlbums';
import type { SavedAlbum } from './savedAlbums';
import type {
  LyricsLookupOptions,
  LyricsRequestVariant,
  LyricsVariant,
  MeUpdateRequest,
  PartyCreateRequest,
  PartyPlaybackUpdate,
  PartySavePlaylistRequest,
  PartySettingsUpdateRequest,
  PartyTrackInsertMode,
  PlaybackSettingsUpdate,
  PlaylistSyncManifestOptions,
  StartImportJobOptions,
  WrappedExhibitionResponse,
} from '../api/endpoints';
import type { AuthenticatedRequestAuthority } from '../api/client';

export interface SearchRepository {
  searchLyrics(query: string, signal?: AbortSignal): Promise<LyricHit[]>;
  searchTracks(query: string, signal?: AbortSignal): Promise<Track[]>;
  searchAlbums(query: string, signal?: AbortSignal): Promise<AlbumCard[]>;
  searchArtists(query: string, signal?: AbortSignal): Promise<ArtistSummary[]>;
  searchPlaylists(query: string, signal?: AbortSignal): Promise<PlaylistSearchResult[]>;
  startImportJob(url: string, options?: StartImportJobOptions): Promise<ImportJobStatus>;
  getImportJobs(signal?: AbortSignal): Promise<ImportJobStatus[]>;
  getImportJob(id: string, signal?: AbortSignal): Promise<ImportJobDetail>;
  deleteImportJob(id: string, cancelOnly: boolean): Promise<void>;
  getDeezerPlaylist(id: DeezerId, signal?: AbortSignal): Promise<DeezerPlaylistDetail>;
}

export interface HomeRepository {
  getHomeMixes(signal?: AbortSignal): Promise<HomeShelf[]>;
  getPersonalMixes?(signal?: AbortSignal): Promise<HomeShelf[]>;
  getDaypartMix?(timeZone: string, signal?: AbortSignal): Promise<DaypartMix>;
  getBecauseYouListened(signal?: AbortSignal): Promise<HomeShelf[]>;
  getHomeChartCollections(signal?: AbortSignal): Promise<HomeShelf[]>;
  getReleaseRadar(signal?: AbortSignal): Promise<ReleaseRadarEntry[]>;
  getMood(tag: string, signal?: AbortSignal): Promise<Track[]>;
}

export interface CatalogRepository {
  getCharts(signal?: AbortSignal): Promise<Track[]>;
  getGenres(signal?: AbortSignal): Promise<Genre[]>;
  getGenreProfile: typeof api.getGenreProfile;
  getGenreChart: typeof api.getGenreChart;
  getShelfKeys: typeof api.getShelfKeys;
  getShelfItems: typeof api.getShelfItems;
  getGenre(id: DeezerId, signal?: AbortSignal): Promise<GenreDetail>;
  getNewReleases(signal?: AbortSignal): Promise<AlbumSummary[]>;
  getTrack(id: DeezerId, signal?: AbortSignal): Promise<Track>;
  getTrackAudioMeta?(id: DeezerId, signal?: AbortSignal): Promise<TrackAudioMeta>;
  getAlbum(id: DeezerId, signal?: AbortSignal): Promise<AlbumDetail>;
  getArtistProfile(id: DeezerId, signal?: AbortSignal): Promise<ArtistProfile>;
  getArtistTop(id: DeezerId, signal?: AbortSignal): Promise<Track[]>;
  getArtistAlbums(id: DeezerId, signal?: AbortSignal): Promise<AlbumSummary[]>;
  getArtistRelated(id: DeezerId, signal?: AbortSignal): Promise<ArtistSummary[]>;
  getArtist(id: DeezerId, signal?: AbortSignal): Promise<ArtistDetail>;
  getArtistAbout(name: string, signal?: AbortSignal): Promise<ArtistAbout>;
  getLyrics(
    artist: string,
    title: string,
    deezerId?: DeezerId,
    signal?: AbortSignal,
    variant?: LyricsRequestVariant,
    options?: LyricsLookupOptions,
  ): Promise<LyricsResponse>;
  getLyricsTranslation(
    deezerId: DeezerId,
    language: LyricsTranslationLanguage,
    variant: LyricsVariant,
    signal?: AbortSignal,
  ): Promise<LyricsTranslationResponse>;
  getTrackPlayCounts(
    tracks: TrackPlayQuery[],
    signal?: AbortSignal,
  ): Promise<TrackPlayCounts>;
}

export interface PreloadTrackOptions {
  quality?: AudioQualityTier;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface StorageRepository {
  getCachedTrackIds(signal?: AbortSignal): Promise<CachedTrackIds>;
  preloadTrack(id: DeezerId, options?: PreloadTrackOptions): Promise<void>;
  preloadTracksBatch?(trackIds: DeezerId[], signal?: AbortSignal): Promise<BatchPreloadResponse>;
}

export interface PlaylistsRepository {
  getPlaylists(signal?: AbortSignal, scope?: PlaylistListScope): Promise<PlaylistSummary[]>;
  getPublicPlaylists(signal?: AbortSignal): Promise<PlaylistSummary[]>;
  getPlaylist(id: number, signal?: AbortSignal): Promise<Playlist>;
  createPlaylist(request: PlaylistCreateRequest): Promise<PlaylistSummary>;
  updatePlaylist(id: number, patch: PlaylistUpdateRequest): Promise<PlaylistSummary>;
  deletePlaylist(id: number): Promise<void>;
  addToPlaylist(id: number, track: TrackInput, options?: PlaylistAddOptions): Promise<void>;
  checkPlaylistAddDuplicates?(
    id: number,
    tracks: TrackInput[],
    signal?: AbortSignal,
  ): Promise<PlaylistAddDuplicateCheck>;
  removeFromPlaylist(id: number, deezerId: DeezerId): Promise<void>;
  reorderPlaylistTracks(id: number, deezerIds: DeezerId[]): Promise<void>;
  removePlaylistEntry(id: number, entryId: PlaylistEntryId, expectedRevision: number): Promise<void>;
  reorderPlaylistEntries(id: number, entryIds: PlaylistEntryId[], expectedRevision: number): Promise<void>;
  /** Atomic multi-select removal; every entry must belong to the playlist. */
  removePlaylistEntries?(id: number, entryIds: readonly PlaylistEntryId[], expectedRevision: number): Promise<void>;
  addTracksBulk(
    id: number,
    tracks: TrackInput[],
    options?: PlaylistAddOptions,
  ): Promise<AddedTracksResult>;
  setPlaylistVisibility(id: number, isPublic: boolean): Promise<PlaylistSummary>;
  setPlaylistCollaborative(id: number, isCollaborative: boolean): Promise<PlaylistSummary>;
  searchPlaylistInviteCandidates(
    id: number,
    q: string,
    signal?: AbortSignal,
  ): Promise<PlaylistInviteCandidate[]>;
  getPlaylistOutgoingInvitations(
    id: number,
    signal?: AbortSignal,
  ): Promise<PlaylistOutgoingInvitation[]>;
  invitePlaylistCollaborator(id: number, userId: number): Promise<PlaylistOutgoingInvitation>;
  withdrawPlaylistInvitation(id: number, userId: number): Promise<void>;
  getMyPlaylistInvitations(signal?: AbortSignal): Promise<PlaylistIncomingInvitation[]>;
  acceptPlaylistInvitation(invitationId: number): Promise<PlaylistJoinResult>;
  declinePlaylistInvitation(invitationId: number): Promise<void>;
  removePlaylistCollaborator(id: number, userId: number): Promise<void>;
  leavePlaylist(id: number): Promise<void>;
  getPlaylistSyncManifest?(
    id: number,
    options?: PlaylistSyncManifestOptions,
    signal?: AbortSignal,
  ): Promise<PlaylistSyncManifest>;
  getPlaylistDuplicates?(id: number, signal?: AbortSignal): Promise<PlaylistDuplicatesResponse>;
  getPlaylistRecommendations?(
    id: number,
    seed: string,
    signal?: AbortSignal,
    limit?: number,
  ): Promise<Track[]>;
  deduplicatePlaylist?(id: number, preview: PlaylistDuplicatesResponse): Promise<PlaylistDeduplicateResult>;
  createPlaylistBlend?(otherUserId: number): Promise<PlaylistBlendResult>;
  getPlaylistFolders?(signal?: AbortSignal): Promise<PlaylistFolder[]>;
  createPlaylistFolder?(name: string): Promise<PlaylistFolder>;
  renamePlaylistFolder?(id: number, name: string): Promise<PlaylistFolder>;
  deletePlaylistFolder?(id: number): Promise<void>;
  movePlaylistToFolder?(folderId: number, playlistId: number): Promise<PlaylistFolder[]>;
  removePlaylistFromFolder?(folderId: number, playlistId: number): Promise<PlaylistFolder>;
  reorderPlaylistFolders?(folderIds: readonly number[]): Promise<PlaylistFolder[]>;
  reorderFolderPlaylists?(folderId: number, playlistIds: readonly number[]): Promise<PlaylistFolder>;
}

export interface LibraryRepository {
  getLikes(signal?: AbortSignal): Promise<Track[]>;
  likeTrack(
    track: Track,
    timeoutMs?: number,
    authenticatedRequestAuthority?: AuthenticatedRequestAuthority,
  ): Promise<void>;
  unlikeTrack(
    deezerId: DeezerId,
    timeoutMs?: number,
    authenticatedRequestAuthority?: AuthenticatedRequestAuthority,
  ): Promise<void>;
  /** Atomic multi-select unlike; every id must be liked. */
  unlikeTracks?(deezerIds: readonly DeezerId[]): Promise<void>;
}

export interface SavedAlbumsRepository {
  /** Optional so narrow test repositories stay valid; queryOptions fails loudly when missing. */
  getSavedAlbums?(signal?: AbortSignal): Promise<SavedAlbum[]>;
  savedAlbumsContains?(ids: DeezerId[], signal?: AbortSignal): Promise<Record<string, boolean>>;
}

export interface FollowsRepository {
  getFollowingArtists(signal?: AbortSignal): Promise<ArtistSummary[]>;
  followingContains(ids: DeezerId[], signal?: AbortSignal): Promise<Record<string, boolean>>;
  followArtist(artist: ArtistSummary): Promise<void>;
  unfollowArtist(artistId: DeezerId): Promise<void>;
}

export interface ProfileRepository {
  getPublicProfile(userId: number, signal?: AbortSignal): Promise<PublicProfile>;
  getStats(signal?: AbortSignal): Promise<UserStats>;
  getStatsInsights?(range?: StatsInsightsRange, signal?: AbortSignal): Promise<UserStatsInsights>;
  fetchWrappedYears?(tz: string, signal?: AbortSignal): Promise<WrappedYears>;
  fetchWrappedExhibition?(year: number, tz: string, signal?: AbortSignal): Promise<WrappedExhibitionResponse>;
  getPersonalArtistStats?(artistId: string, signal?: AbortSignal): Promise<PersonalArtistStats>;
  getPersonalTrackStats?(deezerId: string, signal?: AbortSignal): Promise<PersonalTrackStats>;
  getSocialActivity?(signal?: AbortSignal): Promise<SocialActivityResponse>;
  updateMe(patch: MeUpdateRequest): Promise<User>;
  deleteMe(): Promise<void>;
  getPlaybackSettings(signal?: AbortSignal): Promise<PlaybackSettings>;
  updatePlaybackSettings(patch: PlaybackSettingsUpdate): Promise<PlaybackSettings>;
  deleteDiagnosticEvents(): Promise<DiagnosticEventsDeleted>;
  listPasskeys(signal?: AbortSignal): Promise<Passkey[]>;
  startPasskeyRegistration(): Promise<PasskeyCeremony>;
  finishPasskeyRegistration(
    challengeId: string,
    credential: Record<string, unknown>,
    name: string,
  ): Promise<Passkey>;
  renamePasskey(passkeyId: number, name: string): Promise<Passkey>;
  deletePasskey(passkeyId: number): Promise<void>;
}

export interface PartyRepository {
  getKaraokeSongs(signal?: AbortSignal): Promise<Track[]>;
  getKaraokeData(trackId: string, signal?: AbortSignal): Promise<KaraokeData>;
  createKaraokeJam(ids: string[]): Promise<PartyState>;
  karaokeTurn(code: string, action: KaraokeAction, target: string): Promise<PartyState>;
  createParty(request?: PartyCreateRequest): Promise<PartyState>;
  getActiveParty(signal?: AbortSignal): Promise<PartyState | null>;
  getParty(code: string, signal?: AbortSignal): Promise<PartyState>;
  joinParty(code: string): Promise<PartyState>;
  partyAddTrack(code: string, track: TrackInput, insert?: PartyTrackInsertMode): Promise<void>;
  partyRemoveTrack(code: string, itemId: number): Promise<void>;
  partyReorder(code: string, ids: number[]): Promise<void>;
  partySetCurrent(code: string, index: number): Promise<void>;
  partySetPlayback(code: string, update: PartyPlaybackUpdate): Promise<void>;
  partyUpdateSettings(code: string, patch: PartySettingsUpdateRequest): Promise<PartyState>;
  endParty(code: string): Promise<void>;
  partyKickMember(code: string, memberKey: string): Promise<void>;
  getPartyCachedTrackIds(code: string, signal?: AbortSignal): Promise<CachedTrackIds>;
  leaveParty(code: string): Promise<void>;
  savePartyAsPlaylist?(code: string, request?: PartySavePlaylistRequest): Promise<PlaylistSummary>;
  transferPartyHost?(code: string, memberKey: string): Promise<PartyState>;
  fillPartyAutoDj?(code: string, count?: number, seedItemId?: number): Promise<PartyState>;
  reactInParty?(code: string, emoji: string): Promise<PartyReaction>;
  voteSkipPartyTrack?(code: string): Promise<PartyVoteSkipResult>;
}

export interface ConnectRepository {
  createConnectTicket(): Promise<ConnectTicket>;
  getConnectState(signal?: AbortSignal): Promise<ConnectState>;
}

export interface AdminRepository {
  getAdminUsers(signal?: AbortSignal): Promise<AdminUser[]>;
  approveAdminUser(userId: number): Promise<void>;
  deleteAdminUser(userId: number): Promise<void>;
  getAdminDeezerStatus(signal?: AbortSignal): Promise<boolean>;
  getAdminStatus(signal?: AbortSignal): Promise<AdminStatus>;
  getAdminStorage(signal?: AbortSignal): Promise<AdminStorageInfo>;
  cleanupAdminStorage(): Promise<StorageCleanupResult>;
  getAdminInvites(signal?: AbortSignal): Promise<AdminInvite[]>;
  createAdminInvite(): Promise<AdminInvite>;
  getAdminUsage(range?: AdminUsageRange, signal?: AbortSignal): Promise<AdminUsageOverviewResponse>;
  getAdminUserUsage(
    userId: number,
    range?: AdminUsageRange,
    signal?: AbortSignal,
  ): Promise<AdminUserUsageDetailResponse>;
}

export interface PlayerRepository {
  getRadio(
    seedId: DeezerId,
    signal?: AbortSignal,
    timeoutMs?: number,
    authenticatedRequestAuthority?: AuthenticatedRequestAuthority,
  ): Promise<Track[]>;
  getSeededRadio?(request: RadioSeedRequest, signal?: AbortSignal): Promise<Track[]>;
  recordPlay(
    track: Track,
    timeoutMs?: number,
    eventId?: string,
    authenticatedRequestAuthority?: AuthenticatedRequestAuthority,
    playedAtMs?: number,
  ): Promise<void>;
}

/** Complete compatibility adapter composed from feature-sized capabilities. */
export interface MusicRepository
  extends SearchRepository,
    HomeRepository,
    CatalogRepository,
    StorageRepository,
    PlaylistsRepository,
    LibraryRepository,
    FollowsRepository,
    SavedAlbumsRepository,
    ProfileRepository,
    PartyRepository,
    ConnectRepository,
    AdminRepository,
    PlayerRepository {}

export const musicRepository: MusicRepository = {
  searchLyrics: api.searchLyrics,
  searchTracks: api.searchTracks,
  searchAlbums: async (query, signal) =>
    (await api.searchAlbums(query, signal)).map((wire, index) =>
      mapAlbumSearchWire(wire, `searchAlbums[${index}]`),
    ),
  searchArtists: api.searchArtists,
  searchPlaylists: api.searchPlaylists,
  getCharts: api.getCharts,
  getHomeMixes: api.getHomeMixes,
  getPersonalMixes: api.getPersonalMixes,
  getDaypartMix: api.getDaypartMix,
  getBecauseYouListened: api.getBecauseYouListened,
  getHomeChartCollections: api.getHomeChartCollections,
  getReleaseRadar: api.getReleaseRadar,
  getMood: api.getMood,
  getGenres: api.getGenres,
  getGenreProfile: api.getGenreProfile,
  getGenreChart: api.getGenreChart,
  getShelfKeys: api.getShelfKeys,
  getShelfItems: api.getShelfItems,
  getGenre: api.getGenre,
  getNewReleases: api.getNewReleases,
  getTrack: api.getTrack,
  getTrackAudioMeta: api.getTrackAudioMeta,
  getAlbum: api.getAlbum,
  getArtistProfile: api.getArtistProfile,
  getArtistTop: api.getArtistTop,
  getArtistAlbums: api.getArtistAlbums,
  getArtistRelated: api.getArtistRelated,
  getArtist: api.getArtist,
  getArtistAbout: api.getArtistAbout,
  getRadio: api.getRadio,
  getSeededRadio: api.getSeededRadio,
  recordPlay: api.recordPlay,
  startImportJob: api.startImportJob,
  getImportJobs: api.getImportJobs,
  getImportJob: api.getImportJob,
  deleteImportJob: api.deleteImportJob,
  getDeezerPlaylist: api.getDeezerPlaylist,
  getLyrics: api.getLyrics,
  getLyricsTranslation: api.getLyricsTranslation,
  getCachedTrackIds: api.getCachedTrackIds,
  preloadTrack: api.preloadTrack,
  preloadTracksBatch: api.preloadTracksBatch,
  getTrackPlayCounts: api.getTrackPlayCounts,
  getPlaylists: api.getPlaylists,
  getPublicPlaylists: api.getPublicPlaylists,
  getPlaylist: api.getPlaylist,
  createPlaylist: api.createPlaylist,
  updatePlaylist: api.updatePlaylist,
  deletePlaylist: api.deletePlaylist,
  addToPlaylist: api.addToPlaylist,
  checkPlaylistAddDuplicates: api.checkPlaylistAddDuplicates,
  removeFromPlaylist: api.removeFromPlaylist,
  reorderPlaylistTracks: api.reorderPlaylistTracks,
  removePlaylistEntry: api.removePlaylistEntry,
  reorderPlaylistEntries: api.reorderPlaylistEntries,
  removePlaylistEntries: api.removePlaylistEntries,
  addTracksBulk: api.addTracksBulk,
  setPlaylistVisibility: api.setPlaylistVisibility,
  setPlaylistCollaborative: api.setPlaylistCollaborative,
  searchPlaylistInviteCandidates: api.searchPlaylistInviteCandidates,
  getPlaylistOutgoingInvitations: api.getPlaylistOutgoingInvitations,
  invitePlaylistCollaborator: api.invitePlaylistCollaborator,
  withdrawPlaylistInvitation: api.withdrawPlaylistInvitation,
  getMyPlaylistInvitations: api.getMyPlaylistInvitations,
  acceptPlaylistInvitation: api.acceptPlaylistInvitation,
  declinePlaylistInvitation: api.declinePlaylistInvitation,
  removePlaylistCollaborator: api.removePlaylistCollaborator,
  leavePlaylist: api.leavePlaylist,
  getPlaylistSyncManifest: api.getPlaylistSyncManifest,
  getPlaylistDuplicates: api.getPlaylistDuplicates,
  getPlaylistRecommendations: api.getPlaylistRecommendations,
  deduplicatePlaylist: api.deduplicatePlaylist,
  createPlaylistBlend: api.createPlaylistBlend,
  getPlaylistFolders: api.getPlaylistFolders,
  createPlaylistFolder: api.createPlaylistFolder,
  renamePlaylistFolder: api.renamePlaylistFolder,
  deletePlaylistFolder: api.deletePlaylistFolder,
  movePlaylistToFolder: api.movePlaylistToFolder,
  removePlaylistFromFolder: api.removePlaylistFromFolder,
  reorderPlaylistFolders: api.reorderPlaylistFolders,
  reorderFolderPlaylists: api.reorderFolderPlaylists,
  getLikes: api.getLikes,
  likeTrack: api.likeTrack,
  unlikeTrack: api.unlikeTrack,
  unlikeTracks: api.unlikeTracks,
  getFollowingArtists: api.getFollowingArtists,
  followingContains: api.followingContains,
  followArtist: api.followArtist,
  unfollowArtist: api.unfollowArtist,
  getSavedAlbums: (signal) => savedAlbumsApi.getSavedAlbums(signal),
  savedAlbumsContains: savedAlbumsApi.savedAlbumsContains,
  getPublicProfile: api.getPublicProfile,
  getStats: async (signal) => mapListeningStatsWire(await api.getStats(signal)),
  getStatsInsights: api.getStatsInsights,
  fetchWrappedYears: api.fetchWrappedYears,
  fetchWrappedExhibition: api.fetchWrappedExhibition,
  getPersonalArtistStats: api.getPersonalArtistStats,
  getPersonalTrackStats: api.getPersonalTrackStats,
  getSocialActivity: api.getSocialActivity,
  updateMe: api.updateMe,
  deleteMe: api.deleteMe,
  getPlaybackSettings: api.getPlaybackSettings,
  updatePlaybackSettings: api.updatePlaybackSettings,
  deleteDiagnosticEvents: api.deleteDiagnosticEvents,
  listPasskeys: api.listPasskeys,
  startPasskeyRegistration: api.startPasskeyRegistration,
  finishPasskeyRegistration: api.finishPasskeyRegistration,
  renamePasskey: api.renamePasskey,
  deletePasskey: api.deletePasskey,
  getKaraokeSongs: api.getKaraokeSongs,
  getKaraokeData: api.getKaraokeData,
  createKaraokeJam: api.createKaraokeJam,
  karaokeTurn: api.karaokeTurn,
  createParty: api.createParty,
  getActiveParty: api.getActiveParty,
  getParty: api.getParty,
  joinParty: api.joinParty,
  partyAddTrack: api.partyAddTrack,
  partyRemoveTrack: api.partyRemoveTrack,
  partyReorder: api.partyReorder,
  partySetCurrent: api.partySetCurrent,
  partySetPlayback: api.partySetPlayback,
  partyUpdateSettings: api.partyUpdateSettings,
  endParty: api.endParty,
  partyKickMember: api.partyKickMember,
  getPartyCachedTrackIds: api.getPartyCachedTrackIds,
  leaveParty: api.leaveParty,
  savePartyAsPlaylist: api.savePartyAsPlaylist,
  transferPartyHost: api.transferPartyHost,
  fillPartyAutoDj: api.fillPartyAutoDj,
  reactInParty: api.reactInParty,
  voteSkipPartyTrack: api.voteSkipPartyTrack,
  createConnectTicket: api.createConnectTicket,
  getConnectState: api.getConnectState,
  getAdminUsers: api.getAdminUsers,
  approveAdminUser: api.approveAdminUser,
  deleteAdminUser: api.deleteAdminUser,
  getAdminStatus: api.getAdminStatus,
  getAdminDeezerStatus: api.getAdminDeezerStatus,
  getAdminStorage: api.getAdminStorage,
  cleanupAdminStorage: api.cleanupAdminStorage,
  getAdminInvites: api.getAdminInvites,
  createAdminInvite: api.createAdminInvite,
  getAdminUsage: api.getAdminUsage,
  getAdminUserUsage: api.getAdminUserUsage,
};
