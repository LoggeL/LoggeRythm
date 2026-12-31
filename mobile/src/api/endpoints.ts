import { apiRequest, type AuthenticatedRequestAuthority } from './client';
import { requestGeneratedOperation } from './generatedOperationClient';
import type { GeneratedApiResponse } from './generated/contract';
import {
  decodeAddedTracksResult,
  decodeAdminInviteResult,
  decodeAdminInvites,
  decodeAdminStatus,
  decodeAdminDeezerStatus,
  decodeAdminStorageInfo,
  decodeAdminUsageOverview,
  decodeAdminUsers,
  decodeAdminUserUsageDetail,
  decodeAlbum,
  decodeAlbumSummaries,
  decodeArtistAbout,
  decodeArtistDetail,
  decodeArtistProfile,
  decodeArtistSummaries,
  decodeAuthProviders,
  decodeBatchPreloadResponse,
  decodeBooleanMap,
  decodeCachedTrackIds,
  decodeConnectState,
  decodeConnectTicket,
  decodeDeezerPlaylistDetail,
  decodeGenreDetail,
  decodeGenreChart,
  decodeCatalogState,
  decodeGenreItem,
  decodeShelfKeys,
  decodeGenres,
  decodeDaypartMix,
  decodeHomeShelves,
  decodeKaraokeSongs,
  decodeKaraokeData,
  decodeLyricHits,
  decodeLyricsResponse,
  decodeLyricsTranslationResponse,
  decodeNullablePartyState,
  decodeOk,
  decodePartyReaction,
  decodePartyState,
  decodePartyVoteSkipResult,
  decodePlaybackSettings,
  decodeDiagnosticEventsDeleted,
  decodeDiagnosticEventsUploadResult,
  decodePlaylist,
  decodePlaylistAddDuplicateCheck,
  decodePlaylistBlendResult,
  decodePlaylistDeduplicateResult,
  decodePlaylistDuplicates,
  decodePlaylistIncomingInvitations,
  decodePlaylistInviteCandidates,
  decodePlaylistJoinResult,
  decodePlaylistOutgoingInvitation,
  decodePlaylistOutgoingInvitations,
  decodePlaylistFolder,
  decodePlaylistFolders,
  decodePlaylistSummary,
  decodePlaylistSearchResults,
  decodePlaylistSummaries,
  decodePlaylistSyncManifest,
  decodePromptMixResponse,
  decodePublicProfile,
  decodeReleaseRadar,
  decodeGoogleMobileStart,
  decodePasskey,
  decodePasskeyCeremony,
  decodePasskeys,
  decodeImportJobDetail,
  decodeImportJobStatus,
  decodeImportJobStatuses,
  decodeSocialActivityResponse,
  decodeStorageCleanupResult,
  decodeTrack,
  decodeTrackAudioMeta,
  decodeTrackList,
  decodeTrackPlayCounts,
  decodeUser,
  decodeUserStatsInsights,
} from './decoders';
import { decodeListeningStatsWire } from '../data/mappers/listeningStats';
import {
  decodePersonalArtistStatsWire,
  decodePersonalTrackStatsWire,
  mapPersonalArtistStatsWire,
  mapPersonalTrackStatsWire,
  requirePersonalStatsId,
} from '../data/mappers/personalStats';
import type { PersonalArtistStats, PersonalTrackStats } from '../domain/listeningStats';
import {
  absolutizeExhibitionImageUrls,
  decodeWrappedExhibition,
  decodeWrappedYears,
} from '../data/mappers/wrappedExhibition';
import { getApiBase } from '../config';
import type { WrappedExhibition, WrappedYears } from './wrappedExhibitionTypes';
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
  AuthProviders,
  BatchPreloadResponse,
  CachedTrackIds,
  ConnectState,
  ConnectTicket,
  DeezerPlaylistDetail,
  DeezerId,
  Genre,
  GenreDetail,
  GenreChart,
  GoogleMobileStartResponse,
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
  PlaybackSettings,
  DiagnosticEventUpload,
  DiagnosticEventsDeleted,
  DiagnosticEventsUploadResult,
  Playlist,
  PlaylistAddDuplicateCheck,
  PlaylistAddOptions,
  PlaylistBlendResult,
  PlaylistCreateRequest,
  PlaylistDeduplicateResult,
  PlaylistDuplicatesResponse,
  PlaylistIncomingInvitation,
  PlaylistInviteCandidate,
  PlaylistJoinResult,
  PlaylistOutgoingInvitation,
  PlaylistListScope,
  PlaylistSearchResult,
  PlaylistFolder,
  PlaylistSummary,
  PromptMixResponse,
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
  Passkey,
  PasskeyCeremony,
  User,
  UserStatsInsights,
} from './types';

// Cold personalized discovery can exceed the usual 20s request deadline while resolving provider
// recommendations. Keep its budget explicit so normal requests retain their shorter deadline.
export const DISCOVERY_TIMEOUT_MS = 90_000;

function pathSegment(value: string | number): string {
  return encodeURIComponent(String(value));
}

export interface RegisterRequest {
  email: string;
  password: string;
  display_name: string | null;
  invite: string | null;
}

export interface MeUpdateRequest {
  display_name?: string | null;
  email?: string | null;
  password?: string | null;
  /** Required with a new email or password unless the account has none. */
  current_password?: string | null;
}

/** Partial privacy update; omitted or null fields stay unchanged on the server. */
export interface PrivacySettingsUpdate {
  share_listening_activity?: boolean | null;
  diagnostics_transitions?: boolean | null;
  diagnostics_audio_performance?: boolean | null;
  diagnostics_include_tracks?: boolean | null;
}

export interface PlaybackSettingsUpdate {
  crossfade_enabled?: boolean | null;
  crossfade_duration_sec?: number | null;
  preferred_quality?: AudioQualityTier | null;
  share_listening_activity?: boolean | null;
  dj_transitions_enabled?: boolean | null;
  gapless_albums_enabled?: boolean | null;
  auto_radio_enabled?: boolean | null;
  privacy?: PrivacySettingsUpdate | null;
  /** `true` (re)starts a 6-hour private listening session, `false` ends it. */
  private_session?: boolean | null;
}

export interface PartyCreateRequest {
  name?: string | null;
  /** The host's queue the party continues from (empty for a blank party). */
  tracks?: TrackInput[];
  /** Index into `tracks` that is playing, or -1 for none. */
  current_index?: number;
  is_playing?: boolean;
  position_sec?: number;
  guests_can_control?: boolean;
  auto_dj?: boolean;
}

export interface PartySettingsUpdateRequest {
  name?: string | null;
  guests_can_control?: boolean | null;
  auto_dj?: boolean | null;
}

export interface PartySavePlaylistRequest {
  name?: string | null;
  collaborative?: boolean;
}

export interface StartImportJobOptions {
  target_playlist_id?: number | null;
  create_playlist_name?: string | null;
}

export interface PlaylistSyncManifestOptions {
  includeLyrics?: boolean;
  preload?: boolean;
}

export interface LyricsLookupOptions {
  album?: string;
  durationSec?: number;
  action?: 'poll' | 'retry';
}

export type PartyTrackInsertMode = 'end' | 'next';

export interface PartyPlaybackUpdate {
  is_playing: boolean;
  position_sec: number;
}

// --- Auth ---
export function login(email: string, password: string, apiBase?: string): Promise<User> {
  return apiRequest<User>('/api/auth/login', {
    method: 'POST',
    body: { email, password },
    captureSession: true,
    noAuth: true,
    ...(apiBase === undefined ? {} : { apiBase }),
    decode: decodeUser,
  });
}

export function register(request: RegisterRequest, apiBase?: string): Promise<User> {
  return apiRequest<User>('/api/auth/register', {
    method: 'POST',
    body: request,
    captureSession: true,
    noAuth: true,
    ...(apiBase === undefined ? {} : { apiBase }),
    decode: decodeUser,
  });
}

export function getAuthProviders(apiBase?: string, signal?: AbortSignal): Promise<AuthProviders> {
  return apiRequest<AuthProviders>('/api/auth/providers', {
    noAuth: true,
    signal,
    ...(apiBase === undefined ? {} : { apiBase }),
    decode: decodeAuthProviders,
  });
}

