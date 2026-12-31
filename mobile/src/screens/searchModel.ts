import type { ArtistSummary, DeezerId, DeezerPlaylistDetail, Track } from '../api/types';
import { trackArtistLabel } from '../api/trackArtists';
import type { AlbumCard } from '../domain/catalog';
import { strings, type AppLocale } from '../localization';
import type { playTracks } from '../player/controller';

export const SEARCH_TABS = ['all', 'track', 'lyrics', 'album', 'artist', 'playlist', 'profile'] as const;
export type SearchTab = (typeof SEARCH_TABS)[number];

export const SEARCH_SORTS = ['relevance', 'title', 'dur-asc', 'dur-desc'] as const;
export type SearchSort = (typeof SEARCH_SORTS)[number];
export type SearchEntity = Exclude<SearchTab, 'all'>;

export interface SearchAlbumRouteParams { albumId: DeezerId; title: string }
export interface SearchArtistRouteParams { artistId: DeezerId; name: string }
export interface SearchGenreRouteParams { genreId: DeezerId; name: string }
export interface SearchProfileRouteParams { userId: number; name?: string }

export interface SearchRouteCallbacks {
  onOpenAlbum: (params: SearchAlbumRouteParams) => void;
  onOpenArtist: (params: SearchArtistRouteParams) => void;
  onOpenGenre: (params: SearchGenreRouteParams) => void;
  onOpenProfile: (params: SearchProfileRouteParams) => void;
  /** „Mix beschreiben" card at the top of the browse mode. */
  onOpenPromptMix: () => void;
}

export const SEARCH_DEBOUNCE_MS = 280;

/** An external playlist already contains the ordered, playable track occurrences. */
export async function playSearchPlaylist(
  id: string,
  load: (id: string) => Promise<DeezerPlaylistDetail>,
  play: typeof playTracks,
  isCurrent: () => boolean,
): Promise<void> {
  const playlist = await load(id);
  if (!isCurrent()) return;
  if (playlist.tracks.length === 0) throw new Error(strings.search.noResults);
  await play(playlist.tracks, 0, {
    context: { type: 'collection', id: `deezer-playlist:${id}`, label: playlist.name },
  });
}

