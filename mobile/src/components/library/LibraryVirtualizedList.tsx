import React, { useCallback, useMemo } from 'react';
import {
  RefreshControl,
  SectionList,
  StyleSheet,
  View,
} from 'react-native';
import type {
  ArtistSummary,
  PlaylistFolder,
  PlaylistSummary,
  Track,
} from '../../api/types';
import type { LibraryPin } from '../../data/libraryPins';
import type { SavedAlbum } from '../../data/savedAlbums';
import type { RecentPlay } from '../../domain/listeningStats';
import { libraryStrings } from '../../screens/libraryStrings';
import { colors, layout, spacing } from '../../theme';
import type { AppIconName } from '../AppIcon';
import { EmptyState } from '../ui';
import { LibraryShowAllRow } from './LibraryRows';
import {
  LibrarySectionFooter,
  LibrarySectionHeader,
  librarySectionShowsContent,
} from './LibrarySection';
import {
  resolveLibrarySectionVisualState,
  type LibrarySectionState,
} from './librarySectionState';

export const LIBRARY_SECTION_ORDER = [
  'playlists',
  'albums',
  'liked',
  'recent',
  'downloads',
  'following',
] as const;

export type LibrarySectionId = (typeof LIBRARY_SECTION_ORDER)[number];

/**
 * Sections that get their own filter chip. "Zuletzt gehört" stays a 5-row preview in
 * the overview only; its "show all" opens the full listening history instead of a
 * truncated filter view (stats.recent is capped server-side).
 */
export type LibraryFilterSectionId = Exclude<LibrarySectionId, 'recent'>;

export const LIBRARY_FILTER_ORDER = [
  'all',
  ...LIBRARY_SECTION_ORDER.filter((id): id is LibraryFilterSectionId => id !== 'recent'),
] as const;

/** `all` lists every section; a section id focuses the list on that one section. */
export type LibraryFilter = (typeof LIBRARY_FILTER_ORDER)[number];

export interface LibraryFolderGroup {
  folder: PlaylistFolder;
  playlists: readonly PlaylistSummary[];
}

export type LibraryListItem =
  /** „Angeheftet“: the whole two-column grid of pins as one row (overview only). */
  | { kind: 'pinned-grid'; pins: readonly LibraryPin[] }
  /** A playlist folder as a full-width row of the single-column list, before loose playlists. */
  | { kind: 'folder'; folder: PlaylistFolder; playlistCount: number }
  | { kind: 'playlist'; playlist: PlaylistSummary }
  /**
   * One row of the multi-column playlists grid: folders are cells like
   * playlists and come first.
   */
  | {
      kind: 'playlist-row';
      folders: readonly LibraryFolderGroup[];
      playlists: readonly PlaylistSummary[];
    }
  | { kind: 'saved-album'; album: SavedAlbum }
  | { kind: 'saved-album-row'; albums: readonly SavedAlbum[] }
  | { kind: 'liked-collection' }
  | { kind: 'liked-track'; track: Track; index: number }
  | { kind: 'recent-track'; play: RecentPlay; index: number }
  | { kind: 'downloads-policy' }
  /** One downloaded song; its own list row so long download lists stay virtualized. */
  | { kind: 'downloaded-track'; track: Track; index: number }
  | { kind: 'following-artist'; artist: ArtistSummary }
  | { kind: 'following-row'; artists: readonly ArtistSummary[] }
  /** Last row of an overview preview; focuses the complete section. */
  | { kind: 'show-all'; section: LibrarySectionId; title: string; total: number };

/** Rows the screen renders; `show-all` rows are owned by the list itself. */
export type LibraryContentItem = Exclude<LibraryListItem, { kind: 'show-all' }>;

interface SharedPresentation {
  title: string;
  action?: React.ReactNode;
}

interface QueryPresentation extends SharedPresentation {
  state: Extract<LibrarySectionState, { kind: 'query' }>;
  emptyText: string;
  emptyHint?: string;
  emptyIcon?: AppIconName;
  emptyAction?: React.ReactNode;
  onRetry: () => void;
}

