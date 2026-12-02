import type React from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { Track } from '../api/types';
import type { OfflinePlaylistBrowseSummary } from '../offline/browse';
import { byTestId as byTestID, elements, textContent as textLines } from '../test/render';
import { strings } from '../localization';
import { LibraryFilterBar } from '../components/library/LibraryFilterBar';
import { LibrarySavedAlbumRow } from '../components/library/LibraryRows';
import { LibrarySectionHeader } from '../components/library/LibrarySection';
import { LIBRARY_SECTION_ORDER } from '../components/library/LibraryVirtualizedList';
import { libraryQuerySectionState } from '../components/library/librarySectionState';
import type { SavedAlbum } from '../data/savedAlbums';
import { LibraryDownloadsList, LibraryLikedTrackRow, showLibrarySection } from './LibraryScreen';
import { libraryStrings } from './libraryStrings';

vi.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));
vi.mock('../navigation/headerChrome', () => ({ TabRootProfileAction: 'TabRootProfileAction' }));
vi.mock('react-native', () => ({
  AccessibilityInfo: { announceForAccessibility: vi.fn() },
  ActivityIndicator: 'ActivityIndicator',
  Image: 'Image',
  Modal: 'Modal',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Switch: 'Switch',
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View',
}));
vi.mock('../components/AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../components/ui', async (original) => ({
  ...(await original<typeof import('../components/ui')>()),
  BottomSheet: 'BottomSheet',
  PressableScale: 'PressableScale',
  TrackRowSkeleton: 'TrackRowSkeleton',
}));
vi.mock('../hooks/useBottomInset', () => ({ useBottomInset: () => 96 }));

vi.mock('../components/track/StandardTrackRow', () => ({
  default: 'StandardTrackRow',
}));
vi.mock('../components/library/LibraryRecentRow', () => ({
  LibraryRecentRow: 'LibraryRecentRow',
}));

vi.mock('../auth/AuthContext', () => ({ useAuth: vi.fn() }));
vi.mock('../components/trackActions', () => ({ showTrackActions: vi.fn() }));
vi.mock('../data', () => ({
  musicCacheScope: vi.fn(),
  musicMutations: { createPlaylist: vi.fn() },
  musicQueries: {},
  queryKeys: { playlists: { owned: vi.fn(), public: vi.fn() } },
  refreshLibraryAutoBrowse: vi.fn(),
}));
vi.mock('../player/browseTree', () => ({ refreshBrowseTree: vi.fn() }));
vi.mock('../player/controller', () => ({ playTracks: vi.fn(), playTrackRow: vi.fn() }));
vi.mock('../player/notices', () => ({ reportPlayerNotice: vi.fn() }));
vi.mock('../offline/hooks', () => ({ useOfflineDownloads: vi.fn(), useOfflineManifestState: vi.fn() }));
const autoLikedMock = vi.hoisted(() => ({
  state: {
    scope: 'scope-1' as string | null,
    settings: { enabled: false },
    failures: [] as unknown[],
    status: 'off',
    excludedTrackIds: [] as string[],
    exclusionUndo: 'idle',
  },
  clearAutoLikedExclusions: vi.fn(async () => undefined),
}));
vi.mock('../offline/autoLikedDownloads', () => ({
  useAutoLikedOffline: () => autoLikedMock.state,
  retryAutoLikedFailures: vi.fn(async () => undefined),
  clearAutoLikedExclusions: autoLikedMock.clearAutoLikedExclusions,
}));

type ElementProps = Record<string, unknown> & { children?: React.ReactNode };

function propsOf(node: React.ReactNode): ElementProps {
  if (node === null || typeof node !== 'object' || !('props' in node)) {
    throw new Error('Expected a React element');
  }
  return (node as React.ReactElement<ElementProps>).props;
}

function textContent(node: React.ReactNode): string {
  return textLines(node).join(' ');
}

