/* eslint-disable import/first */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface QueryResult {
  data: unknown;
  isPending: boolean;
  isFetching: boolean;
  isStale: boolean;
  fetchStatus: 'idle';
  error: null;
  refetch: () => Promise<void>;
}

const mocks = vi.hoisted(() => ({
  liked: null as unknown as QueryResult,
  playlist: null as unknown as QueryResult,
  backHandlers: [] as { enabled: boolean; onBack: () => boolean | void }[],
  removeEntries: vi.fn(async () => undefined),
  unlikeTracks: vi.fn(async () => undefined),
}));

vi.mock('react', async (importOriginal) =>
  (await import('../components/blend/blendTestHarness')).mockReact(await importOriginal<object>()),
);
vi.mock('react-native', () => ({
  AccessibilityInfo: { announceForAccessibility: vi.fn() },
  ActivityIndicator: 'ActivityIndicator',
  Animated: { View: 'AnimatedView' },
  FlatList: 'FlatList',
  Image: 'Image',
  Modal: 'Modal',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: <T,>(styles: T): T => styles, hairlineWidth: 1 },
  Switch: 'Switch',
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View',
}));
vi.mock('../navigation/rootNavigation', () => ({ openRadioInActiveTab: vi.fn(() => 'opened') }));
vi.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({}),
  useQuery: (options: { queryKey: readonly string[] }) =>
    options.queryKey[0] === 'likes' ? mocks.liked : mocks.playlist,
}));
vi.mock('../components/AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../components/ui', async (original) => ({
  ...(await original<typeof import('../components/ui')>()),
  BottomSheet: 'BottomSheet',
  IconButton: 'IconButton',
  TrackRowSkeleton: 'TrackRowSkeleton',
}));
vi.mock('../hooks/useBottomInset', () => ({ useBottomInset: () => 96 }));
vi.mock('../hooks/useBackHandler', () => ({
  useBackHandler: (enabled: boolean, onBack: () => boolean | void) => {
    mocks.backHandlers.push({ enabled, onBack });
  },
}));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 3 } }) }));
vi.mock('../config', () => ({ getCurrentApiBase: () => 'https://music.example.test' }));
vi.mock('../tv', () => ({
  TvFocusScope: 'TvFocusScope',
  tvFocusRegistry: { pushCheckpoint: vi.fn(), popAndRestore: vi.fn() },
  useTvEnvironment: () => ({ isTv: false }),
  useTvFocusReturn: () => undefined,
}));
vi.mock('../data', () => ({
  findCachedPlaylistSummary: () => null,
  musicCacheScope: () => 'scope',
  musicQueries: {
    likes: () => ({ queryKey: ['likes'] }),
    playlist: () => ({ queryKey: ['playlist'] }),
  },
  musicRepository: {},
}));
vi.mock('../data/libraryPinsModel', () => ({ libraryPinRef: () => 'ref' }));
vi.mock('../offline/hooks', () => ({ useOfflinePlaylistState: () => ({ hydrated: true }) }));
vi.mock('../offline/useTrackCollectionOffline', () => ({
  useTrackCollectionOffline: () => ({
    phase: 'idle',
    busy: false,
    downloadAll: vi.fn(),
    removeAll: vi.fn(),
  }),
}));
vi.mock('./offlineScreenModel', () => ({
  accountOfflinePlaylistDetail: () => null,
  firstDownloadedOccurrenceIndex: () => 0,
  localPlaylistPlaybackSelection: () => null,
  offlineRetryAction: () => vi.fn(),
  playlistOfflineControlState: () => ({ kind: 'idle' }),
  playlistScreenPlaybackOptions: () => ({}),
}));
vi.mock('./useQueueDrag', () => ({
  useQueueDrag: () => ({
    attachFrame: vi.fn(),
    attachList: vi.fn(),
    attachRow: () => vi.fn(),
    draggingId: null,
    canDrag: () => false,
    handlersFor: () => ({}),
    onFrameLayout: vi.fn(),
    onScroll: vi.fn(),
    onContentSizeChange: vi.fn(),
  }),
}));
vi.mock('../components/library/usePlaylistMutations', () => ({
  usePlaylistMutations: () => ({
    pending: false,
    error: null,
    resetErrors: vi.fn(),
    removeEntries: { mutateAsync: mocks.removeEntries },
    unlikeTracks: { mutateAsync: mocks.unlikeTracks },
    remove: { isPending: false, error: null },
    leave: { isPending: false, error: null },
  }),
}));
vi.mock('../components/library/usePlaylistOffline', () => ({
  usePlaylistOffline: () => ({ operation: null, failure: null, download: vi.fn(), remove: vi.fn() }),
}));
vi.mock('../components/library/usePlaylistFolders', () => ({
  folderOfPlaylist: () => null,
  usePlaylistFolders: () => ({
    query: { data: [], error: null },
    move: { isPending: false },
    unfile: { isPending: false },
  }),
}));
vi.mock('../components/library/useLibraryPins', () => ({
  useLibraryPinToggle: () => ({ pinned: false, busy: false, failed: false, toggle: vi.fn() }),
}));
vi.mock('../components/library/PlaylistEditSheet', () => ({
  PlaylistEditSheet: 'PlaylistEditSheet',
  usePlaylistEditForm: () => ({ visible: false, open: vi.fn(), close: vi.fn() }),
}));
vi.mock('../components/library/PlaylistRemoteStates', async (original) => ({
  ...(await original<typeof import('../components/library/PlaylistRemoteStates')>()),
  PlaylistQueryGate: 'PlaylistQueryGate',
  PlaylistQueryNotice: 'PlaylistQueryNotice',
}));
vi.mock('../components/library/PlaylistFilterSortBar', async (original) => ({
  ...(await original<typeof import('../components/library/PlaylistFilterSortBar')>()),
  PlaylistFilterSortBar: 'PlaylistFilterSortBar',
}));
vi.mock('../components/library/PlaylistHero', () => ({ PlaylistHero: 'PlaylistHero' }));
vi.mock('../components/library/PlaylistActionsSheet', () => ({
  PlaylistActionsSheet: 'PlaylistActionsSheet',
}));
vi.mock('../components/library/PlaylistTrackRow', () => ({ PlaylistTrackRow: 'PlaylistTrackRow' }));
vi.mock('../components/library/InlineNotice', () => ({ InlineNotice: 'InlineNotice' }));
vi.mock('../components/library/LibraryPins', () => ({ LibraryPinButton: 'LibraryPinButton' }));
vi.mock('../components/library/PlaylistCollaboratorsSheet', () => ({
  PlaylistCollaboratorsSheet: 'PlaylistCollaboratorsSheet',
}));
vi.mock('../components/library/PlaylistDeleteSheet', () => ({ PlaylistDeleteSheet: 'PlaylistDeleteSheet' }));
vi.mock('../components/library/PlaylistLeaveSheet', () => ({ PlaylistLeaveSheet: 'PlaylistLeaveSheet' }));
vi.mock('../components/library/PlaylistDuplicatesSheet', () => ({
  PlaylistDuplicatesSheet: 'PlaylistDuplicatesSheet',
}));
vi.mock('../components/library/PlaylistFolderSheets', () => ({
  PlaylistFolderPickerSheet: 'PlaylistFolderPickerSheet',
}));
vi.mock('../components/library/PlaylistLiveSyncBanner', () => ({
  PlaylistLiveSyncBanner: 'PlaylistLiveSyncBanner',
}));
vi.mock('../components/library/PlaylistQuickAddSheet', () => ({
  PlaylistQuickAddSheet: 'PlaylistQuickAddSheet',
  formatQuickAddSearchError: () => '',
}));
vi.mock('../components/library/PlaylistRecommendations', () => ({
  PlaylistRecommendations: 'PlaylistRecommendations',
}));
vi.mock('../components/library/SelectionAddToPlaylistSheet', () => ({
  SelectionAddToPlaylistSheet: 'SelectionAddToPlaylistSheet',
}));
vi.mock('../components/PlaylistArtwork', () => ({ resolveBlendMembers: () => null }));
vi.mock('../components/trackActions', () => ({ showTrackActions: vi.fn() }));
vi.mock('../share/outboundShare', () => ({ sharePlaylist: vi.fn() }));
vi.mock('../connect/activeConnect', () => ({ activeConnectRouter: () => null }));
vi.mock('../player/queueContract', () => ({ smartShuffleRecommendationTarget: () => 30 }));
vi.mock('../player/browseTree', () => ({
  refreshBrowseTree: vi.fn(async () => undefined),
  refreshOfflineBrowseTree: vi.fn(async () => undefined),
}));
vi.mock('../player/notices', () => ({ reportPlayerNotice: vi.fn() }));
vi.mock('../offline/runtime', () => ({
  downloadPlaylistForOffline: vi.fn(),
  removeOfflinePlaylist: vi.fn(),
}));
vi.mock('../player/controller', () => ({
  addToQueue: vi.fn(),
  getQueueSnapshot: () => ({ items: [], activeIndex: null }),
  playNext: vi.fn(),
  playSmartShuffle: vi.fn(),
  playTrackRow: vi.fn(),
  playTracks: vi.fn(),
  toggleShuffle: vi.fn(),
}));

