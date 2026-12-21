import React, { useCallback, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, StyleSheet, View } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ArtistSummary, PlaylistSummary, Track } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { refreshAutoBrowse } from '../components/library/autoBrowse';
import { InlineNotice } from '../components/library/InlineNotice';
import { LibraryCreatePlaylistSheet } from '../components/library/LibraryCreatePlaylistSheet';
import { LibraryDownloadsList } from '../components/library/LibraryDownloadsList';
import { LibraryFilterBar } from '../components/library/LibraryFilterBar';
import { LibraryInvitations } from '../components/library/LibraryInvitations';
import { LibraryRecentRow } from '../components/library/LibraryRecentRow';
import { LibraryPinnedGrid, LibraryPinOrderSheet } from '../components/library/LibraryPins';
import { openLibraryPin } from '../components/library/libraryPinsModel';
import { useLibraryPinOrder, useLibraryPins } from '../components/library/useLibraryPins';
import {
  LibraryFolderRow,
  LibraryFollowingRow,
  LibraryLikedCollectionCard,
  LibraryPlaylistRow,
  LibrarySavedAlbumRow,
} from '../components/library/LibraryRows';
import {
  FolderNameSheet,
  FolderOrderSheet,
  LibraryCreateMenuSheet,
  useFolderNameForm,
} from '../components/library/PlaylistFolderSheets';
import {
  groupPlaylistsByFolder,
  usePlaylistFolders,
} from '../components/library/usePlaylistFolders';
import {
  LibraryVirtualizedList,
  type LibraryContentItem,
  type LibraryFilter,
  type LibrarySectionId,
  type LibrarySectionPresentations,
} from '../components/library/LibraryVirtualizedList';
import {
  LIBRARY_POLICY_SECTION_STATE,
  libraryQuerySectionState,
  refreshLibraryQueries,
} from '../components/library/librarySectionState';
import { useCreatePlaylist } from '../components/library/useCreatePlaylist';
import StandardTrackRow from '../components/track/StandardTrackRow';
import { showTrackActions } from '../components/trackActions';
import { ActionButton, errorDetail, IconButton, ScreenHeader } from '../components/ui';
import { getCurrentApiBase } from '../config';
import { musicCacheScope, musicQueries, queryKeys } from '../data';
import { libraryPinRef, pinnedItemIds, type LibraryPin } from '../data/libraryPinsModel';
import type { SavedAlbum } from '../data/savedAlbums';
import type { RecentPlay } from '../domain/listeningStats';
import { useBackHandler } from '../hooks/useBackHandler';
import { useBottomInset } from '../hooks/useBottomInset';
import { strings } from '../localization';
import { folderStrings } from '../localization/folderStrings';
import { useOfflineManifestState } from '../offline/hooks';
import { playTrackRow, type PlayTracksOptions } from '../player/controller';
import { colors, layout, spacing } from '../theme';
import { TvFocusScope, tvFocusRegistry, useTvEnvironment, useTvFocusReturn } from '../tv';
import { startRecentlyHeardPlayback } from './homePlayback';
import {
  assertLibraryRouteCallbacks,
  libraryPlaybackSelection,
  libraryTestIdSegment,
  likedTrackOccurrence,
  recentPlayTrack,
  recentTrackOccurrence,
  type LibraryAlbumRouteParams,
  type LibraryArtistRouteParams,
  type LibraryRouteCallbacks,
} from './libraryModel';
import { libraryStrings } from './libraryStrings';
import {
  accountOfflineAvailability,
  accountOfflineDownloadedTracks,
  accountOfflinePlaylistSummaries,
} from './offlineScreenModel';
import { playlistFailureMessage } from './playlistFeedback';
import { TabRootProfileAction } from '../navigation/headerChrome';
import { type Failure, failure } from '../components/ui/failure';

export {
  LibraryDownloadsList,
  type LibraryDownloadsListProps,
} from '../components/library/LibraryDownloadsList';

export type LibraryScreenProps = LibraryRouteCallbacks;
export type {
  LibraryAlbumRouteParams,
  LibraryArtistRouteParams,
  LibraryPlaylistRouteParams,
  LikedPlaylistRouteParams,
  OwnedPlaylistRouteParams,
} from './libraryModel';

/** Recent tracks shown in the "All" overview. */
const OVERVIEW_TRACK_PREVIEW = 5;
/** Playlists, saved albums and followed artists shown in the "All" overview before "show all". */
const OVERVIEW_COLLECTION_PREVIEW = 6;
const EMPTY_PLAYLISTS: readonly PlaylistSummary[] = [];
const EMPTY_TRACKS: readonly Track[] = [];
const EMPTY_RECENT: readonly RecentPlay[] = [];
const EMPTY_ARTISTS: readonly ArtistSummary[] = [];
const EMPTY_ALBUMS: readonly SavedAlbum[] = [];
const EMPTY_PINS: readonly LibraryPin[] = [];

