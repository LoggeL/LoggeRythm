import { downloadOrQueue } from '../offline/wifiQueue';
import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AccessibilityInfo, ScrollView, StyleSheet, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthContext';
import type { Playlist } from '../api/types';
import { trackArtistLabel } from '../api/trackArtists';
import { getCurrentApiBase } from '../config';
import {
  createPlaylistWithTrack,
  invalidatePlaylistCaches,
  musicCacheScope,
  musicMutations,
  musicQueries,
  musicRepository,
  optimisticallyAddPlaylistTrack,
  queryKeys,
  refreshLibraryAutoBrowse,
  restorePlaylistCache,
} from '../data';
import { strings } from '../localization';
import { useLocaleRevision } from '../localization/LocaleProvider';
import { duplicateAddStrings } from '../localization/duplicateAddStrings';
import { wave2Strings } from '../localization/wave2Strings';
import {
  openTrackAlbum,
  openTrackArtist,
  type TrackDetailNavigationResult,
} from '../navigation';
import { trackAlbumRoute, trackArtistRoute } from '../navigationLinks';
import { useOfflineDownloads } from '../offline/hooks';
import { downloadTrackForOffline } from '../offline/runtime';
import { removeTrackDownload, trackDownloadOwners } from '../offline/trackDownloadRemoval';
import { refreshBrowseTree, refreshOfflineBrowseTree } from '../player/browseTree';
import { reportPlayerNotice } from '../player/notices';
import {
  hiddenArtistTarget,
  hiddenTrackTarget,
  hideItem,
  unhideItem,
  type HiddenTarget,
} from '../hidden/api';
import { hiddenStrings } from '../hidden/hiddenStrings';
import { skipHiddenActiveRecommendation } from '../hidden/playback';
import { refreshAutoBrowseAfterHiddenChange } from '../hidden/autoBrowse';
import { invalidateAfterHiddenChange } from '../hidden/queries';
import { openShareSheet } from '../social/sendToFriend/shareSheetStore';
import {
  trackHasPersonalStats,
  trackSheetStatsLine,
} from '../screens/personalStatsModel';
import { layout, spacing } from '../theme';
import { isTvMode, tvFocusRegistry } from '../tv';
import {
  TrackActionRow,
  TrackActionsCreateForm,
  TrackActionsHeader,
  TrackActionsPlaylistCommitBar,
  TrackActionsPlaylistFilter,
  TrackActionsPlaylistRow,
  useKeyboardHeight,
  type TrackActionRowProps,
} from './TrackActionSheetParts';
import { AppText, BlendCover, BottomSheet, ListSeparator } from './ui';
import { resolveBlendMembers } from './PlaylistArtwork';
import { DuplicateAddConfirm } from './library/DuplicateAddConfirm';
import {
  checkAddDuplicates,
  singleTrackPrompt,
  type DuplicateAddPrompt,
} from './library/duplicateAddModel';
import { TrackActionsPlaylistPicker } from './TrackActionsPlaylistPicker';
import { trackActionFailureMessage } from './trackActionFeedback';
import {
  dismissTrackActions,
  getTrackActionRequest,
  runAuthorizedTrackRemoval,
  runTrackQueueAction,
  subscribeTrackActions,
  trackActionIdsForRequest,
  trackHideActionIds,
  type TrackActionId,
  type TrackHideAction,
  type TrackQueueAction,
} from './trackActions';

type Mode = 'actions' | 'hide' | 'playlists' | 'create' | 'duplicate';
type PendingSheetAction =
  | TrackQueueAction
  | 'download'
  | 'remove-download'
  | 'remove'
  | HideAction
  | 'undo-hide';
type HideAction = TrackHideAction;

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function autoRefreshNotice(): void {
  reportPlayerNotice(
    'bookkeeping',
    'auto-library-refresh',
    strings.player.autoLibraryFailed,
    strings.player.autoLibraryRefreshFailedMessage,
  );
}