import type React from 'react';
import type { Playlist, Track } from '../api/types';
import { mountWithHooks, type MountedComponent } from '../components/blend/blendTestHarness';
import { elements, queryByTestId, textContent, type TestElement } from '../test/render';
import { libraryStrings } from './libraryStrings';
import PlaylistScreen, { type PlaylistScreenProps } from './PlaylistScreen';

function track(id: string, title: string, entryId: number): Track {
  return {
    id,
    title,
    artist: 'Artist',
    artist_id: '1',
    artists: [{ id: '1', name: 'Artist' }],
    album: 'Album',
    album_id: '2',
    cover: '',
    duration_sec: 180,
    preview_url: null,
    rank: 0,
    release_date: '',
    playlist_entry_id: entryId,
  };
}

const TRACKS = [track('42', 'Alpha', 11), track('7', 'Beta', 12), track('42', 'Alpha', 13)];

function playlist(canEdit: boolean): Playlist {
  return {
    id: 5,
    name: 'Road Trip',
    description: null,
    cover_url: null,
    is_public: true,
    is_owner: canEdit,
    owner_id: canEdit ? 3 : 9,
    owner_name: 'Owner',
    owner_avatar_url: null,
    is_collaborative: false,
    is_collaborator: false,
    can_edit_tracks: canEdit,
    collaborators: [],
    collaborator_count: 0,
    revision: 1,
    tracks: TRACKS,
  } as unknown as Playlist;
}

