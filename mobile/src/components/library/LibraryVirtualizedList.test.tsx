import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ArtistSummary,
  PlaylistSummary,
  Track,
} from '../../api/types';
import type { LibraryPin } from '../../data/libraryPinsModel';
import type { SavedAlbum } from '../../data/savedAlbums';
import type { RecentPlay } from '../../domain/listeningStats';
import { libraryStrings } from '../../screens/libraryStrings';
import { flatStyle } from '../../test/render';
import {
  LIBRARY_POLICY_SECTION_STATE,
  type LibraryQuerySectionState,
} from './librarySectionState';
import {
  createLibraryListSections,
  LIBRARY_FILTER_ORDER,
  LIBRARY_SECTION_ORDER,
  LibraryVirtualizedList,
  libraryListItemKey,
  type LibraryCollections,
  type LibraryListItem,
  type LibrarySectionPresentations,
} from './LibraryVirtualizedList';

const hookMocks = vi.hoisted(() => ({
  memoSlot: 0,
  memoCache: new Map<number, { deps: readonly unknown[]; value: unknown }>(),
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    default: actual,
    useMemo: <T,>(factory: () => T, deps: readonly unknown[]) => {
      const slot = hookMocks.memoSlot++;
      const prev = hookMocks.memoCache.get(slot);
      if (
        prev !== undefined
        && prev.deps.length === deps.length
        && prev.deps.every((dep, idx) => Object.is(dep, deps[idx]))
      ) {
        return prev.value as T;
      }
      const value = factory();
      hookMocks.memoCache.set(slot, { deps, value });
      return value;
    },
    useCallback: <T,>(fn: T) => fn,
  };
});

beforeEach(() => {
  hookMocks.memoSlot = 0;
  hookMocks.memoCache.clear();
});

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Pressable: 'Pressable',
  RefreshControl: 'RefreshControl',
  SectionList: 'SectionList',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  View: 'View',
}));

type ElementProps = Record<string, unknown> & { children?: React.ReactNode };

function propsOf(node: React.ReactNode): ElementProps {
  if (node === null || typeof node !== 'object' || !('props' in node)) {
    throw new Error('Expected a React element');
  }
  return (node as React.ReactElement<ElementProps>).props;
}

function queryState(
  overrides: Partial<LibraryQuerySectionState> = {},
): LibraryQuerySectionState {
  return {
    kind: 'query',
    hasData: true,
    empty: false,
    pending: false,
    fetching: false,
    paused: false,
    stale: false,
    error: null,
    ...overrides,
  };
}

const playlist: PlaylistSummary = {
  id: 7,
  name: 'Night Drive',
  description: null,
  cover_url: null,
  is_public: false,
  track_count: 2,
  owner_id: 1,
  owner_name: null,
  owner_avatar_url: null,
  is_collaborative: false,
  is_owner: true,
  is_collaborator: false,
  can_edit_tracks: true,
  collaborator_count: 0,
  is_blend: false,
  blend_members: [],
};

const track = (id: string): Track => ({
  id,
  title: `Track ${id}`,
  artist: 'Artist',
  artist_id: 'artist-1',
  artists: [{ id: 'artist-1', name: 'Artist' }],
  album: 'Album',
  album_id: 'album-1',
  cover: '',
  duration_sec: 180,
  preview_url: null,
  rank: 1,
  release_date: '',
});

const recent = (id: string): RecentPlay => ({
  id,
  title: `Recent ${id}`,
  artist: 'Artist',
  artist_id: 'artist-1',
  artists: [{ id: 'artist-1', name: 'Artist' }],
  album: 'Album',
  album_id: 'album-1',
  cover: '',
  duration_sec: 180,
});

const artist: ArtistSummary = { id: 'artist-1', name: 'Artist', picture: '' };

const savedAlbum: SavedAlbum = {
  id: '302127',
  title: 'Discovery',
  artist: 'Daft Punk',
  artist_id: '27',
  cover: '',
  release_date: '2001-03-07',
  track_count: 14,
  saved_at: '2026-12-01T10:00:00',
};

function collections(): LibraryCollections {
  return {
    playlists: [playlist],
    savedAlbums: [savedAlbum],
    likedTracks: [track('duplicate'), track('duplicate')],
    recentTracks: [recent('duplicate'), recent('duplicate')],
    following: [artist],
  };
}