/** Global authenticated action sheet used by every shared track menu. */
export default function TrackActionsHost() {
  useLocaleRevision();
  const request = useSyncExternalStore(
    subscribeTrackActions,
    getTrackActionRequest,
    getTrackActionRequest,
  );
  const requestId = request?.requestId ?? null;
  const { user } = useAuth();
  const offlineSnapshot = useOfflineDownloads();
  const keyboardHeight = useKeyboardHeight();
  const queryClient = useQueryClient();
  const scope =
    user === null
      ? 'signed-out'
      : musicCacheScope(getCurrentApiBase(), user.id);
  const accountScope = user === null ? null : scope;
  const previousAccountScope = useRef<string | null>(accountScope);
  const wasVisibleRef = useRef(false);
  const [mode, setMode] = useState<Mode>('actions');
  const [newName, setNewName] = useState('');
  const [playlistFilter, setPlaylistFilter] = useState('');
  const [selectedPlaylistIds, setSelectedPlaylistIds] = useState<number[]>([]);
  const [batchPending, setBatchPending] = useState(false);
  // Target playlists whose duplicate dry run is in flight.
  const [checkingIds, setCheckingIds] = useState<number[] | null>(null);
  const [duplicateConfirm, setDuplicateConfirm] = useState<{
    prompt: DuplicateAddPrompt;
    targetIds: number[];
    batch: boolean;
  } | null>(null);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<{
    requestId: number;
    action: PendingSheetAction;
  } | null>(null);
  // „Nicht interessiert" confirmation with its „Rückgängig" for this request.
  const [hiddenFeedback, setHiddenFeedback] = useState<{
    requestId: number;
    target: HiddenTarget;
  } | null>(null);
  const [stateRequestId, setStateRequestId] = useState(requestId);
  if (stateRequestId !== requestId) {
    setStateRequestId(requestId);
    setMode('actions');
    setNewName('');
    setPlaylistFilter('');
    setSelectedPlaylistIds([]);
    setBatchPending(false);
    setCheckingIds(null);
    setDuplicateConfirm(null);
    setRuntimeError(null);
    setPendingAction(null);
    setHiddenFeedback(null);
  }

  const visible = request !== null && user !== null;
  const isTv = isTvMode();

  useEffect(() => {
    const accountChanged = previousAccountScope.current !== accountScope;
    previousAccountScope.current = accountScope;
    if (requestId !== null && (accountScope === null || accountChanged)) {
      // The expected request ID makes this safe if a newer sheet opens before
      // the auth-transition effect is delivered.
      dismissTrackActions(requestId);
    }
  }, [accountScope, requestId]);

  // Preserve & restore D-Pad focus when the track action sheet opens/closes on Android TV.
  useEffect(() => {
    if (visible && !wasVisibleRef.current) {
      wasVisibleRef.current = true;
      if (isTvMode()) {
        tvFocusRegistry.pushCheckpoint('track-actions');
      }
    } else if (!visible && wasVisibleRef.current) {
      wasVisibleRef.current = false;
      if (isTvMode()) {
        tvFocusRegistry.popAndRestore();
      }
    }
  }, [visible]);

  const playlists = useQuery({
    ...musicQueries.playlists(scope),
    enabled: user !== null && request !== null && mode === 'playlists',
  });

  // „{n}× gehört · zuletzt …": fetched lazily once the sheet is open. Only
  // Deezer catalog ids have server-side play stats; other ids show no line.
  const statsTrackId = request === null ? '' : String(request.track.id).trim();
  const statsEnabled = visible && trackHasPersonalStats(statsTrackId);
  const trackStats = useQuery({
    ...musicQueries.personalTrackStats(scope, statsEnabled ? statsTrackId : '0'),
    enabled: statsEnabled,
  });
  const trackStatsError = statsEnabled ? trackStats.error : null;
  useEffect(() => {
    if (trackStatsError === null) return;
    // Background lookup: the sheet shows „Statistik nicht verfügbar" inline,
    // the cause goes to the diagnostics log, never into a toast.
    console.error(
      `[LoggeRythm] Track play stats for ${statsTrackId} could not be loaded:`,
      trackStatsError,
    );
  }, [statsTrackId, trackStatsError]);

  const refreshAutoBrowse = () =>
    refreshLibraryAutoBrowse(refreshBrowseTree, autoRefreshNotice);
  const refreshOfflineAutoBrowse = () =>
    refreshLibraryAutoBrowse(refreshOfflineBrowseTree, autoRefreshNotice);

  const addMutation = useMutation({
    ...musicMutations.addToPlaylist(scope),
    onMutate: ({ id }) => {
      setRuntimeError(null);
      return request === null
        ? undefined
        : optimisticallyAddPlaylistTrack(queryClient, scope, id, request.track);
    },
    onError: (error, { id }, snapshot) => {
      if (snapshot !== undefined) restorePlaylistCache(queryClient, scope, id, snapshot);
      setRuntimeError(trackActionFailureMessage('add-to-playlist', error));
    },
    onSuccess: async (_result, { id }) => {
      if (request === null) return;
      await Promise.all([
        invalidatePlaylistCaches(queryClient, scope, id),
        refreshAutoBrowse(),
      ]);
      AccessibilityInfo.announceForAccessibility(
        strings.trackActions.addToPlaylistSucceeded(request.track.title),
      );
      dismissTrackActions(request.requestId);
    },
    onSettled: async (_result, _error, { id }) => {
      await invalidatePlaylistCaches(queryClient, scope, id);
    },
  });

  const createMutation = useMutation({
    mutationKey: ['music', 'mutation', scope, 'playlist', 'create-with-track'] as const,
    mutationFn: ({ name }: { name: string }) => {
      if (request === null) throw new Error('Track action is no longer active');
      return createPlaylistWithTrack(
        musicRepository,
        { name: name.trim(), description: null },
        request.track,
      );
    },
    onError: (error) => {
      setRuntimeError(trackActionFailureMessage('create-playlist', error));
    },
    onSuccess: async (playlist) => {
      if (request === null) return;
      await Promise.all([
        invalidatePlaylistCaches(queryClient, scope, playlist.id),
        refreshAutoBrowse(),
      ]);
      AccessibilityInfo.announceForAccessibility(
        strings.trackActions.addToNamedPlaylistSucceeded(request.track.title, playlist.name),
      );
      dismissTrackActions(request.requestId);
    },
    onSettled: async () => {
      await invalidatePlaylistCaches(queryClient, scope);
    },
  });

  const activePendingAction =
    pendingAction?.requestId === requestId ? pendingAction.action : null;
  const pending =
    activePendingAction !== null
    || addMutation.isPending
    || createMutation.isPending
    || batchPending
    || checkingIds !== null;
  const close = () => {
    if (!pending) dismissTrackActions(requestId ?? undefined);
  };

  // Android system Back (and header Back) steps create -> playlists -> actions
  // and hide -> actions, then closes.
  const handleBack = () => {
    if (pending) return;
    if (mode === 'hide') {
      setRuntimeError(null);
      setMode('actions');
      return;
    }
    if (mode === 'create' || mode === 'duplicate') {
      setRuntimeError(null);
      setDuplicateConfirm(null);
      setMode('playlists');
      return;
    }
    if (mode === 'playlists') {
      setRuntimeError(null);
      setPlaylistFilter('');
      setSelectedPlaylistIds([]);
      setMode('actions');
      return;
    }
    close();
  };

  const runQueueAction = (action: TrackQueueAction) => {
    if (request === null || pending) return;
    const actionRequest = request;
    setRuntimeError(null);
    setPendingAction({ requestId: actionRequest.requestId, action });
    void runTrackQueueAction(actionRequest, action)
      .then((succeeded) => {
        if (
          !succeeded &&
          getTrackActionRequest()?.requestId === actionRequest.requestId
        ) {
          setRuntimeError(trackActionFailureMessage(action, null));
        }
      })
      .finally(() => {
        setPendingAction((current) =>
          current?.requestId === actionRequest.requestId ? null : current,
        );
      });
  };

  const runNavigationAction = (
    action: (track: NonNullable<typeof request>['track']) => TrackDetailNavigationResult,
  ) => {
    if (request === null || pending) return;
    setRuntimeError(null);
    if (action(request.track) !== 'opened') {
      setRuntimeError(strings.trackActions.navigationUnavailable);
      return;
    }
    dismissTrackActions(request.requestId);
  };

  const runOpenVisualizer = () => {
    if (request === null || pending) return;
    const openVisualizer = request.openVisualizer;
    if (openVisualizer === undefined) {
      throw new Error('Visualizer track action pressed on a request that did not grant it');
    }
    dismissTrackActions(request.requestId);
    openVisualizer();
  };

  // The queue's own entry moves up next; the queue screen runs and reports the move.
  const runMoveNext = () => {
    if (request === null || pending) return;
    const moveNext = request.queueEntry?.moveNext;
    if (moveNext === undefined || moveNext === null) {
      throw new Error('Move-next track action pressed on a request that did not grant it');
    }
    dismissTrackActions(request.requestId);
    moveNext();
  };

  const runRemove = () => {
    if (
      request === null ||
      pending ||
      accountScope === null ||
      request.authorizedRemove?.accountScope !== accountScope
    ) {
      return;
    }
    const actionRequest = request;
    setRuntimeError(null);
    setPendingAction({ requestId: actionRequest.requestId, action: 'remove' });
    void runAuthorizedTrackRemoval(actionRequest, accountScope)
      .then((result) => {
        if (
          result.status === 'failed' &&
          getTrackActionRequest()?.requestId === actionRequest.requestId
        ) {
          setRuntimeError(result.message);
        }
      })
      .finally(() => {
        setPendingAction((current) =>
          current?.requestId === actionRequest.requestId ? null : current,
        );
      });
  };

  const runOfflineTrackAction = (action: 'download' | 'remove-download') => {
    if (request === null || pending || accountScope === null) return;
    const actionRequest = request;
    setRuntimeError(null);
    setPendingAction({ requestId: actionRequest.requestId, action });
    const operation = action === 'download'
      ? downloadOrQueue(
          { kind: 'track', scope: accountScope, track: actionRequest.track },
          () => downloadTrackForOffline(accountScope, actionRequest.track),
        )
      : removeTrackDownload(accountScope, actionRequest.track.id, downloadOwners);
    void operation
      .then(async (result) => {
        if (result === 'queued') {
          if (getTrackActionRequest()?.requestId === actionRequest.requestId) {
            dismissTrackActions(actionRequest.requestId);
          }
          return;
        }
        await refreshOfflineAutoBrowse();
        if (getTrackActionRequest()?.requestId !== actionRequest.requestId) return;
        AccessibilityInfo.announceForAccessibility(
          action === 'download'
            ? strings.trackActions.downloadSucceeded(actionRequest.track.title)
            : strings.trackActions.removeDownloadSucceeded(actionRequest.track.title),
        );
        dismissTrackActions(actionRequest.requestId);
      })
      .catch((error) => {
        if (getTrackActionRequest()?.requestId === actionRequest.requestId) {
          setRuntimeError(trackActionFailureMessage(action, error));
        }
      })
      .finally(() => {
        setPendingAction((current) =>
          current?.requestId === actionRequest.requestId ? null : current,
        );
      });
  };

  // Teilen opens the shared share sheet: the web link or "An Freund:in senden".
  const runShareAction = () => {
    if (request === null || pending) return;
    const track = request.track;
    dismissTrackActions(request.requestId);
    openShareSheet({ kind: 'track', track });
  };

  const activeHiddenFeedback =
    hiddenFeedback !== null && hiddenFeedback.requestId === requestId ? hiddenFeedback : null;

  // Both an inline sheet error and the opener's onError: never swallowed.
  const reportHiddenFailure = (
    actionRequest: NonNullable<typeof request>,
    headline: string,
    error: unknown,
  ) => {
    const message = `${headline} (${errorDetail(error)})`;
    if (getTrackActionRequest()?.requestId === actionRequest.requestId) {
      setRuntimeError(message);
    }
    actionRequest.onError(message, { headline, cause: error });
  };

  // Background refetch of the hidden list and recommendations after a stored
  // hide/unhide. Its failure is still shown, without delaying the action.
  const refreshAfterHiddenChange = (
    actionRequest: NonNullable<typeof request>,
    scope: string,
  ) => {
    void invalidateAfterHiddenChange(queryClient, scope).catch((error: unknown) => {
      reportHiddenFailure(actionRequest, hiddenStrings.actions.refreshFailed, error);
    });
    // The car's inlined mixes follow too; its own failures go to diagnostics.
    void refreshAutoBrowseAfterHiddenChange();
  };

  // „Nicht interessiert": hide the track or its artist from recommendations,
  // then skip it when it is playing because a radio/mix/Autoplay chose it.
  const runHide = (action: HideAction) => {
    if (request === null || pending || accountScope === null) return;
    const actionRequest = request;
    const scopeAtStart = accountScope;
    let target: HiddenTarget;
    try {
      target = action === 'hide-track'
        ? hiddenTrackTarget(actionRequest.track)
        : hiddenArtistTarget(actionRequest.track);
    } catch (error) {
      reportHiddenFailure(actionRequest, hiddenStrings.actions.hideFailed, error);
      return;
    }
    setRuntimeError(null);
    setPendingAction({ requestId: actionRequest.requestId, action });
    void hideItem(target)
      .then(() => {
        // Skip and confirm as soon as the server stored the hide; Home, radio
        // and suggestions refetch in the background instead of holding both.
        refreshAfterHiddenChange(actionRequest, scopeAtStart);
        let skipFailure: { error: unknown } | null = null;
        try {
          skipHiddenActiveRecommendation(actionRequest.track, target);
        } catch (error) {
          skipFailure = { error };
        }
        if (getTrackActionRequest()?.requestId === actionRequest.requestId) {
          setHiddenFeedback({ requestId: actionRequest.requestId, target });
          // Back to the action list, where the confirmation offers „Rückgängig“.
          setMode('actions');
        }
        AccessibilityInfo.announceForAccessibility(
          target.kind === 'track'
            ? hiddenStrings.actions.trackHidden
            : hiddenStrings.actions.artistHidden(target.title),
        );
        if (skipFailure !== null) {
          reportHiddenFailure(actionRequest, hiddenStrings.actions.skipFailed, skipFailure.error);
        }
      })
      .catch((error: unknown) => {
        reportHiddenFailure(actionRequest, hiddenStrings.actions.hideFailed, error);
      })
      .finally(() => {
        setPendingAction((current) =>
          current?.requestId === actionRequest.requestId ? null : current,
        );
      });
  };

  const runUndoHide = () => {
    if (
      request === null
      || pending
      || accountScope === null
      || activeHiddenFeedback === null
    ) {
      return;
    }
    const actionRequest = request;
    const scopeAtStart = accountScope;
    const { target } = activeHiddenFeedback;
    setRuntimeError(null);
    setPendingAction({ requestId: actionRequest.requestId, action: 'undo-hide' });
    void unhideItem(target.kind, target.id)
      .then(() => {
        refreshAfterHiddenChange(actionRequest, scopeAtStart);
        setHiddenFeedback((current) =>
          current?.requestId === actionRequest.requestId ? null : current,
        );
        AccessibilityInfo.announceForAccessibility(hiddenStrings.actions.restored(target.title));
      })
      .catch((error: unknown) => {
        reportHiddenFailure(actionRequest, hiddenStrings.actions.undoFailed, error);
      })
      .finally(() => {
        setPendingAction((current) =>
          current?.requestId === actionRequest.requestId ? null : current,
        );
      });
  };

  const openHideStep = () => {
    if (pending) return;
    setRuntimeError(null);
    setMode('hide');
  };

  const openPlaylists = () => {
    if (pending) return;
    setRuntimeError(null);
    setPlaylistFilter('');
    setSelectedPlaylistIds([]);
    addMutation.reset();
    createMutation.reset();
    setMode('playlists');
  };

  const togglePlaylistSelection = (playlistId: number) => {
    if (pending) return;
    setSelectedPlaylistIds((current) =>
      current.includes(playlistId)
        ? current.filter((id) => id !== playlistId)
        : [...current, playlistId],
    );
  };

  const runBatchPlaylistAdd = (targetIds: number[], allowDuplicates: boolean) => {
    if (request === null || targetIds.length === 0) return;
    const actionRequest = request;
    setRuntimeError(null);
    setBatchPending(true);
    void Promise.allSettled(
      targetIds.map((id) =>
        allowDuplicates
          ? musicRepository.addToPlaylist(id, actionRequest.track, { allowDuplicates: true })
          : musicRepository.addToPlaylist(id, actionRequest.track),
      ),
    )
      .then(async (results) => {
        const succeededIds: number[] = [];
        const failedIds: number[] = [];
        let firstFailure: unknown = null;
        results.forEach((result, index) => {
          if (result.status === 'fulfilled') {
            succeededIds.push(targetIds[index]);
          } else {
            failedIds.push(targetIds[index]);
            if (firstFailure === null) firstFailure = result.reason;
          }
        });
        if (succeededIds.length > 0) {
          await Promise.all([
            ...succeededIds.map((id) => invalidatePlaylistCaches(queryClient, scope, id)),
            refreshAutoBrowse(),
          ]);
        }
        if (getTrackActionRequest()?.requestId !== actionRequest.requestId) return;
        if (failedIds.length > 0) {
          setSelectedPlaylistIds(failedIds);
          const baseMessage = trackActionFailureMessage('add-to-playlist', firstFailure);
          setRuntimeError(`${baseMessage} (${failedIds.length}/${targetIds.length})`);
          return;
        }
        AccessibilityInfo.announceForAccessibility(
          strings.trackActions.addedToMultiplePlaylists(
            actionRequest.track.title,
            succeededIds.length,
          ),
        );
        dismissTrackActions(actionRequest.requestId);
      })
      .finally(() => {
        setBatchPending(false);
      });
  };

  const addToTargets = (targetIds: number[], batch: boolean, allowDuplicates: boolean) => {
    if (request === null) return;
    if (batch) {
      runBatchPlaylistAdd(targetIds, allowDuplicates);
      return;
    }
    if (targetIds.length !== 1) {
      throw new Error(`Single playlist add expects one target, got ${targetIds.length}`);
    }
    addMutation.mutate({
      id: targetIds[0],
      track: request.track,
      ...(allowDuplicates ? { allowDuplicates: true } : {}),
    });
  };

  // Warn before adding a song the playlist already has (same ID or recording).
  const checkThenAdd = (targetIds: number[], batch: boolean) => {
    if (request === null || pending || targetIds.length === 0) return;
    const actionRequest = request;
    const names = new Map((playlists.data ?? []).map((playlist) => [playlist.id, playlist.name]));
    setRuntimeError(null);
    setCheckingIds(targetIds);
    void Promise.all(
      targetIds.map(async (id) => {
        const playlistName = names.get(id);
        if (playlistName === undefined) {
          throw new Error(`Playlist ${id} is not in the loaded playlist list`);
        }
        const check = await checkAddDuplicates(musicRepository, id, [actionRequest.track]);
        return { playlistName, check };
      }),
    )
      .then((checks) => {
        if (getTrackActionRequest()?.requestId !== actionRequest.requestId) return;
        const prompt = singleTrackPrompt(actionRequest.track, checks);
        setCheckingIds(null);
        if (prompt === null) {
          addToTargets(targetIds, batch, false);
          return;
        }
        setDuplicateConfirm({ prompt, targetIds, batch });
        setMode('duplicate');
      })
      .catch((error: unknown) => {
        setCheckingIds(null);
        if (getTrackActionRequest()?.requestId !== actionRequest.requestId) return;
        const detail = error instanceof Error ? error.message : String(error);
        setRuntimeError(`${duplicateAddStrings.checkFailed} (${detail})`);
      });
  };

  const confirmDuplicateAdd = () => {
    if (duplicateConfirm === null) return;
    const { targetIds, batch } = duplicateConfirm;
    setDuplicateConfirm(null);
    setMode('playlists');
    addToTargets(targetIds, batch, true);
  };

  const cancelDuplicateAdd = () => {
    setDuplicateConfirm(null);
    setMode('playlists');
  };

  const submitCreate = () => {
    const name = newName.trim();
    if (name.length === 0 || pending) return;
    setRuntimeError(null);
    createMutation.mutate({ name });
  };

  const albumRoute = request === null ? null : trackAlbumRoute(request.track);
  const artistRoute = request === null ? null : trackArtistRoute(request.track);
  const downloadOwners = trackDownloadOwners(
    request === null
      || accountScope === null
      || !offlineSnapshot.hydrated
      || offlineSnapshot.scope !== accountScope
      ? undefined
      : offlineSnapshot.manifest?.tracks[request.track.id],
  );
  // "Download entfernen" also covers songs kept only by "Lieblingstitel automatisch offline".
  const individuallyDownloaded = downloadOwners.individual || downloadOwners.likedAuto;
  const actionRows: Record<TrackActionId, TrackActionRowProps> = {
    'play-next': {
      testID: 'track-action-play-next',
      label: strings.trackActions.playNext,
      icon: 'playlist-play',
      disabled: pending,
      busy: activePendingAction === 'play-next',
      onPress: () => runQueueAction('play-next'),
    },
    'add-to-queue': {
      testID: 'track-action-add-queue',
      label: strings.trackActions.addToQueue,
      icon: 'playlist-plus',
      disabled: pending,
      busy: activePendingAction === 'add-to-queue',
      onPress: () => runQueueAction('add-to-queue'),
    },
    'start-radio': {
      testID: 'track-action-radio',
      label: strings.trackActions.startRadio,
      icon: 'radio-tower',
      disabled: pending,
      busy: activePendingAction === 'start-radio',
      onPress: () => runQueueAction('start-radio'),
    },
    'add-to-playlist': {
      testID: 'track-action-add-playlist',
      label: strings.trackActions.addToPlaylist,
      icon: 'playlist-music',
      disabled: pending,
      onPress: openPlaylists,
    },
    download: {
      testID: 'track-action-download',
      label: strings.trackActions.download,
      icon: 'download',
      disabled: pending || accountScope === null,
      busy: activePendingAction === 'download',
      onPress: () => runOfflineTrackAction('download'),
    },
    'remove-download': {
      testID: 'track-action-remove-download',
      label: strings.trackActions.removeDownload,
      icon: 'download-off',
      disabled: pending || accountScope === null,
      busy: activePendingAction === 'remove-download',
      onPress: () => runOfflineTrackAction('remove-download'),
    },
    'open-album': {
      testID: 'track-action-open-album',
      label: strings.trackActions.openAlbum(
        albumRoute?.title ?? strings.navigation.album,
      ),
      icon: 'album',
      disabled: pending || albumRoute === null,
      onPress: () => runNavigationAction(openTrackAlbum),
    },
    'open-artist': {
      testID: 'track-action-open-artist',
      label: strings.trackActions.openArtist(
        artistRoute?.name ?? strings.navigation.artist,
      ),
      icon: 'account-music',
      disabled: pending || artistRoute === null,
      onPress: () => runNavigationAction(openTrackArtist),
    },
    share: {
      testID: 'track-action-share',
      label: strings.trackActions.share,
      icon: 'share-variant',
      disabled: pending,
      onPress: runShareAction,
    },
    'not-interested': {
      testID: 'track-action-not-interested',
      label: hiddenStrings.actions.hideTrack,
      icon: 'thumb-down-outline',
      disabled: pending || accountScope === null,
      opensStep: true,
      onPress: openHideStep,
    },
    'move-next': {
      testID: 'track-action-move-next',
      label: strings.queue.moveNext,
      icon: 'playlist-play',
      disabled: pending,
      onPress: runMoveNext,
    },
    'open-visualizer': {
      testID: 'track-action-open-visualizer',
      label: wave2Strings.visualizer.openButton,
      icon: 'equalizer',
      disabled: pending,
      onPress: runOpenVisualizer,
    },
    remove: {
      testID: 'track-action-remove',
      label: strings.trackActions.remove,
      icon: 'delete-outline',
      destructive: true,
      disabled: pending,
      busy: activePendingAction === 'remove',
      onPress: runRemove,
    },
  };

  // Rows of the „Nicht interessiert …“ step.
  const hideRows: Record<HideAction, TrackActionRowProps> = {
    'hide-track': {
      testID: 'track-action-hide-track',
      label: hiddenStrings.actions.hideTrack,
      icon: 'thumb-down-outline',
      disabled: pending || accountScope === null || activeHiddenFeedback?.target.kind === 'track',
      busy: activePendingAction === 'hide-track',
      onPress: () => runHide('hide-track'),
    },
    'hide-artist': {
      testID: 'track-action-hide-artist',
      label: request === null
        ? hiddenStrings.actions.hideArtistGeneric
        : hiddenStrings.actions.hideArtist(request.track.artist),
      icon: 'account-cancel-outline',
      disabled: pending || accountScope === null || activeHiddenFeedback?.target.kind === 'artist',
      busy: activePendingAction === 'hide-artist',
      onPress: () => runHide('hide-artist'),
    },
  };
  const visibleHideIds = request === null ? [] : trackHideActionIds(request.track);

  const back =
    mode === 'hide'
      ? {
          testID: 'track-action-hide-back',
          label: strings.trackActions.back,
          onPress: handleBack,
        }
      : mode === 'duplicate'
      ? {
          testID: 'track-action-duplicate-back',
          label: strings.trackActions.backToPlaylists,
          onPress: handleBack,
        }
      : mode === 'create'
      ? {
          testID: 'track-action-create-back',
          label: strings.trackActions.backToPlaylists,
          onPress: handleBack,
        }
      : mode === 'playlists'
        ? {
            testID: 'track-action-playlists-back',
            label: strings.trackActions.back,
            onPress: handleBack,
          }
        : undefined;

  const visibleActionIds = trackActionIdsForRequest(
    request,
    accountScope,
    individuallyDownloaded,
    isTv,
  );

  return (
    <BottomSheet
      visible={visible}
      onClose={close}
      onBack={handleBack}
      closeLabel={strings.trackActions.close}
      testID="track-actions-modal"
      // Both playlist steps have a text field (filter, new name); the keyboard
      // does not resize the sheet, so it would cover their lists and buttons.
      contentStyle={
        mode === 'actions' || mode === 'hide' ? undefined : { paddingBottom: keyboardHeight }
      }
    >
      <TrackActionsHeader
        title={
          mode === 'actions'
            ? request?.track.title ?? ''
            : mode === 'hide'
              ? hiddenStrings.actions.hideStepTitle
              : strings.trackActions.addToPlaylistTitle
        }
        subtitle={
          request === null
            ? ''
            : mode === 'actions'
              ? trackArtistLabel(request.track)
              : request.track.title
        }
        coverUri={request?.track.cover}
        back={back}
        closeDisabled={pending}
        onClose={close}
        statsLine={
          mode === 'actions' && statsEnabled
            ? trackSheetStatsLine(
                { data: trackStats.data, error: trackStatsError },
                new Date(),
                strings.trackActions,
                strings.home.radarRelativeDate,
              )
            : null
        }
      />

      {runtimeError !== null ? (
        <AppText
          testID="track-actions-error"
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
          variant="callout"
          color="danger"
          style={styles.error}
        >
          {runtimeError}
        </AppText>
      ) : null}

      {mode === 'actions' ? (
        <ScrollView
          testID="track-actions-list"
          style={styles.scroll}
          contentContainerStyle={styles.list}
        >
          {activeHiddenFeedback !== null ? (
            <View testID="track-action-hidden-feedback" style={styles.hiddenFeedback}>
              <AppText
                testID="track-action-hidden-message"
                accessibilityLiveRegion="polite"
                variant="callout"
                color="secondary"
                style={styles.hiddenMessage}
              >
                {activeHiddenFeedback.target.kind === 'track'
                  ? hiddenStrings.actions.trackHidden
                  : hiddenStrings.actions.artistHidden(activeHiddenFeedback.target.title)}
              </AppText>
              <TrackActionRow
                testID="track-action-hidden-undo"
                label={hiddenStrings.actions.undo}
                icon="undo"
                disabled={pending}
                busy={activePendingAction === 'undo-hide'}
                onPress={runUndoHide}
              />
              <ListSeparator />
            </View>
          ) : null}
          {visibleActionIds.map((action, index) => (
            <TrackActionRow
              key={action}
              {...actionRows[action]}
              hasTVPreferredFocus={isTv && visible && index === 0 ? true : undefined}
            />
          ))}
        </ScrollView>
      ) : mode === 'hide' ? (
        <ScrollView
          testID="track-action-hide-list"
          style={styles.scroll}
          contentContainerStyle={styles.list}
        >
          {visibleHideIds.map((action, index) => (
            <TrackActionRow
              key={action}
              {...hideRows[action]}
              hasTVPreferredFocus={isTv && visible && index === 0 ? true : undefined}
            />
          ))}
        </ScrollView>
      ) : mode === 'duplicate' && duplicateConfirm !== null ? (
        <DuplicateAddConfirm
          testID="track-action-duplicate"
          prompt={duplicateConfirm.prompt}
          onAddAll={confirmDuplicateAdd}
          onAddNew={() => {
            throw new Error('A single-track duplicate warning has no "only new" choice');
          }}
          onCancel={cancelDuplicateAdd}
        />
      ) : mode === 'create' ? (
        <TrackActionsCreateForm
          name={newName}
          onChangeName={setNewName}
          disabled={pending}
          submitting={createMutation.isPending}
          onSubmit={submitCreate}
        />
      ) : (
        <View style={styles.playlistPanel}>
          {/* Naming and filtering need a keyboard, so the TV only picks a playlist. */}
          {isTv ? null : (
            <>
              <TrackActionRow
                testID="track-action-new-playlist"
                label={strings.trackActions.newPlaylist}
                icon="plus"
                disabled={pending}
                onPress={() => {
                  setRuntimeError(null);
                  setMode('create');
                }}
              />
              <ListSeparator />
              <TrackActionsPlaylistFilter
                value={playlistFilter}
                onChangeText={setPlaylistFilter}
                disabled={pending}
              />
            </>
          )}
          <TrackActionsPlaylistPicker
            hasData={playlists.data !== undefined}
            empty={(playlists.data?.filter((playlist) => playlist.can_edit_tracks).length ?? 0) === 0}
            isPending={playlists.isPending}
            isFetching={playlists.isFetching}
            isStale={playlists.isStale}
            fetchStatus={playlists.fetchStatus}
            error={playlists.error}
            actionsDisabled={pending}
            onRetry={() => void playlists.refetch()}
          >
            <ScrollView
              testID="track-action-playlists-list"
              style={styles.scroll}
              contentContainerStyle={styles.list}
            >
              {(playlists.data ?? [])
                .filter((playlist) => playlist.can_edit_tracks)
                .filter((playlist) => {
                  const needle = playlistFilter.trim().toLocaleLowerCase('en-US');
                  if (needle.length === 0) return true;
                  const hay = `${playlist.name} ${playlist.owner_name ?? ''}`.toLocaleLowerCase('en-US');
                  return hay.includes(needle);
                })
                .map((playlist, index) => {
                  const detail = !playlist.is_owner && playlist.owner_name
                    ? strings.trackActions.playlistSharedTrackCount(
                        playlist.owner_name,
                        playlist.track_count,
                      )
                    : playlist.is_collaborative
                      ? strings.trackActions.playlistCollaborativeCount(playlist.track_count)
                      : strings.trackActions.playlistTrackCount(playlist.track_count);
                  const cachedDetail =
                    typeof queryClient?.getQueryData === 'function'
                      ? queryClient.getQueryData<Playlist>(
                          queryKeys.playlists.detail(scope, playlist.id),
                        )
                      : undefined;
                  const alreadyAdded =
                    request !== null
                    && cachedDetail !== undefined
                    && cachedDetail.tracks.some((t) => t.id === request.track.id);
                  const selected = selectedPlaylistIds.includes(playlist.id);
                  const blendMembers = resolveBlendMembers(playlist, getCurrentApiBase());
                  return (
                    <TrackActionsPlaylistRow
                      key={playlist.id}
                      testID={`track-action-playlist-${playlist.id}`}
                      name={playlist.name}
                      detail={detail}
                      collaborative={playlist.is_collaborative}
                      artwork={
                        blendMembers !== null ? (
                          <BlendCover
                            members={blendMembers}
                            size={layout.artwork.sm}
                            testID={`track-action-playlist-${playlist.id}-cover`}
                          />
                        ) : undefined
                      }
                      alreadyAdded={alreadyAdded}
                      selected={selected}
                      hasTVPreferredFocus={isTv && visible && index === 0 ? true : undefined}
                      onToggleSelect={isTv ? undefined : () => togglePlaylistSelection(playlist.id)}
                      accessibilityLabel={strings.trackActions.addToNamedPlaylist(
                        request?.track.title ?? '',
                        playlist.name,
                      )}
                      disabled={pending}
                      busy={
                        (addMutation.isPending && addMutation.variables?.id === playlist.id)
                        || (checkingIds?.length === 1 && checkingIds[0] === playlist.id)
                      }
                      onPress={() => checkThenAdd([playlist.id], false)}
                    />
                  );
                })}
            </ScrollView>
          </TrackActionsPlaylistPicker>
          {selectedPlaylistIds.length > 0 ? (
            <TrackActionsPlaylistCommitBar
              count={selectedPlaylistIds.length}
              busy={batchPending || (checkingIds !== null && checkingIds.length > 1)}
              disabled={pending}
              onPress={() => checkThenAdd([...selectedPlaylistIds], true)}
            />
          ) : null}
        </View>
      )}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  error: { paddingHorizontal: spacing.sm, paddingBottom: spacing.xs },
  scroll: { flexGrow: 0 },
  list: { paddingBottom: spacing.xs },
  playlistPanel: { flexShrink: 1, gap: spacing.xxs },
  hiddenFeedback: { gap: spacing.xxs, paddingBottom: spacing.xxs },
  hiddenMessage: { paddingHorizontal: spacing.sm, paddingTop: spacing.xxs },
});
