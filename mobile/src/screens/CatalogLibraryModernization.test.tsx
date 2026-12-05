import type React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AlbumDetail, AlbumSummary, ArtistDetail, ArtistSummary, Genre, PlaylistSummary, Track } from '../api/types';
import { byTestId, elements, queryByTestId, textContent } from '../test/render';
import { catalogStrings } from './catalogStrings';
import { libraryStrings } from './libraryStrings';
import AlbumScreen from './AlbumScreen';
import ArtistScreen from './ArtistScreen';
import DiscoverScreen from './DiscoverScreen';
import GenreScreen from './GenreScreen';
import LibraryScreen from './LibraryScreen';
import PartyScreen from './PartyScreen';
import PlaylistScreen from './PlaylistScreen';
import { showTrackActions } from '../components/trackActions';

const mocks = vi.hoisted(() => ({
  useAuth: vi.fn(),
  useQuery: vi.fn(),
  useQueryClient: vi.fn(),
  useOfflineDownloads: vi.fn(),
  usePlaylistMutations: vi.fn(),
  usePlaylistEditForm: vi.fn(),
  usePlaylistOffline: vi.fn(),
  useCreatePlaylist: vi.fn(),
  useArtistFollow: vi.fn(),
  useArtistSongSearch: vi.fn(),
  useBackHandler: vi.fn(),
  useTvFocusReturn: vi.fn(),
  isFocused: true,
  onAir: null as { id: string; label: string | null; playing: boolean } | null,
  playTracks: vi.fn(),
  playTrackRow: vi.fn(),
  startRadio: vi.fn(),
  toggleShuffle: vi.fn(),
  findCachedAlbumSummary: vi.fn(),
  findCachedArtistSummary: vi.fn(),
  findCachedGenre: vi.fn(),
  findCachedPlaylistSummary: vi.fn(),
  reducedMotion: false,
  stateSlot: 0,
  stateValues: [] as unknown[],
  stateSetters: [] as ReturnType<typeof vi.fn>[],
  scrollRef: { current: { scrollTo: vi.fn() } },
  tvEnv: {
    isTv: false,
    contentWidth: 360,
    splitPrimaryRatio: 0.44,
    gridColumns: 2,
    gridGap: 14,
    cardSize: 148,
    contentPaddingHorizontal: 20,
    sectionGap: 28,
    overscan: { top: 0, right: 0, bottom: 0, left: 0 },
    typography: { label: { fontSize: 16 } },
  },
}));

vi.mock('../navigation/headerChrome', () => ({ TabRootProfileAction: 'TabRootProfileAction' }));
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    default: actual,
    useState: <T,>(initial: T | (() => T)) => {
      const slot = mocks.stateSlot++;
      if (slot >= mocks.stateValues.length) {
        mocks.stateValues[slot] =
          typeof initial === 'function' ? (initial as () => T)() : initial;
        mocks.stateSetters[slot] = vi.fn((next: T | ((prev: T) => T)) => {
          mocks.stateValues[slot] =
            typeof next === 'function'
              ? (next as (prev: T) => T)(mocks.stateValues[slot] as T)
              : next;
        });
      }
      return [mocks.stateValues[slot] as T, mocks.stateSetters[slot]];
    },
    useMemo: <T,>(factory: () => T) => factory(),
    useCallback: <T,>(fn: T) => fn,
    useEffect: vi.fn(),
    useRef: <T,>(initial: T) => (initial === null ? mocks.scrollRef : { current: initial }),
  };
});

vi.mock('react-native', () => ({
  AccessibilityInfo: { announceForAccessibility: vi.fn() },
  ActivityIndicator: 'ActivityIndicator',
  Alert: { alert: vi.fn() },
  Animated: { View: 'AnimatedView', Value: class { setValue = vi.fn(); } },
  FlatList: 'FlatList',
  Image: 'Image',
  Modal: 'Modal',
  Pressable: 'Pressable',
  RefreshControl: 'RefreshControl',
  ScrollView: 'ScrollView',
  SectionList: 'SectionList',
  Share: { share: vi.fn() },
  StyleSheet: { create: <T,>(styles: T): T => styles, hairlineWidth: 1 },
  Switch: 'Switch',
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View',
}));
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock('../components/party/ConnectedPartyParts', () => ({
  ConnectedPartyNowPlayingCard: 'ConnectedPartyNowPlayingCard',
  ConnectedPartyQueueRow: 'ConnectedPartyQueueRow',
  ConnectedPartySearchResultRow: 'ConnectedPartySearchResultRow',
}));
vi.mock('../components/party/PartyParts', () => ({
  PartyHeader: 'PartyHeader',
  PartyMembers: 'PartyMembers',
  PartyNotice: 'PartyNotice',
  PartyNoticeStack: 'PartyNoticeStack',
  PartyQueueRow: 'PartyQueueRow',
  PartySearchResultRow: 'PartySearchResultRow',
}));
vi.mock('../components/party/PartyJam2Controls', () => ({
  PartyInteractionBar: 'PartyInteractionBar',
  PartySavePlaylistSheet: 'PartySavePlaylistSheet',
}));
vi.mock('../components/party/PartyKioskModal', () => ({
  PartyKioskModal: 'PartyKioskModal',
}));
vi.mock('../components/search/SpotifyImportForm', () => ({
  spotifyImportInputStyle: {},
}));
vi.mock('../data/repositories', () => ({
  musicRepository: {
    searchTracks: vi.fn(),
    partyAddTrack: vi.fn(),
    partySetCurrent: vi.fn(),
    partyReorder: vi.fn(),
    partyRemoveTrack: vi.fn(),
  },
}));
vi.mock('../party/partyErrors', () => ({
  partyErrorDetail: (error: unknown) => String(error),
}));
vi.mock('../party/partyModel', () => ({
  canControlPartyPlayback: () => true,
  movedPartyIds: () => [],
  partyDisplayName: () => 'Friday Mix',
  partyInviteUrl: () => 'https://music.example.test/party/ABCD',
}));
vi.mock('../party/partyRuntime', () => ({
  partySession: () => ({
    enter: vi.fn(),
    retryJoin: vi.fn(),
    leave: vi.fn(),
    end: vi.fn(),
    updateSettings: vi.fn(),
    kickMember: vi.fn(),
    setControlOnly: vi.fn(),
    dismissEndedNotice: vi.fn(),
    controlTogglePlay: vi.fn(),
    controlNext: vi.fn(),
    controlPrev: vi.fn(),
    reload: vi.fn(),
    rejoinPlayback: vi.fn(),
  }),
  usePartySession: () => ({
    code: 'ABCD',
    phase: 'connected',
    detached: false,
    controlOnly: false,
    error: null,
    playbackError: null,
    endedNotice: null,
    party: {
      code: 'ABCD',
      name: 'Friday Mix',
      is_host: true,
      host_name: 'Logge',
      guests_can_control: false,
      ended: false,
      current_index: 0,
      tracks: [],
      members: [],
    },
  }),
}));
vi.mock('../player/player', () => ({
  PlaybackState: { Buffering: 'buffering', Playing: 'playing', Paused: 'paused' },
  usePlaybackState: () => 'playing',
}));
// The radio shelves on Entdecken import RadioSection/RadioStationCard
// directly; RadioSection and RadioOnAirStatus stay real so the screen tests see
// the shelves the user sees. Only the player-backed on-air hook is stubbed.
vi.mock('../components/radio/RadioStationCard', () => ({ RadioStationCard: 'RadioStationCard' }));
vi.mock('../components/radio/useOnAirStation', () => ({ useOnAirStation: () => mocks.onAir }));
vi.mock('../components/radio/useRadioStations', () => ({
  radioStationKey: {
    personal: (id: string) => `personal:${id}`,
    mood: (tag: string) => `mood:${tag}`,
    genre: (id: string) => `genre:${id}`,
  },
  useRadioStations: () => ({
    startingKey: null,
    refreshing: false,
    refresh: vi.fn(),
    startError: null,
    dismissStartError: vi.fn(),
    personal: [],
    personalState: { body: 'empty', notice: null },
    personalBusy: false,
    retryPersonal: vi.fn(),
    startPersonal: vi.fn(),
    moods: [],
    startMood: vi.fn(),
    genres: [{ id: '132', name: 'Pop', picture: '' }],
    genreState: { body: 'content', notice: null },
    genresBusy: false,
    retryGenres: vi.fn(),
    startGenre: vi.fn(),
  }),
}));