function result(data: unknown): QueryResult {
  return {
    data,
    isPending: data === undefined,
    isFetching: false,
    isStale: false,
    fetchStatus: 'idle',
    error: null,
    refetch: vi.fn(async () => undefined),
  };
}

const callbacks = {
  onDeleted: vi.fn(),
  onOpenAlbum: vi.fn(),
  onOpenArtist: vi.fn(),
};

let screen: MountedComponent<PlaylistScreenProps> | null = null;

function mount(props: PlaylistScreenProps): MountedComponent<PlaylistScreenProps> {
  screen = mountWithHooks(PlaylistScreen, props);
  return screen;
}

function byType(tree: React.ReactNode, type: string): TestElement {
  const found = elements(tree).find((element) => element.type === type);
  if (found === undefined) throw new Error(`No ${type} element`);
  return found;
}

function hero(tree: React.ReactNode): TestElement {
  return byType(byType(tree, 'FlatList').props.ListHeaderComponent as React.ReactNode, 'PlaylistHero');
}

function rows(tree: React.ReactNode): TestElement[] {
  const list = byType(tree, 'FlatList');
  const data = list.props.data as { track: Track; sourceIndex: number }[];
  const renderItem = list.props.renderItem as (info: { item: unknown }) => TestElement;
  return data.map((item) => renderItem({ item }));
}

