import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, FlatList, ScrollView, StyleSheet, View } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../api/error';
import { playlistEntryId, type Playlist, type Track } from '../api/types';
import { resolveServerUrl } from '../api/url';
import { useAuth } from '../auth/AuthContext';
import { InlineNotice } from '../components/library/InlineNotice';
import { PlaylistActionsSheet } from '../components/library/PlaylistActionsSheet';
import { PlaylistCollaboratorsSheet } from '../components/library/PlaylistCollaboratorsSheet';
import { PlaylistDeleteSheet } from '../components/library/PlaylistDeleteSheet';
import { PlaylistDuplicatesSheet } from '../components/library/PlaylistDuplicatesSheet';
import { PlaylistEditSheet, usePlaylistEditForm } from '../components/library/PlaylistEditSheet';
import { PlaylistHero } from '../components/library/PlaylistHero';
import { LibraryPinButton } from '../components/library/LibraryPins';
import { useLibraryPinToggle } from '../components/library/useLibraryPins';
import { resolveBlendMembers } from '../components/PlaylistArtwork';
import {
  PlaylistFilterSortBar,
  filterAndSortPlaylistTracks,
  type IndexedPlaylistTrack,
  type PlaylistSortKey,
} from '../components/library/PlaylistFilterSortBar';
import { PlaylistLeaveSheet } from '../components/library/PlaylistLeaveSheet';
import { PlaylistFolderPickerSheet } from '../components/library/PlaylistFolderSheets';
import { folderOfPlaylist, usePlaylistFolders } from '../components/library/usePlaylistFolders';
import { PlaylistLiveSyncBanner } from '../components/library/PlaylistLiveSyncBanner';
import {
  formatQuickAddSearchError,
  PlaylistQuickAddSheet,
} from '../components/library/PlaylistQuickAddSheet';
import {
  newRecommendationSeed,
  SmartShuffleUnavailableError,
  smartShuffleSuggestions,
} from '../components/library/playlistRecommendationsModel';
import { PlaylistRecommendations } from '../components/library/PlaylistRecommendations';
import {
  PlaylistQueryGate,
  PlaylistQueryNotice,
  resolvePlaylistRemoteVisualState,
} from '../components/library/PlaylistRemoteStates';
import { PlaylistTrackRow } from '../components/library/PlaylistTrackRow';
import {
  SELECTION_ACTION_BAR_HEIGHT,
  SelectionActionBar,
  SelectionHeader,
  SelectionRemoveSheet,
  type SelectionAction,
} from '../components/library/SelectionActionBar';
import { SelectionAddToPlaylistSheet } from '../components/library/SelectionAddToPlaylistSheet';
import {
  allVisibleSelected,
  EMPTY_SELECTION,
  pruneSelection,
  QueueBatchError,
  runQueueBatch,
  SELECTION_REMOVE_LIMIT,
  selectAllVisible,
  selectedTracksInOrder,
  selectionKey,
  selectionRemoval,
  toggleSelection,
  type QueueBatchMode,
  type Selection,
} from '../components/library/selectionModel';
import { usePlaylistMutations } from '../components/library/usePlaylistMutations';
import { usePlaylistOffline } from '../components/library/usePlaylistOffline';
import type { OfflinePlaylistControlCopy } from '../components/offline/OfflinePlaylistControl';
import { queueBatchRoute, showTrackActions } from '../components/trackActions';
import { ActionButton, AppText, EmptyState, IconButton, TrackRowSkeleton } from '../components/ui';
import { getCurrentApiBase } from '../config';
import {
  findCachedPlaylistSummary,
  musicCacheScope,
  musicQueries,
  musicRepository,
} from '../data';
import { libraryPinRef } from '../data/libraryPinsModel';
import { wave2Strings } from '../localization/wave2Strings';
import { folderStrings } from '../localization/folderStrings';
import { useBackHandler } from '../hooks/useBackHandler';
import { useBottomInset } from '../hooks/useBottomInset';
import { strings } from '../localization';
import { useOfflinePlaylistState } from '../offline/hooks';
import { useTrackCollectionOffline } from '../offline/useTrackCollectionOffline';
import { activeConnectRouter } from '../connect/activeConnect';
import {
  playSmartShuffle,
  playTrackRow,
  playTracks,
} from '../player/controller';
import { smartShuffleRecommendationTarget } from '../player/queueContract';
import { sharePlaylist } from '../share/outboundShare';
import { colors, elevation, layout, radii, spacing } from '../theme';
import { TvFocusScope, tvFocusRegistry, useTvEnvironment, useTvFocusReturn } from '../tv';
import {
  assertPlaylistScreenContract,
  libraryPlaybackSelection,
  likedTrackOccurrence,
  playlistTrackOccurrence,
  reorderedPlaylistEntryIds,
  reorderedPlaylistEntryIdsByMove,
  type PlaylistScreenContract,
  type TrackMoveDirection,
} from './libraryModel';
import { useQueueDrag } from './useQueueDrag';
import { libraryStrings } from './libraryStrings';
import {
  accountOfflinePlaylistDetail,
  firstDownloadedOccurrenceIndex,
  localPlaylistPlaybackSelection,
  offlineRetryAction,
  playlistOfflineControlState,
  playlistScreenPlaybackOptions,
  type OfflineScreenFailure,
} from './offlineScreenModel';
import { playlistFailureMessage } from './playlistFeedback';
import { type Failure, failure } from '../components/ui/failure';

export { PlaylistTrackRow } from '../components/library/PlaylistTrackRow';
export { refreshOfflineAutoBrowse } from '../components/library/autoBrowse';

export type PlaylistScreenProps = PlaylistScreenContract;

type PlaylistSheet =
  | 'actions'
  | 'delete'
  | 'collaborators'
  | 'leave'
  | 'quick-add'
  | 'duplicates'
  | 'folder'
  | null;
const EMPTY_TRACKS: Track[] = [];

export function playlistTrackAddedByLabel(
  track: Pick<Track, 'added_by'>,
  currentUserId: number,
): string | undefined {
  const addedBy = track.added_by;
  if (addedBy === undefined || addedBy === null) return undefined;
  if (addedBy.id === currentUserId) return libraryStrings.playlist.addedByYou;
  const displayName = addedBy.display_name?.trim() || libraryStrings.playlist.unknownUser;
  return libraryStrings.playlist.addedBy(displayName);
}

export function shouldShowPlaylistTrackAttribution(
  detail: Pick<
    Playlist,
    'is_collaborative' | 'collaborator_count' | 'is_collaborator' | 'owner_id' | 'tracks'
  >,
): boolean {
  if (detail.is_collaborative || detail.collaborator_count > 0 || detail.is_collaborator) {
    return true;
  }
  if (detail.owner_id === null) return false;
  return detail.tracks.some(
    (track) =>
      track.added_by !== undefined
      && track.added_by !== null
      && track.added_by.id !== detail.owner_id,
  );
}