vi.mock('@react-navigation/native', () => ({
  useIsFocused: () => mocks.isFocused,
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: mocks.useQuery,
  useQueryClient: mocks.useQueryClient,
}));

vi.mock('../auth/AuthContext', () => ({ useAuth: mocks.useAuth }));
vi.mock('../config', () => ({
  getApiBase: vi.fn(async () => 'https://music.example.test'),
  getCurrentApiBase: () => 'https://music.example.test',
}));
vi.mock('../hooks/useBottomInset', () => ({ useBottomInset: () => 96 }));
vi.mock('../hooks/useReducedMotion', () => ({
  useReducedMotion: () => mocks.reducedMotion,
  getReducedMotionSnapshot: () => mocks.reducedMotion,
}));
vi.mock('../hooks/useBackHandler', () => ({ useBackHandler: mocks.useBackHandler }));
vi.mock('../tv', () => ({
  TvFocusScope: 'TvFocusScope',
  tvFocusRegistry: { pushCheckpoint: vi.fn(), popAndRestore: vi.fn() },
  useTvEnvironment: () => mocks.tvEnv,
  useTvFocusReturn: mocks.useTvFocusReturn,
}));
vi.mock('../components/AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../components/ui', async (original) => ({
  ...(await original<typeof import('../components/ui')>()),
  BottomSheet: 'BottomSheet',
  CardRailSkeleton: 'CardRailSkeleton',
  DetailHeroSkeleton: 'DetailHeroSkeleton',
  PressableScale: 'PressableScale',
  Skeleton: 'Skeleton',
  TrackRowSkeleton: 'TrackRowSkeleton',
}));
vi.mock('../components/track/StandardTrackRow', () => ({ default: 'StandardTrackRow' }));
vi.mock('../components/track/TrackShelfCard', () => ({ default: 'TrackShelfCard' }));
vi.mock('../components/trackActions', () => ({ showTrackActions: vi.fn() }));
vi.mock('../components/search/GenreTiles', () => ({ GenreTileGrid: 'GenreTileGrid' }));
vi.mock('../components/library/LibraryVirtualizedList', () => ({
  LibraryVirtualizedList: 'LibraryVirtualizedList',
}));
vi.mock('../components/library/LibraryCreatePlaylistSheet', () => ({
  LibraryCreatePlaylistSheet: 'LibraryCreatePlaylistSheet',
}));
vi.mock('../components/library/PlaylistActionsSheet', () => ({
  PlaylistActionsSheet: 'PlaylistActionsSheet',
}));
vi.mock('../components/library/PlaylistCollaboratorsSheet', () => ({
  PlaylistCollaboratorsSheet: 'PlaylistCollaboratorsSheet',
}));
vi.mock('../components/library/PlaylistEditSheet', () => ({
  PlaylistEditSheet: 'PlaylistEditSheet',
  usePlaylistEditForm: mocks.usePlaylistEditForm,
}));
vi.mock('../components/library/PlaylistDeleteSheet', () => ({
  PlaylistDeleteSheet: 'PlaylistDeleteSheet',
}));
vi.mock('../components/library/PlaylistLeaveSheet', () => ({
  PlaylistLeaveSheet: 'PlaylistLeaveSheet',
}));
vi.mock('../components/library/PlaylistQuickAddSheet', () => ({
  PlaylistQuickAddSheet: 'PlaylistQuickAddSheet',
}));
vi.mock('../components/library/PlaylistDuplicatesSheet', () => ({
  PlaylistDuplicatesSheet: 'PlaylistDuplicatesSheet',
}));
vi.mock('../components/library/PlaylistLiveSyncBanner', () => ({
  PlaylistLiveSyncBanner: 'PlaylistLiveSyncBanner',
}));
vi.mock('../components/library/useCreatePlaylist', () => ({
  useCreatePlaylist: mocks.useCreatePlaylist,
}));
vi.mock('../components/library/usePlaylistMutations', () => ({
  usePlaylistMutations: mocks.usePlaylistMutations,
}));
vi.mock('../components/library/usePlaylistFolders', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../components/library/usePlaylistFolders')>();
  const idle = () => ({ mutate: vi.fn(), isPending: false });
  return {
    ...actual,
    usePlaylistFolders: () => ({
      query: { data: [], error: null, isFetching: false, refetch: vi.fn() },
      create: idle(),
      rename: idle(),
      remove: idle(),
      move: idle(),
      unfile: idle(),
      reorderFolders: idle(),
      reorderPlaylists: idle(),
    }),
  };
});
vi.mock('../components/library/useLibraryPins', () => ({
  useLibraryPins: () => ({ data: [], error: null, isFetching: false, refetch: vi.fn() }),
  useLibraryPinOrder: () => ({ mutate: vi.fn(), isPending: false }),
  useLibraryPinToggle: () => ({
    pinned: false,
    ready: true,
    failed: false,
    loading: false,
    busy: false,
    toggle: vi.fn(),
    retry: vi.fn(),
  }),
}));
vi.mock('../components/catalog/AlbumPinButton', () => ({ AlbumPinButton: 'AlbumPinButton' }));
vi.mock('../components/library/PlaylistFolderSheets', () => ({
  FolderNameSheet: 'FolderNameSheet',
  FolderOrderSheet: 'FolderOrderSheet',
  LibraryCreateMenuSheet: 'LibraryCreateMenuSheet',
  PlaylistFolderPickerSheet: 'PlaylistFolderPickerSheet',
  useFolderNameForm: () => ({
    visible: false,
    name: '',
    error: null,
    setName: vi.fn(),
    setError: vi.fn(),
    open: vi.fn(),
    close: vi.fn(),
    validated: vi.fn(),
  }),
}));
vi.mock('../components/library/usePlaylistOffline', () => ({
  usePlaylistOffline: mocks.usePlaylistOffline,
}));
vi.mock('../components/library/autoBrowse', () => ({
  refreshAutoBrowse: vi.fn(async () => undefined),
  refreshOfflineAutoBrowse: vi.fn(async () => undefined),
}));
vi.mock('../components/catalog/CatalogCollectionPage', () => ({
  CatalogCollectionPage: 'CatalogCollectionPage',
}));
vi.mock('../components/catalog/CatalogTrackList', () => ({
  CatalogTrackList: 'CatalogTrackList',
}));
vi.mock('../components/catalog/ArtistVirtualizedList', () => ({
  ArtistVirtualizedList: 'ArtistVirtualizedList',
}));
vi.mock('../components/catalog/AlbumSaveButton', () => ({ AlbumSaveButton: 'AlbumSaveButton' }));
vi.mock('../components/catalog/ArtistFooter', () => ({ ArtistFooter: 'ArtistFooter' }));
vi.mock('../components/catalog/ArtistLikedTracksHeader', () => ({
  ArtistLikedTracksHeader: 'ArtistLikedTracksHeader',
}));
vi.mock('../components/catalog/ArtistSongSearchHeader', () => ({
  ArtistSongSearchHeader: 'ArtistSongSearchHeader',
}));
vi.mock('./useArtistFollow', () => ({ useArtistFollow: mocks.useArtistFollow }));
vi.mock('./useArtistSongSearch', () => ({ useArtistSongSearch: mocks.useArtistSongSearch }));
vi.mock('../offline/hooks', () => ({
  useOfflineDownloads: mocks.useOfflineDownloads,
  useOfflineManifestState: mocks.useOfflineDownloads,
}));
vi.mock('../offline/useTrackCollectionOffline', () => ({
  useTrackCollectionOffline: () => ({
    phase: 'idle',
    busy: false,
    downloadedCount: 0,
    totalCount: 0,
    downloadAll: vi.fn(),
    removeAll: vi.fn(),
  }),
}));
vi.mock('./useCatalogSnapshot', () => ({ useReleasesSnapshot: () => mocks.useQuery({ queryKey: ['newReleases'] }) }));
vi.mock('../data', () => ({
  findCachedAlbumSummary: mocks.findCachedAlbumSummary,
  findCachedArtistSummary: mocks.findCachedArtistSummary,
  findCachedGenre: mocks.findCachedGenre,
  findCachedPlaylistSummary: mocks.findCachedPlaylistSummary,
  musicCacheScope: (origin: string, id: number) => `${origin}::user:${id}`,
  queryKeys: {
    playlists: { incomingInvitations: (scope: string) => ['invitations', scope] },
  },
  musicRepository: {
    getPlaylistSyncManifest: vi.fn(),
    seedRadio: vi.fn(),
  },
  musicQueries: {
    album: (id: string) => ({ queryKey: ['album', id] }),
    artist: (id: string) => ({ queryKey: ['artist', id] }),
    artistProfile: (id: string) => ({ queryKey: ['artistProfile', id] }),
    artistTop: (id: string) => ({ queryKey: ['artistTop', id] }),
    artistAlbums: (id: string) => ({ queryKey: ['artistAlbums', id] }),
    artistRelated: (id: string) => ({ queryKey: ['artistRelated', id] }),
    genreProfile: (id: string) => ({ queryKey: ['genreProfile', id] }),
    genreChart: (id: string) => ({ queryKey: ['genreChart', id] }),
    artistAbout: (name: string) => ({ queryKey: ['artistAbout', name] }),
    trackPlayCounts: () => ({ queryKey: ['trackPlayCounts'] }),
    personalArtistStats: (scope: string, id: string) => ({
      queryKey: ['personalArtistStats', scope, id],
    }),
    genre: (id: string) => ({ queryKey: ['genre', id] }),
    charts: () => ({ queryKey: ['charts'] }),
    genres: () => ({ queryKey: ['genres'] }),
    newReleases: () => ({ queryKey: ['newReleases'] }),
    playlists: (scope: string) => ({ queryKey: ['playlists', scope] }),
    publicPlaylists: (scope: string) => ({ queryKey: ['publicPlaylists', scope] }),
    playlist: (scope: string, id: number) => ({ queryKey: ['playlist', scope, id] }),
    likes: (scope: string) => ({ queryKey: ['likes', scope] }),
    stats: (scope: string) => ({ queryKey: ['stats', scope] }),
    following: (scope: string) => ({ queryKey: ['following', scope] }),
    savedAlbums: (scope: string) => ({ queryKey: ['savedAlbums', scope] }),
    track: (id: string) => ({ queryKey: ['track', id] }),
  },
}));
vi.mock('../player/controller', () => ({
  playTracks: mocks.playTracks,
  playTrackRow: mocks.playTrackRow,
  startRadio: mocks.startRadio,
  toggleShuffle: mocks.toggleShuffle,
}));