export function startGoogleMobileAuth(
  invite: string | null,
  apiBase?: string,
): Promise<GoogleMobileStartResponse> {
  return apiRequest<GoogleMobileStartResponse>('/api/auth/google/mobile/start', {
    method: 'POST',
    body: { invite },
    noAuth: true,
    ...(apiBase === undefined ? {} : { apiBase }),
    decode: decodeGoogleMobileStart,
  });
}

export function exchangeGoogleMobileAuth(
  code: string,
  handoffSecret: string,
  apiBase?: string,
): Promise<User> {
  return apiRequest<User>('/api/auth/google/mobile/exchange', {
    method: 'POST',
    body: { code, handoff_secret: handoffSecret },
    captureSession: true,
    noAuth: true,
    ...(apiBase === undefined ? {} : { apiBase }),
    decode: decodeUser,
  });
}

/**
 * Begin linking Google to the signed-in account (session origin and cookie).
 * The answer has the same shape as the sign-in start.
 */
export function startGoogleMobileLink(): Promise<GoogleMobileStartResponse> {
  return apiRequest<GoogleMobileStartResponse>('/api/auth/google/mobile/link/start', {
    method: 'POST',
    decode: decodeGoogleMobileStart,
  });
}

/**
 * Finish linking with the callback code and handoff secret. Runs with the
 * current session and never replaces it; a sign-in code is refused here.
 */
export function exchangeGoogleMobileLink(code: string, handoffSecret: string): Promise<User> {
  return apiRequest<User>('/api/auth/google/mobile/link/exchange', {
    method: 'POST',
    body: { code, handoff_secret: handoffSecret },
    decode: decodeUser,
  });
}

// --- Passkeys (WebAuthn) ---
export interface PasskeySignupRequest {
  email: string;
  display_name: string | null;
  invite: string | null;
}

/** Start a discoverable-passkey sign-in on the server the form selected. */
export function startPasskeyLogin(apiBase?: string): Promise<PasskeyCeremony> {
  return apiRequest<PasskeyCeremony>('/api/auth/passkeys/login/options', {
    method: 'POST',
    noAuth: true,
    ...(apiBase === undefined ? {} : { apiBase }),
    decode: decodePasskeyCeremony,
  });
}

export function finishPasskeyLogin(
  challengeId: string,
  credential: Record<string, unknown>,
  apiBase?: string,
): Promise<User> {
  return apiRequest<User>('/api/auth/passkeys/login/verify', {
    method: 'POST',
    body: { challenge_id: challengeId, credential },
    captureSession: true,
    noAuth: true,
    ...(apiBase === undefined ? {} : { apiBase }),
    decode: decodeUser,
  });
}

/** Start a passwordless sign-up; the server rejects a taken email or bad invite here. */
export function startPasskeySignup(
  request: PasskeySignupRequest,
  apiBase?: string,
): Promise<PasskeyCeremony> {
  return apiRequest<PasskeyCeremony>('/api/auth/passkeys/signup/options', {
    method: 'POST',
    body: request,
    noAuth: true,
    ...(apiBase === undefined ? {} : { apiBase }),
    decode: decodePasskeyCeremony,
  });
}

export function finishPasskeySignup(
  challengeId: string,
  credential: Record<string, unknown>,
  name: string,
  apiBase?: string,
): Promise<User> {
  return apiRequest<User>('/api/auth/passkeys/signup/verify', {
    method: 'POST',
    body: { challenge_id: challengeId, credential, name },
    captureSession: true,
    noAuth: true,
    ...(apiBase === undefined ? {} : { apiBase }),
    decode: decodeUser,
  });
}

export function listPasskeys(signal?: AbortSignal): Promise<Passkey[]> {
  return apiRequest<Passkey[]>('/api/auth/passkeys', { signal, decode: decodePasskeys });
}

/** Start adding a passkey to the signed-in account. */
export function startPasskeyRegistration(): Promise<PasskeyCeremony> {
  return apiRequest<PasskeyCeremony>('/api/auth/passkeys/register/options', {
    method: 'POST',
    decode: decodePasskeyCeremony,
  });
}

export function finishPasskeyRegistration(
  challengeId: string,
  credential: Record<string, unknown>,
  name: string,
): Promise<Passkey> {
  return apiRequest<Passkey>('/api/auth/passkeys/register/verify', {
    method: 'POST',
    body: { challenge_id: challengeId, credential, name },
    decode: decodePasskey,
  });
}

export function renamePasskey(passkeyId: number, name: string): Promise<Passkey> {
  return apiRequest<Passkey>(`/api/auth/passkeys/${passkeyId}`, {
    method: 'PATCH',
    body: { name },
    decode: decodePasskey,
  });
}

export function deletePasskey(passkeyId: number): Promise<void> {
  return apiRequest<void>(`/api/auth/passkeys/${passkeyId}`, { method: 'DELETE' });
}

export function me(): Promise<User> {
  return apiRequest<User>('/api/auth/me', { decode: decodeUser });
}

export function logout(apiBase?: string): Promise<{ ok: boolean }> {
  return apiRequest<{ ok: boolean }>('/api/auth/logout', {
    method: 'POST',
    decode: decodeOk,
    noAuth: true,
    ...(apiBase === undefined ? {} : { apiBase }),
    timeoutMs: 2_000,
  });
}

// --- Browse / search ---
export function searchLyrics(q: string, signal?: AbortSignal): Promise<LyricHit[]> {
  return apiRequest('/api/search/lyrics', {
    method: 'POST', body: { q }, signal, decode: decodeLyricHits,
  });
}

export function searchTracks(q: string, signal?: AbortSignal): Promise<Track[]> {
  return apiRequest<Track[]>(`/api/search?q=${encodeURIComponent(q)}&type=track`, {
    signal,
    decode: decodeTrackList,
  });
}

/** Album search currently uses the backend's generated Track-shaped album wire contract. */
export function searchAlbums(
  q: string,
  signal?: AbortSignal,
): Promise<GeneratedApiResponse<'search_api_search_get'>> {
  return requestGeneratedOperation('search_api_search_get', {
    request: { query: { q, type: 'album' } },
    signal,
    decode: decodeTrackList,
  });
}

export function searchArtists(q: string, signal?: AbortSignal): Promise<ArtistSummary[]> {
  return apiRequest<ArtistSummary[]>(`/api/search/artist?q=${encodeURIComponent(q)}`, {
    signal,
    decode: decodeArtistSummaries,
  });
}

export function searchPlaylists(q: string, signal?: AbortSignal): Promise<PlaylistSearchResult[]> {
  return apiRequest<PlaylistSearchResult[]>(`/api/search/playlist?q=${encodeURIComponent(q)}`, {
    signal,
    decode: decodePlaylistSearchResults,
  });
}

export function getCharts(signal?: AbortSignal): Promise<Track[]> {
  return apiRequest<Track[]>('/api/charts', { signal, decode: decodeTrackList });
}

export function getHomeMixes(signal?: AbortSignal): Promise<HomeShelf[]> {
  return apiRequest<HomeShelf[]>('/api/home/mixes', {
    signal,
    timeoutMs: DISCOVERY_TIMEOUT_MS,
    decode: decodeHomeShelves,
  });
}

export function getPersonalMixes(signal?: AbortSignal): Promise<HomeShelf[]> {
  return apiRequest<HomeShelf[]>('/api/home/personal-mixes', {
    signal,
    timeoutMs: DISCOVERY_TIMEOUT_MS,
    decode: decodeHomeShelves,
  });
}

/** Tagesmix for the listener's current daypart in `timeZone` (an IANA zone). */
export function getDaypartMix(timeZone: string, signal?: AbortSignal): Promise<DaypartMix> {
  if (timeZone.trim() === '') throw new Error('getDaypartMix needs the device IANA time zone');
  return apiRequest<DaypartMix>(`/api/home/daypart-mix?tz=${encodeURIComponent(timeZone)}`, {
    signal,
    timeoutMs: DISCOVERY_TIMEOUT_MS,
    decode: decodeDaypartMix,
  });
}

