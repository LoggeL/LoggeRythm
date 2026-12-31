import { queryOptions } from '@tanstack/react-query';
import { ApiError } from '../api/error';
import { fetchDaypartMixFor, parseDaypartId } from './daypart';
import { canonicalDeezerIds, normalizeSearchQuery, queryKeys, type QueryScope } from './queryKeys';
import { releaseRadarTracks } from './releaseRadar';
import { musicRepository, type MusicRepository } from './repositories';
import type {
  AdminUsageRange, DeezerId,
  ImportJobStatus,
  LyricsResponse,
  LyricsTranslationLanguage,
  StatsInsightsRange,
  TrackPlayQuery,
} from '../api/types';
import type {
  LyricsLookupOptions,
  LyricsRequestVariant,
  LyricsVariant,
  ShelfGroup,
} from '../api/endpoints';
import { readOfflineLyrics, saveOfflineLyrics } from '../offline/lyricsCache';
import { getOfflineSnapshot, trackIsExplicitlyDownloaded } from '../offline/registry';

/** How often the import list refreshes while an import is still working. */
export const IMPORT_JOB_POLL_MS = 1500;

export function isActiveImportJob(job: Pick<ImportJobStatus, 'status'>): boolean {
  return job.status === 'queued' || job.status === 'running';
}

export const LYRICS_STALE_TIME_MS = 60 * 60_000;
/** A local read must not defer an online upgrade for a full hour. */
type LyricsResult = LyricsResponse & { offlineCopy?: true };
export const SIMILAR_TRACKS_STALE_TIME_MS = 15 * 60_000;
/**
 * „Du & {Künstler}" and the track sheet's play line. Recorded plays and
 * history deletions invalidate these explicitly; the short staleTime covers
 * plays from other devices.
 */
export const PERSONAL_STATS_STALE_TIME_MS = 60_000;
/** Hörjahr years + exhibition (§6.2 useWrappedExhibition): 60 s, the server revalidates by ETag. */
export const WRAPPED_STALE_TIME_MS = 60_000;

/**
 * Pure option factory: screens can use these with useQuery, prefetchQuery, or
 * fetchQuery, and tests can inject a repository without mocking fetch.
 */