function presentations(
  overrides: Partial<
    Record<'playlists' | 'albums' | 'liked' | 'recent' | 'following', LibraryQuerySectionState>
  > = {},
  { downloadsEmpty = false }: { downloadsEmpty?: boolean } = {},
): LibrarySectionPresentations {
  return {
    playlists: {
      title: libraryStrings.library.playlists,
      state: overrides.playlists ?? queryState(),
      emptyText: libraryStrings.library.noPlaylists,
      onRetry: vi.fn(),
    },
    albums: {
      title: libraryStrings.library.savedAlbums,
      state: overrides.albums ?? queryState(),
      emptyText: libraryStrings.library.noAlbums,
      emptyHint: libraryStrings.library.noAlbumsHint,
      onRetry: vi.fn(),
    },
    liked: {
      title: libraryStrings.library.likedTracks,
      state: overrides.liked ?? queryState(),
      emptyText: libraryStrings.library.noLikes,
      onRetry: vi.fn(),
    },
    recent: {
      title: libraryStrings.library.recentlyHeard,
      state: overrides.recent ?? queryState(),
      emptyText: libraryStrings.library.noRecent,
      onRetry: vi.fn(),
    },
    downloads: {
      title: libraryStrings.library.downloads,
      state: LIBRARY_POLICY_SECTION_STATE,
      empty: downloadsEmpty,
    },
    following: {
      title: libraryStrings.library.following,
      state: overrides.following ?? queryState(),
      emptyText: libraryStrings.library.noFollowing,
      onRetry: vi.fn(),
    },
  };
}