export function offlineControlCopy(
  failure: OfflineScreenFailure,
): OfflinePlaylistControlCopy {
  return {
    unavailable: libraryStrings.playlist.offlineUnavailable,
    idle: libraryStrings.playlist.offlineIdle,
    downloading: ({ completedTracks, totalTracks }) =>
      libraryStrings.playlist.offlineDownloading(completedTracks, totalTracks),
    partial: ({ completedTracks, totalTracks, failedTracks }) =>
      libraryStrings.playlist.offlinePartial(completedTracks, totalTracks, failedTracks),
    downloaded: ({ completedTracks, totalTracks }) =>
      libraryStrings.playlist.offlineDownloaded(completedTracks, totalTracks),
    removing: ({ completedTracks, totalTracks }) =>
      libraryStrings.playlist.offlineRemoving(completedTracks, totalTracks),
    error: ({ completedTracks }) => failure === 'remove'
      ? libraryStrings.playlist.offlineRemoveError
      : failure === 'wifi-required'
        ? strings.profile.wifiRequiredError
        : failure === 'changed'
          ? libraryStrings.playlist.offlineChanged
          : libraryStrings.playlist.offlineError(completedTracks),
    progress: ({ percent }) => libraryStrings.playlist.offlineProgress(percent),
    downloadAction: libraryStrings.playlist.downloadAction,
    downloadingAction: libraryStrings.playlist.downloadingAction,
    retryAction: libraryStrings.playlist.retryDownloadAction,
    removeAction: libraryStrings.playlist.removeDownloadAction,
    removingAction: libraryStrings.playlist.removingDownloadAction,
  };
}

