import type { AdminUsageRange, DeezerId, StatsInsightsRange, TrackPlayQuery } from '../api/types';

export type QueryScope = string | number;

function scalar(value: QueryScope, label: string): string {
  const normalized = String(value).trim();
  if (normalized.length === 0) throw new Error(`${label} must not be empty`);
  return normalized;
}

export function normalizeSearchQuery(query: string): string {
  return query.trim();
}

export function canonicalDeezerIds(ids: readonly DeezerId[]): DeezerId[] {
  return [...new Set(ids)].sort((left, right) => left.localeCompare(right));
}

export function trackPlaySignature(
  tracks: readonly TrackPlayQuery[],
): readonly (readonly [DeezerId, string, string])[] {
  const seen = new Set<string>();
  const unique: TrackPlayQuery[] = [];
  for (const track of tracks) {
    const key = `${track.id}\0${track.artist}\0${track.title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(track);
  }
  unique.sort((left, right) =>
    left.id.localeCompare(right.id)
    || left.artist.localeCompare(right.artist)
    || left.title.localeCompare(right.title),
  );
  return unique.map(({ id, artist, title }) => [id, artist, title] as const);
}

const root = ['music'] as const;

export const queryKeys = {
  root,
  search: {
    root: () => [...root, 'search'] as const,
    scoped: (scope: QueryScope) =>
      [...queryKeys.search.root(), 'scope', scalar(scope, 'search scope')] as const,
    lyrics: (scope: QueryScope, query: string) =>
      [...queryKeys.search.scoped(scope), 'lyrics', normalizeSearchQuery(query)] as const,
    tracks: (scope: QueryScope, query: string) =>
      [...queryKeys.search.scoped(scope), 'track', normalizeSearchQuery(query)] as const,
    albums: (scope: QueryScope, query: string) =>
      [...queryKeys.search.scoped(scope), 'album', normalizeSearchQuery(query)] as const,
    artists: (scope: QueryScope, query: string) =>
      [...queryKeys.search.scoped(scope), 'artist', normalizeSearchQuery(query)] as const,
    playlists: (scope: QueryScope, query: string) =>
      [...queryKeys.search.scoped(scope), 'playlist', normalizeSearchQuery(query)] as const,
  },
  catalog: {
    root: () => [...root, 'catalog'] as const,
    charts: () => [...queryKeys.catalog.root(), 'charts'] as const,
    genres: () => [...queryKeys.catalog.root(), 'genres'] as const,
    genre: (id: DeezerId) => [...queryKeys.catalog.genres(), scalar(id, 'genre id')] as const,
    newReleases: () => [...queryKeys.catalog.root(), 'new-releases'] as const,
    track: (id: DeezerId) => [...queryKeys.catalog.root(), 'track', scalar(id, 'track id')] as const,
    audioMeta: (id: DeezerId) =>
      [...queryKeys.catalog.root(), 'audio-meta', scalar(id, 'track id')] as const,
    album: (id: DeezerId) => [...queryKeys.catalog.root(), 'album', scalar(id, 'album id')] as const,
    artist: (id: DeezerId) =>
      [...queryKeys.catalog.root(), 'artist', scalar(id, 'artist id')] as const,
    artistAbout: (name: string) =>
      [...queryKeys.catalog.root(), 'artist-about', scalar(name, 'artist name')] as const,
  },
  radio: {
    root: () => [...root, 'radio'] as const,
    similar: (seedId: DeezerId) =>
      [...queryKeys.radio.root(), 'similar', scalar(seedId, 'radio seed id')] as const,
  },
  external: {
    root: () => [...root, 'external'] as const,
    deezerPlaylist: (id: DeezerId) =>
      [...queryKeys.external.root(), 'deezer-playlist', scalar(id, 'Deezer playlist id')] as const,
    /** Background Spotify imports belong to one account. */
    importJobs: (scope: QueryScope) =>
      [...queryKeys.external.root(), 'import-jobs', scalar(scope, 'import scope')] as const,
    importJob: (scope: QueryScope, id: string) =>
      [...queryKeys.external.importJobs(scope), scalar(id, 'import job id')] as const,
  },
  lyrics: (
    artist: string,
    title: string,
    deezerId?: DeezerId,
    variant?: 'default' | 'ai' | 'words',
  ) =>
    variant === 'ai' || variant === 'words'
      ? ([
          ...root,
          'lyrics',
          scalar(artist, 'lyrics artist'),
          scalar(title, 'lyrics title'),
          deezerId === undefined ? null : scalar(deezerId, 'lyrics track id'),
          variant,
        ] as const)
      : ([
          ...root,
          'lyrics',
          scalar(artist, 'lyrics artist'),
          scalar(title, 'lyrics title'),
          deezerId === undefined ? null : scalar(deezerId, 'lyrics track id'),
        ] as const),
  lyricsTranslation: (deezerId: DeezerId, language: string, variant: 'default' | 'ai') =>
    [
      ...root,
      'lyrics-translation',
      scalar(deezerId, 'lyrics translation track id'),
      scalar(language, 'lyrics translation language'),
      variant,
    ] as const,
  storage: {
    root: () => [...root, 'storage'] as const,
    cachedTrackIds: () => [...queryKeys.storage.root(), 'cached-track-ids'] as const,
  },
  plays: {
    root: () => [...root, 'plays'] as const,
    counts: (tracks: readonly TrackPlayQuery[]) =>
      [...queryKeys.plays.root(), 'counts', trackPlaySignature(tracks)] as const,
  },
  playlists: {
    root: () => [...root, 'playlists'] as const,
    scoped: (scope: QueryScope) =>
      [...queryKeys.playlists.root(), 'scope', scalar(scope, 'playlist scope')] as const,
    owned: (scope: QueryScope) => [...queryKeys.playlists.scoped(scope), 'owned'] as const,
    public: (scope: QueryScope) => [...queryKeys.playlists.scoped(scope), 'public'] as const,
    details: (scope: QueryScope) => [...queryKeys.playlists.scoped(scope), 'detail'] as const,
    detail: (scope: QueryScope, id: number) =>
      [...queryKeys.playlists.details(scope), scalar(id, 'playlist id')] as const,
    /** Owner view: pending invitations of one playlist. */
    outgoingInvitations: (scope: QueryScope, id: number) =>
      [...queryKeys.playlists.detail(scope, id), 'invitations'] as const,
    /** Owner view: display-name search for accounts to invite. */
    inviteCandidatesRoot: (scope: QueryScope, id: number) =>
      [...queryKeys.playlists.detail(scope, id), 'invite-candidates'] as const,
    /** `q` is the trimmed display-name query; empty only for a disabled search. */
    inviteCandidates: (scope: QueryScope, id: number, q: string) =>
      [...queryKeys.playlists.inviteCandidatesRoot(scope, id), q.trim()] as const,
    duplicates: (scope: QueryScope, id: number) =>
      [...queryKeys.playlists.detail(scope, id), 'duplicates'] as const,
    recommendations: (scope: QueryScope, id: number, seed: string) =>
      [...queryKeys.playlists.detail(scope, id), 'recommendations', seed] as const,
    syncManifest: (scope: QueryScope, id: number) =>
      [...queryKeys.playlists.detail(scope, id), 'sync-manifest'] as const,
    /** Invitee view: pending invitations addressed to the current account. */
    incomingInvitations: (scope: QueryScope) =>
      [...queryKeys.playlists.scoped(scope), 'invitations'] as const,
    /** The account's private playlist folders. */
    folders: (scope: QueryScope) => [...queryKeys.playlists.scoped(scope), 'folders'] as const,
  },
  library: {
    root: (scope: QueryScope) =>
      [...root, 'library', scalar(scope, 'library scope')] as const,
    likes: (scope: QueryScope) => [...queryKeys.library.root(scope), 'likes'] as const,
    /** „Angeheftet“: the account's pinned library items, in their saved order. */
    pins: (scope: QueryScope) => [...queryKeys.library.root(scope), 'pins'] as const,
  },
  /** Saved albums ("Gespeicherte Alben") live under the account's Library root. */
  savedAlbums: (scope: QueryScope) => [...queryKeys.library.root(scope), 'albums'] as const,
  savedAlbumsContains: (scope: QueryScope, ids: readonly DeezerId[]) =>
    [...queryKeys.savedAlbums(scope), 'contains', canonicalDeezerIds(ids)] as const,
  home: {
    root: () => [...root, 'home'] as const,
    personalized: (scope: QueryScope) =>
      [...queryKeys.home.root(), 'scope', scalar(scope, 'home scope')] as const,
    mixes: (scope: QueryScope) => [...queryKeys.home.personalized(scope), 'mixes'] as const,
    personalMixes: (scope: QueryScope) =>
      [...queryKeys.home.personalized(scope), 'personal-mixes'] as const,
    /** Every Tagesmix entry of the account (all zones and dayparts), e.g. for invalidation. */
    daypartMixes: (scope: QueryScope) =>
      [...queryKeys.home.personalized(scope), 'daypart-mix'] as const,
    /** Tagesmix: one entry per IANA zone and local daypart (`2026-12-04:evening`). */
    daypartMix: (scope: QueryScope, timeZone: string, daypartId: string) =>
      [
        ...queryKeys.home.daypartMixes(scope),
        scalar(timeZone, 'daypart time zone'),
        scalar(daypartId, 'daypart id'),
      ] as const,
    becauseYouListened: (scope: QueryScope) =>
      [...queryKeys.home.personalized(scope), 'because-you-listened'] as const,
    releaseRadar: (scope: QueryScope) =>
      [...queryKeys.home.personalized(scope), 'release-radar'] as const,
    chartCollections: () => [...queryKeys.home.root(), 'charts-collections'] as const,
    mood: (tag: string) => [...queryKeys.home.root(), 'mood', scalar(tag, 'mood tag')] as const,
  },
  follows: {
    root: (scope: QueryScope) =>
      [...root, 'follows', scalar(scope, 'follow scope')] as const,
    artists: (scope: QueryScope) => [...queryKeys.follows.root(scope), 'artists'] as const,
    contains: (scope: QueryScope, ids: readonly DeezerId[]) =>
      [...queryKeys.follows.artists(scope), 'contains', canonicalDeezerIds(ids)] as const,
  },
  profile: {
    root: () => [...root, 'profile'] as const,
    public: (userId: QueryScope) =>
      [...queryKeys.profile.root(), 'public', scalar(userId, 'profile user id')] as const,
    privateRoot: () => [...queryKeys.profile.root(), 'private'] as const,
    private: (scope: QueryScope) =>
      [...queryKeys.profile.privateRoot(), scalar(scope, 'profile scope')] as const,
    stats: (scope: QueryScope) => [...queryKeys.profile.private(scope), 'stats'] as const,
    // Personal artist/track stats end in 'stats' too, so invalidateListeningStats
    // (run after the playback journal records a play) refreshes them as well.
    artistStatsRoot: (scope: QueryScope) =>
      [...queryKeys.profile.private(scope), 'artist'] as const,
    artistStats: (scope: QueryScope, artistId: DeezerId) =>
      [
        ...queryKeys.profile.artistStatsRoot(scope),
        scalar(artistId, 'personal stats artist id'),
        'stats',
      ] as const,
    trackStatsRoot: (scope: QueryScope) =>
      [...queryKeys.profile.private(scope), 'track'] as const,
    trackStats: (scope: QueryScope, deezerId: DeezerId) =>
      [
        ...queryKeys.profile.trackStatsRoot(scope),
        scalar(deezerId, 'personal stats track id'),
        'stats',
      ] as const,
    insights: (scope: QueryScope, range: StatsInsightsRange) =>
      [...queryKeys.profile.private(scope), 'insights', range] as const,
    settings: (scope: QueryScope) => [...queryKeys.profile.private(scope), 'settings'] as const,
    passkeys: (scope: QueryScope) => [...queryKeys.profile.private(scope), 'passkeys'] as const,
  },
  /**
   * Hörjahr (the yearly exhibition). Its own domain so the large payload is never written to the
   * persisted offline cache (see isPersistableQueryKey); the server answers with an ETag anyway.
   */
  wrapped: {
    root: (scope: QueryScope) => [...root, 'wrapped', scalar(scope, 'wrapped scope')] as const,
    years: (scope: QueryScope, tz: string) => [...queryKeys.wrapped.root(scope), 'years', tz] as const,
    exhibition: (scope: QueryScope, year: number, tz: string) =>
      [...queryKeys.wrapped.root(scope), 'exhibition', year, tz] as const,
  },
  social: {
    root: () => [...root, 'social'] as const,
    activity: (scope: QueryScope) =>
      [...queryKeys.social.root(), scalar(scope, 'social scope'), 'activity'] as const,
  },
  party: {
    root: () => [...root, 'party'] as const,
    state: (scope: QueryScope, code: string) =>
      [
        ...queryKeys.party.root(),
        'scope',
        scalar(scope, 'party scope'),
        scalar(code, 'party code'),
      ] as const,
  },
  admin: {
    root: (scope: QueryScope) => [...root, 'admin', scalar(scope, 'admin scope')] as const,
    users: (scope: QueryScope) => [...queryKeys.admin.root(scope), 'users'] as const,
    status: (scope: QueryScope) => [...queryKeys.admin.root(scope), 'status'] as const,
    storage: (scope: QueryScope) => [...queryKeys.admin.root(scope), 'storage'] as const,
    invites: (scope: QueryScope) => [...queryKeys.admin.root(scope), 'invites'] as const,
    usage: (scope: QueryScope, range: AdminUsageRange) =>
      [...queryKeys.admin.root(scope), 'usage', scalar(range, 'admin usage range')] as const,
    userUsage: (scope: QueryScope, userId: number, range: AdminUsageRange) =>
      [
        ...queryKeys.admin.root(scope),
        'usage-user',
        scalar(userId, 'admin usage user id'),
        scalar(range, 'admin usage range'),
      ] as const,
  },
};