export function getBecauseYouListened(signal?: AbortSignal): Promise<HomeShelf[]> {
  return apiRequest<HomeShelf[]>('/api/home/because-you-listened', {
    signal,
    timeoutMs: DISCOVERY_TIMEOUT_MS,
    decode: decodeHomeShelves,
  });
}

export function getHomeChartCollections(signal?: AbortSignal): Promise<HomeShelf[]> {
  return apiRequest<HomeShelf[]>('/api/home/charts-collections', {
    signal,
    timeoutMs: DISCOVERY_TIMEOUT_MS,
    decode: decodeHomeShelves,
  });
}

/** Each entry is a plain `Track` plus the reason it is in the radar. */
export function getReleaseRadar(signal?: AbortSignal, notifications = false): Promise<ReleaseRadarEntry[]> {
  const path = notifications ? '/api/home/release-radar?notifications=true' : '/api/home/release-radar';
  return apiRequest<ReleaseRadarEntry[]>(path, {
    signal,
    timeoutMs: DISCOVERY_TIMEOUT_MS,
    decode: decodeReleaseRadar,
  });
}

export function getMood(tag: string, signal?: AbortSignal): Promise<Track[]> {
  return apiRequest<Track[]>(`/api/home/mood/${pathSegment(tag)}`, {
    signal,
    timeoutMs: DISCOVERY_TIMEOUT_MS,
    decode: decodeTrackList,
  });
}

export function getGenres(signal?: AbortSignal): Promise<Genre[]> {
  return apiRequest<Genre[]>('/api/genres', { signal, decode: decodeGenres });
}

export function getGenreProfile(id: DeezerId, signal?: AbortSignal): Promise<Genre> {
  return apiRequest(`/api/genres/${pathSegment(id)}/profile`, { signal, decode: decodeGenreItem });
}

export function getGenreChart(id: DeezerId, signal?: AbortSignal): Promise<GenreChart> {
  return apiRequest(`/api/genres/${pathSegment(id)}/chart`, { signal, decode: decodeGenreChart });
}

export type ShelfGroup = 'charts' | 'mixes' | 'because';

export function getShelfKeys(group: ShelfGroup, signal?: AbortSignal): Promise<string[]> {
  return apiRequest(`/api/home/sections/${group}`, { signal, decode: decodeShelfKeys });
}

export function getShelfItems(group: ShelfGroup, key: string, signal?: AbortSignal): Promise<HomeShelf[]> {
  return apiRequest(`/api/home/sections/${group}/items?key=${encodeURIComponent(key)}`,
    { signal, decode: decodeHomeShelves, timeoutMs: DISCOVERY_TIMEOUT_MS });
}

export function getGenre(genreId: DeezerId, signal?: AbortSignal): Promise<GenreDetail> {
  return apiRequest<GenreDetail>(`/api/genres/${pathSegment(genreId)}?summary=true`, {
    signal,
    decode: decodeGenreDetail,
  });
}

export function getReleasesState(refresh: boolean, signal?: AbortSignal) {
  return apiRequest(`/api/home/new-releases/state?refresh=${refresh}`, {
    signal, decode: (value) => decodeCatalogState(value, decodeAlbumSummaries),
  });
}

export function getRadarState(refresh: boolean, signal?: AbortSignal) {
  return apiRequest(`/api/home/release-radar/state?refresh=${refresh}`, {
    signal, decode: (value) => decodeCatalogState(value, decodeReleaseRadar),
  });
}

export function getNewReleases(signal?: AbortSignal): Promise<AlbumSummary[]> {
  return apiRequest<AlbumSummary[]>('/api/new-releases', {
    signal,
    decode: decodeAlbumSummaries,
  });
}

export function getTrack(deezerId: DeezerId, signal?: AbortSignal): Promise<Track> {
  return apiRequest<Track>(`/api/tracks/${pathSegment(deezerId)}`, {
    signal,
    decode: decodeTrack,
  });
}

export function getTrackAudioMeta(
  deezerId: DeezerId,
  signal?: AbortSignal,
): Promise<TrackAudioMeta> {
  return apiRequest<TrackAudioMeta>(`/api/tracks/${pathSegment(deezerId)}/audio-meta`, {
    signal,
    decode: decodeTrackAudioMeta,
  });
}

export function preloadTracksBatch(
  trackIds: DeezerId[],
  signal?: AbortSignal,
): Promise<BatchPreloadResponse> {
  return apiRequest<BatchPreloadResponse>('/api/tracks/preload', {
    method: 'POST',
    body: { track_ids: trackIds },
    signal,
    decode: decodeBatchPreloadResponse,
  });
}

export function getAlbum(albumId: DeezerId, signal?: AbortSignal): Promise<AlbumDetail> {
  return apiRequest<AlbumDetail>(`/api/albums/${pathSegment(albumId)}?summary=true`, {
    signal,
    decode: decodeAlbum,
  });
}

export function getArtist(artistId: DeezerId, signal?: AbortSignal): Promise<ArtistDetail> {
  return apiRequest<ArtistDetail>(`/api/artists/${pathSegment(artistId)}`, {
    signal,
    decode: decodeArtistDetail,
  });
}

export function getArtistProfile(id: DeezerId, signal?: AbortSignal): Promise<ArtistProfile> {
  return apiRequest(`/api/artists/${pathSegment(id)}/profile`, { signal, decode: decodeArtistProfile });
}

export function getArtistTop(id: DeezerId, signal?: AbortSignal): Promise<Track[]> {
  return apiRequest(`/api/artists/${pathSegment(id)}/top`, { signal, decode: decodeTrackList });
}

export function getArtistAlbums(id: DeezerId, signal?: AbortSignal): Promise<AlbumSummary[]> {
  return apiRequest(`/api/artists/${pathSegment(id)}/albums`, { signal, decode: decodeAlbumSummaries });
}

export function getArtistRelated(id: DeezerId, signal?: AbortSignal): Promise<ArtistSummary[]> {
  return apiRequest(`/api/artists/${pathSegment(id)}/related`, { signal, decode: decodeArtistSummaries });
}

export function getArtistAbout(name: string, signal?: AbortSignal): Promise<ArtistAbout> {
  return apiRequest<ArtistAbout>(`/api/artist-about?name=${encodeURIComponent(name)}`, {
    signal,
    decode: decodeArtistAbout,
  });
}

/** Endless similar-track radio seeded from a track (~40 tracks). */
export function getRadio(
  deezerId: DeezerId,
  signal?: AbortSignal,
  timeoutMs: number = DISCOVERY_TIMEOUT_MS,
  authenticatedRequestAuthority?: AuthenticatedRequestAuthority,
): Promise<Track[]> {
  return apiRequest<Track[]>(`/api/radio/${pathSegment(deezerId)}`, {
    signal,
    timeoutMs,
    ...(authenticatedRequestAuthority === undefined
      ? {}
      : { authenticatedRequestAuthority }),
    decode: decodeTrackList,
  });
}

export function getSeededRadio(
  request: RadioSeedRequest,
  signal?: AbortSignal,
): Promise<Track[]> {
  return apiRequest<Track[]>('/api/radio/seed', {
    method: 'POST',
    body: request,
    signal,
    timeoutMs: DISCOVERY_TIMEOUT_MS,
    decode: decodeTrackList,
  });
}

/** Starts a background Spotify import; the server answers 202 with the queued job. */
export function startImportJob(
  url: string,
  options?: StartImportJobOptions,
): Promise<ImportJobStatus> {
  const body: Record<string, unknown> = { url };
  if (options?.target_playlist_id !== undefined) {
    body.target_playlist_id = options.target_playlist_id;
  }
  if (options?.create_playlist_name !== undefined) {
    body.create_playlist_name = options.create_playlist_name;
  }
  return apiRequest<ImportJobStatus>('/api/resolve/jobs', {
    method: 'POST',
    body,
    successStatuses: [202],
    decode: decodeImportJobStatus,
  });
}