interface PolicyPresentation extends SharedPresentation {
  state: Extract<LibrarySectionState, { kind: 'policy' }>;
  /**
   * The local collection loaded successfully and holds nothing. Only then is
   * the section left out of the overview; loading/unavailable stay visible.
   */
  empty: boolean;
}

export interface LibrarySectionPresentations {
  playlists: QueryPresentation;
  albums: QueryPresentation;
  liked: QueryPresentation;
  recent: QueryPresentation;
  downloads: PolicyPresentation;
  following: QueryPresentation;
}

export interface LibraryCollections {
  /** Top-level playlists: those in no folder. */
  playlists: readonly PlaylistSummary[];
  /** Playlist folders in their saved order; omitted means none. */
  folders?: readonly LibraryFolderGroup[];
  /** Saved albums, newest save first. */
  savedAlbums: readonly SavedAlbum[];
  likedTracks: readonly Track[];
  recentTracks: readonly RecentPlay[];
  following: readonly ArtistSummary[];
  /**
   * Songs downloaded for this account, newest first, listed below the
   * Downloads notices and playlists. Pass them only while the local
   * collection is ready; omitted means none.
   */
  downloadedTracks?: readonly Track[];
  /**
   * „Angeheftet“ in the saved order; omitted or empty hides the block. Shown
   * only in the `all` overview, above every other section.
   */
  pinned?: readonly LibraryPin[];
}

interface PinnedListSection {
  id: 'pinned';
  title: string;
  data: LibraryListItem[];
  truncated: false;
}

interface QueryListSection extends QueryPresentation {
  id: Exclude<LibrarySectionId, 'downloads'>;
  data: LibraryListItem[];
  /** Rows were cut to a preview; the section offers "show all". */
  truncated: boolean;
}

interface PolicyListSection extends PolicyPresentation {
  id: 'downloads';
  data: LibraryListItem[];
  truncated: false;
}

export interface LibraryListOptions {
  /** Defaults to `all`. */
  filter?: LibraryFilter;
  /**
   * In the `all` overview, recent tracks are cut to this many rows (occurrence
   * indexes are unchanged). A focused section always lists everything.
   */
  previewCount?: number;
  /**
   * In the `all` overview, playlists, saved albums and followed artists are cut to this many
   * entries and closed by a "show all" row. A focused section lists everything.
   */
  collectionPreviewCount?: number;
  /**
   * Optional multi-column chunking for 16:9 Android TV grids (`playlists`,
   * `albums` and `following`). Defaults to 1 (single-column phone list).
   */
  gridColumns?: number;
  /** Sections this device leaves out altogether (TV: history preview and downloads). */
  hiddenSections?: readonly LibrarySectionId[];
}

/**
 * Android TV browses and plays: the history preview repeats Home's „Weiterhören"
 * and the TV keeps no downloads.
 */
const TV_HIDDEN_SECTIONS: readonly LibrarySectionId[] = ['recent', 'downloads'];

export type LibraryListSection = QueryListSection | PolicyListSection | PinnedListSection;

function chunkItems<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

type PlaylistGridCell =
  | { type: 'folder'; group: LibraryFolderGroup }
  | { type: 'playlist'; playlist: PlaylistSummary };

/** Folders and playlists share one grid, in list order: folders first. */
function playlistGridRows(
  folders: readonly LibraryFolderGroup[],
  playlists: readonly PlaylistSummary[],
  columns: number,
): LibraryListItem[] {
  const cells: PlaylistGridCell[] = [
    ...folders.map((group): PlaylistGridCell => ({ type: 'folder', group })),
    ...playlists.map((playlist): PlaylistGridCell => ({ type: 'playlist', playlist })),
  ];
  return chunkItems(cells, columns).map((row): LibraryListItem => ({
    kind: 'playlist-row',
    folders: row.flatMap((cell) => (cell.type === 'folder' ? [cell.group] : [])),
    playlists: row.flatMap((cell) => (cell.type === 'playlist' ? [cell.playlist] : [])),
  }));
}