export function createMusicQueryOptions(repository: MusicRepository = musicRepository) {
  return {
    searchLyrics(scope: QueryScope, query: string) {
      const normalized = normalizeSearchQuery(query);
      return queryOptions({
        queryKey: queryKeys.search.lyrics(scope, normalized),
        queryFn: ({ signal }) => repository.searchLyrics(normalized, signal),
        enabled: normalized.length > 0,
        // Fresh while visible like the other search results. Discard the
        // text as soon as the last observer leaves the query.
        gcTime: 0,
        retry: false,
      });
    },
    searchTracks(scope: QueryScope, query: string) {
      const normalized = normalizeSearchQuery(query);
      return queryOptions({
        queryKey: queryKeys.search.tracks(scope, normalized),
        queryFn: ({ signal }) => repository.searchTracks(normalized, signal),
        enabled: normalized.length > 0,
      });
    },
    searchAlbums(scope: QueryScope, query: string) {
      const normalized = normalizeSearchQuery(query);
      return queryOptions({
        queryKey: queryKeys.search.albums(scope, normalized),
        queryFn: ({ signal }) => repository.searchAlbums(normalized, signal),
        enabled: normalized.length > 0,
      });
    },
    searchArtists(scope: QueryScope, query: string) {
      const normalized = normalizeSearchQuery(query);
      return queryOptions({
        queryKey: queryKeys.search.artists(scope, normalized),
        queryFn: ({ signal }) => repository.searchArtists(normalized, signal),
        enabled: normalized.length > 0,
      });
    },
    searchPlaylists(scope: QueryScope, query: string) {
      const normalized = normalizeSearchQuery(query);
      return queryOptions({
        queryKey: queryKeys.search.playlists(scope, normalized),
        queryFn: ({ signal }) => repository.searchPlaylists(normalized, signal),
        enabled: normalized.length > 0,
      });
    },
    charts() {
      return queryOptions({
        queryKey: queryKeys.catalog.charts(),
        queryFn: ({ signal }) => repository.getCharts(signal),
      });
    },
    homeMixes(scope: QueryScope) {
      return queryOptions({
        queryKey: queryKeys.home.mixes(scope),
        queryFn: ({ signal }) => repository.getHomeMixes(signal),
      });
    },
    personalMixes(scope: QueryScope) {
      return queryOptions({
        queryKey: queryKeys.home.personalMixes(scope),
        queryFn: ({ signal }) => {
          if (!repository.getPersonalMixes) {
            throw new Error('HomeRepository.getPersonalMixes is not configured');
          }
          return repository.getPersonalMixes(signal);
        },
      });
    },
    /**
     * Tagesmix. `daypartId` (from `currentDaypart`) keys the query: when a daypart boundary passes
     * the key changes and the next render fetches the new mix. The answer must be the mix of that
     * daypart; the server's clock may still be in the previous one (see `fetchDaypartMixFor`).
     */
    daypartMix(scope: QueryScope, timeZone: string, daypartId: string) {
      return queryOptions({
        queryKey: queryKeys.home.daypartMix(scope, timeZone, daypartId),
        queryFn: ({ signal }) => {
          const getDaypartMix = repository.getDaypartMix;
          if (!getDaypartMix) {
            throw new Error('HomeRepository.getDaypartMix is not configured');
          }
          return fetchDaypartMixFor(
            (requestSignal) => getDaypartMix(timeZone, requestSignal),
            parseDaypartId(daypartId),
            { signal },
          );
        },
      });
    },
    becauseYouListened(scope: QueryScope) {
      return queryOptions({
        queryKey: queryKeys.home.becauseYouListened(scope),
        queryFn: ({ signal }) => repository.getBecauseYouListened(signal),
      });
    },
    homeChartCollections() {
      return queryOptions({
        queryKey: queryKeys.home.chartCollections(),
        queryFn: ({ signal }) => repository.getHomeChartCollections(signal),
      });
    },
    /**
     * The radar as plain tracks. Shares its cache entry and request with
     * `releaseRadarEntries`; use that one wherever the reason is shown.
     */
    releaseRadar(scope: QueryScope) {
      return queryOptions({
        queryKey: queryKeys.home.releaseRadar(scope),
        queryFn: ({ signal }) => repository.getReleaseRadar(signal),
        select: releaseRadarTracks,
      });
    },
    /** The radar with, per track, the watched artist and reason that put it there. */
    releaseRadarEntries(scope: QueryScope) {
      return queryOptions({
        queryKey: queryKeys.home.releaseRadar(scope),
        queryFn: ({ signal }) => repository.getReleaseRadar(signal),
      });
    },
    mood(tag: string) {
      const normalized = tag.trim();
      return queryOptions({
        queryKey: queryKeys.home.mood(normalized),
        queryFn: ({ signal }) => repository.getMood(normalized, signal),
      });
    },
    genres() {
      return queryOptions({
        queryKey: queryKeys.catalog.genres(),
        queryFn: ({ signal }) => repository.getGenres(signal),
      });
    },
    genreProfile(id: DeezerId) {
      return queryOptions({
        queryKey: [...queryKeys.catalog.genre(id), 'profile'] as const,
        queryFn: ({ signal }) => repository.getGenreProfile(id, signal),
      });
    },
    genreChart(id: DeezerId) {
      return queryOptions({
        queryKey: [...queryKeys.catalog.genre(id), 'chart'] as const,
        queryFn: ({ signal }) => repository.getGenreChart(id, signal),
      });
    },
    shelfKeys(scope: QueryScope, group: ShelfGroup) {
      return queryOptions({
        queryKey: [...(group === 'charts' ? queryKeys.home.root() : queryKeys.home.personalized(scope)), 'shelf-keys', group] as const,
        queryFn: ({ signal }) => repository.getShelfKeys(group, signal),
      });
    },
    shelfItems(scope: QueryScope, group: ShelfGroup, key: string) {
      return queryOptions({
        queryKey: [...(group === 'charts' ? queryKeys.home.root() : queryKeys.home.personalized(scope)), 'shelf', group, key] as const,
        queryFn: ({ signal }) => repository.getShelfItems(group, key, signal),
      });
    },
    genre(id: DeezerId) {
      return queryOptions({
        queryKey: queryKeys.catalog.genre(id),
        queryFn: ({ signal }) => repository.getGenre(id, signal),
      });
    },
    newReleases() {
      return queryOptions({
        queryKey: queryKeys.catalog.newReleases(),
        queryFn: ({ signal }) => repository.getNewReleases(signal),
      });
    },
    track(id: DeezerId) {
      return queryOptions({
        queryKey: queryKeys.catalog.track(id),
        queryFn: ({ signal }) => repository.getTrack(id, signal),
      });
    },
    audioMeta(id: DeezerId) {
      return queryOptions({
        queryKey: queryKeys.catalog.audioMeta(id),
        queryFn: ({ signal }) => {
          if (!repository.getTrackAudioMeta) {
            throw new Error('CatalogRepository.getTrackAudioMeta is not configured');
          }
          return repository.getTrackAudioMeta(id, signal);
        },
        staleTime: LYRICS_STALE_TIME_MS,
        retry: false,
      });
    },
    album(id: DeezerId) {
      return queryOptions({
        queryKey: queryKeys.catalog.album(id),
        queryFn: ({ signal }) => repository.getAlbum(id, signal),
      });
    },
    artistProfile(id: DeezerId) {
      return queryOptions({
        queryKey: [...queryKeys.catalog.artist(id), 'profile'] as const,
        queryFn: ({ signal }) => repository.getArtistProfile(id, signal),
      });
    },
    artistTop(id: DeezerId) {
      return queryOptions({
        queryKey: [...queryKeys.catalog.artist(id), 'top'] as const,
        queryFn: ({ signal }) => repository.getArtistTop(id, signal),
      });
    },
    artistAlbums(id: DeezerId) {
      return queryOptions({
        queryKey: [...queryKeys.catalog.artist(id), 'albums'] as const,
        queryFn: ({ signal }) => repository.getArtistAlbums(id, signal),
      });
    },
    artistRelated(id: DeezerId) {
      return queryOptions({
        queryKey: [...queryKeys.catalog.artist(id), 'related'] as const,
        queryFn: ({ signal }) => repository.getArtistRelated(id, signal),
      });
    },
    artist(id: DeezerId) {
      return queryOptions({
        queryKey: queryKeys.catalog.artist(id),
        queryFn: ({ signal }) => repository.getArtist(id, signal),
      });
    },
    artistAbout(name: string) {
      const normalized = name.trim();
      return queryOptions({
        queryKey: queryKeys.catalog.artistAbout(normalized),
        queryFn: ({ signal }) => repository.getArtistAbout(normalized, signal),
      });
    },
    similarTracks(seedId: DeezerId) {
      const normalizedSeedId = seedId.trim();
      return queryOptions({
        queryKey: queryKeys.radio.similar(normalizedSeedId),
        queryFn: ({ signal }) => repository.getRadio(normalizedSeedId, signal),
        staleTime: SIMILAR_TRACKS_STALE_TIME_MS,
      });
    },
    /** The account's Spotify imports; polls while one is still working. */
    importJobs(scope: QueryScope) {
      return queryOptions({
        queryKey: queryKeys.external.importJobs(scope),
        queryFn: ({ signal }) => repository.getImportJobs(signal),
        staleTime: 0,
        refetchInterval: (query) =>
          query.state.data?.some(isActiveImportJob) ? IMPORT_JOB_POLL_MS : false,
      });
    },
    /** A finished import's result; it never changes again. */
    importJob(scope: QueryScope, id: string) {
      return queryOptions({
        queryKey: queryKeys.external.importJob(scope, id),
        queryFn: ({ signal }) => repository.getImportJob(id, signal),
        staleTime: Infinity,
      });
    },
    deezerPlaylist(id: DeezerId) {
      return queryOptions({
        queryKey: queryKeys.external.deezerPlaylist(id),
        queryFn: ({ signal }) => repository.getDeezerPlaylist(id, signal),
      });
    },
    lyrics(
      artist: string,
      title: string,
      deezerId?: DeezerId,
      variant?: LyricsRequestVariant,
      options?: LyricsLookupOptions,
      offline = false,
    ) {
      const normalizedArtist = artist.trim();
      const normalizedTitle = title.trim();
      return queryOptions({
        queryKey: queryKeys.lyrics(normalizedArtist, normalizedTitle, deezerId, variant),
        networkMode: offline ? 'always' : 'online',
        queryFn: async ({ signal, client, queryKey }): Promise<LyricsResult> => {
          const previous = client.getQueryData<LyricsResponse>(queryKey);
          const job = previous?.transcription;
          const offlineScope = getOfflineSnapshot().scope;
          const cacheableOffline =
            deezerId !== undefined
            && offlineScope !== null
            && variant !== 'ai';
          if (offline) {
            if (cacheableOffline && variant !== 'words' && !signal?.aborted) {
              const saved = await readOfflineLyrics(offlineScope, deezerId);
              if (saved !== null) return { ...saved, offlineCopy: true };
            }
            throw new ApiError(0, '', 'Lyrics not available offline');
          }
          const hasLookupOptions =
            options !== undefined
            && (
              (options.album !== undefined && options.album.trim().length > 0)
              || (options.durationSec !== undefined && options.durationSec > 0)
            );
          try {
            const response = hasLookupOptions || job
              ? await repository.getLyrics(
                  normalizedArtist,
                  normalizedTitle,
                  deezerId,
                  signal,
                  variant,
                  job ? { ...options, action: job.state === 'failed' ? 'retry' : 'poll' } : options,
                )
              : variant === undefined
                ? await repository.getLyrics(
                    normalizedArtist,
                    normalizedTitle,
                    deezerId,
                    signal,
                  )
                : await repository.getLyrics(
                    normalizedArtist,
                    normalizedTitle,
                    deezerId,
                    signal,
                    variant,
                  );
            if (cacheableOffline && trackIsExplicitlyDownloaded(deezerId) && !response.transcription) {
              void saveOfflineLyrics(offlineScope, deezerId, response).catch((persistError: unknown) => {
                console.error('[LoggeRythm] Failed to cache offline lyrics:', persistError);
              });
            }
            return response;
          } catch (error) {
            const isAborted =
              signal?.aborted === true
              || (error instanceof Error && error.name === 'AbortError');
            const transportFailed = error instanceof ApiError && error.status === 0;
            // A saved copy may lack word times, so it never answers a `words` request:
            // that would pass off a failed timing as done.
            if (cacheableOffline && !previous?.lines?.length && variant !== 'words' && !isAborted && transportFailed) {
              try {
                const saved = await readOfflineLyrics(offlineScope, deezerId);
                if (saved !== null) return { ...saved, offlineCopy: true };
              } catch (cacheError) {
                console.error('[LoggeRythm] Failed to read offline lyrics cache:', cacheError);
              }
            }
            throw error;
          }
        },
        staleTime: ({ state }) => {
          if (state.data?.offlineCopy) return 0;
          const job = state.data?.transcription;
          if (!job) return LYRICS_STALE_TIME_MS;
          return job.state === 'failed' ? 300_000 : 2500;
        },
        refetchInterval: ({ state }) => {
          const job = state.data?.transcription;
          if (state.error || !job || job.state === 'failed') return false;
          return job.state === 'queued' || job.stage === 'separating' ? 5000 : 2500;
        },
        // A failed job stays visible and has an explicit retry.
        retry: false,
      });
    },
    lyricsTranslation(
      deezerId: DeezerId,
      language: LyricsTranslationLanguage,
      variant: LyricsVariant,
      source?: string | null,
    ) {
      const key = queryKeys.lyricsTranslation(deezerId, language, variant);
      return queryOptions({
        queryKey: source ? [...key, source] as const : key,
        queryFn: ({ signal }) =>
          repository.getLyricsTranslation(deezerId, language, variant, signal),
        // The server caches translations permanently; they only change when
        // the stored lyrics change, which also changes the lyrics query.
        staleTime: LYRICS_STALE_TIME_MS,
        // A miss runs a paid Groq completion; the UI exposes explicit Retry.
        retry: false,
      });
    },
    cachedTrackIds() {
      return queryOptions({
        queryKey: queryKeys.storage.cachedTrackIds(),
        queryFn: ({ signal }) => repository.getCachedTrackIds(signal),
      });
    },
    trackPlayCounts(tracks: readonly TrackPlayQuery[]) {
      const request = tracks.map((track) => ({ ...track }));
      return queryOptions({
        queryKey: queryKeys.plays.counts(request),
        queryFn: ({ signal }) => repository.getTrackPlayCounts(request, signal),
      });
    },
    playlists(scope: QueryScope) {
      return queryOptions({
        queryKey: queryKeys.playlists.owned(scope),
        queryFn: ({ signal }) => repository.getPlaylists(signal),
      });
    },
    publicPlaylists(scope: QueryScope) {
      return queryOptions({
        queryKey: queryKeys.playlists.public(scope),
        queryFn: ({ signal }) => repository.getPublicPlaylists(signal),
      });
    },
    playlist(scope: QueryScope, id: number) {
      return queryOptions({
        queryKey: queryKeys.playlists.detail(scope, id),
        queryFn: ({ signal }) => repository.getPlaylist(id, signal),
      });
    },
    playlistOutgoingInvitations(scope: QueryScope, id: number) {
      return queryOptions({
        queryKey: queryKeys.playlists.outgoingInvitations(scope, id),
        queryFn: ({ signal }) => repository.getPlaylistOutgoingInvitations(id, signal),
        staleTime: 0,
      });
    },
    /** Disabled while `q` is blank; the endpoint itself rejects a blank query. */
    playlistInviteCandidates(scope: QueryScope, id: number, q: string) {
      const normalized = q.trim();
      return queryOptions({
        queryKey: queryKeys.playlists.inviteCandidates(scope, id, normalized),
        queryFn: ({ signal }) =>
          repository.searchPlaylistInviteCandidates(id, normalized, signal),
        enabled: normalized.length > 0,
        staleTime: 0,
      });
    },
    incomingPlaylistInvitations(scope: QueryScope) {
      return queryOptions({
        queryKey: queryKeys.playlists.incomingInvitations(scope),
        queryFn: ({ signal }) => repository.getMyPlaylistInvitations(signal),
        staleTime: 0,
      });
    },
    playlistFolders(scope: QueryScope) {
      return queryOptions({
        queryKey: queryKeys.playlists.folders(scope),
        queryFn: ({ signal }) => {
          if (!repository.getPlaylistFolders) {
            throw new Error('PlaylistsRepository.getPlaylistFolders is not configured');
          }
          return repository.getPlaylistFolders(signal);
        },
      });
    },
    playlistDuplicates(scope: QueryScope, id: number) {
      return queryOptions({
        queryKey: queryKeys.playlists.duplicates(scope, id),
        queryFn: ({ signal }) => {
          if (!repository.getPlaylistDuplicates) {
            throw new Error('PlaylistsRepository.getPlaylistDuplicates is not configured');
          }
          return repository.getPlaylistDuplicates(id, signal);
        },
        staleTime: 0,
      });
    },
    /** A new `seed` is a new batch; one seed keeps its batch while the screen lives. */
    playlistRecommendations(scope: QueryScope, id: number, seed: string) {
      return queryOptions({
        queryKey: queryKeys.playlists.recommendations(scope, id, seed),
        queryFn: ({ signal }) => {
          if (!repository.getPlaylistRecommendations) {
            throw new Error('PlaylistsRepository.getPlaylistRecommendations is not configured');
          }
          return repository.getPlaylistRecommendations(id, seed, signal);
        },
        staleTime: Infinity,
        retry: false,
      });
    },
    likes(scope: QueryScope) {
      return queryOptions({
        queryKey: queryKeys.library.likes(scope),
        queryFn: ({ signal }) => repository.getLikes(signal),
      });
    },
    following(scope: QueryScope) {
      return queryOptions({
        queryKey: queryKeys.follows.artists(scope),
        queryFn: ({ signal }) => repository.getFollowingArtists(signal),
      });
    },
    savedAlbums(scope: QueryScope) {
      return queryOptions({
        queryKey: queryKeys.savedAlbums(scope),
        queryFn: ({ signal }) => {
          if (!repository.getSavedAlbums) {
            throw new Error('SavedAlbumsRepository.getSavedAlbums is not configured');
          }
          return repository.getSavedAlbums(signal);
        },
      });
    },
    savedAlbumsContains(scope: QueryScope, ids: readonly DeezerId[]) {
      const canonicalIds = canonicalDeezerIds(ids);
      return queryOptions({
        queryKey: queryKeys.savedAlbumsContains(scope, canonicalIds),
        queryFn: ({ signal }) => {
          if (!repository.savedAlbumsContains) {
            throw new Error('SavedAlbumsRepository.savedAlbumsContains is not configured');
          }
          return repository.savedAlbumsContains(canonicalIds, signal);
        },
      });
    },
    followingContains(scope: QueryScope, ids: readonly DeezerId[]) {
      const canonicalIds = canonicalDeezerIds(ids);
      return queryOptions({
        queryKey: queryKeys.follows.contains(scope, canonicalIds),
        queryFn: ({ signal }) => repository.followingContains(canonicalIds, signal),
      });
    },
    publicProfile(userId: number) {
      return queryOptions({
        queryKey: queryKeys.profile.public(userId),
        queryFn: ({ signal }) => repository.getPublicProfile(userId, signal),
      });
    },
    stats(scope: QueryScope) {
      return queryOptions({
        queryKey: queryKeys.profile.stats(scope),
        queryFn: ({ signal }) => repository.getStats(signal),
      });
    },
    statsInsights(scope: QueryScope, range: StatsInsightsRange) {
      return queryOptions({
        queryKey: queryKeys.profile.insights(scope, range),
        queryFn: ({ signal }) => {
          if (!repository.getStatsInsights) {
            throw new Error('ProfileRepository.getStatsInsights is not configured');
          }
          return repository.getStatsInsights(range, signal);
        },
      });
    },
    personalArtistStats(scope: QueryScope, artistId: DeezerId) {
      return queryOptions({
        queryKey: queryKeys.profile.artistStats(scope, artistId),
        queryFn: ({ signal }) => {
          if (!repository.getPersonalArtistStats) {
            throw new Error('ProfileRepository.getPersonalArtistStats is not configured');
          }
          return repository.getPersonalArtistStats(artistId, signal);
        },
        staleTime: PERSONAL_STATS_STALE_TIME_MS,
      });
    },
    personalTrackStats(scope: QueryScope, deezerId: DeezerId) {
      return queryOptions({
        queryKey: queryKeys.profile.trackStats(scope, deezerId),
        queryFn: ({ signal }) => {
          if (!repository.getPersonalTrackStats) {
            throw new Error('ProfileRepository.getPersonalTrackStats is not configured');
          }
          return repository.getPersonalTrackStats(deezerId, signal);
        },
        staleTime: PERSONAL_STATS_STALE_TIME_MS,
      });
    },
    wrappedYears(scope: QueryScope, tz: string) {
      return queryOptions({
        queryKey: queryKeys.wrapped.years(scope, tz),
        queryFn: ({ signal }) => {
          if (!repository.fetchWrappedYears) {
            throw new Error('ProfileRepository.fetchWrappedYears is not configured');
          }
          return repository.fetchWrappedYears(tz, signal);
        },
        staleTime: WRAPPED_STALE_TIME_MS,
      });
    },
    wrappedExhibition(scope: QueryScope, year: number, tz: string) {
      return queryOptions({
        queryKey: queryKeys.wrapped.exhibition(scope, year, tz),
        queryFn: ({ signal }) => {
          if (!repository.fetchWrappedExhibition) {
            throw new Error('ProfileRepository.fetchWrappedExhibition is not configured');
          }
          return repository.fetchWrappedExhibition(year, tz, signal);
        },
        staleTime: WRAPPED_STALE_TIME_MS,
        // 409 = no plays in that year: an answer, not a transient failure.
        retry: (failureCount, error) => !(error instanceof ApiError && error.status === 409) && failureCount < 2,
      });
    },
    socialActivity(scope: QueryScope) {
      return queryOptions({
        queryKey: queryKeys.social.activity(scope),
        queryFn: ({ signal }) => {
          if (!repository.getSocialActivity) {
            throw new Error('ProfileRepository.getSocialActivity is not configured');
          }
          return repository.getSocialActivity(signal);
        },
        staleTime: 10_000,
      });
    },
    playbackSettings(scope: QueryScope) {
      return queryOptions({
        queryKey: queryKeys.profile.settings(scope),
        queryFn: ({ signal }) => repository.getPlaybackSettings(signal),
      });
    },
    passkeys(scope: QueryScope) {
      return queryOptions({
        queryKey: queryKeys.profile.passkeys(scope),
        queryFn: ({ signal }) => repository.listPasskeys(signal),
      });
    },
    party(scope: QueryScope, code: string) {
      const normalized = code.trim();
      return queryOptions({
        queryKey: queryKeys.party.state(scope, normalized),
        queryFn: ({ signal }) => repository.getParty(normalized, signal),
      });
    },
    adminUsers(scope: QueryScope) {
      return queryOptions({
        queryKey: queryKeys.admin.users(scope),
        queryFn: ({ signal }) => repository.getAdminUsers(signal),
      });
    },
    adminStatus(scope: QueryScope) {
      return queryOptions({
        queryKey: queryKeys.admin.status(scope),
        queryFn: ({ signal }) => repository.getAdminStatus(signal),
      });
    },
    adminStorage(scope: QueryScope) {
      return queryOptions({
        queryKey: queryKeys.admin.storage(scope),
        queryFn: ({ signal }) => repository.getAdminStorage(signal),
      });
    },
    adminInvites(scope: QueryScope) {
      return queryOptions({
        queryKey: queryKeys.admin.invites(scope),
        queryFn: ({ signal }) => repository.getAdminInvites(signal),
      });
    },
    adminUsage(scope: QueryScope, range: AdminUsageRange) {
      return queryOptions({
        queryKey: queryKeys.admin.usage(scope, range),
        queryFn: ({ signal }) => repository.getAdminUsage(range, signal),
      });
    },
    adminUserUsage(scope: QueryScope, userId: number, range: AdminUsageRange) {
      return queryOptions({
        queryKey: queryKeys.admin.userUsage(scope, userId, range),
        queryFn: ({ signal }) => repository.getAdminUserUsage(userId, range, signal),
      });
    },
  };
}

export const musicQueries = createMusicQueryOptions();