/** The account's Spotify imports, newest first. */
export function getImportJobs(signal?: AbortSignal): Promise<ImportJobStatus[]> {
  return apiRequest<ImportJobStatus[]>('/api/resolve/jobs', {
    signal,
    decode: decodeImportJobStatuses,
  });
}

/** One import with its matched tracks once it is done. */
export function getImportJob(id: string, signal?: AbortSignal): Promise<ImportJobDetail> {
  return apiRequest<ImportJobDetail>(`/api/resolve/jobs/${pathSegment(id)}`, {
    signal,
    decode: decodeImportJobDetail,
  });
}

/** Removes a finished import or cancels a running one. */
export function deleteImportJob(id: string, cancelOnly: boolean): Promise<void> {
  const query = cancelOnly ? '?cancel_only=true' : '';
  return apiRequest<void>(`/api/resolve/jobs/${pathSegment(id)}${query}`, {
    method: 'DELETE',
    successStatuses: [204],
  });
}

export function getDeezerPlaylist(
  playlistId: DeezerId,
  signal?: AbortSignal,
): Promise<DeezerPlaylistDetail> {
  return apiRequest<DeezerPlaylistDetail>(
    `/api/deezer-playlist/${pathSegment(playlistId)}?summary=true`,
    { signal, decode: decodeDeezerPlaylistDetail },
  );
}

export type LyricsVariant = 'default' | 'ai';
/** `words` is the default text with a transcription's word times under it. */
export type LyricsRequestVariant = LyricsVariant | 'words';

export function getLyrics(
  artist: string,
  title: string,
  deezerId?: DeezerId,
  signal?: AbortSignal,
  variant?: LyricsRequestVariant,
  options?: LyricsLookupOptions,
): Promise<LyricsResponse> {
  const track = deezerId === undefined ? '' : `&deezer_id=${encodeURIComponent(deezerId)}`;
  const variantQuery =
    variant === undefined || variant === 'default' ? '' : `&variant=${variant}`;
  const albumQuery =
    options?.album !== undefined && options.album.trim().length > 0
      ? `&album=${encodeURIComponent(options.album.trim())}`
      : '';
  const durationQuery =
    options?.durationSec !== undefined && Number.isFinite(options.durationSec) && options.durationSec > 0
      ? `&duration_sec=${Math.round(options.durationSec)}`
      : '';
  return apiRequest<LyricsResponse>(
    `/api/lyrics?artist=${encodeURIComponent(artist)}&title=${encodeURIComponent(title)}${track}${variantQuery}${albumQuery}${durationQuery}`,
    {
      signal,
      lyricAction: options?.action ?? 'open',
      timeoutMs: 30_000,
      decode: decodeLyricsResponse,
    },
  );
}

/**
 * Line-by-line translation of the lyrics the server stored for `deezerId`
 * (load them with {@link getLyrics} first). Synced lines keep their timestamps.
 */
export function getLyricsTranslation(
  deezerId: DeezerId,
  language: LyricsTranslationLanguage,
  variant: LyricsVariant,
  signal?: AbortSignal,
): Promise<LyricsTranslationResponse> {
  return apiRequest<LyricsTranslationResponse>(
    `/api/lyrics/translation?deezer_id=${encodeURIComponent(deezerId)}&lang=${language}&variant=${variant}`,
    {
      signal,
      // A cache miss runs one Groq chat completion over the whole song (90 s
      // server budget); the default 20-second client budget would abort it.
      timeoutMs: 120_000,
      decode: decodeLyricsTranslationResponse,
    },
  );
}

/**
 * „Mix beschreiben": a playable mix from a free-text mood or scene. A cache
 * miss runs one Groq chat completion plus ~35 Deezer searches, so it gets a
 * longer budget than the default 20 seconds.
 */
export function createPromptMix(prompt: string, reroll = false): Promise<PromptMixResponse> {
  return apiRequest<PromptMixResponse>('/api/me/prompt-mix', {
    method: 'POST',
    body: { prompt, reroll },
    timeoutMs: 90_000,
    decode: decodePromptMixResponse,
  });
}

export function getCachedTrackIds(signal?: AbortSignal): Promise<CachedTrackIds> {
  return apiRequest<CachedTrackIds>('/api/cached-tracks', {
    signal,
    decode: decodeCachedTrackIds,
  });
}

export function preloadTrack(
  deezerId: DeezerId,
  options: { signal?: AbortSignal; timeoutMs?: number; quality?: AudioQualityTier } = {},
): Promise<void> {
  const request: { method: 'POST'; signal?: AbortSignal; timeoutMs?: number } = {
    method: 'POST',
  };
  if (options.signal !== undefined) request.signal = options.signal;
  if (options.timeoutMs !== undefined) request.timeoutMs = options.timeoutMs;
  const query = options.quality === undefined ? '' : `?quality=${options.quality}`;
  return apiRequest<void>(`/api/tracks/${pathSegment(deezerId)}/preload${query}`, request);
}

export function getTrackPlayCounts(
  tracks: TrackPlayQuery[],
  signal?: AbortSignal,
): Promise<TrackPlayCounts> {
  if (tracks.length === 0) return Promise.resolve({});
  return apiRequest<TrackPlayCounts>('/api/track-plays', {
    method: 'POST',
    body: { tracks },
    signal,
    decode: decodeTrackPlayCounts,
  });
}

// --- Playlists ---
export function getPlaylists(
  signal?: AbortSignal,
  scope?: PlaylistListScope,
): Promise<PlaylistSummary[]> {
  const query = scope === undefined ? '' : `?scope=${encodeURIComponent(scope)}`;
  return apiRequest<PlaylistSummary[]>(`/api/playlists${query}`, {
    signal,
    decode: decodePlaylistSummaries,
  });
}

export function getPublicPlaylists(signal?: AbortSignal): Promise<PlaylistSummary[]> {
  return apiRequest<PlaylistSummary[]>('/api/playlists/public', {
    signal,
    decode: decodePlaylistSummaries,
  });
}

export function getPlaylist(id: number, signal?: AbortSignal): Promise<Playlist> {
  return apiRequest<Playlist>(`/api/playlists/${pathSegment(id)}`, { signal, decode: decodePlaylist });
}

export function createPlaylist(request: PlaylistCreateRequest): Promise<PlaylistSummary> {
  return apiRequest<PlaylistSummary>('/api/playlists', {
    method: 'POST',
    body: request,
    decode: decodePlaylistSummary,
  });
}

export function updatePlaylist(
  id: number,
  patch: PlaylistUpdateRequest,
): Promise<PlaylistSummary> {
  return apiRequest<PlaylistSummary>(`/api/playlists/${pathSegment(id)}`, {
    method: 'PATCH',
    body: patch,
    decode: decodePlaylistSummary,
  });
}

export function deletePlaylist(id: number): Promise<void> {
  return apiRequest<void>(`/api/playlists/${pathSegment(id)}`, { method: 'DELETE' });
}

// --- Playlist folders ---
export function getPlaylistFolders(signal?: AbortSignal): Promise<PlaylistFolder[]> {
  return apiRequest<PlaylistFolder[]>('/api/playlist-folders', {
    signal,
    decode: decodePlaylistFolders,
  });
}

export function createPlaylistFolder(name: string): Promise<PlaylistFolder> {
  return apiRequest<PlaylistFolder>('/api/playlist-folders', {
    method: 'POST',
    body: { name },
    decode: decodePlaylistFolder,
  });
}

export function renamePlaylistFolder(id: number, name: string): Promise<PlaylistFolder> {
  return apiRequest<PlaylistFolder>(`/api/playlist-folders/${pathSegment(id)}`, {
    method: 'PATCH',
    body: { name },
    decode: decodePlaylistFolder,
  });
}

export function deletePlaylistFolder(id: number): Promise<void> {
  return apiRequest<void>(`/api/playlist-folders/${pathSegment(id)}`, { method: 'DELETE' });
}

/** Saves the complete folder order (every folder id exactly once). */
export function reorderPlaylistFolders(folderIds: readonly number[]): Promise<PlaylistFolder[]> {
  return apiRequest<PlaylistFolder[]>('/api/playlist-folders/order', {
    method: 'PUT',
    body: { folder_ids: [...folderIds] },
    decode: decodePlaylistFolders,
  });
}