function visibleItems(
  state: LibrarySectionState,
  items: LibraryListItem[],
): LibraryListItem[] {
  return librarySectionShowsContent(state) ? items : [];
}

function assertPreviewCount(name: string, value: number | undefined): void {
  if (value !== undefined && (!Number.isInteger(value) || value < 1)) {
    throw new Error(`Library ${name} must be a positive integer`);
  }
}

/**
 * Whether the overview may leave a section out: only a successful, empty
 * response without a pending refresh failure. Loading, failed and cached-error
 * states always stay visible.
 */
export function libraryOverviewHidesSection(section: LibraryListSection): boolean {
  if (section.id === 'pinned') return section.data.length === 0;
  if (section.state.kind === 'policy') {
    if (section.id !== 'downloads') {
      throw new Error(`Library section ${section.id} has an unexpected policy state`);
    }
    return section.empty;
  }
  const visual = resolveLibrarySectionVisualState(section.state);
  return (
    visual.body === 'empty'
    && visual.notice !== 'cached-offline'
    && visual.notice !== 'cached-refresh-error'
  );
}

/**
 * Builds the six production Library sections in their fixed visual order,
 * optionally focused on one section. The `all` overview leaves out sections
 * that loaded empty, lists liked tracks only as their collection card and
 * previews the other collections.
 */