const sampleTrack: Track = {
  id: '101',
  title: 'Night Signal',
  artist: 'Solstice',
  artist_id: '7',
  artists: [{ id: '7', name: 'Solstice' }],
  album: 'Horizon',
  album_id: '55',
  cover: 'https://img.example.test/c.jpg',
  duration_sec: 210,
  preview_url: null,
  rank: 100,
  release_date: '2026-01-01',
};

function queryResult<T>(overrides: Record<string, unknown> = {}) {
  return {
    data: undefined as T | undefined,
    error: null,
    isPending: true,
    isFetching: true,
    isStale: false,
    fetchStatus: 'fetching' as const,
    refetch: vi.fn(async () => undefined),
    ...overrides,
  };
}

function resetState(values: unknown[] = []) {
  mocks.stateSlot = 0;
  mocks.stateValues = [...values];
  mocks.stateSetters = values.map((_, idx) =>
    vi.fn((next: unknown) => {
      mocks.stateValues[idx] =
        typeof next === 'function'
          ? (next as (prev: unknown) => unknown)(mocks.stateValues[idx])
          : next;
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  resetState();
  mocks.isFocused = true;
  mocks.onAir = null;
  mocks.reducedMotion = false;
  mocks.tvEnv = {
    isTv: false,
    contentWidth: 360,
    splitPrimaryRatio: 0.44,
    gridColumns: 2,
    gridGap: 14,
    cardSize: 148,
    contentPaddingHorizontal: 20,
    sectionGap: 28,
    overscan: { top: 0, right: 0, bottom: 0, left: 0 },
    typography: { label: { fontSize: 16 } },
  };
  mocks.useAuth.mockReturnValue({ user: { id: 7 } });
  mocks.useQueryClient.mockReturnValue({ fetchQuery: vi.fn() });
  mocks.useOfflineDownloads.mockReturnValue({
    hydrated: true,
    unavailable: false,
    playlists: {},
    tracks: {},
  });
  mocks.usePlaylistMutations.mockReturnValue({
    pending: false,
    error: null,
    resetErrors: vi.fn(),
    visibility: { mutate: vi.fn() },
    collaborative: { mutate: vi.fn() },
    update: { mutate: vi.fn(), reset: vi.fn(), isPending: false, error: null },
    removeTrack: { mutateAsync: vi.fn() },
    reorder: { mutate: vi.fn() },
    remove: { mutate: vi.fn(), reset: vi.fn(), isPending: false, error: null },
    leave: { mutate: vi.fn(), reset: vi.fn(), isPending: false, error: null },
  });
  mocks.usePlaylistEditForm.mockReturnValue({
    visible: false,
    open: vi.fn(),
    close: vi.fn(),
    submit: vi.fn(),
  });
  mocks.usePlaylistOffline.mockReturnValue({
    operation: null,
    failure: null,
    download: vi.fn(),
    remove: vi.fn(),
  });
  mocks.useCreatePlaylist.mockReturnValue({
    visible: false,
    open: vi.fn(),
    close: vi.fn(),
  });
  mocks.useArtistFollow.mockReturnValue({
    state: queryResult({ data: { '7': false }, isPending: false, isFetching: false, fetchStatus: 'idle' }),
    following: false,
    updating: false,
    toggle: vi.fn(),
  });
  mocks.useArtistSongSearch.mockReturnValue({
    input: '',
    setInput: vi.fn(),
    query: '',
    active: false,
    enabled: false,
    results: [],
    search: queryResult({ isPending: false, isFetching: false, fetchStatus: 'idle' }),
  });
  mocks.findCachedAlbumSummary.mockReturnValue(null);
  mocks.findCachedArtistSummary.mockReturnValue(null);
  mocks.findCachedGenre.mockReturnValue(null);
  mocks.findCachedPlaylistSummary.mockReturnValue(null);
  mocks.playTracks.mockResolvedValue(undefined);
  mocks.playTrackRow.mockResolvedValue('started-context');
  mocks.toggleShuffle.mockResolvedValue(true);
});

describe('LibraryScreen & PlaylistScreen modernization', () => {
  it('seeds PlaylistScreen hero immediately from cacheSeed instead of a blank page skeleton', () => {
    const seeded: PlaylistSummary = {
      id: 42,
      name: 'Late Night',
      description: 'Cached vibes',
      cover_url: '/covers/42.jpg',
      is_public: true,
      track_count: 4,
      owner_id: 7,
      owner_name: 'Logge',
      owner_avatar_url: null,
      is_collaborative: false,
      is_owner: true,
      is_collaborator: false,
      can_edit_tracks: true,
      collaborator_count: 0,
      is_blend: false,
      blend_members: [],
    };
    mocks.findCachedPlaylistSummary.mockReturnValue(seeded);
    mocks.useQuery
      .mockReturnValueOnce(queryResult({ isPending: false, isFetching: false, fetchStatus: 'idle' }))
      .mockReturnValueOnce(queryResult());

    const tree = PlaylistScreen({
      kind: 'playlist',
      playlistId: 42,
      name: 'Late Night',
      onDeleted: vi.fn(),
      onOpenAlbum: vi.fn(),
      onOpenArtist: vi.fn(),
    });

    expect(byTestId(tree, 'playlist-screen')).toBeDefined();
    const list = byTestId(tree, 'playlist-list');
    const header = list.props.ListHeaderComponent as React.ReactNode;
    const empty = list.props.ListEmptyComponent as React.ReactElement<{ testID: string }>;
    expect(byTestId(header, 'playlist-title').props.children).toBe('Late Night');
    expect(empty.type).toBe('TrackRowSkeleton');
    expect(empty.props.testID).toBe('playlist-loading');
    expect(queryByTestId(header, 'playlist-empty')).toBeNull();
  });

  it('renders a 16:9 side-by-side TV split on PlaylistScreen with playback controls only', () => {
    mocks.tvEnv = {
      ...mocks.tvEnv,
      isTv: true,
      contentWidth: 700,
      overscan: { top: 27, right: 48, bottom: 27, left: 48 },
    };
    const loadedPlaylist = queryResult({
      data: {
        id: 42,
        name: 'Late Night',
        description: null,
        cover_url: null,
        is_public: false,
        is_owner: true,
        owner_id: 7,
        owner_name: 'Logge',
        owner_avatar_url: null,
        is_collaborative: false,
        is_collaborator: false,
        can_edit_tracks: true,
        collaborators: [],
        collaborator_count: 0,
        is_blend: false,
        blend_members: [],
        revision: 0,
        tracks: [{ ...sampleTrack, playlist_entry_id: 9 }],
      },
      isPending: false,
      isFetching: false,
      fetchStatus: 'idle',
    });
    mocks.useQuery
      .mockReturnValueOnce(queryResult({ isPending: false, isFetching: false, fetchStatus: 'idle' }))
      .mockReturnValueOnce(loadedPlaylist);

    const tree = PlaylistScreen({
      kind: 'playlist',
      playlistId: 42,
      name: 'Late Night',
      onDeleted: vi.fn(),
      onOpenAlbum: vi.fn(),
      onOpenArtist: vi.fn(),
    });

    const screen = byTestId(tree, 'playlist-screen');
    expect(JSON.stringify(screen.props.style)).not.toContain('"paddingTop":27');
    expect(JSON.stringify(screen.props.style)).not.toContain('"paddingRight":48');
    const heroPane = byTestId(tree, 'playlist-tv-hero-pane');
    expect(heroPane.props.contentContainerStyle).toEqual({ paddingBottom: 96 });
    const tracksPane = byTestId(tree, 'playlist-tv-tracks-pane');
    expect(byTestId(tracksPane, 'playlist-list').props.removeClippedSubviews).toBe(false);
    expect(byTestId(heroPane, 'playlist-play-all').props.hasTVPreferredFocus).toBe(true);
    // No download, menu or editing on TV: not in the hero, not above or below the rows.
    const playlistList = byTestId(tracksPane, 'playlist-list');
    expect(playlistList.props.ListHeaderComponent).toBeNull();
    expect(playlistList.props.ListFooterComponent).toBeNull();
    for (const testID of ['playlist-download', 'playlist-actions', 'playlist-filter-sort-bar']) {
      expect(queryByTestId(heroPane, testID)).toBeNull();
    }
    // The track menu gets no remove-from-playlist authority on TV.
    const row = (playlistList.props.renderItem as (info: { item: unknown }) => React.ReactElement<{
      onOpenActions: () => void;
    }>)({ item: { track: { ...sampleTrack, playlist_entry_id: 9 }, sourceIndex: 0 } });
    row.props.onOpenActions();
    expect(showTrackActions).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: '101' }), expect.any(Function), undefined,
    );
    expect(mocks.useTvFocusReturn).toHaveBeenLastCalledWith({
      scope: 'playlist',
      active: true,
      enabled: true,
    });

    // Unfocused PlaylistScreen must not steal Android Back or TV preferred focus.
    resetState([null, null, true, false]);
    mocks.isFocused = false;
    mocks.useQuery
      .mockReturnValueOnce(queryResult({ isPending: false, isFetching: false, fetchStatus: 'idle' }))
      .mockReturnValueOnce(loadedPlaylist);
    const unfocused = PlaylistScreen({
      kind: 'playlist',
      playlistId: 42,
      name: 'Late Night',
      onDeleted: vi.fn(),
      onOpenAlbum: vi.fn(),
      onOpenArtist: vi.fn(),
    });
    expect(mocks.useBackHandler).toHaveBeenLastCalledWith(false, expect.any(Function));
    expect(byTestId(byTestId(unfocused, 'playlist-tv-hero-pane'), 'playlist-play-all').props.hasTVPreferredFocus)
      .toBeUndefined();
    expect(mocks.useTvFocusReturn).toHaveBeenLastCalledWith({
      scope: 'playlist',
      active: false,
      enabled: true,
    });
  });

  it('keeps PlaylistQueryGate loud on offline/error and wires BackHandler + RefreshControl hygiene + playTrackRow', () => {
    // 1. Offline/hard-error still blocks loudly even with a cache seed.
    mocks.findCachedPlaylistSummary.mockReturnValue({
      id: 42,
      name: 'Late Night',
      description: null,
      cover_url: null,
      is_public: false,
      track_count: 1,
      owner_id: 7,
      owner_name: null,
      owner_avatar_url: null,
      is_collaborative: false,
      is_owner: true,
      is_collaborator: false,
      can_edit_tracks: true,
      collaborator_count: 0,
      is_blend: false,
      blend_members: [],
    });
    mocks.useQuery
      .mockReturnValueOnce(queryResult({ isPending: false, isFetching: false, fetchStatus: 'idle' }))
      .mockReturnValueOnce(queryResult({ isPending: false, isFetching: false, fetchStatus: 'idle', error: new Error('500') }));

    const errored = PlaylistScreen({
      kind: 'playlist',
      playlistId: 42,
      name: 'Late Night',
      onDeleted: vi.fn(),
      onOpenAlbum: vi.fn(),
      onOpenArtist: vi.fn(),
    });
    expect(byTestId(errored, 'playlist-error')).toBeDefined();

    // 2. Loaded playlist: background refetch does NOT drop RefreshControl; Back exits reorder; row tap uses playTrackRow.
    resetState([null, null, true, false]); // runtimeError, sheet, reordering=true, manualRefreshing=false
    mocks.useQuery
      .mockReturnValueOnce(queryResult({ isPending: false, isFetching: false, fetchStatus: 'idle' }))
      .mockReturnValueOnce(queryResult({
        data: {
          id: 42,
          name: 'Late Night',
          description: null,
          cover_url: null,
          is_public: false,
          is_owner: true,
          owner_id: 7,
          owner_name: 'Logge',
          owner_avatar_url: null,
          is_collaborative: false,
          is_collaborator: false,
          can_edit_tracks: true,
          collaborators: [],
          collaborator_count: 0,
          is_blend: false,
          blend_members: [],
          revision: 0,
          tracks: [{ ...sampleTrack, playlist_entry_id: 9 }],
        },
        isPending: false,
        isFetching: true,
        fetchStatus: 'fetching',
      }));

    const loaded = PlaylistScreen({
      kind: 'playlist',
      playlistId: 42,
      name: 'Late Night',
      onDeleted: vi.fn(),
      onOpenAlbum: vi.fn(),
      onOpenArtist: vi.fn(),
    });
    const list = byTestId(loaded, 'playlist-list');
    expect(list.props.refreshing).toBe(false);
    expect(list.props.initialNumToRender).toBe(12);
    expect(list.props.removeClippedSubviews).toBe(false);

    // Back handler is enabled while reordering and resets reordering to false.
    expect(mocks.useBackHandler).toHaveBeenLastCalledWith(true, expect.any(Function));
    const backFn = mocks.useBackHandler.mock.calls.at(-1)?.[1] as () => boolean;
    expect(backFn()).toBe(true);
    expect(mocks.stateSetters[2]).toHaveBeenCalledWith(false);

    // Row play delegates to playTrackRow.
    const row = (
      list.props.renderItem as (info: {
        item: { track: Track; sourceIndex: number };
        index: number;
      }) => React.ReactElement
    )({
      item: { track: sampleTrack, sourceIndex: 0 },
      index: 0,
    });
    (row.props as { onPlay: () => void }).onPlay();
    expect(mocks.playTrackRow).toHaveBeenCalledOnce();
  });

  it('feeds saved albums into the Library list, opens them and refreshes them on pull', () => {
    resetState(['albums', null, false, null]);
    const settled = queryResult({ data: [], isPending: false, isFetching: false, fetchStatus: 'idle' });
    const savedAlbum = {
      id: '55',
      title: 'Horizon',
      artist: 'Solstice',
      artist_id: '7',
      cover: '',
      release_date: '2026-01-01',
      track_count: 1,
      saved_at: '2026-12-01T10:00:00',
    };
    const albums = queryResult({
      data: [savedAlbum],
      isPending: false,
      isFetching: false,
      fetchStatus: 'idle',
    });
    mocks.useQuery
      .mockReturnValueOnce(settled)
      .mockReturnValueOnce(settled)
      .mockReturnValueOnce(queryResult({ data: { recent: [] }, isPending: false, isFetching: false, fetchStatus: 'idle' }))
      .mockReturnValueOnce(settled)
      .mockReturnValueOnce(albums);
    const onOpenAlbum = vi.fn();
    const invalidateQueries = vi.fn(async () => undefined);
    mocks.useQueryClient.mockReturnValue({ fetchQuery: vi.fn(), invalidateQueries });

    const tree = LibraryScreen({
      onOpenPlaylist: vi.fn(),
      onOpenAlbum,
      onOpenArtist: vi.fn(),
      onOpenFolder: vi.fn(),
      onOpenHistory: vi.fn(),
    });
    expect(mocks.useQuery).toHaveBeenCalledWith({
      queryKey: ['savedAlbums', 'https://music.example.test::user:7'],
    });
    const list = (tree.props.children as React.ReactElement<{ children: React.ReactElement[] }>)
      .props.children[0] as React.ReactElement<Record<string, unknown>>;
    expect(list.props.filter).toBe('albums');
    expect((list.props.collections as { savedAlbums: unknown[] }).savedAlbums).toEqual([savedAlbum]);
    expect((list.props.presentations as { albums: Record<string, unknown> }).albums).toMatchObject({
      title: libraryStrings.library.savedAlbums,
      emptyText: libraryStrings.library.noAlbums,
      emptyHint: libraryStrings.library.noAlbumsHint,
    });

    const row = (list.props.renderItem as (item: unknown) => React.ReactElement<Record<string, unknown>>)({
      kind: 'saved-album',
      album: savedAlbum,
    });
    expect(row.props).toMatchObject({ album: savedAlbum, onOpenAlbum });

    (list.props.onRefresh as () => void)();
    expect(albums.refetch).toHaveBeenCalledOnce();
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['invitations', 'https://music.example.test::user:7'],
      exact: true,
    });
  });

  it('wires Android Back to reset Library filter and isolates RefreshControl from background Like refetches', () => {
    resetState(['liked', null, false, null]); // filter='liked', runtimeError, manualRefreshing=false, recentPlaybackIndex
    const fetchingLikes = queryResult({
      data: [sampleTrack],
      isPending: false,
      isFetching: true,
      fetchStatus: 'fetching',
    });
    const settled = queryResult({ data: [], isPending: false, isFetching: false, fetchStatus: 'idle' });
    mocks.useQuery
      .mockReturnValueOnce(settled)
      .mockReturnValueOnce(fetchingLikes)
      .mockReturnValueOnce(queryResult({ data: { recent: [] }, isPending: false, isFetching: false, fetchStatus: 'idle' }))
      .mockReturnValueOnce(settled)
      .mockReturnValueOnce(settled);

    const onOpenHistory = vi.fn();
    const tree = LibraryScreen({
      onOpenPlaylist: vi.fn(),
      onOpenAlbum: vi.fn(),
      onOpenArtist: vi.fn(),
      onOpenFolder: vi.fn(),
      onOpenHistory,
    });

    // Background likes refetch must NOT activate RefreshControl.
    const list = (tree.props.children as React.ReactElement<{ children: React.ReactElement[] }>).props.children[0];
    expect((list.props as { refreshing: boolean }).refreshing).toBe(false);

    // "Alle anzeigen" on "Zuletzt gehört" opens the listening history; other sections filter.
    const onShowSection = (list.props as { onShowSection: (id: string) => void }).onShowSection;
    onShowSection('recent');
    expect(onOpenHistory).toHaveBeenCalledOnce();
    expect(mocks.stateSetters[0]).not.toHaveBeenCalled();
    onShowSection('playlists');
    expect(mocks.stateSetters[0]).toHaveBeenCalledExactlyOnceWith('playlists');
    expect(onOpenHistory).toHaveBeenCalledOnce();
    mocks.stateSetters[0].mockClear();

    // Android Back resets filter !== 'all' back to 'all' while focused.
    expect(mocks.useBackHandler).toHaveBeenLastCalledWith(true, expect.any(Function));
    const backFn = mocks.useBackHandler.mock.calls.at(-1)?.[1] as () => boolean;
    expect(backFn()).toBe(true);
    expect(mocks.stateSetters[0]).toHaveBeenCalledWith('all');

    // Unfocused LibraryScreen stays mounted across tabs and must NOT hijack Android Back.
    resetState(['liked', null, false, null]);
    mocks.isFocused = false;
    mocks.useQuery
      .mockReturnValueOnce(settled)
      .mockReturnValueOnce(fetchingLikes)
      .mockReturnValueOnce(queryResult({ data: { recent: [] }, isPending: false, isFetching: false, fetchStatus: 'idle' }))
      .mockReturnValueOnce(settled)
      .mockReturnValueOnce(settled);
    LibraryScreen({
      onOpenPlaylist: vi.fn(),
      onOpenAlbum: vi.fn(),
      onOpenArtist: vi.fn(),
      onOpenFolder: vi.fn(),
      onOpenHistory: vi.fn(),
    });
    expect(mocks.useBackHandler).toHaveBeenLastCalledWith(false, expect.any(Function));
    expect(mocks.useTvFocusReturn).toHaveBeenLastCalledWith({
      scope: 'library',
      active: false,
      enabled: false,
    });

    // TV Library caps horizontal playlist/artist cards at 2 columns so titles stay readable at 10 feet.
    resetState(['all', null, false, null]);
    mocks.isFocused = true;
    mocks.tvEnv = { ...mocks.tvEnv, isTv: true, contentWidth: 652, gridColumns: 3 };
    mocks.useQuery
      .mockReturnValueOnce(settled)
      .mockReturnValueOnce(fetchingLikes)
      .mockReturnValueOnce(queryResult({ data: { recent: [] }, isPending: false, isFetching: false, fetchStatus: 'idle' }))
      .mockReturnValueOnce(settled)
      .mockReturnValueOnce(settled);
    const tvLibrary = LibraryScreen({
      onOpenPlaylist: vi.fn(),
      onOpenAlbum: vi.fn(),
      onOpenArtist: vi.fn(),
      onOpenFolder: vi.fn(),
      onOpenHistory: vi.fn(),
    });
    const tvList = (tvLibrary.props.children as React.ReactElement<{ children: React.ReactElement[] }>).props.children[0];
    expect((tvList.props as { gridColumns: number }).gridColumns).toBe(2);

    // TV trims: no create button, invitations or filter chips above the list.
    const tvProps = tvList.props as {
      tvMode: boolean;
      header: React.ReactElement<{ children: unknown[] }>;
      renderItem: (item: unknown, firstOnTv?: boolean) => React.ReactElement;
    };
    expect(tvProps.tvMode).toBe(true);
    const [title, invitations, filters] = tvProps.header.props.children;
    expect(
      (title as React.ReactElement<{ action: React.ReactElement<{ children: unknown[] }> }>)
        .props.action.props.children[0],
    ).toBeNull();
    expect(invitations).toBeNull();
    expect(filters).toBeNull();

    // The first row asks for D-pad focus until it has had it once.
    const followingRow = { kind: 'following-row', artists: [{ id: '1', name: 'A', picture: '' }] };
    const entry = () =>
      elements(tvProps.renderItem(followingRow, true))
        .find((element) => element.props.artist !== undefined)!.props;
    expect(entry().hasTVPreferredFocus).toBe(true);
    (entry().onFocus as () => void)();
    expect(entry().hasTVPreferredFocus).toBeUndefined();
  });
});