/** Saves the order of one folder's playlists (every playlist id of the folder exactly once). */
export function reorderFolderPlaylists(
  folderId: number,
  playlistIds: readonly number[],
): Promise<PlaylistFolder> {
  return apiRequest<PlaylistFolder>(`/api/playlist-folders/${pathSegment(folderId)}/order`, {
    method: 'PUT',
    body: { playlist_ids: [...playlistIds] },
    decode: decodePlaylistFolder,
  });
}

/** Files the playlist into the folder, taking it out of any other folder. */
export function movePlaylistToFolder(
  folderId: number,
  playlistId: number,
): Promise<PlaylistFolder[]> {
  return apiRequest<PlaylistFolder[]>(
    `/api/playlist-folders/${pathSegment(folderId)}/playlists/${pathSegment(playlistId)}`,
    { method: 'PUT', decode: decodePlaylistFolders },
  );
}

/** Returns the playlist to the top level of the library. */
export function removePlaylistFromFolder(
  folderId: number,
  playlistId: number,
): Promise<PlaylistFolder> {
  return apiRequest<PlaylistFolder>(
    `/api/playlist-folders/${pathSegment(folderId)}/playlists/${pathSegment(playlistId)}`,
    { method: 'DELETE', decode: decodePlaylistFolder },
  );
}

function allowDuplicatesQuery(options: PlaylistAddOptions | undefined): string {
  return options?.allowDuplicates === true ? '?allow_duplicates=true' : '';
}

/**
 * Adds one track. By default the server ignores an ID that is already in the
 * playlist; `allowDuplicates` adds it again after the user confirmed the warning.
 */
export function addToPlaylist(
  id: number,
  track: TrackInput,
  options?: PlaylistAddOptions,
): Promise<void> {
  return apiRequest<void>(
    `/api/playlists/${pathSegment(id)}/tracks${allowDuplicatesQuery(options)}`,
    {
      method: 'POST',
      body: track,
    },
  );
}

/** Dry run: which of `tracks` are already in the playlist (same ID or recording). */
export function checkPlaylistAddDuplicates(
  id: number,
  tracks: TrackInput[],
  signal?: AbortSignal,
): Promise<PlaylistAddDuplicateCheck> {
  if (tracks.length === 0) {
    throw new Error('checkPlaylistAddDuplicates needs at least one track');
  }
  return apiRequest<PlaylistAddDuplicateCheck>(
    `/api/playlists/${pathSegment(id)}/tracks/duplicate-check`,
    {
      method: 'POST',
      body: tracks,
      signal,
      decode: decodePlaylistAddDuplicateCheck,
    },
  );
}

export function removeFromPlaylist(id: number, deezerId: DeezerId): Promise<void> {
  return apiRequest<void>(
    `/api/playlists/${pathSegment(id)}/tracks/${pathSegment(deezerId)}`,
    { method: 'DELETE' },
  );
}

function playlistRevisionQuery(expectedRevision: number): string {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    throw new Error(`Invalid playlist revision ${String(expectedRevision)}`);
  }
  return `?expected_revision=${expectedRevision}`;
}

export function removePlaylistEntry(id: number, entryId: number, expectedRevision: number): Promise<void> {
  return apiRequest<void>(
    `/api/playlists/${pathSegment(id)}/tracks/entries/${pathSegment(entryId)}${playlistRevisionQuery(expectedRevision)}`,
    { method: 'DELETE' },
  );
}

/** Most occurrences/tracks one selection-mode request may remove (server limit). */
export const BULK_REMOVE_LIMIT = 500;

function assertBulkRemoveIds(name: string, ids: readonly unknown[]): void {
  if (ids.length === 0) throw new Error(`${name} needs at least one id`);
  if (ids.length > BULK_REMOVE_LIMIT) {
    throw new Error(`${name} accepts at most ${BULK_REMOVE_LIMIT} ids, got ${ids.length}`);
  }
  if (new Set(ids).size !== ids.length) throw new Error(`${name} got a repeated id`);
}

/**
 * Atomically remove several stable playlist occurrences. A missing or foreign
 * entry rejects the whole request (404 naming the ids); nothing is removed.
 */
export function removePlaylistEntries(id: number, entryIds: readonly number[], expectedRevision: number): Promise<void> {
  assertBulkRemoveIds('removePlaylistEntries', entryIds);
  return apiRequest<void>(`/api/playlists/${pathSegment(id)}/tracks/entries/remove${playlistRevisionQuery(expectedRevision)}`, {
    method: 'POST',
    body: { entry_ids: [...entryIds] },
  });
}

export function reorderPlaylistTracks(id: number, deezerIds: DeezerId[]): Promise<void> {
  return apiRequest<void>(`/api/playlists/${pathSegment(id)}/tracks/order`, {
    method: 'PATCH',
    body: { deezer_ids: deezerIds },
  });
}

export function reorderPlaylistEntries(id: number, entryIds: number[], expectedRevision: number): Promise<void> {
  return apiRequest<void>(`/api/playlists/${pathSegment(id)}/tracks/entries/order${playlistRevisionQuery(expectedRevision)}`, {
    method: 'PATCH',
    body: { entry_ids: entryIds },
  });
}

export function addTracksBulk(
  id: number,
  tracks: TrackInput[],
  options?: PlaylistAddOptions,
): Promise<AddedTracksResult> {
  return apiRequest<AddedTracksResult>(
    `/api/playlists/${pathSegment(id)}/tracks/bulk${allowDuplicatesQuery(options)}`,
    {
      method: 'POST',
      body: tracks,
      decode: decodeAddedTracksResult,
    },
  );
}

export function setPlaylistVisibility(id: number, isPublic: boolean): Promise<PlaylistSummary> {
  return apiRequest<PlaylistSummary>(`/api/playlists/${pathSegment(id)}/visibility`, {
    method: 'PATCH',
    body: { is_public: isPublic },
    decode: decodePlaylistSummary,
  });
}

export function setPlaylistCollaborative(
  id: number,
  isCollaborative: boolean,
): Promise<PlaylistSummary> {
  return apiRequest<PlaylistSummary>(`/api/playlists/${pathSegment(id)}/collaborative`, {
    method: 'PATCH',
    body: { is_collaborative: isCollaborative },
    decode: decodePlaylistSummary,
  });
}

/** Owner-only: approved accounts whose display name contains `q` (max 20, owner excluded). */
export function searchPlaylistInviteCandidates(
  id: number,
  q: string,
  signal?: AbortSignal,
): Promise<PlaylistInviteCandidate[]> {
  const needle = q.trim();
  if (needle.length === 0) {
    throw new Error('searchPlaylistInviteCandidates requires a non-empty display-name query');
  }
  return apiRequest<PlaylistInviteCandidate[]>(
    `/api/playlists/${pathSegment(id)}/invite-candidates?q=${encodeURIComponent(needle)}`,
    {
      signal,
      decode: decodePlaylistInviteCandidates,
    },
  );
}

/** Owner-only: pending invitations the invitees have not answered yet. */
export function getPlaylistOutgoingInvitations(
  id: number,
  signal?: AbortSignal,
): Promise<PlaylistOutgoingInvitation[]> {
  return apiRequest<PlaylistOutgoingInvitation[]>(
    `/api/playlists/${pathSegment(id)}/invitations`,
    {
      signal,
      decode: decodePlaylistOutgoingInvitations,
    },
  );
}

export function invitePlaylistCollaborator(
  id: number,
  userId: number,
): Promise<PlaylistOutgoingInvitation> {
  return apiRequest<PlaylistOutgoingInvitation>(
    `/api/playlists/${pathSegment(id)}/invitations`,
    {
      method: 'POST',
      body: { user_id: userId },
      successStatuses: [201],
      decode: decodePlaylistOutgoingInvitation,
    },
  );
}

export function withdrawPlaylistInvitation(id: number, userId: number): Promise<void> {
  return apiRequest<void>(
    `/api/playlists/${pathSegment(id)}/invitations/${pathSegment(userId)}`,
    {
      method: 'DELETE',
      successStatuses: [204],
    },
  );
}