const track: Track = {
  id: '42',
  title: 'Liked duplicate',
  artist: 'Primary',
  artist_id: '7',
  artists: [
    { id: '7', name: 'Primary' },
    { id: '8', name: 'Guest' },
  ],
  album: 'Parity',
  album_id: '9',
  cover: 'cover.jpg',
  duration_sec: 185,
  preview_url: null,
  rank: 0,
  release_date: '',
};

describe('LibraryLikedTrackRow', () => {
  it('delegates the full track and exact liked-account occurrence to the shared row', () => {
    const onPlay = vi.fn();
    const onActions = vi.fn();
    const onOpenAlbum = vi.fn();
    const onOpenArtist = vi.fn();
    const row = LibraryLikedTrackRow({
      track,
      index: 3,
      accountId: 17,
      onPlay,
      onActions,
      onOpenAlbum,
      onOpenArtist,
    });

    expect(propsOf(row)).toMatchObject({
      track,
      testID: 'library-liked-track-42-3',
      occurrence: {
        queueContext: { type: 'liked', id: '17' },
        originalContextOrder: 3,
      },
      position: 4,
      onPlay,
      onActions,
      onOpenAlbum,
      onOpenArtist,
    });
    expect(propsOf(row).showDuration).toBeUndefined();
    expect(propsOf(row).showAlbumLabel).toBeUndefined();
  });
});

const offlinePlaylists: OfflinePlaylistBrowseSummary[] = [
  {
    id: 12,
    name: 'Complete local',
    description: null,
    cover_url: null,
    is_public: false,
    owner_id: 1,
    owner_name: 'Owner',
    owner_avatar_url: null,
    is_collaborative: false,
    is_owner: true,
    is_collaborator: false,
    can_edit_tracks: false,
    collaborator_count: 0,
    is_blend: false,
    blend_members: [],
    track_count: 2,
    offline: {
      status: 'complete',
      downloadedOccurrences: 2,
      failedOccurrences: 0,
      pendingOccurrences: 0,
      totalOccurrences: 2,
      sizeBytes: 4_000,
      failures: [],
      failedTrackIds: [],
      pendingTrackIds: [],
      completedAt: '2026-07-16T12:00:00.000Z',
      updatedAt: '2026-07-16T12:00:00.000Z',
    },
  },
  {
    id: 13,
    name: 'Partial local',
    description: null,
    cover_url: '/covers/13.jpg',
    is_public: false,
    owner_id: 1,
    owner_name: 'Owner',
    owner_avatar_url: null,
    is_collaborative: false,
    is_owner: true,
    is_collaborator: false,
    can_edit_tracks: false,
    collaborator_count: 0,
    is_blend: false,
    blend_members: [],
    track_count: 3,
    offline: {
      status: 'partial',
      downloadedOccurrences: 2,
      failedOccurrences: 1,
      pendingOccurrences: 0,
      totalOccurrences: 3,
      sizeBytes: 4_000,
      failures: [{
        trackId: '41',
        code: 'network-timeout',
        retryable: true,
        failedAt: '2026-07-16T12:00:00.000Z',
      }],
      failedTrackIds: ['41'],
      pendingTrackIds: [],
      completedAt: null,
      updatedAt: '2026-07-16T13:00:00.000Z',
    },
  },
];

