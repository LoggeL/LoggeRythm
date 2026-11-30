import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ArtistSummary,
  PlaylistSummary,
  Track,
} from '../../api/types';
import type { RecentPlay } from '../../domain/listeningStats';
import { libraryStrings } from '../../screens/libraryStrings';
import { flatStyle } from '../../test/render';
import {
  LIBRARY_POLICY_SECTION_STATE,
  type LibraryQuerySectionState,
} from './librarySectionState';
import {
  createLibraryListSections,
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

function collections(): LibraryCollections {
  return {
    playlists: [playlist],
    likedTracks: [track('duplicate'), track('duplicate')],
    recentTracks: [recent('duplicate'), recent('duplicate')],
    following: [artist],
  };
}

function presentations(
  overrides: Partial<Record<'playlists' | 'liked' | 'recent' | 'following', LibraryQuerySectionState>> = {},
): LibrarySectionPresentations {
  return {
    playlists: {
      title: libraryStrings.library.playlists,
      state: overrides.playlists ?? queryState(),
      emptyText: libraryStrings.library.noPlaylists,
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
  it('builds all five sections in product order under one row data model', () => {
    const sections = createLibraryListSections(collections(), presentations());

    expect(sections.map((section) => section.id)).toEqual(LIBRARY_SECTION_ORDER);
    expect(sections.map((section) => section.data.map((item) => item.kind))).toEqual([
      ['playlist'],
      ['liked-collection', 'liked-track', 'liked-track'],
      ['recent-track', 'recent-track'],
      ['downloads-policy'],
      ['following-artist'],
    ]);
  });

  it('withholds rows for loading/empty/error bodies but preserves last-good cached rows', () => {
    const sections = createLibraryListSections(collections(), presentations({
      playlists: queryState({ hasData: false, pending: true, fetching: true }),
      liked: queryState({ empty: true }),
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
    const sections = createLibraryListSections(collections(), presentations());
    const liked = sections.find((section) => section.id === 'liked')?.data ?? [];
    const recentItems = sections.find((section) => section.id === 'recent')?.data ?? [];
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
      filter: 'recent',
      previewCount: 1,
    });

    expect(sections.map((section) => section.id)).toEqual(['recent']);
    expect(sections[0].data.map(libraryListItemKey)).toEqual([
      'recent:duplicate:0',
      'recent:duplicate:1',
    ]);
    expect(sections[0].truncated).toBe(false);
  });

  it('previews tracks in the overview without renumbering occurrences', () => {
    const sections = createLibraryListSections(collections(), presentations({
      recent: queryState({ hasData: false, error: new Error('unavailable') }),
    }), { previewCount: 1 });
    const liked = sections.find((section) => section.id === 'liked');
    const recentSection = sections.find((section) => section.id === 'recent');

    expect(liked?.data.map(libraryListItemKey)).toEqual(['liked:collection', 'liked:duplicate:0']);
    expect(liked?.truncated).toBe(true);
    // A failed section has no rows, so there is nothing to "show all" of.
    expect(recentSection?.truncated).toBe(false);
    expect(sections.find((section) => section.id === 'playlists')?.truncated).toBe(false);
    expect(() => createLibraryListSections(collections(), presentations(), { previewCount: 0 }))
      .toThrow('previewCount');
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
    (header(sections.find((section) => section.id === 'liked')).onShowAll as () => void)();
    expect(onShowSection).toHaveBeenCalledExactlyOnceWith('liked');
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
});