export default function PlaylistScreen(props: PlaylistScreenProps) {
  assertPlaylistScreenContract(props);
  const { user } = useAuth();
  if (user === null) throw new Error('PlaylistScreen requires an authenticated user');

  const apiBase = getCurrentApiBase();
  const scope = musicCacheScope(apiBase, user.id);
  const queryClient = useQueryClient();
  const isFocused = useIsFocused();
  const offlineSnapshot = useOfflinePlaylistState(
    props.kind === 'playlist' ? String(props.playlistId) : null,
  );
  const bottomInset = useBottomInset();
  const tv = useTvEnvironment();
  useTvFocusReturn({ scope: 'playlist', active: isFocused, enabled: tv.isTv });
  const playlistId = props.kind === 'playlist' ? props.playlistId : 1;
  const likedQuery = useQuery({
    ...musicQueries.likes(scope),
    enabled: props.kind === 'liked',
  });
  const playlistQuery = useQuery({
    ...musicQueries.playlist(scope, playlistId),
    enabled: props.kind === 'playlist',
  });
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [sheet, setSheet] = useState<PlaylistSheet>(null);
  const [reordering, setReordering] = useState(false);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const [filterQuery, setFilterQuery] = useState('');
  const [sortKey, setSortKey] = useState<PlaylistSortKey>('custom');
  const [smartShuffleNotice, setSmartShuffleNotice] = useState<string | null>(null);
  const mutations = usePlaylistMutations(scope, { onDeleted: props.onDeleted });
  const folders = usePlaylistFolders(scope);
  const [folderError, setFolderError] = useState<string | null>(null);
  const editForm = usePlaylistEditForm(mutations.update);
  // Selection mode ("Auswählen"): a tap toggles a row; the bottom bar acts on all of them.
  const [selecting, setSelecting] = useState(false);
  const [rawSelection, setSelection] = useState<Selection>(EMPTY_SELECTION);
  const [selectionPending, setSelectionPending] = useState<SelectionAction | null>(null);
  const [selectionError, setSelectionError] = useState<Failure | null>(null);
  const [selectionNotice, setSelectionNotice] = useState<string | null>(null);
  const [selectionSheet, setSelectionSheet] = useState<
    | { kind: 'add'; tracks: Track[] }
    | { kind: 'remove'; keys: Selection; playlistId?: number; revision?: number }
    | null
  >(null);
  const activeRemoval = useRef<typeof selectionSheet>(null);

  // Android Back leaves selection mode before it leaves the screen (open sheets close first).
  useBackHandler(
    isFocused && selecting && sheet === null && selectionSheet === null && !editForm.visible,
    () => {
      if (selectionPending !== null) return true;
      setSelecting(false);
      setSelection(EMPTY_SELECTION);
      setSelectionError(null);
      return true;
    },
  );
  // Android Back exits reorder mode cleanly before popping PlaylistScreen.
  useBackHandler(isFocused && reordering && sheet === null && !editForm.visible, () => {
    setReordering(false);
    return true;
  });

  const remoteDetail = props.kind === 'playlist' ? playlistQuery.data : undefined;
  const seededSummary =
    props.kind === 'playlist' && remoteDetail === undefined
      ? findCachedPlaylistSummary(queryClient, scope, props.playlistId)
      : null;
  const offlineDetail = props.kind === 'playlist'
    ? accountOfflinePlaylistDetail(offlineSnapshot, scope, props.playlistId)
    : null;
  const offline = usePlaylistOffline(
    scope,
    props.kind === 'playlist' ? props.playlistId : null,
    remoteDetail ?? offlineDetail?.playlist,
    (latest) => {
      const key = musicQueries.playlist(scope, latest.id).queryKey;
      queryClient.setQueryData(key, (existing) => existing === remoteDetail ? latest : existing);
    },
  );
  const localFallback = props.kind === 'playlist'
    && remoteDetail === undefined
    && offlineDetail !== null;
  const detail = remoteDetail ?? offlineDetail?.playlist;
  const remoteTracks = props.kind === 'liked'
    ? (likedQuery.data ?? EMPTY_TRACKS)
    : (remoteDetail?.tracks ?? EMPTY_TRACKS);
  const tracks = props.kind === 'liked' ? remoteTracks : (detail?.tracks ?? EMPTY_TRACKS);
  const likedOffline = useTrackCollectionOffline({
    scope: props.kind === 'liked' ? scope : null,
    jobId: props.kind === 'liked' ? (remoteTracks[0]?.id ?? null) : null,
    tracks: props.kind === 'liked' ? remoteTracks : EMPTY_TRACKS,
    downloadFailedMessage: libraryStrings.playlist.collectionDownloadFailed,
    removeFailedMessage: libraryStrings.playlist.collectionRemoveFailed,
    autoOfflineKeptMessage: libraryStrings.playlist.collectionAutoOfflineKept,
    onError: setRuntimeError,
  });
  const query = props.kind === 'liked' ? likedQuery : playlistQuery;
  const queryVisual = resolvePlaylistRemoteVisualState({
    hasData: props.kind === 'liked' ? likedQuery.data !== undefined : remoteDetail !== undefined,
    empty: remoteTracks.length === 0,
    isPending: query.isPending,
    isFetching: query.isFetching,
    isStale: query.isStale,
    fetchStatus: query.fetchStatus,
    error: query.error,
  });
  const queryRetryBusy = query.fetchStatus === 'fetching';
  const refetch = useCallback(() => void query.refetch(), [query]);
  // Track explicit user pull-to-refresh so Like/Unlike refetches never drop Android's RefreshControl spinner.
  const pullToRefresh = useCallback(() => {
    setManualRefreshing(true);
    void query.refetch().finally(() => setManualRefreshing(false));
  }, [query]);
  const isTv = tv.isTv;
  const openSheet = (next: PlaylistSheet) => {
    if (next !== null && isTv) tvFocusRegistry.pushCheckpoint(`playlist-sheet-${next}`);
    setSheet(next);
  };
  const closeSheet = () => {
    setSheet(null);
    if (isTv) tvFocusRegistry.popAndRestore();
  };
  const editFormWithFocusReturn = {
    ...editForm,
    close: () => {
      editForm.close();
      if (isTv) tvFocusRegistry.popAndRestore();
    },
  };
  const isOwner = props.kind === 'playlist' && remoteDetail?.is_owner === true;
  const isCollaborator = props.kind === 'playlist' && remoteDetail?.is_collaborator === true;
  const canEditTracks = props.kind === 'playlist' && remoteDetail?.can_edit_tracks === true;
  const isFrozenCollaborator =
    !isOwner && isCollaborator && remoteDetail?.is_collaborative === false;
  // Only items in the account's library can be pinned: an owned or
  // collaborated playlist, or the liked collection.
  const pin = useLibraryPinToggle({
    scope,
    target: props.kind === 'liked'
      ? {
          ref: libraryPinRef('liked', 'liked'),
          snapshot: {
            title: libraryStrings.library.likedTracks,
            subtitle: '',
            cover: null,
            item_count: likedQuery.data?.length ?? null,
          },
        }
      : remoteDetail !== undefined && (isOwner || isCollaborator)
        ? {
            ref: libraryPinRef('playlist', props.playlistId),
            snapshot: {
              title: remoteDetail.name,
              subtitle: remoteDetail.owner_name ?? '',
              cover: remoteDetail.cover_url ?? null,
              item_count: remoteDetail.tracks.length,
            },
          }
        : null,
    onResult: setRuntimeError,
  });
  const offlineControlState = props.kind === 'playlist'
    ? playlistOfflineControlState({
        snapshot: offlineSnapshot,
        accountScope: scope,
        playlistId: props.playlistId,
        sourceTrackCount: detail?.tracks.length ?? 0,
        operation: offline.operation,
        actionFailure: offline.failure,
      })
    : null;
  const firstLocalPlaybackIndex = localFallback && offlineDetail !== null
    ? firstDownloadedOccurrenceIndex(offlineDetail)
    : 0;

  const startPlayback = async (
    index: number,
    shuffle: boolean,
    mode: 'context' | 'row',
  ): Promise<void> => {
    const selected = localFallback && offlineDetail !== null
      ? localPlaylistPlaybackSelection(offlineDetail, index)
      : libraryPlaybackSelection(tracks, index);
    if (selected === null || offlineControlState?.kind === 'removing') {
      setRuntimeError(libraryStrings.playlist.localTrackUnavailable);
      return;
    }
    const context =
      props.kind === 'liked'
        ? ({
            type: 'liked',
            id: String(user.id),
            label: strings.navigation.likedSongs,
          } as const)
        : ({
            type: 'playlist',
            id: String(props.playlistId),
            label: detail?.name ?? seededSummary?.name ?? props.name,
          } as const);
    setRuntimeError(null);
    setSmartShuffleNotice(null);
    const playbackOptions = playlistScreenPlaybackOptions(context, localFallback);
    if (mode === 'row' && !shuffle) {
      await playTrackRow(selected.tracks, selected.startIndex, playbackOptions);
      return;
    }
    if (shuffle) {
      await playTracks(selected.tracks, 0, { ...playbackOptions, shuffleAll: true });
    } else {
      await playTracks(selected.tracks, selected.startIndex, playbackOptions);
    }
  };

  const playContext = (index: number, shuffle = false) => {
    startPlayback(index, shuffle, 'context').catch((error: unknown) =>
      setRuntimeError(playlistFailureMessage('playback', error)),
    );
  };

  const playRow = (index: number) => {
    startPlayback(index, false, 'row').catch((error: unknown) =>
      setRuntimeError(playlistFailureMessage('playback', error)),
    );
  };

  /**
   * Smart Shuffle: the playlist shuffled with fitting suggestions mixed in.
   * Any failure (no suggestions, network, Connect remote) starts the ordinary
   * shuffle instead and says so in an inline notice — never silently.
   */
  const smartShuffle = (playlistId: number) => {
    setSmartShuffleNotice(null);
    setRuntimeError(null);
    const context = {
      type: 'playlist',
      id: String(playlistId),
      label: detail?.name ?? seededSummary?.name ?? props.name,
    } as const;
    void (async () => {
      try {
        if (activeConnectRouter()?.isControllingRemote() === true) {
          throw new SmartShuffleUnavailableError('remote-device');
        }
        if (!musicRepository.getPlaylistRecommendations) {
          throw new Error('PlaylistsRepository.getPlaylistRecommendations is not configured');
        }
        const fetched = await musicRepository.getPlaylistRecommendations(
          playlistId,
          newRecommendationSeed(),
          undefined,
          smartShuffleRecommendationTarget(tracks.length),
        );
        await playSmartShuffle(tracks, smartShuffleSuggestions(fetched, tracks), { context });
      } catch (cause) {
        console.error('[LoggeRythm] Smart Shuffle failed, starting normal shuffle:', cause);
        const detailMessage = cause instanceof SmartShuffleUnavailableError
          ? cause.reason === 'remote-device'
            ? libraryStrings.playlist.smartShuffleRemote
            : libraryStrings.playlist.smartShuffleNoSuggestions
          : formatQuickAddSearchError(cause);
        try {
          await startPlayback(firstLocalPlaybackIndex, true, 'context');
        } finally {
          setSmartShuffleNotice(libraryStrings.playlist.smartShuffleFailed(detailMessage));
        }
      }
    })().catch((error: unknown) => setRuntimeError(playlistFailureMessage('playback', error)));
  };

  const changeVisibility = (isPublic: boolean) => {
    if (props.kind !== 'playlist' || !isOwner) return;
    mutations.resetErrors();
    mutations.visibility.mutate({ id: props.playlistId, isPublic });
  };

  const changeCollaborative = (isCollaborative: boolean) => {
    if (props.kind !== 'playlist' || !isOwner) return;
    mutations.resetErrors();
    mutations.collaborative.mutate({ id: props.playlistId, isCollaborative });
  };

  const removeTrack = async (track: Track): Promise<void> => {
    if (props.kind !== 'playlist' || !canEditTracks || !remoteDetail) {
      throw new Error(libraryStrings.playlist.ownerOnly);
    }
    mutations.resetErrors();
    await mutations.removeTrack.mutateAsync({
      id: props.playlistId,
      entryId: playlistEntryId(track),
      expectedRevision: remoteDetail.revision,
    });
  };

  const openTrackActions = (track: Track) => {
    showTrackActions(
      track,
      (message) => setRuntimeError(playlistFailureMessage('track-action', message)),
      !tv.isTv && canEditTracks && props.kind === 'playlist'
        ? {
            authorizedRemove: {
              accountScope: scope,
              onRemove: () => removeTrack(track),
            },
          }
        : undefined,
    );
  };

  const moveTrack = (index: number, direction: TrackMoveDirection) => {
    if (props.kind !== 'playlist' || !canEditTracks || !remoteDetail) return;
    mutations.resetErrors();
    try {
      mutations.reorder.mutate({
        id: props.playlistId,
        entryIds: reorderedPlaylistEntryIds(tracks, index, direction),
        expectedRevision: remoteDetail.revision,
      });
    } catch (error) {
      setRuntimeError(playlistFailureMessage('mutation', error));
    }
  };

  const moveTrackByDrag = (fromIndex: number, toIndex: number) => {
    if (props.kind !== 'playlist' || !canEditTracks || !remoteDetail) return;
    mutations.resetErrors();
    try {
      mutations.reorder.mutate({
        id: props.playlistId,
        entryIds: reorderedPlaylistEntryIdsByMove(tracks, fromIndex, toIndex),
        expectedRevision: remoteDetail.revision,
      });
    } catch (error) {
      setRuntimeError(playlistFailureMessage('mutation', error));
    }
  };

  const keyExtractor = useCallback(
    (track: Track, index: number) =>
      props.kind === 'playlist' && track.playlist_entry_id !== undefined
        ? `playlist-entry-${String(playlistEntryId(track))}`
        : `${props.kind}-track-${track.id}-${String(index)}`,
    [props.kind],
  );

  const dragRows = tracks.map((track, index) => ({
    stableId: keyExtractor(track, index),
    origin: 'context' as const,
  }));
  const activeFilterQuery = reordering ? '' : filterQuery;
  const activeSortKey: PlaylistSortKey = reordering ? 'custom' : sortKey;
  const displayedTracks: IndexedPlaylistTrack[] = filterAndSortPlaylistTracks(
    tracks,
    activeFilterQuery,
    activeSortKey,
  );
  const existingTrackIds = new Set(tracks.map((track) => track.id));

  // Selection needs the server copy (stable entry ids, and the actions need the network).
  const selectionAvailable =
    !tv.isTv
    && !localFallback
    && (props.kind === 'liked' ? likedQuery.data !== undefined : remoteDetail !== undefined)
    && tracks.length > 0;
  const selectionActive = selecting && selectionAvailable;
  const selectionKind = props.kind;
  const selection = selectionActive
    ? pruneSelection(rawSelection, tracks.map((track) => selectionKey(selectionKind, track)))
    : EMPTY_SELECTION;
  const visibleSelectionKeys = selectionActive
    ? displayedTracks.map((entry) => selectionKey(selectionKind, entry.track))
    : [];
  const canRemoveSelection = props.kind === 'liked' || canEditTracks;
  const removalCurrent = selectionSheet?.kind === 'remove'
    && selectionActive && canRemoveSelection
    && selectionSheet.playlistId === remoteDetail?.id
    && selectionSheet.revision === remoteDetail?.revision
    && selection.size > 0
    && selection.size === selectionSheet.keys.size
    && [...selection].every((key) => selectionSheet.keys.has(key));

  // A live edit may invalidate even part of what the dialog showed. Never
  // silently shrink a confirmed batch or revive it when permissions return.
  useEffect(() => {
    activeRemoval.current = removalCurrent && selectionPending === null ? selectionSheet : null;
    return () => { activeRemoval.current = null; };
  }, [removalCurrent, selectionPending, selectionSheet]);
  // Prune before rendering children, except during an optimistic removal:
  // if that request fails, its original selection must still be retryable.
  if (selectionPending === null && selectionActive && selection !== rawSelection) {
    setSelection(selection);
  }
  if (selectionPending === null && selectionSheet?.kind === 'remove' && !removalCurrent) {
    setSelectionSheet(null);
    if (selectionActive) {
      setSelectionError({ message: libraryStrings.selection.removalChanged });
    } else {
      setSelecting(false);
      setSelection(EMPTY_SELECTION);
      setSelectionNotice(libraryStrings.selection.removalChanged);
    }
  }

  const selectedTracks = (): Track[] =>
    selectedTracksInOrder(
      selectionKind,
      filterAndSortPlaylistTracks(tracks, '', activeSortKey).map((entry) => entry.track),
      selection,
    );

  const enterSelection = () => {
    setReordering(false);
    setSelection(EMPTY_SELECTION);
    setSelectionError(null);
    setSelectionNotice(null);
    setSelecting(true);
  };
  const exitSelection = () => {
    if (selectionPending !== null) return;
    setSelecting(false);
    setSelection(EMPTY_SELECTION);
    setSelectionError(null);
    setSelectionSheet(null);
  };
  /** A selection action succeeded: leave the mode and say what happened. */
  const finishSelection = (message: string) => {
    setSelecting(false);
    setSelection(EMPTY_SELECTION);
    setSelectionError(null);
    setSelectionSheet(null);
    setSelectionNotice(message);
    AccessibilityInfo.announceForAccessibility(message);
  };

  const queueSelection = (mode: QueueBatchMode) => {
    if (selectionPending !== null || selection.size === 0) return;
    const batch = selectedTracks();
    setSelectionError(null);
    setSelectionPending(mode === 'next' ? 'next' : 'append');
    // Same Jam / Connect / local routing as the single-track sheet.
    runQueueBatch(mode, batch, queueBatchRoute())
      .then((count) => {
        finishSelection(
          mode === 'next'
            ? libraryStrings.selection.queuedNext(count)
            : libraryStrings.selection.queued(count),
        );
      })
      .catch((error: unknown) => {
        // A partial batch is reported with its count, never silently.
        setSelectionError(
          error instanceof QueueBatchError
            ? failure(libraryStrings.selection.queueFailed(error.done, error.total), error.cause)
            : failure(libraryStrings.selection.queueFailed(0, batch.length), error),
        );
      })
      .finally(() => setSelectionPending(null));
  };

  const openSelectionAdd = () => {
    if (selectionPending !== null || selection.size === 0) return;
    setSelectionError(null);
    setSelectionSheet({ kind: 'add', tracks: selectedTracks() });
  };

  const openSelectionRemove = () => {
    if (selectionPending !== null || selection.size === 0 || !canRemoveSelection) return;
    if (selection.size > SELECTION_REMOVE_LIMIT) {
      setSelectionError({ message: libraryStrings.selection.tooMany(SELECTION_REMOVE_LIMIT) });
      return;
    }
    setSelectionError(null);
    setSelectionSheet({
      kind: 'remove',
      keys: selection,
      playlistId: remoteDetail?.id,
      revision: remoteDetail?.revision,
    });
  };

  const confirmSelectionRemove = () => {
    if (selectionPending !== null || !removalCurrent || activeRemoval.current !== selectionSheet) return;
    activeRemoval.current = null;
    const removal = selectionRemoval(selectionKind, selectedTracks());
    const count = removal.kind === 'playlist' ? removal.entryIds.length : removal.deezerIds.length;
    setSelectionPending('remove');
    const request = removal.kind === 'playlist'
      ? (() => {
          if (props.kind !== 'playlist' || !canEditTracks || !remoteDetail) {
            throw new Error(libraryStrings.playlist.ownerOnly);
          }
          return mutations.removeEntries.mutateAsync({
            id: props.playlistId,
            entryIds: removal.entryIds,
            expectedRevision: remoteDetail.revision,
          });
        })()
      : mutations.unlikeTracks.mutateAsync(removal.deezerIds);
    request
      .then(() => finishSelection(libraryStrings.selection.removed(count)))
      .catch((error: unknown) => {
        // The endpoints are atomic: nothing was removed, so the selection stays.
        setSelectionSheet(null);
        setSelectionError(error instanceof ApiError && error.status === 409
          ? { message: libraryStrings.selection.removalChanged }
          : failure(libraryStrings.selection.removeFailed, error));
      })
      .finally(() => setSelectionPending(null));
  };

  const toggleReordering = () => {
    setSelecting(false);
    setSelection(EMPTY_SELECTION);
    setReordering((current) => {
      const next = !current;
      if (next) {
        setFilterQuery('');
        setSortKey('custom');
      }
      return next;
    });
  };

  // Take ref callbacks out of the drag controller so passing `attachFrame` to
  // `ref` does not mark the entire controller object as a ref for the hooks linter.
  const { attachFrame, attachList, attachRow, ...drag } = useQueueDrag({
    rows: dragRows,
    activeIndex: null,
    disabled: !(canEditTracks && reordering) || selectionActive || mutations.pending || tv.isTv,
    onDrop: moveTrackByDrag,
    onTap: () => undefined,
  });

  const seededInitialLoading =
    !localFallback
    && queryVisual.body === 'loading'
    && (props.kind === 'liked' || seededSummary !== null);

  const listContentStyle = useMemo(
    () => ({ paddingBottom: bottomInset + (selectionActive ? SELECTION_ACTION_BAR_HEIGHT : 0) }),
    [bottomInset, selectionActive],
  );

  if (
    !localFallback
    && (
      queryVisual.body === 'offline'
      || queryVisual.body === 'hard-error'
      || (queryVisual.body === 'loading' && !seededInitialLoading)
    )
  ) {
    return (
      <PlaylistQueryGate
        visual={queryVisual}
        retryBusy={queryRetryBusy}
        onRetry={refetch}
      />
    );
  }

  const title = detail?.name ?? seededSummary?.name ?? props.name;
  const rawCoverUrl = detail?.cover_url ?? seededSummary?.cover_url ?? null;
  const coverUrl =
    rawCoverUrl === null || rawCoverUrl === undefined
      ? null
      : resolveServerUrl(rawCoverUrl, apiBase);
  const artworkSource = detail ?? seededSummary ?? null;
  const blendMembers =
    props.kind === 'playlist' && artworkSource !== null
      ? resolveBlendMembers(artworkSource, apiBase)
      : null;
  const ownerName = detail?.owner_name ?? seededSummary?.owner_name ?? null;
  const description = detail?.description ?? seededSummary?.description ?? null;
  const trackCount = detail !== undefined || props.kind === 'liked'
    ? (seededInitialLoading && props.kind === 'liked' ? null : tracks.length)
    : (seededSummary?.track_count ?? null);
  const playable = !seededInitialLoading && tracks.length > 0 && (!localFallback || firstLocalPlaybackIndex >= 0);
  // Smart Shuffle needs the server's suggestions: real playlists, online copy only.
  const smartShufflePlaylistId =
    props.kind === 'playlist' && playable && !localFallback ? props.playlistId : null;
  const showRowControls = canEditTracks && reordering;
  const isCollaborative = detail?.is_collaborative ?? seededSummary?.is_collaborative ?? false;
  const showTrackAttribution =
    props.kind === 'playlist'
    && detail !== undefined
    && shouldShowPlaylistTrackAttribution(detail);
  // The delete and leave sheets own the failure of their own requests; every
  // other mutation failure is shown in the header.
  const headerMutationError =
    sheet === 'delete' || sheet === 'leave' ? null : mutations.error;

  const heroCollaborators =
    props.kind === 'playlist' && remoteDetail !== undefined && (remoteDetail.is_collaborative || remoteDetail.collaborators.length > 0)
      ? {
          owner: {
            key: `owner-${remoteDetail.owner_id ?? '0'}`,
            name: remoteDetail.owner_name,
            avatarUrl:
              remoteDetail.owner_avatar_url === null
                ? null
                : resolveServerUrl(remoteDetail.owner_avatar_url, apiBase),
          },
          members: remoteDetail.collaborators.map((member) => ({
            key: `member-${member.user_id}`,
            name: member.display_name,
            avatarUrl:
              member.avatar_url === null ? null : resolveServerUrl(member.avatar_url, apiBase),
          })),
          onPress:
            isOwner || isCollaborator
              ? () => {
                  mutations.resetErrors();
                  openSheet('collaborators');
                }
              : undefined,
        }
      : null;

  const liveSyncEnabled =
    props.kind === 'playlist'
    && remoteDetail !== undefined
    && (isCollaborative || isCollaborator || remoteDetail.collaborators.length > 0);

  const heroHeaderContent = (
    <View style={tv.isTv ? styles.tvHeroHeader : styles.header}>
      {liveSyncEnabled && props.kind === 'playlist' && remoteDetail !== undefined ? (
        <PlaylistLiveSyncBanner
          playlistId={props.playlistId}
          scope={scope}
          currentRevision={remoteDetail.revision}
          focused={isFocused}
          isCollaborative={liveSyncEnabled}
          onExit={props.onDeleted}
        />
      ) : null}
      <PlaylistHero
        title={title}
        coverUrl={coverUrl}
        blendMembers={blendMembers}
        liked={props.kind === 'liked'}
        ownerName={ownerName}
        onOpenOwner={
          props.kind === 'playlist'
          && detail?.owner_id !== null
          && detail?.owner_id !== undefined
          && props.onOpenUser !== undefined
            ? () => props.onOpenUser?.({
                userId: detail.owner_id!,
                name: ownerName ?? undefined,
              })
            : undefined
        }
        trackCount={trackCount}
        durationSeconds={tracks.reduce((total, track) => total + track.duration_sec, 0)}
        visibility={
          isOwner && remoteDetail !== undefined
            ? (remoteDetail.is_public ? 'public' : 'private')
            : null
        }
        collaborative={props.kind === 'playlist' && isCollaborative}
        collaborators={heroCollaborators}
        description={description}
        playable={playable}
        preferredPlayFocus={tv.isTv && isFocused && playable}
        tv={tv}
        onPlay={() => playContext(firstLocalPlaybackIndex)}
        onShuffle={() => playContext(firstLocalPlaybackIndex, true)}
        onSmartShuffle={
          smartShufflePlaylistId === null ? undefined : () => smartShuffle(smartShufflePlaylistId)
        }
        download={
          props.kind === 'liked'
            ? {
                kind: likedOffline.phase,
                accessibilityLabel:
                  likedOffline.phase === 'downloaded'
                    ? libraryStrings.playlist.removeCollectionDownloads
                    : libraryStrings.playlist.downloadCollection,
                disabled: tracks.length === 0 || likedOffline.busy,
                onPress:
                  likedOffline.phase === 'downloaded'
                    ? likedOffline.removeAll
                    : likedOffline.downloadAll,
              }
            : offlineControlState === null || detail === undefined
              ? null
              : {
                  kind: offlineControlState.kind,
                  accessibilityLabel: offlineControlState.kind === 'idle'
                    ? libraryStrings.playlist.downloadAction
                    : libraryStrings.playlist.downloadStatus,
                  disabled: offlineControlState.kind === 'idle' && tracks.length === 0,
                  onPress: offlineControlState.kind === 'idle'
                    ? offline.download
                    : () => openSheet('actions'),
                }
        }
        onOpenActions={
          props.kind === 'playlist' && detail !== undefined
            ? () => openSheet('actions')
            : undefined
        }
        pinAction={
          props.kind === 'liked' ? (
            <>
              {selectionAvailable && !selectionActive ? (
                <IconButton
                  testID="playlist-liked-select"
                  icon="checkbox-multiple-marked-outline"
                  variant="tonal"
                  accessibilityLabel={libraryStrings.selection.enter}
                  onPress={enterSelection}
                />
              ) : null}
              <LibraryPinButton
                testID="playlist-liked-pin"
                state={pin}
                title={libraryStrings.library.likedTracks}
              />
            </>
          ) : null
        }
      />

      {!tv.isTv && isFrozenCollaborator ? (
        <InlineNotice
          testID="playlist-frozen-banner"
          message={libraryStrings.playlist.frozenNotice}
        />
      ) : null}

      {smartShuffleNotice !== null ? (
        <InlineNotice
          testID="playlist-smart-shuffle-error"
          tone="danger"
          live="assertive"
          message={smartShuffleNotice}
        />
      ) : null}

      {runtimeError !== null ? (
        <InlineNotice
          testID="playlist-runtime-error"
          tone="danger"
          live="assertive"
          message={runtimeError}
        />
      ) : null}

      {selectionNotice !== null ? (
        <InlineNotice
          testID="playlist-selection-notice"
          tone="neutral"
          message={selectionNotice}
        />
      ) : null}

      {offline.failure === 'wifi-required' ? (
        <InlineNotice
          testID="playlist-wifi-required-error"
          tone="danger"
          live="assertive"
          message={strings.profile.wifiRequiredError}
        />
      ) : null}

      {headerMutationError !== null ? (
        <InlineNotice
          testID="playlist-mutation-error"
          tone="danger"
          live="assertive"
          message={playlistFailureMessage('mutation', headerMutationError)}
        />
      ) : null}

      {localFallback ? (
        <InlineNotice
          testID="playlist-local-copy"
          message={libraryStrings.playlist.localCopy}
          retry={{
            testID: 'playlist-local-copy-retry',
            accessibilityLabel: libraryStrings.common.retry,
            busy: queryRetryBusy,
            onRetry: refetch,
          }}
        />
      ) : (
        <PlaylistQueryNotice
          visual={queryVisual}
          retryBusy={queryRetryBusy}
          onRetry={refetch}
          // The list's own pull-to-refresh spinner reports a refetch.
          refreshIndicator={false}
        />
      )}

      {!tv.isTv && !showRowControls && !seededInitialLoading && (tracks.length > 0 || (props.kind === 'playlist' && canEditTracks)) ? (
        <PlaylistFilterSortBar
          query={filterQuery}
          onChangeQuery={setFilterQuery}
          sort={sortKey}
          onChangeSort={setSortKey}
          canQuickAdd={props.kind === 'playlist' && canEditTracks}
          onOpenQuickAdd={
            props.kind === 'playlist' && canEditTracks
              ? () => openSheet('quick-add')
              : undefined
          }
        />
      ) : null}

      {showRowControls ? (
        <View testID="playlist-reorder-bar" style={styles.reorderBar}>
          <AppText variant="callout" color="accent" style={styles.reorderCopy}>
            {libraryStrings.playlist.reorderActive}
          </AppText>
          <ActionButton
            testID="playlist-reorder-done"
            label={libraryStrings.playlist.reorderDone}
            icon="check"
            variant="secondary"
            onPress={() => setReordering(false)}
          />
        </View>
      ) : null}

      {mutations.pending ? (
        <AppText
          testID="playlist-mutation-pending"
          accessibilityLiveRegion="polite"
          variant="caption"
          color="muted"
          align="center"
        >
          {libraryStrings.playlist.mutationInProgress}
        </AppText>
      ) : null}
    </View>
  );

  const emptyOrLoading = seededInitialLoading ? (
    <TrackRowSkeleton
      testID="playlist-loading"
      accessibilityLabel={libraryStrings.playlist.loading}
      count={
        seededSummary !== null && seededSummary.track_count > 0
          ? Math.min(seededSummary.track_count, 6)
          : 5
      }
    />
  ) : tracks.length > 0 && displayedTracks.length === 0 ? (
    <EmptyState
      testID="playlist-filter-empty"
      icon="magnify"
      title={libraryStrings.playlist.filterEmpty}
    />
  ) : (
    <EmptyState
      testID="playlist-empty"
      icon={props.kind === 'liked' ? 'heart-outline' : 'playlist-plus'}
      title={
        props.kind === 'liked'
          ? libraryStrings.library.noLikes
          : libraryStrings.playlist.noTracks
      }
      message={
        props.kind === 'liked'
          ? libraryStrings.library.noLikesHint
          // TV offers no playlist editing, so it does not explain how to add tracks.
          : tv.isTv ? undefined : libraryStrings.playlist.noTracksHint
      }
    />
  );

  const draggedIndex =
    drag.draggingId === null
      ? -1
      : dragRows.findIndex((row) => row.stableId === drag.draggingId);
  const draggedTrack = draggedIndex >= 0 ? tracks[draggedIndex] ?? null : null;

  const trackList = (
    <View
      ref={attachFrame}
      onLayout={drag.onFrameLayout}
      style={styles.listFrame}
    >
      <FlatList
        ref={(list) =>
          attachList(
            list === null
              ? null
              : {
                  getScrollResponder: () => ({
                    scrollTo: ({ y, animated }) => list.scrollToOffset({ offset: y, animated }),
                  }),
                },
          )
        }
        testID="playlist-list"
        data={displayedTracks}
        // Rows re-render when a checkbox toggles; the data array does not change then.
        extraData={selectionActive ? selection : null}
        keyExtractor={(entry) => keyExtractor(entry.track, entry.sourceIndex)}
        scrollEnabled={drag.draggingId === null}
        onScroll={drag.onScroll}
        scrollEventThrottle={16}
        onContentSizeChange={drag.onContentSizeChange}
        refreshing={manualRefreshing}
        onRefresh={pullToRefresh}
        showsVerticalScrollIndicator={false}
        // With the filter field focused, the first tap on a row or sort chip
        // must act, not just close the keyboard.
        keyboardShouldPersistTaps="handled"
        initialNumToRender={12}
        maxToRenderPerBatch={10}
        windowSize={9}
        // Keep false on RN 0.86 Fabric: clipping detaches updated/active track cells into blank gaps.
        removeClippedSubviews={false}
        ListHeaderComponent={tv.isTv ? null : heroHeaderContent}
        renderItem={({ item }) => {
          const { track, sourceIndex } = item;
          const stableId = keyExtractor(track, sourceIndex);
          const enableDrag = showRowControls && !tv.isTv && drag.canDrag(sourceIndex);
          return (
            <PlaylistTrackRow
              track={track}
              index={sourceIndex}
              count={tracks.length}
              occurrence={
                props.kind === 'liked'
                  ? likedTrackOccurrence(user.id, sourceIndex)
                  : playlistTrackOccurrence(props.playlistId, sourceIndex)
              }
              canEdit={showRowControls}
              controlsDisabled={mutations.pending}
              dragHandle={
                enableDrag
                  ? {
                      handlers: drag.handlersFor(stableId),
                      dragging: drag.draggingId === stableId,
                    }
                  : undefined
              }
              rowRef={showRowControls && !tv.isTv ? attachRow(stableId) : undefined}
              addedByLabel={
                showTrackAttribution ? playlistTrackAddedByLabel(track, user.id) : undefined
              }
              onPlay={() => playRow(sourceIndex)}
              onOpenActions={() => openTrackActions(track)}
              onOpenAlbum={props.onOpenAlbum}
              onOpenArtist={props.onOpenArtist}
              onMove={(direction) => moveTrack(sourceIndex, direction)}
              // The rejection is already on the remove mutation and rendered as
              // `playlist-mutation-error`; only the unhandled promise is settled here.
              onRemove={() => void removeTrack(track).catch(() => undefined)}
              selection={
                selectionActive
                  ? {
                      selected: selection.has(selectionKey(selectionKind, track)),
                      onToggle: () => {
                        if (selectionPending !== null) return;
                        setSelectionError(null);
                        setSelection(
                          toggleSelection(selection, selectionKey(selectionKind, track)),
                        );
                      },
                    }
                  : undefined
              }
            />
          );
        }}
        ListEmptyComponent={emptyOrLoading}
        ListFooterComponent={
          !tv.isTv
          && props.kind === 'playlist'
          && canEditTracks
          && !localFallback
          && !reordering
          && !selectionActive
          && activeFilterQuery.trim() === ''
          && tracks.length > 0 ? (
            <PlaylistRecommendations
              playlistId={props.playlistId}
              playlistName={title}
              scope={scope}
              playlistTrackIds={existingTrackIds}
              onOpenActions={(track) =>
                showTrackActions(track, (message) =>
                  setRuntimeError(playlistFailureMessage('track-action', message)),
                )
              }
              onOpenAlbum={props.onOpenAlbum}
              onOpenArtist={props.onOpenArtist}
            />
          ) : null
        }
        contentContainerStyle={listContentStyle}
      />
      {draggedTrack !== null ? (
        <>
          <Animated.View
            testID="playlist-drag-indicator"
            pointerEvents="none"
            style={[
              styles.dragIndicator,
              {
                opacity: drag.indicatorOpacity,
                transform: [{ translateY: drag.indicatorTop }],
              },
            ]}
          />
          <Animated.View
            testID="playlist-drag-ghost"
            pointerEvents="none"
            style={[
              styles.dragGhost,
              { transform: [{ translateY: drag.ghostTop }] },
            ]}
          >
            <AppText variant="bodyStrong" numberOfLines={1}>
              {draggedTrack.title}
            </AppText>
            <AppText variant="caption" color="secondary" numberOfLines={1}>
              {draggedTrack.artist}
            </AppText>
          </Animated.View>
        </>
      ) : null}
    </View>
  );

  return (
    <TvFocusScope scope="playlist">
      <View
        testID="playlist-screen"
        style={[
          styles.container,
          tv.isTv ? [styles.tvSplit, { gap: tv.gridGap }] : null,
        ]}
      >
        {selectionActive ? (
          <SelectionHeader
            count={selection.size}
            allVisibleSelected={allVisibleSelected(selection, visibleSelectionKeys)}
            selectAllDisabled={visibleSelectionKeys.length === 0}
            busy={selectionPending !== null}
            onSelectAll={() => {
              setSelectionError(null);
              setSelection(selectAllVisible(selection, visibleSelectionKeys));
            }}
            onClearSelection={() => {
              setSelectionError(null);
              setSelection(EMPTY_SELECTION);
            }}
            onClose={exitSelection}
          />
        ) : null}

        {tv.isTv ? (
          <>
            <ScrollView
              testID="playlist-tv-hero-pane"
              showsVerticalScrollIndicator={false}
              style={{
                width: Math.round(tv.contentWidth * tv.splitPrimaryRatio),
                flexGrow: 0,
                flexShrink: 0,
              }}
              contentContainerStyle={listContentStyle}
            >
              {heroHeaderContent}
            </ScrollView>
            <View testID="playlist-tv-tracks-pane" style={styles.tvTracksPane}>
              {trackList}
            </View>
          </>
        ) : (
          trackList
        )}

        {selectionActive ? (
          <SelectionActionBar
            count={selection.size}
            canRemove={canRemoveSelection}
            pending={selectionPending}
            error={selectionError}
            // Directly above the MiniPlayer: its footprint is the inset minus the scroll-end gap.
            bottom={Math.max(0, bottomInset - layout.scrollEndGap)}
            onPlayNext={() => queueSelection('next')}
            onAddToQueue={() => queueSelection('append')}
            onAddToPlaylist={openSelectionAdd}
            onRemove={openSelectionRemove}
          />
        ) : null}

        {selectionActive && selectionSheet?.kind === 'add' ? (
          <SelectionAddToPlaylistSheet
            scope={scope}
            tracks={selectionSheet.tracks}
            currentPlaylistId={props.kind === 'playlist' ? props.playlistId : null}
            onClose={() => setSelectionSheet(null)}
            onAdded={(added, playlistName) =>
              finishSelection(libraryStrings.selection.addedToPlaylist(added, playlistName))
            }
          />
        ) : null}

        {selectionActive && canRemoveSelection ? (
          <SelectionRemoveSheet
            visible={removalCurrent || selectionPending === 'remove'}
            count={selectionSheet?.kind === 'remove' ? selectionSheet.keys.size : selection.size}
            playlistName={props.kind === 'playlist' ? title : null}
            busy={selectionPending === 'remove'}
            onCancel={() => setSelectionSheet(null)}
            onConfirm={confirmSelectionRemove}
          />
        ) : null}

        <PlaylistActionsSheet
          visible={sheet === 'actions'}
          onClose={closeSheet}
          onSmartShuffle={
            smartShufflePlaylistId === null
              ? undefined
              : () => {
                  closeSheet();
                  smartShuffle(smartShufflePlaylistId);
                }
          }
          onStartRadio={
            tracks.length > 0
              ? () => {
                  closeSheet();
                  setRuntimeError(null);
                  void (async () => {
                    if (!musicRepository.getSeededRadio) {
                      throw new Error('Seeded radio endpoint unavailable');
                    }
                    const seedIds = tracks.slice(0, 10).map((t) => t.id);
                    const radioTracks = await musicRepository.getSeededRadio({
                      track_ids: seedIds,
                      limit: 35,
                    });
                    if (radioTracks.length === 0) {
                      throw new Error(wave2Strings.playlistTools.radioFailed);
                    }
                    await playTracks(radioTracks, 0, {
                      context: {
                        type: 'collection',
                        id: props.kind === 'playlist' ? `playlist-radio:${props.playlistId}` : 'liked-radio',
                        label: `${title} Radio`,
                      },
                    });
                  })().catch(() => {
                    setRuntimeError(wave2Strings.playlistTools.radioFailed);
                  });
                }
              : undefined
          }
          onSelect={
            props.kind === 'playlist' && selectionAvailable && !selectionActive
              ? () => {
                  closeSheet();
                  enterSelection();
                }
              : undefined
          }
          onFindDuplicates={
            props.kind === 'playlist' && canEditTracks && tracks.length > 1
              ? () => {
                  mutations.resetErrors();
                  setSheet('duplicates');
                }
              : undefined
          }
          pin={
            props.kind === 'playlist' && (isOwner || isCollaborator)
              ? {
                  ...pin,
                  // Close the sheet so a failure shows in the screen's error notice.
                  toggle: () => {
                    closeSheet();
                    pin.toggle();
                  },
                }
              : undefined
          }
          folder={
            props.kind === 'playlist' && (isOwner || isCollaborator)
              ? {
                  currentName: folderOfPlaylist(folders.query.data, props.playlistId)?.name ?? null,
                  onMove: () => {
                    setFolderError(null);
                    setSheet('folder');
                  },
                }
              : undefined
          }
          onShare={
            props.kind === 'playlist' && detail !== undefined
              ? () => {
                  closeSheet();
                  setRuntimeError(null);
                  void sharePlaylist(props.playlistId, title).catch(() => {
                    setRuntimeError(libraryStrings.playlist.shareFailed);
                  });
                }
              : undefined
          }
          offline={
            props.kind === 'playlist' && detail !== undefined && offlineControlState !== null
              ? {
                  state: offlineControlState,
                  copy: offlineControlCopy(offline.failure),
                  disabled: tracks.length === 0,
                  onDownload: offline.download,
                  onRetry: offlineRetryAction(offline.failure, offline.download, offline.remove),
                  onRemove: offline.remove,
                }
              : null
          }
          owner={
            props.kind === 'playlist' && isOwner && remoteDetail !== undefined
              ? {
                  isPublic: remoteDetail.is_public,
                  isCollaborative: remoteDetail.is_collaborative,
                  busy: mutations.pending,
                  canReorder: tracks.length > 0,
                  reordering,
                  onVisibilityChange: changeVisibility,
                  onCollaborativeChange: changeCollaborative,
                  onEdit: () => {
                    mutations.resetErrors();
                    setSheet(null);
                    editForm.open(remoteDetail);
                  },
                  onToggleReorder: () => {
                    closeSheet();
                    toggleReordering();
                  },
                  onDelete: () => {
                    mutations.resetErrors();
                    setSheet('delete');
                  },
                }
              : null
          }
          collaborator={
            props.kind === 'playlist' && !isOwner && isCollaborator && remoteDetail !== undefined
              ? {
                  isCollaborative: remoteDetail.is_collaborative,
                  canEditTracks,
                  busy: mutations.pending,
                  canReorder: tracks.length > 0,
                  reordering,
                  onToggleReorder: () => {
                    closeSheet();
                    toggleReordering();
                  },
                  onLeave: () => {
                    mutations.resetErrors();
                    setSheet('leave');
                  },
                }
              : null
          }
          showViewerNotice={
            props.kind === 'playlist'
            && remoteDetail !== undefined
            && !isOwner
            && !isCollaborator
          }
        />

        {props.kind === 'playlist' && (isOwner || isCollaborator) ? (
          <PlaylistFolderPickerSheet
            visible={sheet === 'folder'}
            onClose={closeSheet}
            folders={folders.query.data ?? []}
            currentFolderId={folderOfPlaylist(folders.query.data, props.playlistId)?.id ?? null}
            busy={folders.move.isPending || folders.unfile.isPending}
            error={folderError ?? (folders.query.error !== null ? folderStrings.loadFailed : null)}
            onPick={(folder) => {
              setFolderError(null);
              folders.move.mutate(
                { folderId: folder.id, playlistId: props.playlistId },
                {
                  onSuccess: () => {
                    closeSheet();
                    AccessibilityInfo.announceForAccessibility(folderStrings.moved(folder.name));
                  },
                  onError: () => setFolderError(folderStrings.moveFailed),
                },
              );
            }}
            onRemove={() => {
              const current = folderOfPlaylist(folders.query.data, props.playlistId);
              if (current === null) {
                throw new Error(`Playlist ${props.playlistId} is in no folder to remove it from`);
              }
              setFolderError(null);
              folders.unfile.mutate(
                { folderId: current.id, playlistId: props.playlistId },
                {
                  onSuccess: () => {
                    closeSheet();
                    AccessibilityInfo.announceForAccessibility(folderStrings.removed);
                  },
                  onError: () => setFolderError(folderStrings.moveFailed),
                },
              );
            }}
          />
        ) : null}

        {props.kind === 'playlist' && remoteDetail !== undefined && (isOwner || isCollaborator) ? (
          <PlaylistCollaboratorsSheet
            visible={sheet === 'collaborators'}
            onClose={closeSheet}
            scope={scope}
            apiBase={apiBase}
            playlist={remoteDetail}
            busy={mutations.pending}
            onToggleCollaborative={changeCollaborative}
            onOpenUser={props.onOpenUser}
            onLeave={() => {
              mutations.resetErrors();
              setSheet('leave');
            }}
          />
        ) : null}

        {props.kind === 'playlist' && canEditTracks ? (
          <PlaylistQuickAddSheet
            visible={sheet === 'quick-add'}
            playlistId={props.playlistId}
            scope={scope}
            existingTrackIds={existingTrackIds}
            onClose={closeSheet}
          />
        ) : null}

        {sheet === 'duplicates' && canEditTracks && remoteDetail ? (
          <PlaylistDuplicatesSheet
            playlist={remoteDetail}
            scope={scope}
            onClose={closeSheet}
          />
        ) : null}

        <PlaylistEditSheet
          form={editFormWithFocusReturn}
          onSubmit={() => {
            if (props.kind === 'playlist' && isOwner) editForm.submit(props.playlistId);
          }}
        />

        <PlaylistDeleteSheet
          visible={sheet === 'delete'}
          name={title}
          busy={mutations.remove.isPending}
          error={
            mutations.remove.error !== null
              ? playlistFailureMessage('mutation', mutations.remove.error)
              : null
          }
          onCancel={() => {
            if (mutations.remove.isPending) return;
            mutations.remove.reset();
            closeSheet();
          }}
          onConfirm={() => {
            if (props.kind === 'playlist' && isOwner) mutations.remove.mutate(props.playlistId);
          }}
        />

        <PlaylistLeaveSheet
          visible={sheet === 'leave'}
          name={title}
          busy={mutations.leave.isPending}
          error={
            mutations.leave.error !== null
              ? playlistFailureMessage('leave', mutations.leave.error)
              : null
          }
          onCancel={() => {
            if (mutations.leave.isPending) return;
            mutations.leave.reset();
            closeSheet();
          }}
          onConfirm={() => {
            if (props.kind === 'playlist' && isCollaborator) {
              mutations.leave.mutate(props.playlistId);
            }
          }}
        />
      </View>
    </TvFocusScope>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  header: {
    gap: layout.stackGap,
    paddingHorizontal: layout.pagePadding,
    paddingTop: spacing.xl,
    paddingBottom: spacing.lg,
  },
  tvHeroHeader: {
    gap: layout.stackGap,
    paddingHorizontal: layout.pagePadding,
    paddingBottom: spacing.lg,
  },
  tvSplit: { flexDirection: 'row', alignItems: 'stretch' },
  tvTracksPane: { flex: 1, minWidth: 0 },
  listFrame: { flex: 1, position: 'relative' },
  dragIndicator: {
    position: 'absolute',
    top: 0,
    left: layout.pagePadding,
    right: layout.pagePadding,
    height: 2,
    borderRadius: radii.pill,
    backgroundColor: colors.accent,
  },
  dragGhost: {
    position: 'absolute',
    top: 0,
    left: spacing.sm,
    right: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.accent,
    backgroundColor: colors.surfaceElevated,
    ...elevation.floating,
  },
  reorderBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  reorderCopy: { flex: 1 },
});