describe('LibraryDownloadsList', () => {
  it('lists complete and partial snapshots and navigates through playlist routes', () => {
    const onOpenPlaylist = vi.fn();
    const tree = LibraryDownloadsList({
      availability: 'ready',
      playlists: offlinePlaylists,
      apiBase: 'https://music.test',
      onOpenPlaylist,
    });

    const complete = byTestID(tree, 'library-download-12');
    const partial = byTestID(tree, 'library-download-13');
    expect(complete.props).toMatchObject({
      accessibilityRole: 'button',
      accessibilityLabel: libraryStrings.library.openDownload('Complete local', 2, 2),
    });
    expect(textContent(byTestID(tree, 'library-download-12-status')))
      .toBe(libraryStrings.library.downloadedPlaylist(2, 2));
    expect(textContent(byTestID(tree, 'library-download-13-status')))
      .toBe(libraryStrings.library.partialDownload(2, 3, 1));

    (partial.props.onPress as () => void)();
    expect(onOpenPlaylist).toHaveBeenCalledWith({
      kind: 'playlist',
      playlistId: 13,
      name: 'Partial local',
    });
  });

  it('shows "x ausgeschlossen" with an undo for liked songs removed from auto-offline', () => {
    const props = {
      availability: 'ready' as const,
      playlists: offlinePlaylists,
      apiBase: 'https://music.test',
      onOpenPlaylist: vi.fn(),
    };
    expect(() => byTestID(LibraryDownloadsList(props), 'library-downloads-auto-liked-excluded'))
      .toThrow();
    autoLikedMock.state = {
      ...autoLikedMock.state,
      settings: { enabled: true },
      status: 'idle',
      excludedTrackIds: ['4', '9'],
    };
    try {
      const tree = LibraryDownloadsList(props);
      const notice = elements(tree).find((element) =>
        element.props.testID === 'library-downloads-auto-liked-excluded' && element.props.retry !== undefined);
      if (notice === undefined) throw new Error('exclusion notice missing');
      expect(notice.props.title).toBe(strings.profile.autoLikedExcluded(2));
      const undo = notice.props.retry as { label: string; onRetry: () => void };
      expect(undo.label).toBe(strings.profile.autoLikedExcludedUndo);
      undo.onRetry();
      expect(autoLikedMock.clearAutoLikedExclusions).toHaveBeenCalledWith('scope-1');
    } finally {
      autoLikedMock.state = {
        ...autoLikedMock.state,
        settings: { enabled: false },
        status: 'off',
        excludedTrackIds: [],
      };
    }
  });

  it('draws only the songs heading; the song rows are separate list items', () => {
    const tree = LibraryDownloadsList({
      availability: 'ready',
      playlists: [],
      trackCount: 3,
      apiBase: 'https://music.test',
      onOpenPlaylist: vi.fn(),
    });
    expect(textContent(byTestID(tree, 'library-downloads-songs')))
      .toContain(libraryStrings.library.downloadedSongsCount(3));
    expect(() => byTestID(tree, 'library-downloads-empty')).toThrow();
  });

  it('distinguishes hydration, empty, and unavailable storage accessibly', () => {
    const props = {
      playlists: [],
      apiBase: 'https://music.test',
      onOpenPlaylist: vi.fn(),
    };
    const loading = LibraryDownloadsList({ ...props, availability: 'loading' });
    const empty = LibraryDownloadsList({ ...props, availability: 'ready' });
    const unavailable = LibraryDownloadsList({ ...props, availability: 'unavailable' });

    // The skeleton group is the labelled progressbar (pinned by Skeleton.test).
    expect(byTestID(loading, 'library-downloads-loading').type).toBe('TrackRowSkeleton');
    expect(byTestID(loading, 'library-downloads-loading').props.accessibilityLabel)
      .toBe(libraryStrings.library.downloadsLoading);
    expect(textContent(byTestID(empty, 'library-downloads-empty')))
      .toContain(libraryStrings.library.noDownloads);
    expect(byTestID(unavailable, 'library-downloads-unavailable').props)
      .toMatchObject({ accessibilityRole: 'alert', accessibilityLiveRegion: 'polite' });
  });
});

