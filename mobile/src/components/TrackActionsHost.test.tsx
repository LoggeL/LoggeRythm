import type React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '../api/types';
import { strings } from '../localization';
import { wave2Strings } from '../localization/wave2Strings';
import TrackActionsHost from './TrackActionsHost';
import type { TrackActionRequest } from './trackActions';

interface PlaylistMutationOptions {
  mutationKey?: readonly unknown[];
  onSuccess: (result: unknown, variables: unknown) => unknown;
  onSettled: (result: unknown, error: unknown, variables: unknown) => unknown;
}

const mocks = vi.hoisted(() => ({
  request: null as TrackActionRequest | null,
  user: { id: 7 } as { id: number } | null,
  isTv: false,
  addPending: false,
  createPending: false,
  dismissTrackActions: vi.fn(),
  addMutate: vi.fn(),
  mutations: [] as PlaylistMutationOptions[],
  invalidatePlaylistCaches: vi.fn((..._target: unknown[]): Promise<void> => Promise.resolve()),
  refreshBrowseTree: vi.fn((_change: string): Promise<void> => Promise.resolve()),
  addToPlaylist: vi.fn(async () => undefined),
  checkPlaylistAddDuplicates: vi.fn(),
  pushCheckpoint: vi.fn(),
  popAndRestore: vi.fn(),
  openTrackAlbum: vi.fn(() => 'opened'),
  openTrackArtist: vi.fn(() => 'opened'),
  openTrackRadio: vi.fn(() => 'opened'),
  stateSlots: [] as unknown[],
  refSlots: [] as { current: unknown }[],
  stateCursor: 0,
  refCursor: 0,
  effects: [] as (() => void | (() => void))[],
  hideItem: vi.fn(async (_target: unknown) => undefined),
  unhideItem: vi.fn(async (_kind: string, _id: string) => undefined),
  invalidateAfterHiddenChange: vi.fn(async (_client: unknown, _scope: string) => undefined),
  refreshAutoBrowseAfterHiddenChange: vi.fn(async () => undefined),
  queue: { items: [] as unknown[], activeIndex: null as number | null },
  next: vi.fn(),
  trackStats: { data: undefined as unknown, error: null as unknown },
  trackStatsOptions: [] as { queryKey: readonly unknown[]; enabled?: boolean }[],
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    default: actual,
    useState: <T,>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] => {
      const index = mocks.stateCursor++;
      if (!(index in mocks.stateSlots)) {
        mocks.stateSlots[index] = typeof initial === 'function'
          ? (initial as () => T)()
          : initial;
      }
      const setter = (next: T | ((prev: T) => T)) => {
        mocks.stateSlots[index] = typeof next === 'function'
          ? (next as (prev: T) => T)(mocks.stateSlots[index] as T)
          : next;
      };
      return [mocks.stateSlots[index] as T, setter];
    },
    useRef: <T,>(initial: T) => {
      const index = mocks.refCursor++;
      if (!(index in mocks.refSlots)) {
        mocks.refSlots[index] = { current: initial };
      }
      return mocks.refSlots[index] as { current: T };
    },
    useEffect: (effect: () => void | (() => void)) => {
      mocks.effects.push(effect);
    },
    useSyncExternalStore: () => mocks.request,
  };
});

vi.mock('react-native', () => ({
  AccessibilityInfo: { announceForAccessibility: vi.fn() },
  ScrollView: 'ScrollView',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  View: 'View',
}));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({}),
  useQuery: (options: { queryKey: readonly unknown[]; enabled?: boolean }) => options.queryKey[0] === 'personalTrackStats' ? (
    mocks.trackStatsOptions.push(options),
    {
      data: options.enabled === false ? undefined : mocks.trackStats.data,
      error: options.enabled === false ? null : mocks.trackStats.error,
      isFetching: false,
      refetch: vi.fn(),
    }
  ) : ({
    data: [
      {
        id: 10,
        name: 'Roadtrip',
        description: null,
        cover_url: null,
        is_public: false,
        track_count: 5,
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
      },
      {
        id: 11,
        name: 'WG-Küche',
        description: null,
        cover_url: null,
        is_public: false,
        track_count: 3,
        owner_id: 2,
        owner_name: 'Jule',
        owner_avatar_url: null,
        is_collaborative: true,
        is_owner: false,
        is_collaborator: true,
        can_edit_tracks: true,
        collaborator_count: 2,
        is_blend: false,
        blend_members: [],
      },
      {
        id: 12,
        name: 'Paused Shared',
        description: null,
        cover_url: null,
        is_public: false,
        track_count: 4,
        owner_id: 3,
        owner_name: 'Tariq',
        owner_avatar_url: null,
        is_collaborative: false,
        is_owner: false,
        is_collaborator: true,
        can_edit_tracks: false,
        collaborator_count: 1,
        is_blend: false,
        blend_members: [],
      },
    ],
    isPending: false,
    isFetching: false,
    isStale: false,
    fetchStatus: 'idle',
    error: null,
    refetch: vi.fn(),
  }),
  useMutation: (options: PlaylistMutationOptions) => ({
    ...(mocks.mutations.push(options), {}),
    isPending: options.mutationKey?.[4] === 'create-with-track'
      ? mocks.createPending
      : mocks.addPending,
    variables: undefined,
    mutate: mocks.addMutate,
    reset: vi.fn(),
  }),
}));

vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock('../config', () => ({ getCurrentApiBase: () => 'https://music.example.test' }));
vi.mock('../data', () => ({
  createPlaylistWithTrack: vi.fn(),
  invalidatePlaylistCaches: mocks.invalidatePlaylistCaches,
  musicCacheScope: (_origin: string, userId: number) => `account-${userId}`,
  musicMutations: { addToPlaylist: () => ({ mutationKey: ['add-to-playlist'] }) },
  musicQueries: {
    playlists: () => ({ queryKey: ['playlists'] }),
    personalTrackStats: (scope: string, id: string) => ({
      queryKey: ['personalTrackStats', scope, id],
    }),
  },
  musicRepository: {
    addToPlaylist: mocks.addToPlaylist,
    checkPlaylistAddDuplicates: mocks.checkPlaylistAddDuplicates,
  },
  optimisticallyAddPlaylistTrack: vi.fn(),
  queryKeys: { playlists: { detail: (scope: string, id: number) => ['music', scope, 'playlists', id] } },
  refreshLibraryAutoBrowse: (refresh: () => Promise<void>) => refresh(),
  restorePlaylistCache: vi.fn(),
}));
vi.mock('../localization/LocaleProvider', () => ({ useLocaleRevision: () => 0 }));
vi.mock('../navigation', () => ({
  openTrackAlbum: mocks.openTrackAlbum,
  openTrackArtist: mocks.openTrackArtist,
  openTrackRadio: mocks.openTrackRadio,
}));
vi.mock('../offline/hooks', () => ({
  useOfflineManifestState: () => ({ hydrated: true, scope: 'account-7', manifest: null }),
}));
vi.mock('../offline/runtime', () => ({
  downloadTrackForOffline: vi.fn(),
  removeOfflineTrack: vi.fn(),
}));
vi.mock('../offline/trackDownloadRemoval', () => ({
  removeTrackDownload: vi.fn(),
  trackDownloadOwners: () => ({ individual: false, likedAuto: false }),
}));
vi.mock('../player/browseTree', () => ({
  refreshBrowseTree: mocks.refreshBrowseTree,
  refreshOfflineBrowseTree: vi.fn(),
}));
vi.mock('../player/notices', () => ({ reportPlayerNotice: vi.fn() }));
// „Nicht interessiert": the network and cache calls are mocked; the skip
// decision (hidden/playback) runs for real against a fake native queue.
vi.mock('../hidden/api', () => ({
  hiddenTrackTarget: (t: Track) => ({
    kind: 'track', id: t.id, title: t.title, subtitle: t.artist, cover: null,
  }),
  hiddenArtistTarget: (t: Track) => ({
    kind: 'artist', id: String(t.artist_id), title: t.artist, subtitle: '', cover: null,
  }),
  hideItem: mocks.hideItem,
  unhideItem: mocks.unhideItem,
}));
vi.mock('../hidden/queries', () => ({
  invalidateAfterHiddenChange: mocks.invalidateAfterHiddenChange,
}));
vi.mock('../hidden/autoBrowse', () => ({
  refreshAutoBrowseAfterHiddenChange: mocks.refreshAutoBrowseAfterHiddenChange,
}));
vi.mock('../player/controller', () => ({
  getQueueSnapshot: () => mocks.queue,
  next: mocks.next,
}));
vi.mock('../connect/activeConnect', () => ({ activeConnectRouter: () => null }));
vi.mock('../party/activeParty', () => ({ activePartyRouter: () => null }));
vi.mock('../tv', () => ({
  isTvMode: () => mocks.isTv,
  tvFocusRegistry: {
    pushCheckpoint: mocks.pushCheckpoint,
    popAndRestore: mocks.popAndRestore,
  },
}));
vi.mock('./TrackActionSheetParts', () => ({
  TrackActionRow: 'TrackActionRow',
  TrackActionsCreateForm: 'TrackActionsCreateForm',
  TrackActionsHeader: 'TrackActionsHeader',
  TrackActionsPlaylistCommitBar: 'TrackActionsPlaylistCommitBar',
  TrackActionsPlaylistFilter: 'TrackActionsPlaylistFilter',
  TrackActionsPlaylistRow: 'TrackActionsPlaylistRow',
  useKeyboardHeight: () => 0,
}));
vi.mock('./library/InlineNotice', () => ({ InlineNotice: 'InlineNotice' }));
vi.mock('./ui', () => ({
  AppText: 'AppText',
  BottomSheet: 'BottomSheet',
  ListSeparator: 'ListSeparator',
}));
vi.mock('./TrackActionsPlaylistPicker', () => ({
  TrackActionsPlaylistPicker: 'TrackActionsPlaylistPicker',
}));
vi.mock('./trackActions', () => ({
  dismissTrackActions: mocks.dismissTrackActions,
  getTrackActionRequest: () => mocks.request,
  runAuthorizedTrackRemoval: vi.fn(),
  runTrackQueueAction: vi.fn(),
  subscribeTrackActions: () => () => undefined,
  trackHideActionIds: () => ['hide-track', 'hide-artist'],
  trackActionIdsForRequest: (request: TrackActionRequest | null) => [
    'play-next',
    'add-to-queue',
    'open-radio',
    'add-to-playlist',
    'download',
    'open-album',
    'open-artist',
    'not-interested',
    ...(request?.openVisualizer === undefined ? [] : ['open-visualizer']),
    ...(request?.queueEntry?.moveNext == null ? [] : ['move-next']),
  ],
}));