/** The selection-mode back handler registered by the latest render (the first of two). */
function selectionBackHandler() {
  const latest = mocks.backHandlers.slice(-2);
  if (latest.length !== 2) throw new Error('PlaylistScreen registers two back handlers');
  return latest[0];
}

beforeEach(() => {
  mocks.backHandlers = [];
  mocks.removeEntries.mockClear();
  mocks.unlikeTracks.mockClear();
  mocks.liked = result(undefined);
  mocks.playlist = result(undefined);
});

afterEach(() => {
  screen?.unmount();
  screen = null;
});

describe('PlaylistScreen selection mode', () => {
  it('enters from the playlist menu, toggles rows instead of playing, and Back leaves it first', () => {
    mocks.playlist = result(playlist(false));
    const mounted = mount({ kind: 'playlist', playlistId: 5, name: 'Road Trip', ...callbacks });

    expect(queryByTestId(mounted.tree(), 'playlist-selection-header')).toBeNull();
    expect(rows(mounted.tree())[0].props.selection).toBeUndefined();
    expect(selectionBackHandler().enabled).toBe(false);

    const onSelect = byType(mounted.tree(), 'PlaylistActionsSheet').props.onSelect as () => void;
    expect(onSelect).toBeTypeOf('function');
    onSelect();
    mounted.flush();

    const tree = mounted.tree();
    expect(queryByTestId(tree, 'playlist-selection-header')).not.toBeNull();
    expect(textContent(tree)).toContain(libraryStrings.selection.selectedCount(0));
    expect(queryByTestId(tree, 'playlist-selection-bar')).not.toBeNull();
    expect(queryByTestId(tree, 'playlist-selection-play-next')).not.toBeNull();
    expect(queryByTestId(tree, 'playlist-selection-add-playlist')).not.toBeNull();
    // Read-only playlist: no "Entfernen".
    expect(queryByTestId(tree, 'playlist-selection-remove')).toBeNull();

    // Duplicate occurrences toggle independently.
    const [first, , duplicate] = rows(tree);
    expect(first.props.selection).toEqual({ selected: false, onToggle: expect.any(Function) });
    (duplicate.props.selection as { onToggle: () => void }).onToggle();
    mounted.flush();
    const afterToggle = rows(mounted.tree()).map(
      (row) => (row.props.selection as { selected: boolean }).selected,
    );
    expect(afterToggle).toEqual([false, false, true]);
    expect(textContent(mounted.tree())).toContain(libraryStrings.selection.selectedCount(1));

    const back = selectionBackHandler();
    expect(back.enabled).toBe(true);
    expect(back.onBack()).toBe(true);
    mounted.flush();

    expect(queryByTestId(mounted.tree(), 'playlist-selection-header')).toBeNull();
    expect(queryByTestId(mounted.tree(), 'playlist-selection-bar')).toBeNull();
    expect(rows(mounted.tree())[0].props.selection).toBeUndefined();
    expect(selectionBackHandler().enabled).toBe(false);
  });

  it('offers "Entfernen" on an editable playlist and removes the selection atomically', async () => {
    mocks.playlist = result(playlist(true));
    const mounted = mount({ kind: 'playlist', playlistId: 5, name: 'Road Trip', ...callbacks });
    (byType(mounted.tree(), 'PlaylistActionsSheet').props.onSelect as () => void)();
    mounted.flush();

    const toggleAll = queryByTestId(mounted.tree(), 'playlist-selection-toggle-all');
    (toggleAll?.props.onPress as () => void)();
    mounted.flush();
    expect(textContent(mounted.tree())).toContain(libraryStrings.selection.selectedCount(3));
    expect(textContent(mounted.tree())).toContain(libraryStrings.selection.clearSelection);

    const remove = queryByTestId(mounted.tree(), 'playlist-selection-remove');
    expect(remove).not.toBeNull();
    (remove?.props.onPress as () => void)();
    mounted.flush();
    const sheet = queryByTestId(mounted.tree(), 'playlist-selection-remove-sheet');
    expect(sheet?.props.visible).toBe(true);
    expect(sheet?.props.title).toBe(libraryStrings.selection.removeTitle(3));

    (queryByTestId(mounted.tree(), 'playlist-selection-remove-confirm')?.props.onPress as () => void)();
    await Promise.resolve();
    await Promise.resolve();
    mounted.flush();
    expect(mocks.removeEntries).toHaveBeenCalledExactlyOnceWith({
      id: 5, entryIds: [11, 12, 13], expectedRevision: 1,
    });
    expect(queryByTestId(mounted.tree(), 'playlist-selection-header')).toBeNull();
  });

  it.each([
    { title: 'only selected row disappears', all: false, tracks: TRACKS.slice(1), kept: 0 },
    { title: 'part of the batch disappears', all: true, tracks: TRACKS.slice(1), kept: 2 },
    { title: 'revision changes with the same rows', all: true, tracks: TRACKS, kept: 3 },
  ])('invalidates removal when $title', ({ all, tracks, kept }) => {
    mocks.playlist = result(playlist(true));
    const props = { kind: 'playlist', playlistId: 5, name: 'Road Trip', ...callbacks } as const;
    const mounted = mount(props);
    const press = (testID: string) => {
      (queryByTestId(mounted.tree(), testID)?.props.onPress as () => void)();
      mounted.flush();
    };
    (byType(mounted.tree(), 'PlaylistActionsSheet').props.onSelect as () => void)();
    mounted.flush();
    if (all) {
      press('playlist-selection-toggle-all');
    } else {
      (rows(mounted.tree())[0].props.selection as { onToggle: () => void }).onToggle();
      mounted.flush();
    }
    press('playlist-selection-remove');
    const previousConfirm = queryByTestId(mounted.tree(), 'playlist-selection-remove-confirm');
    expect(previousConfirm?.props.disabled).toBe(false);
    mocks.playlist = result({ ...playlist(true), tracks, revision: 2 });
    mounted.update(props);
    expect(queryByTestId(mounted.tree(), 'playlist-selection-remove-sheet')?.props.visible).toBe(false);
    expect(queryByTestId(mounted.tree(), 'playlist-selection-error')?.props.message)
      .toBe(libraryStrings.selection.removalChanged);
    expect(textContent(mounted.tree())).toContain(libraryStrings.selection.selectedCount(kept));
    // Neither a queued native tap nor the current hidden footer can submit stale IDs.
    (previousConfirm?.props.onPress as () => void)();
    press('playlist-selection-remove-confirm');
    expect(mocks.removeEntries).not.toHaveBeenCalled();
    if (kept > 0) {
      press('playlist-selection-remove');
      press('playlist-selection-remove-confirm');
      expect(mocks.removeEntries).toHaveBeenCalledExactlyOnceWith({
        id: 5, entryIds: tracks.map((track) => track.playlist_entry_id), expectedRevision: 2,
      });
    }
  });

  it('enters from the liked-songs header and can remove liked songs', () => {
    mocks.liked = result(TRACKS.slice(0, 2).map(({ playlist_entry_id: _entry, ...rest }) => rest));
    const mounted = mount({ kind: 'liked', name: 'Lieblingstitel', ...callbacks });

    const pinAction = hero(mounted.tree()).props.pinAction as React.ReactNode;
    const select = elements(pinAction).find((element) => element.props.testID === 'playlist-liked-select');
    expect(select).toBeDefined();
    (select?.props.onPress as () => void)();
    mounted.flush();

    expect(queryByTestId(mounted.tree(), 'playlist-selection-header')).not.toBeNull();
    expect(queryByTestId(mounted.tree(), 'playlist-selection-remove')).not.toBeNull();
    const pinAfter = hero(mounted.tree()).props.pinAction as React.ReactNode;
    expect(elements(pinAfter).some((element) => element.props.testID === 'playlist-liked-select'))
      .toBe(false);
  });
});