/** Pending playlist invitations addressed to the current account, newest first. */
export function getMyPlaylistInvitations(
  signal?: AbortSignal,
): Promise<PlaylistIncomingInvitation[]> {
  return apiRequest<PlaylistIncomingInvitation[]>('/api/playlists/invitations', {
    signal,
    decode: decodePlaylistIncomingInvitations,
  });
}

export function acceptPlaylistInvitation(invitationId: number): Promise<PlaylistJoinResult> {
  return apiRequest<PlaylistJoinResult>(
    `/api/playlists/invitations/${pathSegment(invitationId)}/accept`,
    {
      method: 'POST',
      decode: decodePlaylistJoinResult,
    },
  );
}

export function declinePlaylistInvitation(invitationId: number): Promise<void> {
  return apiRequest<void>(
    `/api/playlists/invitations/${pathSegment(invitationId)}/decline`,
    {
      method: 'POST',
      successStatuses: [204],
    },
  );
}

export function removePlaylistCollaborator(id: number, userId: number): Promise<void> {
  return apiRequest<void>(
    `/api/playlists/${pathSegment(id)}/collaborators/${pathSegment(userId)}`,
    {
      method: 'DELETE',
      successStatuses: [204],
    },
  );
}

export function leavePlaylist(id: number): Promise<void> {
  return apiRequest<void>(`/api/playlists/${pathSegment(id)}/leave`, {
    method: 'POST',
    successStatuses: [204],
  });
}

export function getPlaylistSyncManifest(
  id: number,
  options: PlaylistSyncManifestOptions = {},
  signal?: AbortSignal,
): Promise<PlaylistSyncManifest> {
  const params: string[] = [];
  if (options.includeLyrics) params.push('include_lyrics=true');
  if (options.preload) params.push('preload=true');
  const query = params.length > 0 ? `?${params.join('&')}` : '';
  return apiRequest<PlaylistSyncManifest>(
    `/api/playlists/${pathSegment(id)}/sync-manifest${query}`,
    {
      signal,
      decode: decodePlaylistSyncManifest,
    },
  );
}

export function getPlaylistDuplicates(
  id: number,
  signal?: AbortSignal,
): Promise<PlaylistDuplicatesResponse> {
  return apiRequest<PlaylistDuplicatesResponse>(
    `/api/playlists/${pathSegment(id)}/duplicates`,
    {
      signal,
      decode: decodePlaylistDuplicates,
    },
  );
}

/** "Passende Titel": Deezer songs that fit the playlist and are not in it yet. */
export function getPlaylistRecommendations(
  id: number,
  seed: string,
  signal?: AbortSignal,
  limit?: number,
): Promise<Track[]> {
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    throw new Error(`Playlist recommendations limit must be a positive integer, got ${limit}`);
  }
  const limitQuery = limit === undefined ? '' : `&limit=${limit}`;
  return apiRequest<Track[]>(
    `/api/playlists/${pathSegment(id)}/recommendations?seed=${encodeURIComponent(seed)}${limitQuery}`,
    {
      signal,
      timeoutMs: DISCOVERY_TIMEOUT_MS,
      decode: decodeTrackList,
    },
  );
}

export function deduplicatePlaylist(
  id: number,
  preview: PlaylistDuplicatesResponse,
): Promise<PlaylistDeduplicateResult> {
  const removed = preview.groups.flatMap((group) => group.duplicate_entry_ids);
  if (preview.playlist_id !== id || !Number.isSafeInteger(preview.revision) || preview.revision < 0
    || removed.length === 0 || removed.length !== preview.total_duplicates) {
    throw new Error(`Invalid duplicate preview for playlist ${id}`);
  }
  return apiRequest<PlaylistDeduplicateResult>(
    `/api/playlists/${pathSegment(id)}/deduplicate`,
    {
      method: 'POST',
      body: { expected_revision: preview.revision, expected_removed_entry_ids: removed },
      decode: decodePlaylistDeduplicateResult,
    },
  );
}

export function createPlaylistBlend(otherUserId: number): Promise<PlaylistBlendResult> {
  return apiRequest<PlaylistBlendResult>(
    `/api/playlists/blend/${pathSegment(otherUserId)}`,
    {
      method: 'POST',
      successStatuses: [201],
      decode: decodePlaylistBlendResult,
    },
  );
}

// --- Likes ---
export function getLikes(signal?: AbortSignal): Promise<Track[]> {
  return apiRequest<Track[]>('/api/me/likes', { signal, decode: decodeTrackList });
}

export function likeTrack(
  track: Track,
  timeoutMs?: number,
  authenticatedRequestAuthority?: AuthenticatedRequestAuthority,
): Promise<void> {
  return apiRequest<void>(`/api/me/likes/${pathSegment(track.id)}`, {
    method: 'PUT',
    body: track,
    timeoutMs,
    ...(authenticatedRequestAuthority === undefined
      ? {}
      : { authenticatedRequestAuthority }),
  });
}

export function unlikeTrack(
  deezerId: DeezerId,
  timeoutMs?: number,
  authenticatedRequestAuthority?: AuthenticatedRequestAuthority,
): Promise<void> {
  return apiRequest<void>(`/api/me/likes/${pathSegment(deezerId)}`, {
    method: 'DELETE',
    timeoutMs,
    ...(authenticatedRequestAuthority === undefined
      ? {}
      : { authenticatedRequestAuthority }),
  });
}

/**
 * Atomically unlike several liked tracks (with their alternate releases). An id
 * that is not liked rejects the whole request (404 naming it); nothing is removed.
 */
export function unlikeTracks(deezerIds: readonly DeezerId[]): Promise<void> {
  assertBulkRemoveIds('unlikeTracks', deezerIds);
  return apiRequest<void>('/api/me/likes/remove', {
    method: 'POST',
    body: { deezer_ids: deezerIds.map(String) },
  });
}

/** Which of the given track ids are liked, as an id→bool map. */
export function likesContains(
  ids: DeezerId[],
  signal?: AbortSignal,
): Promise<Record<string, boolean>> {
  if (ids.length === 0) return Promise.resolve({});
  const encodedIds = encodeURIComponent(ids.join(','));
  return apiRequest<Record<string, boolean>>(
    `/api/me/likes/contains?ids=${encodedIds}`,
    {
      signal,
      decode: decodeBooleanMap,
    },
  );
}

// --- Followed artists ---
export function getFollowingArtists(signal?: AbortSignal): Promise<ArtistSummary[]> {
  return apiRequest<ArtistSummary[]>('/api/me/following/artists', {
    signal,
    decode: decodeArtistSummaries,
  });
}

export function followingContains(
  ids: DeezerId[],
  signal?: AbortSignal,
): Promise<Record<string, boolean>> {
  if (ids.length === 0) return Promise.resolve({});
  const encodedIds = encodeURIComponent(ids.join(','));
  return apiRequest<Record<string, boolean>>(
    `/api/me/following/artists/contains?ids=${encodedIds}`,
    { signal, decode: decodeBooleanMap },
  );
}

export function followArtist(artist: ArtistSummary): Promise<void> {
  return apiRequest<void>(`/api/me/following/artists/${pathSegment(artist.id)}`, {
    method: 'PUT',
    body: artist,
  });
}

export function unfollowArtist(artistId: DeezerId): Promise<void> {
  return apiRequest<void>(`/api/me/following/artists/${pathSegment(artistId)}`, {
    method: 'DELETE',
  });
}

// --- Profile / listening stats ---
/** A new password ends every session of the account; the answer brings this app's new one. */
export function updateMe(patch: MeUpdateRequest): Promise<User> {
  return apiRequest<User>('/api/me', {
    method: 'PATCH',
    body: patch,
    decode: decodeUser,
    ...(patch.password ? { replacesCredential: true } : {}),
  });
}

export function deleteMe(): Promise<void> {
  return apiRequest<void>('/api/me', { method: 'DELETE' });
}

export function getPlaybackSettings(signal?: AbortSignal): Promise<PlaybackSettings> {
  return apiRequest<PlaybackSettings>('/api/me/settings', {
    signal,
    decode: decodePlaybackSettings,
  });
}