describe('Library virtualized presentation', () => {
  it('builds all six sections in product order under one row data model', () => {
    const sections = createLibraryListSections(collections(), presentations());

    expect(sections.map((section) => section.id)).toEqual(LIBRARY_SECTION_ORDER);
    expect(sections.map((section) => section.data.map((item) => item.kind))).toEqual([
      ['playlist'],
      ['saved-album'],
      // The overview lists liked tracks only as their collection card.
      ['liked-collection'],
      ['recent-track', 'recent-track'],
      ['downloads-policy'],
      ['following-artist'],
    ]);
  });

  it('lists every downloaded song as its own virtualized row after the Downloads notices', () => {
    const sections = createLibraryListSections(
      { ...collections(), downloadedTracks: [track('dl'), track('dl'), track('other')] },
      presentations(),
    );
    const downloads = sections.find((section) => section.id === 'downloads');
    expect(downloads?.data).toEqual([
      { kind: 'downloads-policy' },
      { kind: 'downloaded-track', track: track('dl'), index: 0 },
      { kind: 'downloaded-track', track: track('dl'), index: 1 },
      { kind: 'downloaded-track', track: track('other'), index: 2 },
    ]);
    const keys = downloads!.data.map(libraryListItemKey);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('leads the playlists section with folders that share the overview preview', () => {
    const base = collections();
    const folderGroup = {
      folder: { id: 9, name: 'Chill', position: 0, playlist_ids: [], created_at: '2026-12-02' },
      playlists: [],
    };
    const sections = createLibraryListSections(
      { ...base, folders: [folderGroup, { ...folderGroup, folder: { ...folderGroup.folder, id: 10 } }] },
      presentations(),
      { collectionPreviewCount: 2 },
    );
    const playlistSection = sections.find((section) => section.id === 'playlists');
    expect(playlistSection?.data.map((item) => item.kind)).toEqual(['folder', 'folder', 'show-all']);
    expect(playlistSection?.data.at(-1)).toMatchObject({ kind: 'show-all', total: 3 });
    expect(libraryListItemKey(playlistSection!.data[0])).toBe('folder:9');
  });

  it('puts folders into the same TV grid as playlists, folders first', () => {
    const folderGroup = {
      folder: { id: 9, name: 'Chill', position: 0, playlist_ids: [], created_at: '2026-12-02' },
      playlists: [],
    };
    const sections = createLibraryListSections(
      {
        ...collections(),
        folders: [folderGroup],
        playlists: [playlist, { ...playlist, id: 8 }],
      },
      presentations(),
      { gridColumns: 2 },
    );
    const rows = sections.find((section) => section.id === 'playlists')!.data;

    expect(rows).toEqual([
      { kind: 'playlist-row', folders: [folderGroup], playlists: [playlist] },
      { kind: 'playlist-row', folders: [], playlists: [{ ...playlist, id: 8 }] },
    ]);
    expect(rows.map(libraryListItemKey)).toEqual(['playlist-row:folder-9,7', 'playlist-row:8']);
  });

  it('lists every liked track below the collection card when the liked chip is selected', () => {
    const sections = createLibraryListSections(collections(), presentations(), {
      filter: 'liked',
      previewCount: 1,
    });

    expect(sections.map((section) => section.id)).toEqual(['liked']);
    expect(sections[0].data.map((item) => item.kind))
      .toEqual(['liked-collection', 'liked-track', 'liked-track']);
  });

  it('leaves successfully loaded empty sections out of the overview only', () => {
    const allEmpty = presentations({
      playlists: queryState({ empty: true }),
      albums: queryState({ empty: true }),
      liked: queryState({ empty: true }),
      recent: queryState({ empty: true, stale: true }),
      following: queryState({ empty: true, fetching: true }),
    }, { downloadsEmpty: true });

    expect(createLibraryListSections(collections(), allEmpty)).toEqual([]);
    for (const id of LIBRARY_FILTER_ORDER) {
      if (id === 'all') continue;
      // A focused chip keeps its empty state (e.g. "create playlist").
      expect(createLibraryListSections(collections(), allEmpty, { filter: id })
        .map((section) => section.id)).toEqual([id]);
    }
  });

  it('keeps loading, failed and cached-error sections visible in the overview', () => {
    const sections = createLibraryListSections(collections(), presentations({
      playlists: queryState({ hasData: false, pending: true, fetching: true }),
      liked: queryState({ hasData: false, error: new Error('unavailable') }),
      recent: queryState({ empty: true, error: new Error('refresh failed') }),
      following: queryState({ empty: true, paused: true }),
    }));

    expect(sections.map((section) => section.id)).toEqual(LIBRARY_SECTION_ORDER);
  });

  it('withholds rows for loading/empty/error bodies but preserves last-good cached rows', () => {
    const sections = createLibraryListSections(collections(), presentations({
      playlists: queryState({ hasData: false, pending: true, fetching: true }),
      liked: queryState({ empty: true, error: new Error('refresh failed') }),
      recent: queryState({ hasData: false, error: new Error('unavailable') }),
      following: queryState({ error: new Error('refresh failed'), stale: true }),
    }));

    expect(sections.find((section) => section.id === 'playlists')?.data).toEqual([]);
    expect(sections.find((section) => section.id === 'liked')?.data).toEqual([]);
    expect(sections.find((section) => section.id === 'recent')?.data).toEqual([]);
    expect(sections.find((section) => section.id === 'downloads')?.data).toEqual([
      { kind: 'downloads-policy' },
    ]);
    expect(sections.find((section) => section.id === 'following')?.data).toEqual([
      { kind: 'following-artist', artist },
    ]);
  });

  it('uses occurrence-aware keys for duplicate play and history rows', () => {
    const liked = createLibraryListSections(collections(), presentations(), { filter: 'liked' })[0]
      .data;
    // "Zuletzt gehört" has no filter chip; without a previewCount the overview lists it fully.
    const recentSection = createLibraryListSections(collections(), presentations())
      .find((section) => section.id === 'recent');
    if (recentSection === undefined) throw new Error('overview is missing the recent section');
    const recentItems = recentSection.data;
    const keys = [...liked, ...recentItems].map(libraryListItemKey);

    expect(keys).toEqual([
      'liked:collection',
      'liked:duplicate:0',
      'liked:duplicate:1',
      'recent:duplicate:0',
      'recent:duplicate:1',
    ]);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('focuses one section and lists it completely when a filter chip is selected', () => {
    const sections = createLibraryListSections(collections(), presentations(), {
      filter: 'liked',
      previewCount: 1,
    });

    expect(sections.map((section) => section.id)).toEqual(['liked']);
    expect(sections[0].data.map(libraryListItemKey)).toEqual([
      'liked:collection',
      'liked:duplicate:0',
      'liked:duplicate:1',
    ]);
    expect(sections[0].truncated).toBe(false);
  });

  it('previews tracks in the overview without renumbering occurrences', () => {
    const sections = createLibraryListSections(collections(), presentations({
      liked: queryState({ hasData: false, error: new Error('unavailable') }),
    }), { previewCount: 1 });
    const likedSection = sections.find((section) => section.id === 'liked');
    const recentSection = sections.find((section) => section.id === 'recent');

    expect(recentSection?.data.map(libraryListItemKey)).toEqual(['recent:duplicate:0']);
    expect(recentSection?.truncated).toBe(true);
    // A failed section has no rows, so there is nothing to "show all" of.
    expect(likedSection?.truncated).toBe(false);
    expect(sections.find((section) => section.id === 'playlists')?.truncated).toBe(false);
    expect(() => createLibraryListSections(collections(), presentations(), { previewCount: 0 }))
      .toThrow('previewCount');
    expect(() => createLibraryListSections(collections(), presentations(), {
      collectionPreviewCount: 1.5,
    })).toThrow('collectionPreviewCount');
  });

  it('caps playlists and followed artists in the overview and ends them in a show-all row', () => {
    const many = {
      ...collections(),
      playlists: Array.from({ length: 9 }, (_, index) => ({ ...playlist, id: index + 1 })),
      following: Array.from({ length: 4 }, (_, index) => ({ ...artist, id: `artist-${index}` })),
    };
    const sections = createLibraryListSections(many, presentations(), {
      collectionPreviewCount: 6,
    });
    const playlistsSection = sections.find((section) => section.id === 'playlists');
    const followingSection = sections.find((section) => section.id === 'following');

    expect(playlistsSection?.data.map((item) => item.kind)).toEqual([
      ...Array<string>(6).fill('playlist'),
      'show-all',
    ]);
    expect(playlistsSection?.data.at(-1)).toEqual({
      kind: 'show-all',
      section: 'playlists',
      title: libraryStrings.library.playlists,
      total: 9,
    });
    expect(libraryListItemKey(playlistsSection!.data.at(-1)!)).toBe('playlists:show-all');
    // Four artists fit the preview: no show-all row.
    expect(followingSection?.data.map((item) => item.kind))
      .toEqual(Array<string>(4).fill('following-artist'));

    const tv = createLibraryListSections(many, presentations(), {
      collectionPreviewCount: 6,
      gridColumns: 2,
    }).find((section) => section.id === 'playlists');
    expect(tv?.data.map((item) => item.kind))
      .toEqual(['playlist-row', 'playlist-row', 'playlist-row', 'show-all']);

    const focused = createLibraryListSections(many, presentations(), {
      filter: 'playlists',
      collectionPreviewCount: 6,
    });
    expect(focused[0].data).toHaveLength(9);
    expect(focused[0].data.every((item) => item.kind === 'playlist')).toBe(true);
  });

  it('offers "show all" only for a previewed section and focuses it', () => {
    const onShowSection = vi.fn();
    const rendered = LibraryVirtualizedList({
      collections: collections(),
      presentations: presentations(),
      refreshing: false,
      onRefresh: vi.fn(),
      header: React.createElement('LibraryHero'),
      renderItem: () => React.createElement('LibraryRow'),
      bottomInset: 0,
      previewCount: 1,
      onShowSection,
    });
    const props = propsOf(rendered);
    const header = (section: unknown) => propsOf(propsOf(
      (props.renderSectionHeader as (info: { section: unknown }) => React.ReactElement)({ section }),
    ).children as React.ReactNode);
    const sections = props.sections as { id: string }[];

    expect(header(sections.find((section) => section.id === 'playlists')).onShowAll)
      .toBeUndefined();
    expect(header(sections.find((section) => section.id === 'liked')).onShowAll)
      .toBeUndefined();
    (header(sections.find((section) => section.id === 'recent')).onShowAll as () => void)();
    expect(onShowSection).toHaveBeenCalledExactlyOnceWith('recent');
  });

  it('renders the show-all row itself and switches to the matching filter', () => {
    const onShowSection = vi.fn();
    const renderItem = vi.fn(() => React.createElement('LibraryRow'));
    const rendered = LibraryVirtualizedList({
      collections: { ...collections(), playlists: [playlist, { ...playlist, id: 8 }] },
      presentations: presentations(),
      refreshing: false,
      onRefresh: vi.fn(),
      header: React.createElement('LibraryHero'),
      renderItem,
      bottomInset: 0,
      collectionPreviewCount: 1,
      onShowSection,
    });
    const props = propsOf(rendered);
    const playlistsSection = (props.sections as { id: string; data: LibraryListItem[] }[])
      .find((section) => section.id === 'playlists');
    const item = playlistsSection?.data.at(-1);
    expect(item?.kind).toBe('show-all');
    const row = (props.renderItem as (info: { item: LibraryListItem }) => React.ReactElement)({
      item: item!,
    });

    expect(renderItem).not.toHaveBeenCalled();
    expect(propsOf(row)).toMatchObject({
      sectionId: 'playlists',
      title: libraryStrings.library.playlists,
      total: 2,
    });
    (propsOf(row).onPress as () => void)();
    expect(onShowSection).toHaveBeenCalledExactlyOnceWith('playlists');

    const withoutHandler = propsOf(LibraryVirtualizedList({
      collections: { ...collections(), playlists: [playlist, { ...playlist, id: 8 }] },
      presentations: presentations(),
      refreshing: false,
      onRefresh: vi.fn(),
      header: React.createElement('LibraryHero'),
      renderItem,
      bottomInset: 0,
      collectionPreviewCount: 1,
    }));
    expect(() =>
      (withoutHandler.renderItem as (info: { item: LibraryListItem }) => React.ReactElement)({
        item: item!,
      }),
    ).toThrow('onShowSection');
  });

  it('shows one overview empty state when every section loaded empty', () => {
    const rendered = LibraryVirtualizedList({
      collections: collections(),
      presentations: presentations({
        playlists: queryState({ empty: true }),
        albums: queryState({ empty: true }),
        liked: queryState({ empty: true }),
        recent: queryState({ empty: true }),
        following: queryState({ empty: true }),
      }, { downloadsEmpty: true }),
      refreshing: false,
      onRefresh: vi.fn(),
      header: React.createElement('LibraryHero'),
      renderItem: () => React.createElement('LibraryRow'),
      bottomInset: 0,
    });
    const props = propsOf(rendered);

    expect(props.sections).toEqual([]);
    expect(propsOf(props.ListEmptyComponent as React.ReactNode)).toMatchObject({
      testID: 'library-overview-empty',
      title: libraryStrings.library.overviewEmpty,
    });
  });

  it('renders one bounded SectionList owner with the shared refresh and section presenters', () => {
    const onRefresh = vi.fn();
    const renderItem = vi.fn((item: LibraryListItem) =>
      React.createElement('LibraryRow', { kind: item.kind }),
    );
    const rendered = LibraryVirtualizedList({
      collections: collections(),
      presentations: presentations(),
      refreshing: true,
      onRefresh,
      header: React.createElement('LibraryHero'),
      renderItem,
      bottomInset: 96,
    });
    const props = propsOf(rendered);

    expect(rendered.type).toBe('SectionList');
    expect(props).toMatchObject({
      testID: 'library-list',
      accessibilityLabel: libraryStrings.library.title,
      stickySectionHeadersEnabled: false,
      initialNumToRender: 14,
      maxToRenderPerBatch: 12,
      windowSize: 9,
      removeClippedSubviews: false,
    });
    expect((props.sections as { id: string }[]).map((section) => section.id))
      .toEqual(LIBRARY_SECTION_ORDER);
    expect(flatStyle(props.contentContainerStyle).paddingBottom).toBe(96);

    const refresh = propsOf(props.refreshControl as React.ReactNode);
    expect(refresh).toMatchObject({
      testID: 'library-refresh',
      accessibilityLabel: libraryStrings.library.refreshAll,
      refreshing: true,
    });
    (refresh.onRefresh as () => void)();
    expect(onRefresh).toHaveBeenCalledOnce();

    const item: LibraryListItem = { kind: 'liked-track', track: track('42'), index: 0 };
    const row = (props.renderItem as (info: { item: LibraryListItem }) => React.ReactElement)({ item });
    expect(propsOf(row).kind).toBe('liked-track');
    expect(renderItem).toHaveBeenCalledWith(item);

    const likedSection = (props.sections as { id: string }[])
      .find((section) => section.id === 'liked');
    const heading = (props.renderSectionHeader as (
      info: { section: unknown },
    ) => React.ReactElement)({ section: likedSection });
    const footer = (props.renderSectionFooter as (
      info: { section: unknown },
    ) => React.ReactElement)({ section: likedSection });
    expect(propsOf(propsOf(heading).children as React.ReactNode)).toMatchObject({
      id: 'liked',
      onRetry: expect.any(Function),
    });
    expect(footer.props).toMatchObject({ id: 'liked', onRetry: expect.any(Function) });
  });

  it('memoizes sections identity across identical re-renders and chunks TV multi-column grids', () => {
    const stableCollections = collections();
    const stablePresentations = presentations();
    const baseProps = {
      collections: stableCollections,
      presentations: stablePresentations,
      refreshing: false,
      onRefresh: vi.fn(),
      header: React.createElement('LibraryHero'),
      renderItem: () => React.createElement('LibraryRow'),
      bottomInset: 96,
    };
    hookMocks.memoSlot = 0;
    const first = LibraryVirtualizedList(baseProps);
    hookMocks.memoSlot = 0;
    const second = LibraryVirtualizedList(baseProps);
    expect(propsOf(first).sections).toBe(propsOf(second).sections);

    const tvSections = createLibraryListSections(
      {
        ...stableCollections,
        playlists: [playlist, { ...playlist, id: 8 }, { ...playlist, id: 9 }],
        following: [artist, { ...artist, id: 'artist-2' }],
      },
      stablePresentations,
      { gridColumns: 2 },
    );
    expect(tvSections.find((section) => section.id === 'playlists')?.data).toHaveLength(2);
    expect(tvSections.find((section) => section.id === 'playlists')?.data[0]?.kind).toBe(
      'playlist-row',
    );
    expect(tvSections.find((section) => section.id === 'following')?.data).toHaveLength(1);
    expect(tvSections.find((section) => section.id === 'following')?.data[0]?.kind).toBe(
      'following-row',
    );
  });

  it('places saved albums after playlists, previews them and chunks TV grids', () => {
    const albums = Array.from({ length: 8 }, (_, index) => ({
      ...savedAlbum,
      id: String(100 + index),
    }));
    const overview = createLibraryListSections(
      { ...collections(), savedAlbums: albums },
      presentations(),
      { collectionPreviewCount: 6 },
    );
    expect(overview.map((section) => section.id).slice(0, 2)).toEqual(['playlists', 'albums']);
    const albumSection = overview.find((section) => section.id === 'albums');
    expect(albumSection?.title).toBe(libraryStrings.library.savedAlbums);
    expect(albumSection?.data.map((item) => item.kind)).toEqual([
      ...Array<string>(6).fill('saved-album'),
      'show-all',
    ]);
    expect(albumSection?.data.at(-1)).toEqual({
      kind: 'show-all',
      section: 'albums',
      title: libraryStrings.library.savedAlbums,
      total: 8,
    });
    expect(libraryListItemKey(albumSection!.data[0])).toBe('album:100');

    const focused = createLibraryListSections(
      { ...collections(), savedAlbums: albums },
      presentations(),
      { filter: 'albums', collectionPreviewCount: 6 },
    );
    expect(focused.map((section) => section.id)).toEqual(['albums']);
    expect(focused[0].data).toHaveLength(8);

    const tv = createLibraryListSections(
      { ...collections(), savedAlbums: albums.slice(0, 3) },
      presentations(),
      { gridColumns: 2 },
    ).find((section) => section.id === 'albums');
    expect(tv?.data.map((item) => item.kind)).toEqual(['saved-album-row', 'saved-album-row']);
    expect(libraryListItemKey(tv!.data[0])).toBe('album-row:100,101');

    // Loaded empty: the overview leaves it out, the focused chip keeps the empty state.
    const empty = presentations({ albums: queryState({ empty: true }) });
    expect(createLibraryListSections({ ...collections(), savedAlbums: [] }, empty)
      .map((section) => section.id)).not.toContain('albums');
    const focusedEmpty = createLibraryListSections(
      { ...collections(), savedAlbums: [] },
      empty,
      { filter: 'albums' },
    );
    expect(focusedEmpty).toHaveLength(1);
    expect(focusedEmpty[0]).toMatchObject({
      id: 'albums',
      emptyText: libraryStrings.library.noAlbums,
      emptyHint: libraryStrings.library.noAlbumsHint,
      data: [],
    });
  });
});

describe('Library pinned grid', () => {
  const pinned: LibraryPin[] = [
    { kind: 'liked', item_id: 'liked', position: 0, title: 'Lieblingstitel', subtitle: '', cover: null, item_count: 2 },
    { kind: 'playlist', item_id: '1', position: 1, title: 'Morning', subtitle: 'Me', cover: null, item_count: 3 },
  ];

  it('leads the overview with one pinned-grid row in the saved order', () => {
    const sections = createLibraryListSections({ ...collections(), pinned }, presentations());
    expect(sections.map((section) => section.id)).toEqual(['pinned', ...LIBRARY_SECTION_ORDER]);
    expect(sections[0].data).toEqual([{ kind: 'pinned-grid', pins: pinned }]);
    expect(libraryListItemKey(sections[0].data[0])).toBe('pinned:grid');
  });

  it('is hidden without pins and in a focused section', () => {
    expect(
      createLibraryListSections({ ...collections(), pinned: [] }, presentations()).map((s) => s.id),
    ).toEqual(LIBRARY_SECTION_ORDER);
    expect(
      createLibraryListSections({ ...collections(), pinned }, presentations(), { filter: 'playlists' })
        .map((s) => s.id),
    ).toEqual(['playlists']);
  });

  it('renders the grid through renderItem without a section header or footer', () => {
    const renderItem = vi.fn((item: LibraryListItem) =>
      React.createElement('LibraryRow', { kind: item.kind }),
    );
    const rendered = LibraryVirtualizedList({
      collections: { ...collections(), pinned },
      presentations: presentations(),
      refreshing: false,
      onRefresh: vi.fn(),
      header: React.createElement('LibraryHero'),
      renderItem,
      bottomInset: 0,
    });
    const props = propsOf(rendered);
    const section = (props.sections as { id: string; data: LibraryListItem[] }[])[0];
    expect(section.id).toBe('pinned');
    (props.renderItem as (info: { item: LibraryListItem }) => React.ReactElement)({ item: section.data[0] });
    expect(renderItem).toHaveBeenCalledWith({ kind: 'pinned-grid', pins: pinned });
    expect((props.renderSectionHeader as (info: { section: unknown }) => unknown)({ section })).toBeNull();
    expect((props.renderSectionFooter as (info: { section: unknown }) => unknown)({ section })).toBeNull();
  });

  it('on TV leaves out history and downloads, marks the first row and drops the empty hint', () => {
    const renderItem = vi.fn((item: LibraryListItem) =>
      React.createElement('LibraryRow', { kind: item.kind }),
    );
    const rendered = LibraryVirtualizedList({
      collections: { ...collections(), pinned },
      presentations: presentations(),
      refreshing: false,
      onRefresh: vi.fn(),
      header: React.createElement('LibraryHero'),
      renderItem,
      bottomInset: 0,
      gridColumns: 2,
      tvMode: true,
    });
    const props = propsOf(rendered);
    const sections = props.sections as { id: string; data: LibraryListItem[] }[];
    expect(sections.map((section) => section.id))
      .toEqual(['pinned', 'playlists', 'albums', 'liked', 'following']);

    const render = props.renderItem as (info: { item: LibraryListItem }) => React.ReactElement;
    render({ item: sections[0].data[0] });
    expect(renderItem).toHaveBeenLastCalledWith(sections[0].data[0], true);
    render({ item: sections[1].data[0] });
    expect(renderItem).toHaveBeenLastCalledWith(sections[1].data[0], false);
    expect(propsOf(props.ListEmptyComponent as React.ReactNode).message).toBeUndefined();

    expect(() =>
      createLibraryListSections(collections(), presentations(), {
        filter: 'downloads',
        hiddenSections: ['downloads'],
      }),
    ).toThrow('hidden');
  });
});