export function createLibraryListSections(
  collections: LibraryCollections,
  presentations: LibrarySectionPresentations,
  {
    filter = 'all',
    previewCount,
    collectionPreviewCount,
    gridColumns = 1,
    hiddenSections = [],
  }: LibraryListOptions = {},
): LibraryListSection[] {
  assertPreviewCount('previewCount', previewCount);
  assertPreviewCount('collectionPreviewCount', collectionPreviewCount);
  if (!Number.isInteger(gridColumns) || gridColumns < 1) {
    throw new Error('Library gridColumns must be a positive integer');
  }
  if (filter !== 'all' && hiddenSections.includes(filter)) {
    throw new Error(`Library section ${filter} is hidden and cannot be focused`);
  }
  const overview = filter === 'all';
  const limitOf = (count: number | undefined): number | null =>
    overview && count !== undefined ? count : null;
  const trackLimit = limitOf(previewCount);
  const collectionLimit = limitOf(collectionPreviewCount);
  const preview = <T,>(items: readonly T[], limit: number | null): readonly T[] =>
    limit === null ? items : items.slice(0, limit);
  const cut = (state: LibrarySectionState, total: number, limit: number | null): boolean =>
    limit !== null && total > limit && librarySectionShowsContent(state);
  const showAll = (
    section: 'playlists' | 'albums' | 'following',
    truncated: boolean,
    total: number,
  ): LibraryListItem[] =>
    truncated
      ? [{ kind: 'show-all', section, title: presentations[section].title, total }]
      : [];

  // Folders lead the section and count toward the overview preview.
  const folders = collections.folders ?? [];
  const playlistTotal = folders.length + collections.playlists.length;
  const playlistsTruncated = cut(
    presentations.playlists.state,
    playlistTotal,
    collectionLimit,
  );
  const shownFolders = preview(folders, collectionLimit);
  const shownPlaylists = preview(
    collections.playlists,
    collectionLimit === null ? null : Math.max(0, collectionLimit - shownFolders.length),
  );
  const playlistItems: LibraryListItem[] = [
    ...(gridColumns > 1
      ? playlistGridRows(shownFolders, shownPlaylists, gridColumns)
      : [
          ...shownFolders.map((group): LibraryListItem => ({
            kind: 'folder',
            folder: group.folder,
            playlistCount: group.playlists.length,
          })),
          ...shownPlaylists.map((playlist): LibraryListItem => ({ kind: 'playlist', playlist })),
        ]),
    ...showAll('playlists', playlistsTruncated, playlistTotal),
  ];

  const albumsTruncated = cut(
    presentations.albums.state,
    collections.savedAlbums.length,
    collectionLimit,
  );
  const shownAlbums = preview(collections.savedAlbums, collectionLimit);
  const albumItems: LibraryListItem[] = [
    ...(gridColumns > 1
      ? chunkItems(shownAlbums, gridColumns).map((albums): LibraryListItem => ({
          kind: 'saved-album-row',
          albums,
        }))
      : shownAlbums.map((album): LibraryListItem => ({ kind: 'saved-album', album }))),
    ...showAll('albums', albumsTruncated, collections.savedAlbums.length),
  ];

  const followingTruncated = cut(
    presentations.following.state,
    collections.following.length,
    collectionLimit,
  );
  const shownFollowing = preview(collections.following, collectionLimit);
  const followingItems: LibraryListItem[] = [
    ...(gridColumns > 1
      ? chunkItems(shownFollowing, gridColumns).map((artists): LibraryListItem => ({
          kind: 'following-row',
          artists,
        }))
      : shownFollowing.map((artist): LibraryListItem => ({ kind: 'following-artist', artist }))),
    ...showAll('following', followingTruncated, collections.following.length),
  ];

  // The overview lists liked tracks only as the collection card; the focused
  // section lists every liked track below it.
  const likedTrackItems: LibraryListItem[] = overview
    ? []
    : collections.likedTracks.map((track, index) => ({ kind: 'liked-track', track, index }));

  const pinned = collections.pinned ?? [];
  const sections: LibraryListSection[] = [
    {
      id: 'pinned',
      title: libraryStrings.pins.title,
      truncated: false,
      data: overview && pinned.length > 0 ? [{ kind: 'pinned-grid', pins: pinned }] : [],
    },
    {
      id: 'playlists',
      ...presentations.playlists,
      // Previewed playlists end in a "show all" row instead of a header link.
      truncated: false,
      data: visibleItems(presentations.playlists.state, playlistItems),
    },
    {
      id: 'albums',
      ...presentations.albums,
      // Previewed albums end in a "show all" row instead of a header link.
      truncated: false,
      data: visibleItems(presentations.albums.state, albumItems),
    },
    {
      id: 'liked',
      ...presentations.liked,
      truncated: false,
      data: visibleItems(presentations.liked.state, [
        { kind: 'liked-collection' },
        ...likedTrackItems,
      ]),
    },
    {
      id: 'recent',
      ...presentations.recent,
      truncated: cut(presentations.recent.state, collections.recentTracks.length, trackLimit),
      data: visibleItems(
        presentations.recent.state,
        preview(collections.recentTracks, trackLimit).map((play, index) => ({
          kind: 'recent-track',
          play,
          index,
        })),
      ),
    },
    {
      id: 'downloads',
      ...presentations.downloads,
      truncated: false,
      data: [
        { kind: 'downloads-policy' },
        ...(collections.downloadedTracks ?? []).map((track, index): LibraryListItem => ({
          kind: 'downloaded-track',
          track,
          index,
        })),
      ],
    },
    {
      id: 'following',
      ...presentations.following,
      truncated: false,
      data: visibleItems(presentations.following.state, followingItems),
    },
  ];

  return overview
    ? sections.filter(
        (section) =>
          !(section.id !== 'pinned' && hiddenSections.includes(section.id))
          && !libraryOverviewHidesSection(section),
      )
    : sections.filter((section) => section.id === filter);
}