export function updatePlaybackSettings(
  patch: PlaybackSettingsUpdate,
): Promise<PlaybackSettings> {
  return apiRequest<PlaybackSettings>('/api/me/settings', {
    method: 'PATCH',
    body: patch,
    decode: decodePlaybackSettings,
  });
}

// --- Client diagnostics (docs/CLIENT_DIAGNOSTICS.md) ---
/** Uploads 1..200 consented events; the server answers how many were new and how many repeats. */
export function uploadDiagnosticEvents(
  events: DiagnosticEventUpload[],
): Promise<DiagnosticEventsUploadResult> {
  return apiRequest<DiagnosticEventsUploadResult>('/api/diagnostics/events', {
    method: 'POST',
    body: { events },
    successStatuses: [200],
    decode: decodeDiagnosticEventsUploadResult,
  });
}

/** Deletes every diagnostics event the server stored for this account. */
export function deleteDiagnosticEvents(): Promise<DiagnosticEventsDeleted> {
  return apiRequest<DiagnosticEventsDeleted>('/api/diagnostics/events', {
    method: 'DELETE',
    successStatuses: [200],
    decode: decodeDiagnosticEventsDeleted,
  });
}

export function getPublicProfile(userId: number, signal?: AbortSignal): Promise<PublicProfile> {
  return apiRequest<PublicProfile>(`/api/users/${pathSegment(userId)}`, {
    signal,
    decode: decodePublicProfile,
  });
}

export function getStats(
  signal?: AbortSignal,
): Promise<GeneratedApiResponse<'get_stats_api_me_stats_get'>> {
  return requestGeneratedOperation('get_stats_api_me_stats_get', {
    request: {},
    signal,
    decode: decodeListeningStatsWire,
  });
}

export function getStatsInsights(
  range: StatsInsightsRange = '30d',
  signal?: AbortSignal,
): Promise<UserStatsInsights> {
  return apiRequest<UserStatsInsights>(
    `/api/me/stats/insights?range=${encodeURIComponent(range)}`,
    {
      signal,
      decode: decodeUserStatsInsights,
    },
  );
}

/** GET /api/me/stats/artists/{artist_id}: the caller's own plays of one (primary) artist. */
export async function getPersonalArtistStats(
  artistId: string,
  signal?: AbortSignal,
): Promise<PersonalArtistStats> {
  const id = requirePersonalStatsId(artistId, 'Personal stats artist id');
  const wire = await requestGeneratedOperation(
    'get_personal_artist_stats_api_me_stats_artists__artist_id__get',
    { request: { path: { artist_id: id } }, signal, decode: decodePersonalArtistStatsWire },
  );
  return mapPersonalArtistStatsWire(wire, id);
}

/** GET /api/me/stats/tracks/{deezer_id}: how often and when the caller played one track. */
export async function getPersonalTrackStats(
  deezerId: string,
  signal?: AbortSignal,
): Promise<PersonalTrackStats> {
  const id = requirePersonalStatsId(deezerId, 'Personal stats track id');
  const wire = await requestGeneratedOperation(
    'get_personal_track_stats_api_me_stats_tracks__deezer_id__get',
    { request: { path: { deezer_id: id } }, signal, decode: decodePersonalTrackStatsWire },
  );
  return mapPersonalTrackStatsWire(wire, id);
}

/** The device's IANA zone; the Hörjahr is cut by local days, so an unknown zone is an error. */
export function deviceTimeZone(): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (typeof zone !== 'string' || zone.length === 0) throw new Error('Gerätezeitzone unbekannt');
  return zone;
}

/** Years with plays (descending) for the Hörjahr chip row. */
export function fetchWrappedYears(tz: string, signal?: AbortSignal): Promise<WrappedYears> {
  return apiRequest<WrappedYears>(`/api/me/stats/wrapped/years?tz=${encodeURIComponent(tz)}`, {
    signal,
    decode: decodeWrappedYears,
  });
}

export interface WrappedExhibitionResponse {
  data: WrappedExhibition;
  /** The payload as JSON for the native renderer, image paths made absolute on the API origin. */
  json: string;
}

/** The Hörjahr exhibition (§3.7); 409 = no plays in that year (the caller shows it as such). */
export async function fetchWrappedExhibition(
  year: number,
  tz: string,
  signal?: AbortSignal,
): Promise<WrappedExhibitionResponse> {
  if (!Number.isInteger(year)) throw new Error(`Hörjahr: year must be an integer (got ${year})`);
  let raw: unknown;
  const data = await apiRequest<WrappedExhibition>(
    `/api/me/stats/wrapped/exhibition?year=${year}&tz=${encodeURIComponent(tz)}`,
    {
      signal,
      decode: (value: unknown) => {
        raw = value;
        return decodeWrappedExhibition(value);
      },
    },
  );
  const json = JSON.stringify(absolutizeExhibitionImageUrls(raw, await getApiBase()));
  return { data, json };
}

export function getSocialActivity(signal?: AbortSignal): Promise<SocialActivityResponse> {
  return apiRequest<SocialActivityResponse>('/api/social/activity', {
    signal,
    decode: decodeSocialActivityResponse,
  });
}

/**
 * The `played_at` query value of a late-delivered play: the server decides the private session
 * and stores the play time by this instant, not by when the request arrives.
 */
export function playedAtQuery(playedAtMs: number): string {
  if (!Number.isSafeInteger(playedAtMs) || playedAtMs <= 0) {
    throw new TypeError(`recordPlay playedAtMs must be a positive epoch millisecond, got ${playedAtMs}`);
  }
  return `played_at=${encodeURIComponent(new Date(playedAtMs).toISOString())}`;
}

/**
 * Record a play (drives personal stats), optionally replay-safe by native event UUID. Plays from
 * the offline journal pass `playedAtMs` (when the play happened); omitted means now.
 */
export function recordPlay(
  track: Track,
  timeoutMs?: number,
  eventId?: string,
  authenticatedRequestAuthority?: AuthenticatedRequestAuthority,
  playedAtMs?: number,
): Promise<void> {
  const path = playedAtMs === undefined
    ? '/api/me/plays'
    : `/api/me/plays?${playedAtQuery(playedAtMs)}`;
  return apiRequest<void>(path, {
    method: 'POST',
    body: track,
    timeoutMs,
    ...(authenticatedRequestAuthority === undefined
      ? {}
      : { authenticatedRequestAuthority }),
    ...(eventId === undefined ? {} : { idempotencyKey: eventId }),
  });
}

// --- Collaborative parties ---
export function getKaraokeSongs(signal?: AbortSignal): Promise<Track[]> {
  return apiRequest('/api/karaoke/library', { signal, decode: decodeKaraokeSongs });
}

export function getKaraokeData(trackId: string, signal?: AbortSignal): Promise<KaraokeData> {
  return apiRequest('/api/karaoke/' + pathSegment(trackId) + '/data', {
    signal,
    decode: raw => {
      const result = decodeKaraokeData(raw);
      if (result.track_id !== trackId) throw new Error('Karaoke data is for a different song');
      return result;
    },
  });
}

export function createKaraokeJam(ids: string[]): Promise<PartyState> {
  return apiRequest('/api/party/karaoke', {
    method: 'POST', body: { karaoke_ids: ids }, decode: decodePartyState,
  });
}

export function karaokeTurn(code: string, action: KaraokeAction, target: string): Promise<PartyState> {
  return apiRequest('/api/party/' + pathSegment(code) + '/karaoke', {
    method: 'POST', body: { action, target }, decode: decodePartyState,
  });
}

export function createParty(request: PartyCreateRequest = {}): Promise<PartyState> {
  return apiRequest<PartyState>('/api/party', {
    method: 'POST',
    body: request,
    decode: decodePartyState,
  });
}

export function getActiveParty(signal?: AbortSignal): Promise<PartyState | null> {
  return apiRequest<PartyState | null>('/api/party/active', {
    signal,
    decode: decodeNullablePartyState,
  });
}

export function getParty(code: string, signal?: AbortSignal): Promise<PartyState> {
  // Only an explicit join should add the viewer after a host has removed them.
  return apiRequest<PartyState>(`/api/party/${pathSegment(code)}?require_member=true`, {
    signal,
    decode: decodePartyState,
  });
}