describe('Album, Artist, Genre, and Discover modernization', () => {
  it('seeds AlbumScreen hero instantly from cacheSeed and exposes Shuffle + playTrackRow when loaded', () => {
    const cachedAlbum: AlbumSummary = {
      id: '55',
      title: 'Horizon',
      artist: 'Solstice',
      cover: 'https://img.example.test/h.jpg',
      release_date: '2026-01-01',
    };
    mocks.findCachedAlbumSummary.mockReturnValue(cachedAlbum);
    mocks.useQuery.mockReturnValueOnce(queryResult());

    const loadingTree = AlbumScreen({
      albumId: '55',
      onOpenAlbum: vi.fn(),
      onOpenArtist: vi.fn(),
    });
    const loadingPage = loadingTree.props.children as React.ReactElement<Record<string, unknown>>;
    expect(loadingPage.type).toBe('CatalogCollectionPage');
    expect(byTestId(loadingPage.props.hero as React.ReactNode, 'album-title').props.children).toBe('Horizon');
    expect((loadingPage.props.empty as React.ReactElement<{ testID: string }>).props.testID).toBe('album-loading');

    // Loaded album exposes shuffle and uses playTrackRow on track row taps.
    resetState();
    const detail: AlbumDetail = {
      id: '55',
      title: 'Horizon',
      artist: 'Solstice',
      artist_id: '7',
      cover: 'https://img.example.test/h.jpg',
      release_date: '2026-01-01',
      nb_tracks: 1,
      tracks: [sampleTrack],
    };
    mocks.useQuery.mockReturnValueOnce(queryResult({
      data: detail,
      isPending: false,
      isFetching: false,
      fetchStatus: 'idle',
    }));

    const loadedTree = AlbumScreen({
      albumId: '55',
      onOpenAlbum: vi.fn(),
      onOpenArtist: vi.fn(),
    });
    const loadedPage = loadedTree.props.children as React.ReactElement<Record<string, unknown>>;
    expect(loadedPage.props.bottomInset).toBe(96);
    const shuffleBtn = byTestId(loadedPage.props.hero as React.ReactNode, 'album-shuffle');
    (shuffleBtn.props.onPress as () => void)();
    expect(mocks.playTracks).toHaveBeenCalledOnce();

    // Artist link FocusRingOverlay controller stays stable across re-renders.
    const firstArtistLink = byTestId(loadedPage.props.hero as React.ReactNode, 'album-artist-7');
    const firstController = (firstArtistLink.props.children as React.ReactElement<{ controller: unknown }>[])[1].props.controller;
    mocks.stateSlot = 0;
    mocks.useQuery.mockReturnValueOnce(queryResult({
      data: detail,
      isPending: false,
      isFetching: false,
      fetchStatus: 'idle',
    }));
    const rerendered = AlbumScreen({
      albumId: '55',
      onOpenAlbum: vi.fn(),
      onOpenArtist: vi.fn(),
    });
    const secondPage = rerendered.props.children as React.ReactElement<Record<string, unknown>>;
    const secondArtistLink = byTestId(secondPage.props.hero as React.ReactNode, 'album-artist-7');
    const secondController = (secondArtistLink.props.children as React.ReactElement<{ controller: unknown }>[])[1].props.controller;
    expect(secondController).toBe(firstController);

    const row = (loadedPage.props.renderTrack as (t: Track, idx: number) => React.ReactElement)(
      sampleTrack,
      0,
    );
    (row.props as { onPress: () => void }).onPress();
    expect(mocks.playTrackRow).toHaveBeenCalledOnce();
  });

  it('puts the album save toggle next to share and shows its failure as a visible error', () => {
    const detail: AlbumDetail = {
      id: '55',
      title: 'Horizon',
      artist: 'Solstice',
      artist_id: '7',
      cover: '',
      release_date: '2026-01-01',
      nb_tracks: 1,
      tracks: [sampleTrack],
    };
    const loaded = () => queryResult({
      data: detail,
      isPending: false,
      isFetching: false,
      fetchStatus: 'idle',
    });
    const render = () => {
      mocks.stateSlot = 0;
      mocks.useQuery.mockReturnValueOnce(loaded());
      const tree = AlbumScreen({ albumId: '55', onOpenAlbum: vi.fn(), onOpenArtist: vi.fn() });
      return tree.props.children as React.ReactElement<Record<string, unknown>>;
    };

    const page = render();
    const hero = page.props.hero as React.ReactNode;
    const actions = elements(hero).filter(
      (element) =>
        (element.props.testID === 'album-share' && typeof element.type === 'string')
        || element.type === 'AlbumSaveButton',
    );
    expect(actions.map((element) => element.props.testID ?? element.type)).toEqual([
      'album-share',
      'AlbumSaveButton',
    ]);
    const saveButton = actions[1];
    expect(saveButton.props).toMatchObject({
      scope: 'https://music.example.test::user:7',
      albumId: '55',
      detail,
    });
    expect(queryByTestId(page.props.status as React.ReactNode, 'album-runtime-error')).toBeNull();

    (saveButton.props.onResult as (message: string | null) => void)(
      catalogStrings.album.saveFailed,
    );
    const failed = render();
    const error = byTestId(failed.props.status as React.ReactNode, 'album-runtime-error');
    expect(textContent(error)).toContain(catalogStrings.album.saveFailed);

    // A later successful toggle clears the notice again.
    const retried = elements(failed.props.hero as React.ReactNode)
      .find((element) => element.type === 'AlbumSaveButton');
    (retried?.props.onResult as (message: string | null) => void)(null);
    expect(queryByTestId(render().props.status as React.ReactNode, 'album-runtime-error'))
      .toBeNull();
  });

  it('seeds ArtistScreen hero instantly from cacheSeed and renders TV side-by-side layout when loaded', () => {
    const cachedArtist: ArtistSummary = {
      id: '7',
      name: 'Solstice',
      picture: 'https://img.example.test/artist.jpg',
    };
    mocks.findCachedArtistSummary.mockReturnValue(cachedArtist);
    mocks.useQuery.mockReturnValue(queryResult());

    const loadingTree = ArtistScreen({
      artistId: '7',
      onOpenAlbum: vi.fn(),
      onOpenArtist: vi.fn(),
    });
    const phoneList = byTestId(loadingTree, 'artist-screen').props.children as React.ReactElement<Record<string, React.ReactNode>>;
    expect(byTestId(phoneList.props.header, 'artist-title').props.children).toBe('Solstice');
    const popularHeader = phoneList.props.popularHeader as React.ReactElement<{ hasData: boolean }>;
    expect(popularHeader.props.hasData).toBe(false);

    // TV split pane when loaded — uses bottomInset and avoids double TV overscan.
    resetState();
    mocks.tvEnv = {
      ...mocks.tvEnv,
      isTv: true,
      contentWidth: 700,
      overscan: { top: 27, right: 48, bottom: 27, left: 48 },
    };
    const detail: ArtistDetail = {
      id: '7',
      name: 'Solstice',
      picture: 'https://img.example.test/artist.jpg',
      fans: 500,
      albums_count: 2,
      top: [sampleTrack],
      albums: [],
      related: [],
    };
    const loaded = (data: unknown) => queryResult({ data, isPending: false, isFetching: false, fetchStatus: 'idle' });
    mocks.useQuery.mockReturnValueOnce(loaded(detail)).mockReturnValueOnce(loaded(detail.top))
      .mockReturnValueOnce(queryResult()).mockReturnValueOnce(queryResult({ error: new Error('related HTTP 503') }))
      .mockReturnValueOnce(queryResult()).mockReturnValueOnce(loaded([])).mockReturnValueOnce(loaded({}));

    const tvTree = ArtistScreen({
      artistId: '7',
      onOpenAlbum: vi.fn(),
      onOpenArtist: vi.fn(),
    });
    const artistScreen = byTestId(tvTree, 'artist-screen');
    expect(JSON.stringify(artistScreen.props.style)).not.toContain('"paddingTop":27');
    expect(byTestId(tvTree, 'artist-tv-hero-pane').props.contentContainerStyle).toEqual({ paddingBottom: 96 });
    const tracksPane = byTestId(tvTree, 'artist-tv-tracks-pane');
    expect((tracksPane.props.children as React.ReactElement<Record<string, unknown>>).props.contentPaddingBottom)
      .toBeUndefined();
    expect(byTestId(tvTree, 'artist-shuffle')).toBeDefined();
    const props = (tracksPane.props.children as React.ReactElement<{ popularTracks: Track[] }>).props;
    expect(props.popularTracks).toEqual([sampleTrack]);

    // TV is for playing: no song search, no biography, no personal stats, and no request for them.
    const tvList = tracksPane.props.children as React.ReactElement<{
      header: unknown;
      searchHeader: unknown;
      footer: React.ReactElement<{ about: unknown }>;
    }>;
    expect(tvList.props.header).toBeNull();
    expect(tvList.props.searchHeader).toBeNull();
    expect(tvList.props.footer.props.about).toBeNull();
    for (const key of ['artistAbout', 'personalArtistStats']) {
      const calls = mocks.useQuery.mock.calls
        .map(([options]) => options as { queryKey: string[]; enabled?: boolean })
        .filter((options) => options.queryKey[0] === key);
      expect(calls.at(-1)?.enabled).toBe(false);
    }
  });

  it('leaves only Save beside Play and Shuffle on the TV album page', () => {
    mocks.tvEnv = { ...mocks.tvEnv, isTv: true, contentWidth: 700 };
    const detail: AlbumDetail = {
      id: '55',
      title: 'Horizon',
      artist: 'Solstice',
      artist_id: '7',
      cover: 'https://img.example.test/h.jpg',
      release_date: '2026-01-01',
      nb_tracks: 1,
      tracks: [sampleTrack],
    };
    mocks.useQuery.mockReturnValue(queryResult({
      data: detail, isPending: false, isFetching: false, fetchStatus: 'idle',
    }));

    const tree = AlbumScreen({ albumId: '55', onOpenAlbum: vi.fn(), onOpenArtist: vi.fn() });
    const page = tree.props.children as React.ReactElement<{ hero: React.ReactElement<{
      actions: React.ReactNode;
      play: { hasTVPreferredFocus?: boolean };
    }> }>;
    const { actions, play } = page.props.hero.props;
    const shown = elements(actions);

    expect(shown.some((element) => element.type === 'AlbumSaveButton')).toBe(true);
    expect(shown.some((element) => element.type === 'AlbumPinButton')).toBe(false);
    expect(shown.map((element) => element.props.testID)).not.toContain('album-download');
    expect(shown.map((element) => element.props.testID)).not.toContain('album-share');
    expect(play.hasTVPreferredFocus).toBe(true);
  });

  it('hides „Du & {Name}" for a never-played artist and shows a retryable notice on failure', () => {
    mocks.findCachedArtistSummary.mockReturnValue({ id: '7', name: 'Solstice', picture: '' });
    const personal = { current: queryResult() as ReturnType<typeof queryResult> };
    mocks.useQuery.mockImplementation((options: { queryKey: readonly unknown[] }) => (
      options.queryKey[0] === 'personalArtistStats' ? personal.current : queryResult()
    ));
    const header = () => {
      resetState();
      const tree = ArtistScreen({ artistId: '7', onOpenAlbum: vi.fn(), onOpenArtist: vi.fn() });
      const list = byTestId(tree, 'artist-screen').props.children as React.ReactElement<Record<string, React.ReactNode>>;
      return list.props.header;
    };

    personal.current = queryResult({
      data: {
        artistId: '7', playCount: 0, listeningSec: 0,
        firstPlayedAt: null, lastPlayedAt: null, topTracks: [],
      },
      isPending: false, isFetching: false, fetchStatus: 'idle',
    });
    expect(queryByTestId(header(), 'artist-personal-stats')).toBeNull();
    expect(mocks.useQuery).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: ['personalArtistStats', expect.any(String), '7'] }),
    );

    const refetch = vi.fn(async () => undefined);
    personal.current = queryResult({
      error: new Error('HTTP 503'), isPending: false, isFetching: false, fetchStatus: 'idle', refetch,
    });
    const failed = header();
    expect(textContent(failed)).toContain(catalogStrings.artist.personal.failed);
    const retry = elements(failed).find(
      (element) => element.props.testID === 'artist-personal-stats-retry'
        && typeof element.props.onRetry === 'function',
    );
    (retry?.props.onRetry as () => void)();
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('seeds GenreScreen compact hero instantly from cacheSeed and preserves bottomInset on TV', () => {
    const cachedGenre: Genre = {
      id: '132',
      name: 'Pop',
      picture: 'https://img.example.test/pop.jpg',
    };
    mocks.findCachedGenre.mockReturnValue(cachedGenre);
    mocks.useQuery.mockReturnValue(queryResult());

    const tree = GenreScreen({
      genreId: '132',
      onOpenAlbum: vi.fn(),
      onOpenArtist: vi.fn(),
    });
    const list = byTestId(tree, 'genre-screen').props.children as React.ReactElement<Record<string, unknown>>;
    expect(byTestId(list.props.header as React.ReactNode, 'genre-title').props.children).toBe('Pop');
    const parts = (list.props.header as React.ReactElement<{ children: React.ReactElement[] }>).props.children;
    expect(parts[1].props).toMatchObject({ id: 'genre-tracks', hasData: false, isPending: true });

    // TV split uses bottomInset and delegates CatalogTrackList inset to useBottomInset.
    resetState();
    mocks.tvEnv = {
      ...mocks.tvEnv,
      isTv: true,
      contentWidth: 700,
      overscan: { top: 27, right: 48, bottom: 27, left: 48 },
    };
    mocks.useQuery.mockReturnValue(queryResult());
    const tvTree = GenreScreen({
      genreId: '132',
      onOpenAlbum: vi.fn(),
      onOpenArtist: vi.fn(),
    });
    expect(JSON.stringify(byTestId(tvTree, 'genre-screen').props.style)).not.toContain('"paddingTop":27');
    expect(byTestId(tvTree, 'genre-tv-hero-pane').props.contentContainerStyle).toEqual({ paddingBottom: 96 });
    const tvTracksPane = byTestId(tvTree, 'genre-tv-tracks-pane');
    expect((tvTracksPane.props.children as React.ReactElement<Record<string, unknown>>).props.contentPaddingBottom)
      .toBeUndefined();
    // Stacked hero on TV: the title is a page header below the cover, not squeezed beside it.
    const genreHeroPane = byTestId(tvTree, 'genre-tv-hero-pane');
    expect(byTestId(genreHeroPane, 'genre-title').props.accessibilityRole).toBe('header');
    expect(byTestId(byTestId(genreHeroPane, 'catalog-hero-tv-action-row'), 'genre-play-all')).toBeDefined();
  });

  it('renders Entdecken as personal and mood radios, the catalog shelves, then genre radios', () => {
    const settledList = queryResult({ data: [], isPending: false, isFetching: false, fetchStatus: 'idle' });
    // charts, releases (useReleasesSnapshot), ownPlaylists, communityPlaylists
    mocks.useQuery
      .mockReturnValueOnce(settledList)
      .mockReturnValueOnce(settledList)
      .mockReturnValueOnce(settledList)
      .mockReturnValueOnce(settledList);

    const tree = DiscoverScreen({
      onOpenAlbum: vi.fn(),
      onOpenArtist: vi.fn(),
      onOpenPlaylist: vi.fn(),
    });
    expect(mocks.useQuery).toHaveBeenCalledTimes(4);
    const shelfOrder = [
      'radio-section-personal',
      'radio-section-moods',
      'catalog-section-charts',
      'catalog-section-new-releases',
      'catalog-section-playlists',
      'radio-section-genres',
    ];
    const ids = elements(tree)
      .filter((element) => typeof element.type !== 'function')
      .map((element) => element.props.testID);
    expect(ids.filter((id) => shelfOrder.includes(id as string))).toEqual(shelfOrder);
    // The radio shelves render real bodies from the hook's state, not a blank shelf.
    expect(queryByTestId(tree, 'radio-section-personal-empty')).not.toBeNull();
    expect(queryByTestId(tree, 'radio-genre-list')).not.toBeNull();
    expect(queryByTestId(tree, 'radio-genre-132')).not.toBeNull();
    // Nothing is on air, so the live line under the title stays away.
    expect(queryByTestId(tree, 'radio-on-air')).toBeNull();
    expect(queryByTestId(tree, 'discover-shortcuts')).toBeNull();
    expect(queryByTestId(tree, 'discover-jump-charts')).toBeNull();
    expect(queryByTestId(tree, 'catalog-section-genres')).toBeNull();
    expect(queryByTestId(tree, 'discover-genre-grid')).toBeNull();
  });

  it('names the on-air radio under the Entdecken title', () => {
    mocks.useQuery.mockReturnValue(
      queryResult({ data: [], isPending: false, isFetching: false, fetchStatus: 'idle' }),
    );
    mocks.onAir = { id: 'genre:132', label: 'Pop-Radio', playing: true };
    const tree = DiscoverScreen({
      onOpenAlbum: vi.fn(),
      onOpenArtist: vi.fn(),
      onOpenPlaylist: vi.fn(),
    });
    const ids = elements(tree).map((element) => element.props.testID);
    expect(ids.indexOf('radio-on-air')).toBeGreaterThan(ids.indexOf('discover-title'));
    expect(ids.indexOf('radio-on-air')).toBeLessThan(ids.indexOf('radio-section-personal'));
    expect(byTestId(tree, 'radio-genre-132').props.onAir).toBe(true);
  });

  it('shows a failed chart start under the Charts shelf, not at the top of Entdecken', () => {
    mocks.useQuery.mockReturnValue(
      queryResult({ data: [], isPending: false, isFetching: false, fetchStatus: 'idle' }),
    );
    // DiscoverScreen state slots: runtimeError, manualRefreshing.
    resetState(['Wiedergabe fehlgeschlagen', false]);
    const tree = DiscoverScreen({
      onOpenAlbum: vi.fn(),
      onOpenArtist: vi.fn(),
      onOpenPlaylist: vi.fn(),
    });
    const ids = elements(tree)
      .filter((element) => typeof element.type !== 'function')
      .map((element) => element.props.testID);
    const error = ids.indexOf('discover-runtime-error');
    expect(error).toBeGreaterThan(ids.indexOf('catalog-section-charts'));
    expect(error).toBeLessThan(ids.indexOf('catalog-section-new-releases'));
    expect(error).toBeGreaterThan(ids.indexOf('radio-section-moods'));
    expect(textContent(byTestId(tree, 'discover-runtime-error'))).toContain('Wiedergabe fehlgeschlagen');
  });

  it('gates PartyScreen BackHandler on isFocused and applies bottomInset without double overscan on PartyScreen and DiscoverScreen (with its radio shelves) TV layouts', () => {
    mocks.tvEnv = {
      ...mocks.tvEnv,
      isTv: true,
      contentWidth: 700,
      overscan: { top: 27, right: 48, bottom: 27, left: 48 },
    };
    resetState([{ query: 'daft', results: [], loading: false, error: null }, null, null, null, false, false]);
    mocks.isFocused = false;
    const partyTree = PartyScreen({ code: 'ABCD', onClose: vi.fn() });
    expect(mocks.useBackHandler).toHaveBeenLastCalledWith(false, expect.any(Function));
    expect(mocks.useTvFocusReturn).toHaveBeenLastCalledWith({
      scope: 'party',
      active: false,
      enabled: true,
    });
    expect(JSON.stringify(byTestId(partyTree, 'party-screen').props.style)).not.toContain('"paddingTop":27');
    expect(byTestId(partyTree, 'party-screen').props.contentContainerStyle).toEqual({ paddingBottom: 96 });

    resetState();
    mocks.isFocused = true;
    const discoverTree = DiscoverScreen({
      onOpenAlbum: vi.fn(),
      onOpenArtist: vi.fn(),
      onOpenPlaylist: vi.fn(),
    });
    expect(mocks.useTvFocusReturn).toHaveBeenLastCalledWith({
      scope: 'discover',
      active: true,
      enabled: true,
    });
    const discoverScroll = byTestId(discoverTree, 'discover-scroll');
    expect(JSON.stringify(discoverScroll.props.contentContainerStyle)).not.toContain('"paddingTop":27');
    expect(discoverScroll.props.contentContainerStyle).toEqual([
      expect.any(Object),
      { gap: 28, paddingBottom: 96 },
    ]);
  });
});