/** Stable across virtualized unmount/remount; occurrence indexes preserve duplicates. */
export function libraryListItemKey(item: LibraryListItem): string {
  switch (item.kind) {
    case 'pinned-grid':
      return 'pinned:grid';
    case 'folder':
      return `folder:${item.folder.id}`;
    case 'playlist':
      return `playlist:${item.playlist.id}`;
    case 'playlist-row':
      return `playlist-row:${[
        ...item.folders.map((group) => `folder-${group.folder.id}`),
        ...item.playlists.map((playlist) => String(playlist.id)),
      ].join(',')}`;
    case 'saved-album':
      return `album:${item.album.id}`;
    case 'saved-album-row':
      return `album-row:${item.albums.map((album) => album.id).join(',')}`;
    case 'liked-collection':
      return 'liked:collection';
    case 'liked-track':
      return `liked:${item.track.id}:${item.index}`;
    case 'recent-track':
      return `recent:${item.play.id}:${item.index}`;
    case 'downloads-policy':
      return 'downloads:policy';
    case 'downloaded-track':
      return `downloaded:${item.track.id}:${item.index}`;
    case 'following-artist':
      return `following:${item.artist.id}`;
    case 'following-row':
      return `following-row:${item.artists.map((artist) => artist.id).join(',')}`;
    case 'show-all':
      return `${item.section}:show-all`;
  }
}

function sectionHeading(
  section: LibraryListSection,
  onShowSection: ((id: LibrarySectionId) => void) | undefined,
) {
  // The pinned grid draws its own heading and has no remote states.
  if (section.id === 'pinned') return null;
  if (section.id === 'downloads') {
    return (
      <LibrarySectionHeader
        id={section.id}
        title={section.title}
        state={section.state}
        action={section.action}
      />
    );
  }
  return (
    <LibrarySectionHeader
      id={section.id}
      title={section.title}
      state={section.state}
      emptyText={section.emptyText}
      emptyHint={section.emptyHint}
      emptyIcon={section.emptyIcon}
      emptyAction={section.emptyAction}
      onRetry={section.onRetry}
      action={section.action}
      onShowAll={
        section.truncated && onShowSection !== undefined
          ? () => onShowSection(section.id)
          : undefined
      }
    />
  );
}

function sectionHeader(
  section: LibraryListSection,
  onShowSection: ((id: LibrarySectionId) => void) | undefined,
) {
  if (section.id === 'pinned') return null;
  return <View style={styles.sectionHeader}>{sectionHeading(section, onShowSection)}</View>;
}

function sectionFooter(section: LibraryListSection, tvMode: boolean) {
  if (section.id === 'pinned') return null;
  if (section.id === 'downloads') {
    return (
      <LibrarySectionFooter
        id={section.id}
        title={section.title}
        state={section.state}
        action={section.action}
      />
    );
  }
  return (
    <LibrarySectionFooter
      id={section.id}
      title={section.title}
      state={section.state}
      emptyText={section.emptyText}
      onRetry={section.onRetry}
      action={section.action}
      tvMode={tvMode}
    />
  );
}

export interface LibraryVirtualizedListProps extends LibraryListOptions {
  collections: LibraryCollections;
  presentations: LibrarySectionPresentations;
  refreshing: boolean;
  onRefresh: () => void;
  header: React.ReactElement;
  /** `firstOnTv` marks the list's first content row on Android TV (initial D-pad focus). */
  renderItem: (item: LibraryContentItem, firstOnTv?: boolean) => React.ReactElement;
  /** Android TV: fewer sections, no touch hints, no passive focus stops. */
  tvMode?: boolean;
  /** `paddingBottom` that clears the mini player: pass `useBottomInset()`. */
  bottomInset: number;
  /** Focuses a previewed section when its "show all" link or row is pressed. */
  onShowSection?: (id: LibrarySectionId) => void;
}