export function joinParty(code: string): Promise<PartyState> {
  return apiRequest<PartyState>(`/api/party/${pathSegment(code)}/join`, {
    method: 'POST',
    decode: decodePartyState,
  });
}

export function partyAddTrack(
  code: string,
  track: TrackInput,
  insert?: PartyTrackInsertMode,
): Promise<void> {
  const query = insert === 'next' ? '?insert=next' : '';
  return apiRequest<void>(`/api/party/${pathSegment(code)}/tracks${query}`, {
    method: 'POST',
    body: track,
  });
}

export function partyRemoveTrack(code: string, itemId: number): Promise<void> {
  return apiRequest<void>(
    `/api/party/${pathSegment(code)}/tracks/${pathSegment(itemId)}?defer_auto_dj=true`,
    { method: 'DELETE' },
  );
}

export function partyReorder(code: string, ids: number[]): Promise<void> {
  return apiRequest<void>(`/api/party/${pathSegment(code)}/tracks/order`, {
    method: 'PATCH',
    body: { ids },
  });
}

export function partySetCurrent(code: string, index: number): Promise<void> {
  return apiRequest<void>(`/api/party/${pathSegment(code)}/current?defer_auto_dj=true`, {
    method: 'PATCH',
    body: { index },
  });
}

export function partySetPlayback(code: string, update: PartyPlaybackUpdate): Promise<void> {
  return apiRequest<void>(`/api/party/${pathSegment(code)}/playback`, {
    method: 'PATCH',
    body: update,
  });
}

export function partyUpdateSettings(
  code: string,
  patch: PartySettingsUpdateRequest,
): Promise<PartyState> {
  return apiRequest<PartyState>(`/api/party/${pathSegment(code)}/settings?defer_auto_dj=true`, {
    method: 'PATCH',
    body: patch,
    decode: decodePartyState,
  });
}

export function endParty(code: string): Promise<void> {
  return apiRequest<void>(`/api/party/${pathSegment(code)}`, {
    method: 'DELETE',
    successStatuses: [204],
  });
}

export function partyKickMember(code: string, memberKey: string): Promise<void> {
  return apiRequest<void>(
    `/api/party/${pathSegment(code)}/members/${pathSegment(memberKey)}`,
    {
      method: 'DELETE',
      successStatuses: [204],
    },
  );
}

export function getPartyCachedTrackIds(
  code: string,
  signal?: AbortSignal,
): Promise<CachedTrackIds> {
  return apiRequest<CachedTrackIds>(`/api/party/${pathSegment(code)}/cached-tracks`, {
    signal,
    decode: decodeCachedTrackIds,
  });
}

export function leaveParty(code: string): Promise<void> {
  return apiRequest<void>(`/api/party/${pathSegment(code)}/leave`, { method: 'POST' });
}

export function savePartyAsPlaylist(
  code: string,
  request: PartySavePlaylistRequest = {},
): Promise<PlaylistSummary> {
  return apiRequest<PlaylistSummary>(`/api/party/${pathSegment(code)}/save-playlist`, {
    method: 'POST',
    body: request,
    successStatuses: [201],
    decode: decodePlaylistSummary,
  });
}

export function transferPartyHost(code: string, memberKey: string): Promise<PartyState> {
  return apiRequest<PartyState>(`/api/party/${pathSegment(code)}/host`, {
    method: 'PATCH',
    body: { member_key: memberKey },
    decode: decodePartyState,
  });
}

export function fillPartyAutoDj(code: string, count = 5, seedItemId?: number): Promise<PartyState> {
  return apiRequest<PartyState>(
    `/api/party/${pathSegment(code)}/auto-dj/fill?count=${encodeURIComponent(String(count))}${seedItemId === undefined ? "" : `&seed_item_id=${encodeURIComponent(String(seedItemId))}`}`,
    {
      method: 'POST',
      decode: decodePartyState,
    },
  );
}

export function reactInParty(code: string, emoji: string): Promise<PartyReaction> {
  return apiRequest<PartyReaction>(`/api/party/${pathSegment(code)}/react`, {
    method: 'POST',
    body: { emoji },
    decode: decodePartyReaction,
  });
}

export function voteSkipPartyTrack(code: string): Promise<PartyVoteSkipResult> {
  return apiRequest<PartyVoteSkipResult>(`/api/party/${pathSegment(code)}/vote-skip?defer_auto_dj=true`, {
    method: 'POST',
    decode: decodePartyVoteSkipResult,
  });
}

// --- Personal multi-device Connect ---
export function createConnectTicket(): Promise<ConnectTicket> {
  return apiRequest<ConnectTicket>('/api/connect/ticket', {
    method: 'POST',
    decode: decodeConnectTicket,
  });
}

export function getConnectState(signal?: AbortSignal): Promise<ConnectState> {
  return apiRequest<ConnectState>('/api/connect/state', {
    signal,
    decode: decodeConnectState,
  });
}

// --- Admin ---
export function getAdminUsers(signal?: AbortSignal): Promise<AdminUser[]> {
  return apiRequest<AdminUser[]>('/api/admin/users', { signal, decode: decodeAdminUsers });
}

export function approveAdminUser(userId: number): Promise<void> {
  return apiRequest<void>(`/api/admin/users/${pathSegment(userId)}/approve`, { method: 'PUT' });
}

export function deleteAdminUser(userId: number): Promise<void> {
  return apiRequest<void>(`/api/admin/users/${pathSegment(userId)}`, { method: 'DELETE' });
}

export function getAdminDeezerStatus(signal?: AbortSignal): Promise<boolean> {
  return apiRequest('/api/admin/status/deezer', { signal, decode: decodeAdminDeezerStatus });
}

export function getAdminStatus(signal?: AbortSignal): Promise<AdminStatus> {
  return apiRequest<AdminStatus>('/api/admin/status?check_deezer=false', { signal, decode: decodeAdminStatus });
}

export function getAdminStorage(signal?: AbortSignal): Promise<AdminStorageInfo> {
  return apiRequest<AdminStorageInfo>('/api/admin/storage', {
    signal,
    decode: decodeAdminStorageInfo,
  });
}

export function cleanupAdminStorage(): Promise<StorageCleanupResult> {
  return apiRequest<StorageCleanupResult>('/api/admin/storage/cleanup', {
    method: 'POST',
    decode: decodeStorageCleanupResult,
  });
}

export function getAdminInvites(signal?: AbortSignal): Promise<AdminInvite[]> {
  return apiRequest<AdminInvite[]>('/api/admin/invites', {
    signal,
    decode: decodeAdminInvites,
  });
}

export function createAdminInvite(): Promise<AdminInvite> {
  return apiRequest<AdminInvite>('/api/admin/invites', {
    method: 'POST',
    decode: decodeAdminInviteResult,
  });
}

function assertAdminUsageRange(range: AdminUsageRange): AdminUsageRange {
  if (range !== '7d' && range !== '30d' && range !== 'all') {
    throw new Error(`Unsupported admin usage range: ${String(range)}`);
  }
  return range;
}

export function getAdminUsage(
  range: AdminUsageRange = 'all',
  signal?: AbortSignal,
): Promise<AdminUsageOverviewResponse> {
  const validRange = assertAdminUsageRange(range);
  return apiRequest<AdminUsageOverviewResponse>(
    `/api/admin/usage?range=${encodeURIComponent(validRange)}`,
    {
      signal,
      decode: decodeAdminUsageOverview,
    },
  );
}

export function getAdminUserUsage(
  userId: number,
  range: AdminUsageRange = 'all',
  signal?: AbortSignal,
): Promise<AdminUserUsageDetailResponse> {
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    throw new Error('Admin user usage requires a positive integer userId');
  }
  const validRange = assertAdminUsageRange(range);
  return apiRequest<AdminUserUsageDetailResponse>(
    `/api/admin/usage/users/${pathSegment(userId)}?range=${encodeURIComponent(validRange)}`,
    {
      signal,
      decode: decodeAdminUserUsageDetail,
    },
  );
}