describe('Library "Zuletzt gehört" opens the listening history', () => {
  it('has no "Zuletzt gehört" filter chip; six chips remain', () => {
    const bar = LibraryFilterBar({ filter: 'all', onChange: vi.fn() });
    const ids = elements(bar)
      .filter((node) => typeof node.type === 'string')
      .map((node) => node.props.testID)
      .filter((id): id is string => typeof id === 'string' && id.startsWith('library-filter-'));

    expect(ids).not.toContain('library-filter-recent');
    expect(ids).toEqual([
      'library-filter-all',
      'library-filter-playlists',
      'library-filter-albums',
      'library-filter-liked',
      'library-filter-downloads',
      'library-filter-following',
    ]);
    // The overview preview section itself stays.
    expect(LIBRARY_SECTION_ORDER).toContain('recent');
  });

  it('"Alle anzeigen" on "Zuletzt gehört" opens the history instead of filtering', () => {
    const setFilter = vi.fn();
    const onOpenHistory = vi.fn();

    showLibrarySection('recent', { setFilter, onOpenHistory });

    expect(onOpenHistory).toHaveBeenCalledOnce();
    expect(setFilter).not.toHaveBeenCalled();
  });

  it('"Alle anzeigen" on every other section focuses that section filter', () => {
    for (const id of LIBRARY_SECTION_ORDER.filter((section) => section !== 'recent')) {
      const setFilter = vi.fn();
      const onOpenHistory = vi.fn();

      showLibrarySection(id, { setFilter, onOpenHistory });

      expect(setFilter).toHaveBeenCalledExactlyOnceWith(id);
      expect(onOpenHistory).not.toHaveBeenCalled();
    }
  });
});

describe('Library saved albums', () => {
  const album: SavedAlbum = {
    id: '302127',
    title: 'Discovery',
    artist: 'Daft Punk',
    artist_id: '27',
    cover: 'https://cdn.example.test/discovery.jpg',
    release_date: '2001-03-07',
    track_count: 14,
    saved_at: '2026-12-01T10:00:00',
  };

  it('offers an "Alben" chip right after playlists', () => {
    const onChange = vi.fn();
    const bar = LibraryFilterBar({ filter: 'all', onChange });
    const chip = byTestID(bar, 'library-filter-albums');

    expect(chip.props.accessibilityLabel).toBe(libraryStrings.library.albums);
    expect(LIBRARY_SECTION_ORDER.indexOf('albums'))
      .toBe(LIBRARY_SECTION_ORDER.indexOf('playlists') + 1);
    (chip.props.onPress as () => void)();
    expect(onChange).toHaveBeenCalledExactlyOnceWith('albums');
  });

  it('shows "Noch keine Alben gespeichert" with a hint when the section loaded empty', () => {
    const state = libraryQuerySectionState(
      {
        data: [],
        error: null,
        isPending: false,
        isFetching: false,
        isStale: false,
        fetchStatus: 'idle',
      },
      true,
    );
    const header = LibrarySectionHeader({
      id: 'albums',
      title: libraryStrings.library.savedAlbums,
      state,
      emptyText: libraryStrings.library.noAlbums,
      emptyHint: libraryStrings.library.noAlbumsHint,
      onRetry: vi.fn(),
    });
    const text = textContent(header);

    expect(libraryStrings.library.noAlbums).toBe('Noch keine Alben gespeichert');
    expect(text).toContain(libraryStrings.library.noAlbums);
    expect(text).toContain(libraryStrings.library.noAlbumsHint);
  });

  it('opens the album page when a saved album is tapped', () => {
    const onOpenAlbum = vi.fn();
    const row = byTestID(LibrarySavedAlbumRow({ album, onOpenAlbum }), 'library-album-302127');

    expect(row.props.accessibilityLabel)
      .toBe(libraryStrings.library.openAlbum('Discovery', 'Daft Punk'));
    expect(textContent(row)).toContain('Discovery');
    expect(textContent(row)).toContain(libraryStrings.library.savedAlbumSubtitle('Daft Punk', 14));
    (row.props.onPress as () => void)();
    expect(onOpenAlbum).toHaveBeenCalledExactlyOnceWith({ albumId: '302127', title: 'Discovery' });
  });
});