/** The Library's only vertical scroll owner. */
export function LibraryVirtualizedList({
  collections,
  presentations,
  refreshing,
  onRefresh,
  header,
  renderItem,
  bottomInset,
  filter,
  previewCount,
  collectionPreviewCount,
  gridColumns,
  onShowSection,
  tvMode = false,
}: LibraryVirtualizedListProps) {
  const {
    playlists,
    folders,
    savedAlbums,
    likedTracks,
    recentTracks,
    following,
    pinned,
    downloadedTracks,
  } = collections;
  const {
    playlists: playlistsPresentation,
    albums: albumsPresentation,
    liked: likedPresentation,
    recent: recentPresentation,
    downloads: downloadsPresentation,
    following: followingPresentation,
  } = presentations;
  const sections = useMemo(
    () =>
      createLibraryListSections(
        {
          playlists,
          folders,
          savedAlbums,
          likedTracks,
          recentTracks,
          following,
          pinned,
          downloadedTracks,
        },
        {
          playlists: playlistsPresentation,
          albums: albumsPresentation,
          liked: likedPresentation,
          recent: recentPresentation,
          downloads: downloadsPresentation,
          following: followingPresentation,
        },
        {
          filter,
          previewCount,
          collectionPreviewCount,
          gridColumns,
          hiddenSections: tvMode ? TV_HIDDEN_SECTIONS : undefined,
        },
      ),
    [
      playlists,
      folders,
      savedAlbums,
      likedTracks,
      recentTracks,
      following,
      pinned,
      downloadedTracks,
      playlistsPresentation,
      albumsPresentation,
      likedPresentation,
      recentPresentation,
      downloadsPresentation,
      followingPresentation,
      filter,
      previewCount,
      collectionPreviewCount,
      gridColumns,
      tvMode,
    ],
  );
  const firstTvItem = tvMode
    ? sections.find((section) => section.data.length > 0)?.data[0]
    : undefined;
  const renderListItem = useCallback(
    ({ item }: { item: LibraryListItem }) => {
      if (item.kind !== 'show-all') {
        return tvMode ? renderItem(item, item === firstTvItem) : renderItem(item);
      }
      if (onShowSection === undefined) {
        throw new Error(
          `Library section ${item.section} was previewed without an onShowSection handler`,
        );
      }
      return (
        <LibraryShowAllRow
          sectionId={item.section}
          title={item.title}
          total={item.total}
          onPress={() => onShowSection(item.section)}
        />
      );
    },
    [firstTvItem, onShowSection, renderItem, tvMode],
  );
  const renderHeader = useCallback(
    ({ section }: { section: LibraryListSection }) => sectionHeader(section, onShowSection),
    [onShowSection],
  );
  const renderFooter = useCallback(
    ({ section }: { section: LibraryListSection }) => sectionFooter(section, tvMode),
    [tvMode],
  );
  const contentContainerStyle = useMemo(
    () => [styles.content, { paddingBottom: bottomInset }],
    [bottomInset],
  );
  return (
    <SectionList
      testID="library-list"
      accessibilityLabel={libraryStrings.library.title}
      sections={sections}
      keyExtractor={libraryListItemKey}
      renderItem={renderListItem}
      renderSectionHeader={renderHeader}
      renderSectionFooter={renderFooter}
      ListHeaderComponent={header}
      ListEmptyComponent={
        // Only the overview can end up without sections: every one loaded empty.
        <EmptyState
          testID="library-overview-empty"
          title={libraryStrings.library.overviewEmpty}
          // The hint is about creating and collecting, which the TV does not offer here.
          message={tvMode ? undefined : libraryStrings.library.overviewEmptyHint}
        />
      }
      refreshControl={
        <RefreshControl
          testID="library-refresh"
          accessibilityLabel={libraryStrings.library.refreshAll}
          refreshing={refreshing}
          onRefresh={onRefresh}
          tintColor={colors.accent}
          colors={[colors.accent]}
          progressBackgroundColor={colors.surfaceElevated}
        />
      }
      stickySectionHeadersEnabled={false}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      initialNumToRender={14}
      maxToRenderPerBatch={12}
      windowSize={9}
      removeClippedSubviews={false}
      contentContainerStyle={contentContainerStyle}
    />
  );
}

const styles = StyleSheet.create({
  content: { paddingTop: spacing.md },
  sectionHeader: { paddingTop: layout.sectionGap },
});