type ElementProps = Record<string, unknown> & { children?: React.ReactNode };

function elements(node: React.ReactNode): React.ReactElement<ElementProps>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (node === null || typeof node !== 'object' || !('props' in node)) return [];
  const element = node as React.ReactElement<ElementProps>;
  return [element, ...elements(element.props.children)];
}

function byTestId(node: React.ReactNode, testID: string): React.ReactElement<ElementProps> | null {
  return elements(node).find((element) => element.props.testID === testID) ?? null;
}

function renderHost() {
  mocks.stateCursor = 0;
  mocks.refCursor = 0;
  mocks.effects = [];
  const tree = TrackActionsHost();
  const pendingEffects = mocks.effects;
  pendingEffects.forEach((effect) => {
    effect();
  });
  return tree;
}

const track: Track = {
  id: '42',
  title: 'Midnight Signal',
  artist: 'Primary Artist',
  artist_id: '7',
  artists: [{ id: '7', name: 'Primary Artist' }],
  album: 'Parity',
  album_id: '9',
  cover: '',
  duration_sec: 185,
  preview_url: null,
  rank: 0,
  release_date: '',
};

describe('TrackActionsHost', () => {
  beforeEach(() => {
    mocks.request = {
      requestId: 1,
      track,
      onError: vi.fn(),
    };
    mocks.user = { id: 7 };
    mocks.isTv = false;
    mocks.addPending = false;
    mocks.createPending = false;
    mocks.stateSlots = [];
    mocks.refSlots = [];
    mocks.dismissTrackActions.mockClear();
    mocks.addMutate.mockClear();
    mocks.mutations = [];
    mocks.invalidatePlaylistCaches.mockReset().mockResolvedValue(undefined);
    mocks.refreshBrowseTree.mockReset().mockResolvedValue(undefined);
    mocks.addToPlaylist.mockClear();
    mocks.checkPlaylistAddDuplicates.mockReset();
    mocks.pushCheckpoint.mockClear();
    mocks.popAndRestore.mockClear();
    mocks.openTrackAlbum.mockClear();
    mocks.openTrackArtist.mockClear();
    mocks.openTrackRadio.mockReset();
    mocks.hideItem.mockReset();
    mocks.hideItem.mockResolvedValue(undefined);
    mocks.unhideItem.mockReset();
    mocks.unhideItem.mockResolvedValue(undefined);
    mocks.invalidateAfterHiddenChange.mockReset();
    mocks.invalidateAfterHiddenChange.mockResolvedValue(undefined);
    mocks.refreshAutoBrowseAfterHiddenChange.mockReset();
    mocks.refreshAutoBrowseAfterHiddenChange.mockResolvedValue(undefined);
    mocks.next.mockReset();
    mocks.queue = { items: [], activeIndex: null };
    mocks.trackStats = { data: undefined, error: null };
    mocks.trackStatsOptions = [];
  });

  it.each([false, true])('opens the song station and closes the sheet (TV %s)', (isTv) => {
    mocks.isTv = isTv;
    const action = byTestId(renderHost(), 'track-action-radio');
    expect(action?.props.label).toBe(strings.trackActions.openRadio);
    (action?.props.onPress as () => void)();
    expect(mocks.openTrackRadio).toHaveBeenCalledWith(track);
    expect(mocks.dismissTrackActions).toHaveBeenCalledWith(1);
  });

  it('keeps the song action available when navigation is not ready', () => {
    mocks.openTrackRadio.mockReturnValueOnce('not-ready');
    (byTestId(renderHost(), 'track-action-radio')?.props.onPress as () => void)();
    expect(mocks.dismissTrackActions).not.toHaveBeenCalled();
    expect(JSON.stringify(mocks.stateSlots)).toContain(strings.trackActions.navigationUnavailable);
  });

  describe('play stats line', () => {
    function statsLine() {
      const header = elements(renderHost()).find((el) => el.type === 'TrackActionsHeader');
      expect(header).toBeDefined();
      return header?.props.statsLine as { kind: string; text: string } | null;
    }

    it('fetches lazily for the open track and says „Noch nie gehört" at 0 plays', () => {
      mocks.trackStats.data = {
        deezerId: '42', playCount: 0, firstPlayedAt: null, lastPlayedAt: null,
      };
      expect(statsLine()).toEqual({ kind: 'ready', text: strings.trackActions.neverPlayed });
      expect(mocks.trackStatsOptions.at(-1)).toMatchObject({
        queryKey: ['personalTrackStats', 'account-7', '42'],
        enabled: true,
      });
    });

    it('shows how often and when the track was played', () => {
      const lastPlayedAt = new Date(Date.now() - 60_000).toISOString();
      mocks.trackStats.data = {
        deezerId: '42', playCount: 7, firstPlayedAt: lastPlayedAt, lastPlayedAt,
      };
      expect(statsLine()).toEqual({
        kind: 'ready',
        text: strings.trackActions.playStats(7, strings.home.radarRelativeDate.today),
      });
    });

    it('shows „Statistik nicht verfügbar" inline, logs the cause, and keeps every action', () => {
      const failure = new Error('HTTP 503');
      mocks.trackStats.error = failure;
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        const tree = renderHost();
        const header = elements(tree).find((el) => el.type === 'TrackActionsHeader');
        expect(header?.props.statsLine).toEqual({
          kind: 'error',
          text: strings.trackActions.playStatsUnavailable,
        });
        expect(byTestId(tree, 'track-actions-list')).not.toBeNull();
        expect(byTestId(tree, 'track-action-add-playlist')?.props.disabled).toBe(false);
        expect(consoleError).toHaveBeenCalledWith(
          expect.stringContaining('Track play stats for 42'),
          failure,
        );
      } finally {
        consoleError.mockRestore();
      }
    });

    it('shows the loading line while the stats are on their way', () => {
      expect(statsLine()).toEqual({
        kind: 'loading',
        text: strings.trackActions.playStatsLoading,
      });
    });

    it('does not query or show a line for a non-Deezer track id', () => {
      mocks.request = { requestId: 2, track: { ...track, id: 'upload:abc' }, onError: vi.fn() };
      expect(statsLine()).toBeNull();
      expect(mocks.trackStatsOptions.at(-1)?.enabled).toBe(false);
    });
  });

  it('wires BottomSheet onBack so Android Back steps create -> playlists -> actions -> close', () => {
    // 1. Starts on actions mode.
    const actionsTree = renderHost();
    expect(byTestId(actionsTree, 'track-actions-list')).not.toBeNull();

    // Enter playlists mode.
    (byTestId(actionsTree, 'track-action-add-playlist')?.props.onPress as () => void)();
    const playlistsTree = renderHost();
    expect(byTestId(playlistsTree, 'track-action-new-playlist')).not.toBeNull();

    // Enter create mode.
    (byTestId(playlistsTree, 'track-action-new-playlist')?.props.onPress as () => void)();
    const createTree = renderHost();
    expect(elements(createTree).some((el) => el.type === 'TrackActionsCreateForm')).toBe(true);

    // Back #1: create -> playlists (must NOT close sheet!)
    (createTree.props.onBack as () => void)();
    expect(mocks.dismissTrackActions).not.toHaveBeenCalled();
    const backToPlaylists = renderHost();
    expect(byTestId(backToPlaylists, 'track-action-new-playlist')).not.toBeNull();

    // Back #2: playlists -> actions (must NOT close sheet!)
    (backToPlaylists.props.onBack as () => void)();
    expect(mocks.dismissTrackActions).not.toHaveBeenCalled();
    const backToActions = renderHost();
    expect(byTestId(backToActions, 'track-actions-list')).not.toBeNull();

    // Back #3: actions -> closes the sheet!
    (backToActions.props.onBack as () => void)();
    expect(mocks.dismissTrackActions).toHaveBeenCalledExactlyOnceWith(1);
  });

  it.each([
    ['add-to-playlist', undefined, { id: 5 }],
    ['create-with-track', { id: 5, name: 'Neu' }, { name: 'Neu' }],
  ])('closes at once after %s while the car library and the lists still load', (key, result, variables) => {
    const hanging = new Promise<void>(() => undefined);
    mocks.refreshBrowseTree.mockReturnValue(hanging);
    mocks.invalidatePlaylistCaches.mockReturnValue(hanging);
    renderHost();
    const mutation = mocks.mutations.find(({ mutationKey }) => mutationKey?.includes(key));
    if (mutation === undefined) throw new Error(`No mutation ${key}`);

    // Anything returned here would keep the mutation pending and block the next sheet.
    expect(mutation.onSuccess(result, variables)).toBeUndefined();
    expect(mocks.dismissTrackActions).toHaveBeenCalledExactlyOnceWith(1);
    expect(mutation.onSettled(result, null, variables)).toBeUndefined();

    expect(mocks.refreshBrowseTree).toHaveBeenCalledExactlyOnceWith('playlists');
    expect(mocks.invalidatePlaylistCaches).toHaveBeenCalledOnce();
    expect(mocks.invalidatePlaylistCaches.mock.calls[0]?.at(-1)).toBe(5);
  });

  it('closes the sheet and opens the Visualizer when the request grants it', () => {
    expect(byTestId(renderHost(), 'track-action-open-visualizer')).toBeNull();

    const openVisualizer = vi.fn();
    mocks.request = { requestId: 1, track, onError: vi.fn(), openVisualizer };
    const tree = renderHost();
    const row = byTestId(tree, 'track-action-open-visualizer');
    expect(row?.props.label).toBe(wave2Strings.visualizer.openButton);
    (row?.props.onPress as () => void)();
    expect(mocks.dismissTrackActions).toHaveBeenCalledExactlyOnceWith(1);
    expect(openVisualizer).toHaveBeenCalledOnce();
  });

  it('closes the sheet and moves the queue entry up next when the queue grants it', () => {
    expect(byTestId(renderHost(), 'track-action-move-next')).toBeNull();

    const moveNext = vi.fn();
    mocks.request = { requestId: 1, track, onError: vi.fn(), queueEntry: { moveNext } };
    const row = byTestId(renderHost(), 'track-action-move-next');
    expect(row?.props.label).toBe(strings.queue.moveNext);
    (row?.props.onPress as () => void)();
    expect(mocks.dismissTrackActions).toHaveBeenCalledExactlyOnceWith(1);
    expect(moveNext).toHaveBeenCalledOnce();
  });

  it('blocks Back while a playlist mutation is pending', () => {
    mocks.createPending = true;
    const tree = renderHost();
    (tree.props.onBack as () => void)();
    expect(mocks.dismissTrackActions).not.toHaveBeenCalled();
  });

  it('pushes and restores TV focus checkpoints and enables preferred focus ONLY in TV mode', () => {
    // Phone mode: no hasTVPreferredFocus, no TV checkpoint calls.
    const phoneTree = renderHost();
    expect(byTestId(phoneTree, 'track-action-play-next')?.props.hasTVPreferredFocus).toBeUndefined();
    expect(mocks.pushCheckpoint).not.toHaveBeenCalled();

    // Reset state & switch to TV mode.
    mocks.stateSlots = [];
    mocks.refSlots = [];
    mocks.isTv = true;
    const tvTree = renderHost();
    expect(byTestId(tvTree, 'track-action-play-next')?.props.hasTVPreferredFocus).toBe(true);
    expect(byTestId(tvTree, 'track-action-add-queue')?.props.hasTVPreferredFocus).toBeUndefined();
    expect(mocks.pushCheckpoint).toHaveBeenCalledExactlyOnceWith('track-actions');

    // Dismissing restores focus checkpoint.
    mocks.request = null;
    renderHost();
    expect(mocks.popAndRestore).toHaveBeenCalledOnce();
  });

  it('shows owned and active collaborative playlists while excluding paused non-editable playlists', () => {
    const actionsTree = renderHost();
    (byTestId(actionsTree, 'track-action-add-playlist')?.props.onPress as () => void)();
    const playlistsTree = renderHost();

    expect(byTestId(playlistsTree, 'track-action-playlist-10')?.props).toMatchObject({
      name: 'Roadtrip',
      detail: strings.trackActions.playlistTrackCount(5),
      collaborative: false,
    });
    expect(byTestId(playlistsTree, 'track-action-playlist-11')?.props).toMatchObject({
      name: 'WG-Küche',
      detail: strings.trackActions.playlistSharedTrackCount('Jule', 3),
      collaborative: true,
    });
    expect(byTestId(playlistsTree, 'track-action-playlist-12')).toBeNull();
  });

  it('filters playlists and supports multi-playlist selection commit', () => {
    const actionsTree = renderHost();
    (byTestId(actionsTree, 'track-action-add-playlist')?.props.onPress as () => void)();
    const playlistsTree = renderHost();

    // Filter down to Roadtrip only.
    const filterEl = elements(playlistsTree).find((el) => el.type === 'TrackActionsPlaylistFilter');
    expect(filterEl).toBeDefined();
    (filterEl?.props.onChangeText as (v: string) => void)('road');
    const filteredTree = renderHost();
    expect(byTestId(filteredTree, 'track-action-playlist-10')).not.toBeNull();
    expect(byTestId(filteredTree, 'track-action-playlist-11')).toBeNull();

    // Clear filter and select both editable playlists.
    (elements(filteredTree).find((el) => el.type === 'TrackActionsPlaylistFilter')?.props.onChangeText as (v: string) => void)('');
    const unfilteredTree = renderHost();
    (byTestId(unfilteredTree, 'track-action-playlist-10')?.props.onToggleSelect as () => void)();
    const oneSelected = renderHost();
    (byTestId(oneSelected, 'track-action-playlist-11')?.props.onToggleSelect as () => void)();
    const twoSelected = renderHost();

    const commitBar = elements(twoSelected).find((el) => el.type === 'TrackActionsPlaylistCommitBar');
    expect(commitBar?.props.count).toBe(2);
  });
  it('adds straight away when the duplicate check finds nothing', async () => {
    mocks.checkPlaylistAddDuplicates.mockResolvedValue({
      playlist_id: 10, checked: 1, duplicate_count: 0, duplicates: [],
    });
    (byTestId(renderHost(), 'track-action-add-playlist')?.props.onPress as () => void)();
    (byTestId(renderHost(), 'track-action-playlist-10')?.props.onPress as () => void)();
    await vi.waitFor(() => expect(mocks.addMutate).toHaveBeenCalledOnce());

    expect(mocks.checkPlaylistAddDuplicates).toHaveBeenCalledExactlyOnceWith(10, [track]);
    expect(mocks.addMutate).toHaveBeenCalledWith({ id: 10, track });
    expect(byTestId(renderHost(), 'track-action-duplicate')).toBeNull();
  });

  it('asks "Schon in <Playlist>" before adding a duplicate and adds it again only on confirm', async () => {
    mocks.checkPlaylistAddDuplicates.mockResolvedValue({
      playlist_id: 10,
      checked: 1,
      duplicate_count: 1,
      duplicates: [{ track_id: '42', entry_id: 5, title: 'Midnight Signal', artist: 'A', match: 'id' }],
    });
    (byTestId(renderHost(), 'track-action-add-playlist')?.props.onPress as () => void)();
    (byTestId(renderHost(), 'track-action-playlist-10')?.props.onPress as () => void)();
    await vi.waitFor(() =>
      expect(byTestId(renderHost(), 'track-action-duplicate')).not.toBeNull());

    const confirm = byTestId(renderHost(), 'track-action-duplicate');
    expect(confirm?.props.prompt).toMatchObject({ kind: 'single' });
    expect((confirm?.props.prompt as { title: string }).title).toContain('Roadtrip');
    expect(mocks.addMutate).not.toHaveBeenCalled();

    (confirm?.props.onAddAll as () => void)();
    expect(mocks.addMutate).toHaveBeenCalledExactlyOnceWith({
      id: 10,
      track,
      allowDuplicates: true,
    });
    expect(byTestId(renderHost(), 'track-action-duplicate')).toBeNull();
  });

  it('cancelling the duplicate warning adds nothing and returns to the playlists', async () => {
    mocks.checkPlaylistAddDuplicates.mockResolvedValue({
      playlist_id: 10,
      checked: 1,
      duplicate_count: 1,
      duplicates: [{ track_id: '99', entry_id: 5, title: 'Single Edit', artist: 'A', match: 'recording' }],
    });
    (byTestId(renderHost(), 'track-action-add-playlist')?.props.onPress as () => void)();
    (byTestId(renderHost(), 'track-action-playlist-10')?.props.onPress as () => void)();
    await vi.waitFor(() =>
      expect(byTestId(renderHost(), 'track-action-duplicate')).not.toBeNull());

    (byTestId(renderHost(), 'track-action-duplicate')?.props.onCancel as () => void)();
    const tree = renderHost();
    expect(byTestId(tree, 'track-action-duplicate')).toBeNull();
    expect(byTestId(tree, 'track-action-new-playlist')).not.toBeNull();
    expect(mocks.addMutate).not.toHaveBeenCalled();
  });

  it('shows a loud error instead of adding when the duplicate check fails', async () => {
    mocks.checkPlaylistAddDuplicates.mockRejectedValue(new Error('HTTP 500'));
    (byTestId(renderHost(), 'track-action-add-playlist')?.props.onPress as () => void)();
    (byTestId(renderHost(), 'track-action-playlist-10')?.props.onPress as () => void)();
    await vi.waitFor(() =>
      expect(byTestId(renderHost(), 'track-actions-error')).not.toBeNull());

    expect(byTestId(renderHost(), 'track-actions-error')?.props.detail).toBe('HTTP 500');
    expect(mocks.addMutate).not.toHaveBeenCalled();
  });
  describe('„Nicht interessiert"', () => {
    function queueItem(
      queued: Track,
      extras: Record<string, unknown>,
    ): { mediaId: string; extras: Record<string, unknown> } {
      return { mediaId: `track:${queued.id}`, extras: { track: queued, ...extras } };
    }

    function press(testID: string): void {
      const row = byTestId(renderHost(), testID);
      if (row === null) throw new Error(`No row ${testID} in the rendered sheet`);
      (row.props.onPress as () => void)();
    }

    // The action list has one „Nicht interessiert …“ row; it opens the step
    // with the track and artist rows.
    function hide(action: 'track' | 'artist'): void {
      press('track-action-not-interested');
      press(`track-action-hide-${action}`);
    }

    it('lists one „Nicht interessiert …“ row that opens the step with both hide rows', () => {
      const actionsTree = renderHost();
      const entry = byTestId(actionsTree, 'track-action-not-interested');
      expect(entry?.props.label).toBe('Nicht interessiert');
      expect(entry?.props.icon).toBe('thumb-down-outline');
      expect(entry?.props.opensStep).toBe(true);
      expect(byTestId(actionsTree, 'track-action-hide-track')).toBeNull();
      expect(byTestId(actionsTree, 'track-action-hide-artist')).toBeNull();

      press('track-action-not-interested');
      const tree = renderHost();
      expect(byTestId(tree, 'track-actions-list')).toBeNull();
      const header = elements(tree).find((el) => el.type === 'TrackActionsHeader');
      expect(header?.props.title).toBe('Nicht interessiert an …');
      expect(byTestId(tree, 'track-action-hide-track')?.props.label).toBe('Nicht interessiert');
      expect(byTestId(tree, 'track-action-hide-artist')?.props.label).toBe(
        'Primary Artist nicht empfehlen',
      );
      expect(mocks.hideItem).not.toHaveBeenCalled();
    });

    it('steps back from the hide step to the action list without closing', () => {
      press('track-action-not-interested');
      const hideTree = renderHost();
      const header = elements(hideTree).find((el) => el.type === 'TrackActionsHeader');
      const back = header?.props.back as { testID: string; onPress: () => void } | undefined;
      expect(back?.testID).toBe('track-action-hide-back');
      back?.onPress();
      expect(byTestId(renderHost(), 'track-actions-list')).not.toBeNull();

      // Android system Back takes the same step.
      press('track-action-not-interested');
      (renderHost().props.onBack as () => void)();
      expect(byTestId(renderHost(), 'track-actions-list')).not.toBeNull();
      expect(mocks.dismissTrackActions).not.toHaveBeenCalled();
      expect(mocks.hideItem).not.toHaveBeenCalled();
    });

    it('gives the first hide row TV focus', () => {
      mocks.isTv = true;
      press('track-action-not-interested');
      const tree = renderHost();
      expect(byTestId(tree, 'track-action-hide-track')?.props.hasTVPreferredFocus).toBe(true);
      expect(byTestId(tree, 'track-action-hide-artist')?.props.hasTVPreferredFocus).toBeUndefined();
    });

    it('hides the track, refreshes recommendations and offers „Rückgängig" without closing', async () => {
      hide('track');
      await vi.waitFor(() =>
        expect(byTestId(renderHost(), 'track-action-hidden-feedback')).not.toBeNull());
      // Success returns to the action list, where the confirmation lives.
      expect(byTestId(renderHost(), 'track-actions-list')).not.toBeNull();

      expect(mocks.hideItem).toHaveBeenCalledExactlyOnceWith({
        kind: 'track', id: '42', title: 'Midnight Signal', subtitle: 'Primary Artist', cover: null,
      });
      expect(mocks.invalidateAfterHiddenChange).toHaveBeenCalledWith({}, 'account-7');
      expect(mocks.dismissTrackActions).not.toHaveBeenCalled();
      const tree = renderHost();
      expect(byTestId(tree, 'track-action-hidden-message')?.props.children).toBe('Ausgeblendet.');
      press('track-action-not-interested');
      expect(byTestId(renderHost(), 'track-action-hide-track')?.props.disabled).toBe(true);
      expect(byTestId(renderHost(), 'track-action-hide-artist')?.props.disabled).toBe(false);
      (renderHost().props.onBack as () => void)();
      // Nothing was playing: no skip.
      expect(mocks.next).not.toHaveBeenCalled();

      press('track-action-hidden-undo');
      await vi.waitFor(() =>
        expect(byTestId(renderHost(), 'track-action-hidden-feedback')).toBeNull());
      expect(mocks.unhideItem).toHaveBeenCalledExactlyOnceWith('track', '42');
      expect(mocks.invalidateAfterHiddenChange).toHaveBeenCalledTimes(2);
      // The car's inlined mixes followed both the hide and the undo.
      expect(mocks.refreshAutoBrowseAfterHiddenChange).toHaveBeenCalledTimes(2);
    });

    it('skips the active track when a radio, mix or Autoplay put it there', async () => {
      for (const extras of [
        { radio: true },
        { queueContextType: 'home', queueContextId: 'mix:weekly', queueContextLabel: 'Mix' },
        { queueContextType: 'radio', queueContextId: '1', queueContextLabel: 'Radio' },
      ]) {
        mocks.stateSlots = [];
        mocks.next.mockReset();
        mocks.queue = { items: [queueItem(track, extras)], activeIndex: 0 };
        hide('artist');
        await vi.waitFor(() => expect(mocks.next).toHaveBeenCalledOnce());
        expect(mocks.hideItem).toHaveBeenLastCalledWith(
          expect.objectContaining({ kind: 'artist', id: '7' }),
        );
      }
    });

    it('skips and confirms without waiting for Home and radio to refetch', async () => {
      // The background refetch never settles; neither skip nor feedback may wait on it.
      mocks.invalidateAfterHiddenChange.mockReturnValue(new Promise<undefined>(() => undefined));
      mocks.queue = { items: [queueItem(track, { radio: true })], activeIndex: 0 };
      hide('track');
      await vi.waitFor(() => expect(mocks.next).toHaveBeenCalledOnce());
      expect(mocks.invalidateAfterHiddenChange).toHaveBeenCalledExactlyOnceWith({}, 'account-7');
      expect(byTestId(renderHost(), 'track-action-hidden-feedback')).not.toBeNull();
      // The action finishes although the refetch is still running: „Rückgängig" works.
      await vi.waitFor(() =>
        expect(byTestId(renderHost(), 'track-action-hidden-undo')?.props.disabled).toBe(false));

      press('track-action-hidden-undo');
      await vi.waitFor(() =>
        expect(byTestId(renderHost(), 'track-action-hidden-feedback')).toBeNull());
      expect(mocks.invalidateAfterHiddenChange).toHaveBeenCalledTimes(2);
    });

    it('shows a failed background refresh loudly while keeping the hide', async () => {
      mocks.invalidateAfterHiddenChange.mockRejectedValue(new Error('cache gone'));
      hide('track');
      await vi.waitFor(() =>
        expect(byTestId(renderHost(), 'track-actions-error')).not.toBeNull());
      expect(byTestId(renderHost(), 'track-actions-error')?.props).toMatchObject({
        message: 'Gespeichert, aber Mixe und Empfehlungen konnten nicht aktualisiert werden.',
        detail: 'cache gone',
      });
      expect(mocks.request?.onError).toHaveBeenCalledExactlyOnceWith(
        'Gespeichert, aber Mixe und Empfehlungen konnten nicht aktualisiert werden. (cache gone)', {
        headline: 'Gespeichert, aber Mixe und Empfehlungen konnten nicht aktualisiert werden.',
        cause: new Error('cache gone'),
      });
      expect(byTestId(renderHost(), 'track-action-hidden-feedback')).not.toBeNull();
    });

    it('keeps the song tapped in Search playing but skips its radio songs', async () => {
      const radioContext = {
        queueContextType: 'radio',
        queueContextId: '42',
        queueContextLabel: 'Titelradio: „Midnight Signal"',
      };
      const radioSong = { ...track, id: '43' };
      // Search/voice seed: same radio marker and context as the songs after it.
      mocks.queue = {
        items: [
          queueItem(track, { radio: true, queueRadioSeed: true, ...radioContext }),
          queueItem(radioSong, { radio: true, ...radioContext }),
        ],
        activeIndex: 0,
      };
      hide('artist');
      await vi.waitFor(() =>
        expect(byTestId(renderHost(), 'track-action-hidden-feedback')).not.toBeNull());
      expect(mocks.next).not.toHaveBeenCalled();

      mocks.stateSlots = [];
      mocks.request = { ...mocks.request!, track: radioSong };
      mocks.queue = { ...mocks.queue, activeIndex: 1 };
      hide('artist');
      await vi.waitFor(() => expect(mocks.next).toHaveBeenCalledOnce());
    });

    it('keeps an explicitly chosen active track playing', async () => {
      for (const extras of [
        { radio: false, queueContextType: 'album', queueContextId: '9', queueContextLabel: 'Parity' },
        { radio: true, queueOrigin: 'manual' },
      ]) {
        mocks.stateSlots = [];
        mocks.queue = { items: [queueItem(track, extras)], activeIndex: 0 };
        hide('track');
        await vi.waitFor(() =>
          expect(byTestId(renderHost(), 'track-action-hidden-feedback')).not.toBeNull());
      }
      expect(mocks.hideItem).toHaveBeenCalledTimes(2);
      expect(mocks.next).not.toHaveBeenCalled();
    });

    it('does not skip a different radio track that is playing', async () => {
      const other = { ...track, id: '43', artist_id: '8', artists: [{ id: '8', name: 'Other' }] };
      mocks.queue = { items: [queueItem(other, { radio: true })], activeIndex: 0 };
      hide('track');
      await vi.waitFor(() =>
        expect(byTestId(renderHost(), 'track-action-hidden-feedback')).not.toBeNull());
      expect(mocks.next).not.toHaveBeenCalled();
    });

    it('shows a failed hide in the sheet and reports it to onError', async () => {
      mocks.hideItem.mockRejectedValue(new Error('HTTP 503'));
      hide('artist');
      await vi.waitFor(() =>
        expect(byTestId(renderHost(), 'track-actions-error')).not.toBeNull());

      expect(byTestId(renderHost(), 'track-actions-error')?.props).toMatchObject({
        message: 'Ausblenden fehlgeschlagen.',
        detail: 'HTTP 503',
      });
      expect(mocks.request?.onError).toHaveBeenCalledExactlyOnceWith('Ausblenden fehlgeschlagen. (HTTP 503)', {
        headline: 'Ausblenden fehlgeschlagen.',
        cause: new Error('HTTP 503'),
      });
      expect(byTestId(renderHost(), 'track-action-hidden-feedback')).toBeNull();
      // The step stays open with the error, so the row can be tried again.
      expect(byTestId(renderHost(), 'track-action-hide-artist')?.props.disabled).toBe(false);
      expect(mocks.next).not.toHaveBeenCalled();
    });

    it('shows a failed skip loudly while keeping the hide', async () => {
      mocks.queue = { items: [queueItem(track, { radio: true })], activeIndex: 0 };
      mocks.next.mockImplementation(() => {
        throw new Error('player gone');
      });
      hide('track');
      await vi.waitFor(() =>
        expect(byTestId(renderHost(), 'track-actions-error')).not.toBeNull());
      expect(byTestId(renderHost(), 'track-actions-error')?.props.detail).toBe('player gone');
      expect(byTestId(renderHost(), 'track-action-hidden-feedback')).not.toBeNull();
    });

    it('shows a failed undo in the sheet', async () => {
      hide('track');
      await vi.waitFor(() =>
        expect(byTestId(renderHost(), 'track-action-hidden-feedback')).not.toBeNull());
      mocks.unhideItem.mockRejectedValue(new Error('offline'));
      press('track-action-hidden-undo');
      await vi.waitFor(() =>
        expect(byTestId(renderHost(), 'track-actions-error')).not.toBeNull());
      expect(byTestId(renderHost(), 'track-actions-error')?.props).toMatchObject({
        message: 'Rückgängig machen fehlgeschlagen.',
        detail: 'offline',
      });
      // Still hidden, so „Rückgängig" stays available.
      expect(byTestId(renderHost(), 'track-action-hidden-undo')).not.toBeNull();
    });
  });
});