async function startRecentTrackRow(
  tracks: Track[],
  startIndex: number,
  options: PlayTracksOptions,
): Promise<void> {
  await playTrackRow(tracks, startIndex, options);
}

export function LibraryLikedTrackRow({
  track,
  index,
  accountId,
  onPlay,
  onActions,
  onOpenAlbum,
  onOpenArtist,
}: {
  track: Track;
  index: number;
  accountId: string | number;
  onPlay: () => void;
  onActions: () => void;
  onOpenAlbum: (params: LibraryAlbumRouteParams) => void;
  onOpenArtist: (params: LibraryArtistRouteParams) => void;
}) {
  const rowId = `library-liked-track-${libraryTestIdSegment(track.id)}-${index}`;
  return (
    <StandardTrackRow
      track={track}
      testID={rowId}
      occurrence={likedTrackOccurrence(accountId, index)}
      position={index + 1}
      onPlay={onPlay}
      onActions={onActions}
      onOpenAlbum={onOpenAlbum}
      onOpenArtist={onOpenArtist}
    />
  );
}

/**
 * One downloaded song as its own Library list row. Callbacks take the index
 * and track, so the row keeps stable props and the memoized track row view
 * skips re-rendering when nothing about this song changed.
 */
export const LibraryDownloadedTrackRow = React.memo(function LibraryDownloadedTrackRow({
  track,
  index,
  onPlayIndex,
  onActionsFor,
  onOpenAlbum,
  onOpenArtist,
}: {
  track: Track;
  index: number;
  onPlayIndex: (index: number) => void;
  onActionsFor: (track: Track) => void;
  onOpenAlbum: (params: LibraryAlbumRouteParams) => void;
  onOpenArtist: (params: LibraryArtistRouteParams) => void;
}) {
  const onPlay = useCallback(() => onPlayIndex(index), [onPlayIndex, index]);
  const onActions = useCallback(() => onActionsFor(track), [onActionsFor, track]);
  return (
    <StandardTrackRow
      track={track}
      testID={`library-download-track-${libraryTestIdSegment(track.id)}-${index}`}
      onPlay={onPlay}
      onActions={onActions}
      onOpenAlbum={onOpenAlbum}
      onOpenArtist={onOpenArtist}
    />
  );
});

/**
 * "Alle anzeigen" in a section header: "Zuletzt gehört" has no filter chip of its own and
 * opens the full listening history; every other section focuses its filter.
 */
export function showLibrarySection(
  id: LibrarySectionId,
  handlers: { setFilter: (filter: LibraryFilter) => void; onOpenHistory: () => void },
): void {
  if (id === 'recent') handlers.onOpenHistory();
  else handlers.setFilter(id);
}