export function normalizeSearchInput(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

export interface SearchInputState {
  input: string;
  publishedQuery: string;
}

export function initialSearchInput(query: string | undefined): SearchInputState {
  const empty = { input: '', publishedQuery: '' };
  return query === undefined ? empty : searchInputReducer(empty, { type: 'select', query });
}

export type SearchInputAction =
  | { type: 'edit'; value: string }
  | { type: 'publish'; query: string }
  | { type: 'submit' }
  | { type: 'select'; query: string };

/** Keep the display text and published query aligned on their canonical identity. */
export function searchInputReducer(
  state: SearchInputState,
  action: SearchInputAction,
): SearchInputState {
  switch (action.type) {
    case 'edit':
      return {
        input: action.value,
        publishedQuery: normalizeSearchInput(action.value) === normalizeSearchInput(state.input)
          ? state.publishedQuery
          : '',
      };
    case 'publish': {
      const query = normalizeSearchInput(action.query);
      // An obsolete debounce callback must never revive the previous input.
      if (query !== normalizeSearchInput(state.input) || !isSearchableQuery(query)) return state;
      return { ...state, publishedQuery: query };
    }
    case 'submit': {
      const query = normalizeSearchInput(state.input);
      return { ...state, publishedQuery: isSearchableQuery(query) ? query : '' };
    }
    case 'select': {
      const query = normalizeSearchInput(action.query);
      return { input: query, publishedQuery: isSearchableQuery(query) ? query : '' };
    }
  }
}

/** Extract a specific non-empty error detail without silently hiding causes. */
export function formatSearchErrorDetail(error: unknown): string | null {
  if (error instanceof Error && 'nativeCode' in error && error.nativeCode === 'player-session-not-ready') {
    return strings.player.sessionNotReady;
  }
  if (error instanceof Error) {
    const detail = error.message.trim();
    return detail.length > 0 ? detail : null;
  }
  if (typeof error === 'string') {
    const detail = error.trim();
    return detail.length > 0 ? detail : null;
  }
  return null;
}

export function isSearchableQuery(value: string): boolean {
  return Array.from(normalizeSearchInput(value)).length >= 2;
}

/** Old cached rows and their actions are live only for the current input identity. */
export function isCurrentSearchQuery(input: string, publishedQuery: string): boolean {
  const normalized = normalizeSearchInput(input);
  return isSearchableQuery(normalized) && publishedQuery === normalized;
}

/**
 * Schedule publication of one canonical search identity. React owns the
 * resulting value; TanStack Query remains the sole owner of server state.
 * Returning the timer cleanup makes rapid input replacement deterministic.
 */
export function scheduleSearchDebounce(
  query: string,
  publish: (normalizedQuery: string) => void,
  delayMs = SEARCH_DEBOUNCE_MS,
): () => void {
  const normalized = normalizeSearchInput(query);
  if (!isSearchableQuery(normalized)) return () => undefined;

  const timer = setTimeout(() => publish(normalized), delayMs);
  return () => clearTimeout(timer);
}

export function lyricSearchInput(query: string): 'ready' | 'short' | 'long' {
  const terms = query.replace(/['’‘]/g, '').match(/[\p{L}\p{N}]+/gu) ?? [];
  if (terms.length > 24 || query.length > 160) return 'long';
  return terms.length >= 2 || (terms[0]?.length ?? 0) >= 4 ? 'ready' : 'short';
}

export function wantedSearchEntities(tab: SearchTab, query = ''): Readonly<Record<SearchEntity, boolean>> {
  return {
    track: tab === 'all' || tab === 'track',
    lyrics: tab === 'lyrics' || (tab === 'all' && lyricSearchInput(query) === 'ready'),
    album: tab === 'all' || tab === 'album',
    artist: tab === 'all' || tab === 'artist',
    playlist: tab === 'all' || tab === 'playlist',
    profile: tab === 'all' || tab === 'profile',
  };
}

/** Sorting only orders tracks, so its controls live on the "Titel" tab alone. */
export function searchTabSortsTracks(tab: SearchTab): boolean {
  return tab === 'track';
}

/**
 * The order the results actually use: a sort chosen on "Titel" does not follow
 * the user to other tabs, where no control would show (or undo) it.
 */
export function activeSearchSort(tab: SearchTab, sort: SearchSort): SearchSort {
  return searchTabSortsTracks(tab) ? sort : 'relevance';
}

export function sortSearchTracks(
  tracks: readonly Track[],
  sort: SearchSort,
  locale: AppLocale,
): Track[] {
  if (sort === 'relevance') return [...tracks];
  const sorted = [...tracks];
  if (sort === 'title') {
    sorted.sort((left, right) =>
      left.title.localeCompare(right.title, locale, { sensitivity: 'base' }),
    );
  } else if (sort === 'dur-asc') {
    sorted.sort((left, right) => left.duration_sec - right.duration_sec);
  } else {
    sorted.sort((left, right) => right.duration_sec - left.duration_sec);
  }
  return sorted;
}

const TV_TRACK_RESULT_LIMIT = 10;

export function resultLimit(
  tab: SearchTab,
  entity: SearchEntity,
  tvMode = false,
): number | undefined {
  if (tab !== 'all') return undefined;
  // Android TV has no result tabs, so „Alle" is the whole result: rails carry
  // everything (sideways costs no extra stop) and the track list is longer.
  if (tvMode) return entity === 'track' ? TV_TRACK_RESULT_LIMIT : undefined;
  if (entity === 'track') return 6;
  if (entity === 'lyrics') return 3;
  // Listeners on this server: a short list under "Alle", the rest under "Leute".
  if (entity === 'profile') return 3;
  return 5;
}

/** Caption for a profile result's follow state, or null when neither follows the other. */
export function searchProfileFollowLabel(
  profile: { following: boolean; follows_you: boolean },
): string | null {
  if (profile.following && profile.follows_you) return strings.search.profileFollow.mutual;
  if (profile.following) return strings.search.profileFollow.following;
  if (profile.follows_you) return strings.search.profileFollow.followsYou;
  return null;
}

/** The single result promoted above the grouped sections of the "all" tab. */
export type SearchTopResult =
  | { kind: 'artist'; artist: ArtistSummary }
  | { kind: 'track'; track: Track; index: number }
  | { kind: 'album'; album: AlbumCard };

export interface SearchTopResultInput {
  query: string;
  artists: readonly ArtistSummary[];
  tracks: readonly Track[];
  albums: readonly AlbumCard[];
  /** Tracks the library section above already shows. */
  libraryTrackIds?: ReadonlySet<string>;
}

/**
 * Promote the most relevant hit without re-ranking the backend order: the
 * leading artist wins when the query names it (exact or prefix match),
 * otherwise the leading track, then the leading artist, then the leading
 * album. Returns null when nothing was found.
 *
 * `tracks` is the backend order including library tracks. When its leading
 * track is already shown in the library section, nothing is promoted: the
 * best hit is on screen, and a lesser one must not pose as the top result.
 * A promoted track is therefore never a library track and is also index 0 of
 * the list that remains after removing library tracks.
 */
export function pickSearchTopResult({
  query,
  artists,
  tracks,
  albums,
  libraryTrackIds,
}: SearchTopResultInput): SearchTopResult | null {
  const needle = normalizeSearchInput(query).toLocaleLowerCase();
  const leadingArtist = artists[0];
  if (
    leadingArtist !== undefined
    && needle.length > 0
    && leadingArtist.name.trim().toLocaleLowerCase().startsWith(needle)
  ) {
    return { kind: 'artist', artist: leadingArtist };
  }
  const leadingTrack = tracks[0];
  if (leadingTrack !== undefined) {
    return libraryTrackIds?.has(leadingTrack.id) === true
      ? null
      : { kind: 'track', track: leadingTrack, index: 0 };
  }
  if (leadingArtist !== undefined) return { kind: 'artist', artist: leadingArtist };
  const leadingAlbum = albums[0];
  if (leadingAlbum !== undefined) return { kind: 'album', album: leadingAlbum };
  return null;
}

/** Format an API/player duration without implying that a zero value is known. */
export function formatSearchDuration(seconds: number): string | null {
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new Error(`Search metadata duration must be a finite non-negative number, got ${String(seconds)}`);
  }
  if (seconds === 0) return null;
  const wholeSeconds = Math.floor(seconds);
  const minutes = Math.floor(wholeSeconds / 60);
  return `${minutes}:${String(wholeSeconds % 60).padStart(2, '0')}`;
}

/** Match the web client's documented Deezer-rank-to-percentage presentation. */
export function searchPopularityPercent(rank: number): number | null {
  if (!Number.isFinite(rank) || rank < 0) {
    throw new Error(`Search metadata rank must be a finite non-negative number, got ${String(rank)}`);
  }
  if (rank === 0) return null;
  return Math.max(2, Math.min(100, Math.round((rank / 1_000_000) * 100)));
}

export function searchTrackCredit(
  track: Pick<Track, 'artist' | 'album'>
    & Partial<Pick<Track, 'artist_id' | 'artists'>>,
): string {
  const artist = trackArtistLabel(track).trim();
  const album = track.album.trim();
  return [artist, album].filter((value) => value.length > 0).join(' · ');
}


export function assertSearchRouteCallbacks(value: unknown): asserts value is SearchRouteCallbacks {
  const candidate = value as Partial<SearchRouteCallbacks> | null;
  if (
    typeof candidate !== 'object' ||
    candidate === null ||
    typeof candidate.onOpenAlbum !== 'function' ||
    typeof candidate.onOpenArtist !== 'function' ||
    typeof candidate.onOpenGenre !== 'function' ||
    typeof candidate.onOpenProfile !== 'function' ||
    typeof candidate.onOpenPromptMix !== 'function'
  ) {
    throw new Error(
      'SearchScreen requires album, artist, genre, profile, and prompt-mix navigation callbacks',
    );
  }
}