export default function LibraryScreen(props: LibraryScreenProps) {
  assertLibraryRouteCallbacks(props);
  const { onOpenPlaylist, onOpenAlbum, onOpenArtist, onOpenFolder, onOpenHistory } = props;
  const { user } = useAuth();
  if (user === null) throw new Error('LibraryScreen requires an authenticated user');

  const apiBase = getCurrentApiBase();
  const scope = musicCacheScope(apiBase, user.id);
  // Manifest-level state only: playlist download progress publishes many
  // times per track and must not re-render the Library or rebuild these lists.
  const offlineSnapshot = useOfflineManifestState();
  const offlineAvailability = accountOfflineAvailability(offlineSnapshot, scope);
  const offlinePlaylists = useMemo(
    () => accountOfflinePlaylistSummaries(offlineSnapshot, scope),
    [offlineSnapshot, scope],
  );
  const offlineTracks = useMemo(
    () => accountOfflineDownloadedTracks(offlineSnapshot, scope),
    [offlineSnapshot, scope],
  );
  const queryClient = useQueryClient();
  const isFocused = useIsFocused();
  const bottomInset = useBottomInset();
  const tv = useTvEnvironment();
  useTvFocusReturn({ scope: 'library', active: isFocused, enabled: tv.isTv });
  const playlists = useQuery(musicQueries.playlists(scope));
  const likes = useQuery(musicQueries.likes(scope));
  const stats = useQuery(musicQueries.stats(scope));
  const following = useQuery(musicQueries.following(scope));
  const savedAlbums = useQuery(musicQueries.savedAlbums(scope));
  const [filter, setFilter] = useState<LibraryFilter>('all');
  const onShowSection = useCallback(
    (id: LibrarySectionId) => showLibrarySection(id, { setFilter, onOpenHistory }),
    [onOpenHistory],
  );
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const [recentPlaybackIndex, setRecentPlaybackIndex] = useState<number | null>(null);
  const recentPlaybackInFlight = useRef(false);
  // Android TV: the first item takes D-pad focus once per view, so opening the
  // Library or „Alle anzeigen" lands on content.
  const tvFocusServedRef = useRef<LibraryFilter | 'none'>('none');
  const folders = usePlaylistFolders(scope);
  const folderForm = useFolderNameForm();
  const [createMenuVisible, setCreateMenuVisible] = useState(false);
  const [folderOrderVisible, setFolderOrderVisible] = useState(false);
  const [folderOrderError, setFolderOrderError] = useState<Failure | null>(null);
  const pins = useLibraryPins(scope);
  const [pinOrderVisible, setPinOrderVisible] = useState(false);
  const [pinOrderError, setPinOrderError] = useState<string | null>(null);
  const reorderPins = useLibraryPinOrder(scope, setPinOrderError);
  const savePinOrder = useCallback(
    (next: LibraryPin[]) => {
      setPinOrderError(null);
      reorderPins.mutate(next.map((pin) => libraryPinRef(pin.kind, pin.item_id)));
    },
    [reorderPins],
  );
  const routeCallbacks = useMemo(
    () => ({ onOpenPlaylist, onOpenAlbum, onOpenArtist, onOpenFolder }),
    [onOpenAlbum, onOpenArtist, onOpenFolder, onOpenPlaylist],
  );
  const openPin = useCallback(
    (pin: LibraryPin) => openLibraryPin(pin, routeCallbacks),
    [routeCallbacks],
  );
  const openPinOrder = useCallback(() => {
    setPinOrderError(null);
    setPinOrderVisible(true);
  }, []);
  const createForm = useCreatePlaylist(scope, (created) =>
    onOpenPlaylist({ kind: 'playlist', playlistId: created.id, name: created.name }),
  );
  const openCreateSheet = useCallback(() => {
    if (tv.isTv) tvFocusRegistry.pushCheckpoint('library-create-playlist');
    createForm.open();
  }, [createForm, tv.isTv]);
  // The + menu is the single entry point for both "create playlist" and "new folder".
  const openCreateMenu = useCallback(() => {
    if (tv.isTv) tvFocusRegistry.pushCheckpoint('library-create-menu');
    setCreateMenuVisible(true);
  }, [tv.isTv]);
  const closeCreateMenu = useCallback(() => {
    setCreateMenuVisible(false);
    if (tv.isTv) tvFocusRegistry.popAndRestore();
  }, [tv.isTv]);
  const createFolder = folders.create;
  const folderFormWithFocusReturn = useMemo(
    () => ({
      ...folderForm,
      close: () => {
        folderForm.close();
        if (tv.isTv) tvFocusRegistry.popAndRestore();
      },
    }),
    [folderForm, tv.isTv],
  );
  const submitFolder = useCallback(() => {
    const name = folderFormWithFocusReturn.validated();
    if (name === null) return;
    createFolder.mutate(name, {
      onSuccess: (created) => {
        folderFormWithFocusReturn.close();
        AccessibilityInfo.announceForAccessibility(folderStrings.created(created.name));
      },
      onError: () => folderFormWithFocusReturn.setError(folderStrings.createFailed),
    });
  }, [createFolder, folderFormWithFocusReturn]);
  const openFolder = useCallback(
    (folder: { id: number; name: string }) =>
      onOpenFolder({ folderId: folder.id, name: folder.name }),
    [onOpenFolder],
  );
  const reorderFolders = folders.reorderFolders;
  const saveFolderOrder = useCallback((folderIds: number[]) => {
    setFolderOrderError(null);
    reorderFolders.mutate(folderIds, {
      onSuccess: () => AccessibilityInfo.announceForAccessibility(folderStrings.reorderSaved),
      onError: (cause) => {
        setFolderOrderError(failure(folderStrings.reorderFailed, cause));
        AccessibilityInfo.announceForAccessibility(folderStrings.reorderFailed);
      },
    });
  }, [reorderFolders]);
  const createFormWithFocusReturn = useMemo(
    () => ({
      ...createForm,
      close: () => {
        createForm.close();
        if (tv.isTv) tvFocusRegistry.popAndRestore();
      },
    }),
    [createForm, tv.isTv],
  );

  // Android Back resets an active section filter back to "All" before leaving the tab.
  useBackHandler(
    isFocused && filter !== 'all' && !createForm.visible && !createMenuVisible && !folderForm.visible
      && !folderOrderVisible && !pinOrderVisible,
    () => {
    setFilter('all');
    return true;
  },
  );

  // Explicit user pull-to-refresh state: background Like/Unlike refetches must
  // never drop Android's RefreshControl spinner.
  const refresh = useCallback(() => {
    setRuntimeError(null);
    setManualRefreshing(true);
    // Pending invitations live in their own section; pulling refreshes them too.
    const invitations = {
      refetch: () =>
        queryClient.invalidateQueries({
          queryKey: queryKeys.playlists.incomingInvitations(scope),
          exact: true,
        }),
    };
    void refreshLibraryQueries(
      [playlists, folders.query, pins, savedAlbums, likes, stats, following, invitations],
      refreshAutoBrowse,
    ).finally(() => setManualRefreshing(false));
  }, [folders.query, following, likes, pins, playlists, queryClient, savedAlbums, scope, stats]);

  const playLiked = useCallback((tracks: readonly Track[], index: number) => {
    try {
      const selected = libraryPlaybackSelection([...tracks], index);
      setRuntimeError(null);
      void playTrackRow(selected.tracks, selected.startIndex, {
        context: {
          type: 'liked',
          id: String(user.id),
          label: strings.navigation.likedSongs,
        },
      }).catch((error) =>
        setRuntimeError(playlistFailureMessage('playback', error)),
      );
    } catch (error) {
      setRuntimeError(playlistFailureMessage('playback', error));
    }
  }, [user.id]);

  const playRecent = useCallback((recent: readonly RecentPlay[], index: number) => {
    if (recentPlaybackInFlight.current) return;
    recentPlaybackInFlight.current = true;
    setRecentPlaybackIndex(index);
    setRuntimeError(null);
    void startRecentlyHeardPlayback({
      recent,
      startIndex: index,
      contextId: user.id,
      contextLabel: strings.queue.recentContext,
      resolveTrack: (id) => queryClient.fetchQuery(musicQueries.track(id)),
      startPlayback: startRecentTrackRow,
    })
      .catch((error) => setRuntimeError(playlistFailureMessage('playback', error)))
      .finally(() => {
        recentPlaybackInFlight.current = false;
        setRecentPlaybackIndex(null);
      });
  }, [queryClient, user.id]);

  const playDownloadedTracks = useCallback((tracks: readonly Track[], index: number) => {
    try {
      const selected = libraryPlaybackSelection([...tracks], index);
      setRuntimeError(null);
      void playTrackRow(selected.tracks, selected.startIndex, {
        requireExplicitDownloads: true,
        context: {
          type: 'collection',
          id: 'downloads',
          label: libraryStrings.library.downloadedSongs,
        },
      }).catch((error) =>
        setRuntimeError(playlistFailureMessage('playback', error)),
      );
    } catch (error) {
      setRuntimeError(playlistFailureMessage('playback', error));
    }
  }, []);

  const reportTrackActionFailure = useCallback(
    (message: string) => setRuntimeError(playlistFailureMessage('track-action', message)),
    [],
  );
  const playDownloadedAt = useCallback(
    (index: number) => playDownloadedTracks(offlineTracks, index),
    [offlineTracks, playDownloadedTracks],
  );
  const openDownloadedTrackActions = useCallback(
    (track: Track) => showTrackActions(track, reportTrackActionFailure),
    [reportTrackActionFailure],
  );

  const allPlaylists = playlists.data ?? EMPTY_PLAYLISTS;
  // Until folders load (or when they fail, shown as a notice) every playlist stays at the top level.
  const folderData = folders.query.data;
  const grouped = useMemo(
    () => groupPlaylistsByFolder(allPlaylists, folderData ?? []),
    [allPlaylists, folderData],
  );
  const ownedPlaylists = grouped.topLevel;
  const folderGroups = grouped.folders;
  const likedTracks = likes.data ?? EMPTY_TRACKS;
  const recentTracks = stats.data?.recent ?? EMPTY_RECENT;
  const followedArtists = following.data ?? EMPTY_ARTISTS;
  const savedAlbumList = savedAlbums.data ?? EMPTY_ALBUMS;
  // Until pins load (or when they fail, shown as a notice) the block stays hidden.
  const pinList = pins.data ?? EMPTY_PINS;
  // TV rows carry no pin glyph: it would be a second D-pad stop inside the row,
  // and the pinned items already lead the page.
  const pinned = useMemo(() => {
    const marked = tv.isTv ? EMPTY_PINS : pinList;
    return {
      playlists: pinnedItemIds(marked, 'playlist'),
      folders: pinnedItemIds(marked, 'folder'),
      albums: pinnedItemIds(marked, 'album'),
      artists: pinnedItemIds(marked, 'artist'),
      liked: pinnedItemIds(marked, 'liked').size > 0,
    };
  }, [pinList, tv.isTv]);

  const collections = useMemo(
    () => ({
      pinned: pinList,
      playlists: ownedPlaylists,
      folders: folderGroups,
      savedAlbums: savedAlbumList,
      likedTracks,
      recentTracks,
      following: followedArtists,
      downloadedTracks: offlineAvailability === 'ready' ? offlineTracks : EMPTY_TRACKS,
    }),
    [
      pinList,
      ownedPlaylists,
      folderGroups,
      savedAlbumList,
      likedTracks,
      recentTracks,
      followedArtists,
      offlineAvailability,
      offlineTracks,
    ],
  );

  const {
    data: playlistsData,
    error: playlistsError,
    isPending: playlistsPending,
    isFetching: playlistsFetching,
    isStale: playlistsStale,
    fetchStatus: playlistsFetchStatus,
    refetch: refetchPlaylists,
  } = playlists;
  const {
    data: albumsData,
    error: albumsError,
    isPending: albumsPending,
    isFetching: albumsFetching,
    isStale: albumsStale,
    fetchStatus: albumsFetchStatus,
    refetch: refetchAlbums,
  } = savedAlbums;
  const {
    data: likesData,
    error: likesError,
    isPending: likesPending,
    isFetching: likesFetching,
    isStale: likesStale,
    fetchStatus: likesFetchStatus,
    refetch: refetchLikes,
  } = likes;
  const {
    data: statsData,
    error: statsError,
    isPending: statsPending,
    isFetching: statsFetching,
    isStale: statsStale,
    fetchStatus: statsFetchStatus,
    refetch: refetchStats,
  } = stats;
  const {
    data: followingData,
    error: followingError,
    isPending: followingPending,
    isFetching: followingFetching,
    isStale: followingStale,
    fetchStatus: followingFetchStatus,
    refetch: refetchFollowing,
  } = following;

  const playlistsPresentation = useMemo(
    () => ({
      title: libraryStrings.library.playlists,
      state: libraryQuerySectionState(
        {
          data: playlistsData,
          error: playlistsError,
          isPending: playlistsPending,
          isFetching: playlistsFetching,
          isStale: playlistsStale,
          fetchStatus: playlistsFetchStatus,
        },
        playlistsData?.length === 0 && folderGroups.length === 0,
      ),
      emptyText: libraryStrings.library.noPlaylists,
      emptyIcon: 'playlist-plus' as const,
      emptyAction: tv.isTv ? undefined : (
        <ActionButton
          testID="library-empty-create-playlist"
          label={libraryStrings.library.createPlaylist}
          icon="plus"
          variant="secondary"
          onPress={openCreateSheet}
        />
      ),
      onRetry: () => void refetchPlaylists(),
    }),
    [
      playlistsData,
      playlistsError,
      playlistsPending,
      playlistsFetching,
      playlistsStale,
      playlistsFetchStatus,
      refetchPlaylists,
      openCreateSheet,
      folderGroups.length,
      tv.isTv,
    ],
  );
  const albumsPresentation = useMemo(
    () => ({
      title: libraryStrings.library.savedAlbums,
      state: libraryQuerySectionState(
        {
          data: albumsData,
          error: albumsError,
          isPending: albumsPending,
          isFetching: albumsFetching,
          isStale: albumsStale,
          fetchStatus: albumsFetchStatus,
        },
        albumsData?.length === 0,
      ),
      emptyText: libraryStrings.library.noAlbums,
      emptyHint: tv.isTv ? undefined : libraryStrings.library.noAlbumsHint,
      emptyIcon: 'album' as const,
      onRetry: () => void refetchAlbums(),
    }),
    [
      albumsData,
      albumsError,
      albumsPending,
      albumsFetching,
      albumsStale,
      albumsFetchStatus,
      refetchAlbums,
      tv.isTv,
    ],
  );
  const likedPresentation = useMemo(
    () => ({
      title: libraryStrings.library.likedTracks,
      state: libraryQuerySectionState(
        {
          data: likesData,
          error: likesError,
          isPending: likesPending,
          isFetching: likesFetching,
          isStale: likesStale,
          fetchStatus: likesFetchStatus,
        },
        likesData?.length === 0,
      ),
      emptyText: libraryStrings.library.noLikes,
      emptyHint: tv.isTv ? undefined : libraryStrings.library.noLikesHint,
      emptyIcon: 'heart-outline' as const,
      onRetry: () => void refetchLikes(),
    }),
    [
      likesData,
      likesError,
      likesPending,
      likesFetching,
      likesStale,
      likesFetchStatus,
      refetchLikes,
      tv.isTv,
    ],
  );
  const recentPresentation = useMemo(
    () => ({
      title: libraryStrings.library.recentlyHeard,
      state: libraryQuerySectionState(
        {
          data: statsData,
          error: statsError,
          isPending: statsPending,
          isFetching: statsFetching,
          isStale: statsStale,
          fetchStatus: statsFetchStatus,
        },
        statsData?.recent.length === 0,
      ),
      emptyText: libraryStrings.library.noRecent,
      emptyIcon: 'history' as const,
      onRetry: () => void refetchStats(),
    }),
    [
      statsData,
      statsError,
      statsPending,
      statsFetching,
      statsStale,
      statsFetchStatus,
      refetchStats,
    ],
  );
  const downloadsEmpty =
    offlineAvailability === 'ready'
    && offlinePlaylists.length === 0
    && offlineTracks.length === 0;
  const downloadsPresentation = useMemo(
    () => ({
      title: libraryStrings.library.downloads,
      state: LIBRARY_POLICY_SECTION_STATE,
      empty: downloadsEmpty,
    }),
    [downloadsEmpty],
  );
  const followingPresentation = useMemo(
    () => ({
      title: libraryStrings.library.following,
      state: libraryQuerySectionState(
        {
          data: followingData,
          error: followingError,
          isPending: followingPending,
          isFetching: followingFetching,
          isStale: followingStale,
          fetchStatus: followingFetchStatus,
        },
        followingData?.length === 0,
      ),
      emptyText: libraryStrings.library.noFollowing,
      emptyHint: libraryStrings.library.noFollowingHint,
      emptyIcon: 'account-music' as const,
      onRetry: () => void refetchFollowing(),
    }),
    [
      followingData,
      followingError,
      followingPending,
      followingFetching,
      followingStale,
      followingFetchStatus,
      refetchFollowing,
    ],
  );
  const presentations: LibrarySectionPresentations = useMemo(
    () => ({
      playlists: playlistsPresentation,
      albums: albumsPresentation,
      liked: likedPresentation,
      recent: recentPresentation,
      downloads: downloadsPresentation,
      following: followingPresentation,
    }),
    [
      playlistsPresentation,
      albumsPresentation,
      likedPresentation,
      recentPresentation,
      downloadsPresentation,
      followingPresentation,
    ],
  );

  // Horizontal playlist/artist cards need ~290dp+ width on 16:9 TVs so titles stay readable at 10 feet.
  const tvGridColumns = tv.isTv ? Math.min(tv.gridColumns, 2) : 1;

  const renderLibraryItem = useCallback((item: LibraryContentItem, firstOnTv?: boolean) => {
    const entryFocus = firstOnTv === true
      ? {
          hasTVPreferredFocus:
            isFocused && tvFocusServedRef.current !== filter ? true : undefined,
          onFocus: () => {
            tvFocusServedRef.current = filter;
          },
        }
      : undefined;
    switch (item.kind) {
      case 'pinned-grid':
        return (
          <LibraryPinnedGrid
            pins={item.pins}
            apiBase={apiBase}
            onOpenPin={openPin}
            onSort={tv.isTv ? undefined : openPinOrder}
            columnGap={tv.isTv ? tv.gridGap : undefined}
            firstTileFocus={entryFocus}
          />
        );
      case 'folder':
        return (
          <LibraryFolderRow
            folder={item.folder}
            playlistCount={item.playlistCount}
            onOpenFolder={openFolder}
            pinned={pinned.folders.has(String(item.folder.id))}
          />
        );
      case 'playlist':
        return (
          <LibraryPlaylistRow
            playlist={item.playlist}
            apiBase={apiBase}
            onOpenPlaylist={onOpenPlaylist}
            pinned={pinned.playlists.has(String(item.playlist.id))}
          />
        );
      case 'playlist-row':
        return (
          <View style={[styles.tvGridRow, { gap: tv.gridGap, paddingHorizontal: tv.contentPaddingHorizontal }]}>
            {item.folders.map((group, cell) => (
              <View key={`folder-${group.folder.id}`} style={styles.tvGridCell}>
                <LibraryFolderRow
                  {...(cell === 0 ? entryFocus : undefined)}
                  folder={group.folder}
                  playlistCount={group.playlists.length}
                  onOpenFolder={openFolder}
                  pinned={pinned.folders.has(String(group.folder.id))}
                  card
                />
              </View>
            ))}
            {item.playlists.map((playlist, cell) => (
              <View key={playlist.id} style={styles.tvGridCell}>
                <LibraryPlaylistRow
                  {...(cell === 0 && item.folders.length === 0 ? entryFocus : undefined)}
                  playlist={playlist}
                  apiBase={apiBase}
                  onOpenPlaylist={onOpenPlaylist}
                  pinned={pinned.playlists.has(String(playlist.id))}
                  card
                />
              </View>
            ))}
            {Array.from(
              { length: Math.max(0, tvGridColumns - item.folders.length - item.playlists.length) },
              (_, idx) => <View key={`spacer-${idx}`} style={styles.tvGridCell} />,
            )}
          </View>
        );
      case 'saved-album':
        return (
          <LibrarySavedAlbumRow
            album={item.album}
            onOpenAlbum={onOpenAlbum}
            pinned={pinned.albums.has(item.album.id)}
          />
        );
      case 'saved-album-row':
        return (
          <View style={[styles.tvGridRow, { gap: tv.gridGap, paddingHorizontal: tv.contentPaddingHorizontal }]}>
            {item.albums.map((album, cell) => (
              <View key={album.id} style={styles.tvGridCell}>
                <LibrarySavedAlbumRow
                  {...(cell === 0 ? entryFocus : undefined)}
                  album={album}
                  onOpenAlbum={onOpenAlbum}
                  pinned={pinned.albums.has(album.id)}
                  card
                />
              </View>
            ))}
            {Array.from({ length: Math.max(0, tvGridColumns - item.albums.length) }, (_, idx) => (
              <View key={`spacer-${idx}`} style={styles.tvGridCell} />
            ))}
          </View>
        );
      case 'liked-collection':
        return (
          <LibraryLikedCollectionCard
            {...entryFocus}
            count={likedTracks.length}
            onOpenPlaylist={onOpenPlaylist}
            pinned={pinned.liked}
          />
        );
      case 'liked-track':
        return (
          <LibraryLikedTrackRow
            track={item.track}
            index={item.index}
            accountId={user.id}
            onPlay={() => playLiked(likedTracks, item.index)}
            onActions={() => showTrackActions(item.track, reportTrackActionFailure)}
            onOpenAlbum={onOpenAlbum}
            onOpenArtist={onOpenArtist}
          />
        );
      case 'recent-track':
        return (
          <LibraryRecentRow
            play={item.play}
            index={item.index}
            testID={`library-recent-track-${libraryTestIdSegment(item.play.id)}-${item.index}`}
            occurrence={recentTrackOccurrence(user.id, item.index)}
            busy={recentPlaybackIndex === item.index}
            disabled={recentPlaybackIndex !== null}
            onPlay={() => playRecent(recentTracks, item.index)}
            onActions={() =>
              showTrackActions(recentPlayTrack(item.play), reportTrackActionFailure)
            }
            onOpenAlbum={onOpenAlbum}
            onOpenArtist={onOpenArtist}
          />
        );
      case 'downloads-policy':
        return (
          <LibraryDownloadsList
            availability={offlineAvailability}
            playlists={offlinePlaylists}
            trackCount={offlineAvailability === 'ready' ? offlineTracks.length : 0}
            apiBase={apiBase}
            onOpenPlaylist={onOpenPlaylist}
          />
        );
      case 'downloaded-track':
        return (
          <LibraryDownloadedTrackRow
            track={item.track}
            index={item.index}
            onPlayIndex={playDownloadedAt}
            onActionsFor={openDownloadedTrackActions}
            onOpenAlbum={onOpenAlbum}
            onOpenArtist={onOpenArtist}
          />
        );
      case 'following-artist':
        return (
          <LibraryFollowingRow
            artist={item.artist}
            onOpenArtist={onOpenArtist}
            pinned={pinned.artists.has(String(item.artist.id))}
          />
        );
      case 'following-row':
        return (
          <View style={[styles.tvGridRow, { gap: tv.gridGap, paddingHorizontal: tv.contentPaddingHorizontal }]}>
            {item.artists.map((artist, cell) => (
              <View key={artist.id} style={styles.tvGridCell}>
                <LibraryFollowingRow
                  {...(cell === 0 ? entryFocus : undefined)}
                  artist={artist}
                  onOpenArtist={onOpenArtist}
                  pinned={pinned.artists.has(String(artist.id))}
                  card
                />
              </View>
            ))}
            {Array.from({ length: Math.max(0, tvGridColumns - item.artists.length) }, (_, idx) => (
              <View key={`spacer-${idx}`} style={styles.tvGridCell} />
            ))}
          </View>
        );
    }
  }, [
    apiBase,
    filter,
    isFocused,
    likedTracks,
    offlineAvailability,
    offlinePlaylists,
    offlineTracks,
    onOpenAlbum,
    onOpenArtist,
    onOpenPlaylist,
    openFolder,
    openPin,
    openPinOrder,
    pinned,
    playDownloadedAt,
    openDownloadedTrackActions,
    playLiked,
    playRecent,
    recentPlaybackIndex,
    recentTracks,
    reportTrackActionFailure,
    tv.contentPaddingHorizontal,
    tv.gridGap,
    tv.isTv,
    tvGridColumns,
    user.id,
  ]);

  return (
    <TvFocusScope scope="library">
      <View testID="library-screen" style={styles.container}>
        <LibraryVirtualizedList
          collections={collections}
          presentations={presentations}
          filter={filter}
          tvMode={tv.isTv}
          previewCount={OVERVIEW_TRACK_PREVIEW}
          collectionPreviewCount={OVERVIEW_COLLECTION_PREVIEW}
          gridColumns={tvGridColumns}
          onShowSection={onShowSection}
          refreshing={manualRefreshing}
          onRefresh={refresh}
          bottomInset={bottomInset}
          header={
            <View style={styles.listHeader}>
              <ScreenHeader
                titleTestID="library-title"
                title={libraryStrings.library.title}
                style={styles.gutter}
                action={
                  <>
                    {/* The TV browses and plays: creating and organizing stay on the phone. */}
                    {tv.isTv ? null : (
                      <IconButton
                        testID="library-create-playlist"
                        icon="plus"
                        variant="filled"
                        accessibilityLabel={folderStrings.createMenuTitle}
                        onPress={openCreateMenu}
                      />
                    )}
                    <TabRootProfileAction />
                  </>
                }
              />
              {tv.isTv ? null : (
                <LibraryInvitations
                  scope={scope}
                  apiBase={apiBase}
                  onOpenPlaylist={onOpenPlaylist}
                />
              )}
              {/* TV has no chip row: „Alle anzeigen" focuses a section, Back returns. */}
              {tv.isTv ? null : <LibraryFilterBar filter={filter} onChange={setFilter} />}
              {folders.query.error !== null ? (
                <InlineNotice
                  compact
                  testID="library-folders-error"
                  tone="danger"
                  message={folderStrings.loadFailed}
                  detail={errorDetail(folders.query.error)}
                  style={styles.gutter}
                  retry={{
                    onRetry: () => void folders.query.refetch(),
                    busy: folders.query.isFetching,
                  }}
                />
              ) : null}
              {pins.error !== null ? (
                <InlineNotice
                  compact
                  testID="library-pins-error"
                  tone="danger"
                  message={libraryStrings.pins.loadFailed}
                  detail={errorDetail(pins.error)}
                  style={styles.gutter}
                  retry={{
                    onRetry: () => void pins.refetch(),
                    busy: pins.isFetching,
                  }}
                />
              ) : null}
              {runtimeError !== null ? (
                <InlineNotice
                  testID="library-runtime-error"
                  tone="danger"
                  live="assertive"
                  message={runtimeError}
                  style={styles.gutter}
                />
              ) : null}
            </View>
          }
          renderItem={renderLibraryItem}
        />

        <LibraryCreatePlaylistSheet form={createFormWithFocusReturn} />
        <LibraryCreateMenuSheet
          visible={createMenuVisible}
          onClose={closeCreateMenu}
          onCreatePlaylist={() => {
            setCreateMenuVisible(false);
            createForm.open();
          }}
          onCreateFolder={() => {
            setCreateMenuVisible(false);
            folderForm.open();
          }}
          onSortFolders={tv.isTv ? undefined : {
            disabled: folderGroups.length < 2,
            onPress: () => {
              setCreateMenuVisible(false);
              setFolderOrderError(null);
              setFolderOrderVisible(true);
            },
          }}
        />
        <FolderOrderSheet
          visible={folderOrderVisible}
          onClose={() => setFolderOrderVisible(false)}
          folders={folderGroups}
          busy={reorderFolders.isPending}
          error={folderOrderError}
          onReorder={saveFolderOrder}
          onOpenFolder={(folder) => {
            setFolderOrderVisible(false);
            openFolder(folder);
          }}
        />
        <LibraryPinOrderSheet
          visible={pinOrderVisible}
          onClose={() => setPinOrderVisible(false)}
          pins={pinList}
          apiBase={apiBase}
          busy={reorderPins.isPending}
          error={pinOrderError}
          onReorder={savePinOrder}
        />
        <FolderNameSheet
          form={folderFormWithFocusReturn}
          mode="create"
          busy={createFolder.isPending}
          onSubmit={submitFolder}
        />
      </View>
    </TvFocusScope>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  listHeader: { gap: spacing.md },
  gutter: { marginHorizontal: layout.pagePadding },
  tvGridRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
    marginBottom: spacing.sm,
  },
  tvGridCell: { flex: 1, minWidth: 0 },
});
