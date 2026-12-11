import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Pressable,
  SectionList,
  StyleSheet,
  Switch,
  View,
  type SectionListRenderItemInfo,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useIsFocused } from '@react-navigation/native';
import { useAutoRadioEnabled, usePlayerIsSetup, useRepeatMode, RepeatMode } from '../player/player';
import { changeAutoplay } from '../components/profile/AutoplayPanel';
import { useQuery } from '@tanstack/react-query';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import AppIcon, { type AppIconName } from '../components/AppIcon';
import {
  ActionButton,
  AppText,
  createFocusRingController,
  EmptyState,
  ErrorState,
  FocusRingOverlay,
  TrackRowSkeleton,
} from '../components/ui';
import PlayerNoticeBanner from '../components/PlayerNoticeBanner';
import { PlayerErrorBanner } from '../components/player/PlayerErrorBanner';
import {
  QueueMetadataNoticeView,
  QueueSnapshotNoticeView,
} from '../components/player/QueueNotices';
import { MemoQueueRow } from '../components/player/QueueRow';
import { QueueSaveSheets } from '../components/player/QueueSaveSheets';
import { queueTracksToSave } from '../components/player/queueSaveModel';
import { queueSaveStrings } from '../localization/queueSaveStrings';
import type { Track } from '../api/types';
import { showTrackActions, type TrackActionFailure } from '../components/trackActions';
import { showDevicePicker } from '../components/connect/devicePicker';
import { PartyNotice } from '../components/party/PartyParts';
import { useActiveConnectSnapshot } from '../connect/activeConnect';
import {
  effectiveClearUpcoming,
  effectiveMoveQueueItem,
  effectiveRemoveQueueItem,
  effectiveSkipToIndex,
} from '../connect/effectivePlayback';
import { usePartySession } from '../party/partyRuntime';
import { useTrackPresentationResolver } from '../components/player/TrackPresentationProvider';
import { musicQueries } from '../data';
import { useBackHandler } from '../hooks/useBackHandler';
import { triggerHaptic } from '../hooks/useHaptics';
import { isContextShuffleEnabled } from '../player/controller';
import {
  clearPlayerError,
  reportPlayerError,
  usePlayerError,
  UserFacingPlayerError,
  type PlayerErrorReport,
} from '../player/errors';
import type { RootStackParams } from '../navigation';
import type { AlbumRouteParams, ArtistRouteParams } from './catalogModel';
import { getActiveLocale, strings } from '../localization';
import { colors, elevation, layout, metrics, opacity, radii, spacing } from '../theme';
import { TvFocusable, TvFocusScope, useTvEnvironment, useTvFocusReturn } from '../tv';
import {
  openNowPlayingCatalogAlbum,
  openNowPlayingCatalogArtist,
} from './nowPlayingNavigation';
import {
  authoritativeQueueTrackPresentation,
  resolveQueueMetadataVisualState,
} from './queueMetadata';
import {
  buildQueuePresentation,
  contextLabelForSection,
  type IndexedQueueRow,
  queueTailContinuation,
  type QueuePresentationSection,
  type QueueSectionKind,
  type QueueTailContinuation,
} from './queuePresentation';
import { moveRow, queueDragRange } from './queueDragModel';
import { resolveQueueSnapshotVisualState } from './queueSnapshotState';
import { useQueueDrag } from './useQueueDrag';
import { useQueueSnapshot, type QueueSnapshotRow } from './useQueueSnapshot';

type ScreenProps = NativeStackScreenProps<RootStackParams, 'Queue'>;

export interface QueueSurfaceProps {
  /** Render inside an owner that already supplies safe-area and global player feedback. */
  embedded?: boolean;
  /** Standalone owners provide their dismissal action; embedded owners normally omit it. */
  onClose?: () => void;
  onOpenAlbum: (params: AlbumRouteParams) => void;
  onOpenArtist: (params: ArtistRouteParams) => void;
  onOpenParty: (code: string) => void;
}

export interface QueueSurfacePadding {
  paddingTop: number;
  paddingBottom: number;
}

/** One explicit layout contract prevents nested Now Playing safe-area padding. */
export function queueSurfacePadding(
  embedded: boolean,
  topInset: number,
  bottomInset: number,
): QueueSurfacePadding {
  return embedded
    ? { paddingTop: 0, paddingBottom: 0 }
    : { paddingTop: topInset + spacing.xs, paddingBottom: Math.max(bottomInset, spacing.sm) };
}

type QueueUiSection = QueuePresentationSection<QueueSnapshotRow> & { title: string };

function testIdPart(stableId: string): string {
  const sanitized = stableId.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return sanitized.length > 0 ? sanitized : 'item';
}

function sectionTitle(kind: QueueSectionKind, rows: QueueUiSection['data']): string {
  switch (kind) {
    case 'history':
      return strings.queue.historySection;
    case 'current':
      return strings.queue.nowPlayingSection;
    case 'manual':
      return strings.queue.upNextSection;
    case 'context':
      return strings.queue.contextSection(
        contextLabelForSection(
          rows,
          strings.queue.legacyContextLabel,
          strings.queue.unknownContext,
        ),
      );
  }
}

const QUEUE_TV_CLOSE_FOCUS_KEY = 'queue-close';

export function QueueSurfaceHeader({
  embedded,
  upcomingCount,
  onClose,
  isTv = false,
  tvPreferredCloseFocus = false,
}: {
  embedded: boolean;
  upcomingCount: number;
  onClose?: () => void;
  isTv?: boolean;
  tvPreferredCloseFocus?: boolean;
}) {
  return (
    <View testID="queue-header" style={styles.header}>
      <View style={styles.headerCopy}>
        <AppText
          accessibilityRole="header"
          variant={embedded ? 'section' : 'hero'}
          numberOfLines={1}
        >
          {strings.queue.title}
        </AppText>
        <AppText accessibilityLiveRegion="polite" variant="callout" color="secondary">
          {strings.queue.upcomingCount(upcomingCount)}
        </AppText>
      </View>
      {!embedded && onClose !== undefined ? (
        isTv ? (
          <TvFocusable
            testID="queue-close"
            focusKey={QUEUE_TV_CLOSE_FOCUS_KEY}
            preferredFocus={tvPreferredCloseFocus}
            ringRadius="pill"
            accessibilityRole="button"
            accessibilityLabel={strings.queue.close}
            onPress={() => {
              triggerHaptic('tap');
              onClose();
            }}
            style={styles.tvCloseButton}
          >
            <AppText variant="label" color="primary" numberOfLines={1}>
              {strings.queue.done}
            </AppText>
          </TvFocusable>
        ) : (
          <ActionButton
            testID="queue-close"
            variant="secondary"
            label={strings.queue.done}
            accessibilityLabel={strings.queue.close}
            focusable
            onPress={onClose}
          />
        )
      ) : null}
    </View>
  );
}

export function QueueSurfaceGlobalFeedback({
  embedded,
  playerError,
}: {
  embedded: boolean;
  playerError: PlayerErrorReport | null;
}) {
  if (embedded) return null;
  return (
    <>
      {playerError !== null ? (
        <PlayerErrorBanner
          testID="queue-error"
          error={playerError}
          onDismiss={clearPlayerError}
          style={styles.errorBanner}
        />
      ) : null}
      <PlayerNoticeBanner />
    </>
  );
}

/**
 * Heading of the played tracks: one quiet line that folds them away. It never
 * competes with the current track for attention.
 */
export function QueueHistoryToggle({
  testID,
  title,
  count,
  expanded,
  onToggle,
}: {
  testID: string;
  title: string;
  count: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const countLabel = strings.common.trackCount(count);
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${countLabel}`}
      accessibilityState={{ expanded }}
      onPress={onToggle}
      style={({ pressed }) => [styles.historyToggle, pressed ? styles.pressed : null]}
    >
      <AppText variant="caption" color="muted" numberOfLines={1} style={styles.historyTitle}>
        {`${title} · ${countLabel}`}
      </AppText>
      <AppIcon
        name={expanded ? 'chevron-up' : 'chevron-down'}
        color={colors.textMuted}
        size={18}
      />
    </Pressable>
  );
}

interface QueueToolProps {
  testID: string;
  icon: AppIconName;
  label: string;
  accessibilityLabel: string;
  accessibilityHint?: string;
  busy: boolean;
  disabled: boolean;
  onPress: () => void;
}

/** Labelled queue command pill. */
function QueueTool({
  testID,
  icon,
  label,
  accessibilityLabel,
  accessibilityHint,
  busy,
  disabled,
  onPress,
}: QueueToolProps) {
  const foreground = colors.textPrimary;
  const focusController = useMemo(() => createFocusRingController(), []);
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ busy, disabled }}
      disabled={disabled}
      focusable={!disabled}
      onFocus={() => focusController.setFocused(true)}
      onBlur={() => focusController.setFocused(false)}
      onPress={() => {
        triggerHaptic('tap');
        onPress();
      }}
      style={({ pressed }) => [
        styles.tool,
        pressed ? styles.pressed : null,
        disabled ? styles.disabled : null,
      ]}
    >
      <AppIcon name={icon} color={foreground} size={18} />
      <AppText variant="label" numberOfLines={1} style={[styles.toolLabel, { color: foreground }]}>
        {label}
      </AppText>
      <FocusRingOverlay controller={focusController} borderRadius={radii.pill} disabled={disabled} />
    </Pressable>
  );
}

/**
 * Queue commands. Shuffle lives only on the Now Playing transport, so the
 * queue offers "clear upcoming" and "save as playlist" here. Android TV has no
 * "save as playlist": naming the playlist needs typing.
 */
export function QueueSurfaceTools({
  busy,
  clearDisabled,
  onClearUpcoming,
  saveDisabled,
  onSaveAsPlaylist,
  isTv = false,
}: {
  busy: boolean;
  clearDisabled: boolean;
  onClearUpcoming: () => void;
  saveDisabled: boolean;
  onSaveAsPlaylist: () => void;
  isTv?: boolean;
}) {
  return (
    <View testID="queue-tools" style={styles.tools}>
      <QueueTool
        testID="queue-clear-upcoming"
        icon="playlist-remove"
        label={strings.queue.clearUpcoming}
        accessibilityLabel={strings.queue.clearUpcoming}
        accessibilityHint={strings.queue.clearUpcomingHint}
        busy={busy}
        disabled={clearDisabled}
        onPress={onClearUpcoming}
      />
      {isTv ? null : (
        <QueueTool
          testID="queue-save-playlist"
          icon="playlist-plus"
          label={queueSaveStrings.toolLabel}
          accessibilityLabel={queueSaveStrings.toolLabel}
          accessibilityHint={queueSaveStrings.toolHint}
          busy={false}
          disabled={saveDisabled}
          onPress={onSaveAsPlaylist}
        />
      )}
    </View>
  );
}

const keyExtractor = (entry: IndexedQueueRow<QueueSnapshotRow>) => entry.row.stableId;

/** A track action opened from a queue row failed: the message is already localized. */
function reportTrackActionFailure(message: string, { headline, cause }: TrackActionFailure): void {
  reportPlayerError(headline, new UserFacingPlayerError(message, { cause }));
}
/**
 * The end of the queue says what follows it, so the switch into track radio
 * never comes as a surprise. Autoplay can be flipped right here as well.
 */
export function QueueTailFooter({
  continuation,
  autoplayReady,
  autoplayBusy,
  autoplayError,
  onAutoplayChange,
}: {
  continuation: QueueTailContinuation;
  autoplayReady: boolean;
  autoplayBusy: boolean;
  autoplayError: string | null;
  onAutoplayChange: (enabled: boolean) => void;
}) {
  const active = continuation !== 'stop';
  const title = continuation === 'radio'
    ? strings.queue.radioContinuesTitle
    : continuation === 'autoplay'
      ? strings.queue.autoplayNextTitle
      : strings.queue.autoplayOffTitle;
  const detail = continuation === 'radio'
    ? strings.queue.radioContinuesDetail
    : continuation === 'autoplay'
      ? strings.queue.autoplayNextDetail
      : strings.queue.autoplayOffDetail;
  const switchDisabled = !autoplayReady || autoplayBusy;
  return (
    <View testID="queue-tail" style={styles.tailWrap}>
      <View
        testID={`queue-tail-${continuation}`}
        style={[styles.tail, active ? styles.tailActive : null]}
      >
        <View accessible={false} style={[styles.tailGlyph, active ? styles.tailGlyphActive : null]}>
          <AppIcon
            name={active ? 'radio-tower' : 'stop-circle-outline'}
            color={active ? colors.accentSoft : colors.textSecondary}
            size={20}
          />
        </View>
        <View accessible accessibilityRole="text" style={styles.tailCopy}>
          <AppText variant="bodyStrong" color={active ? 'accent' : 'primary'} numberOfLines={1}>
            {title}
          </AppText>
          <AppText variant="callout" color="secondary">{detail}</AppText>
        </View>
        {continuation === 'radio' ? null : (
          <Switch
            testID="queue-autoplay-switch"
            accessibilityLabel={strings.profile.autoplayToggle}
            accessibilityState={{
              disabled: switchDisabled,
              busy: autoplayBusy,
              checked: continuation === 'autoplay',
            }}
            disabled={switchDisabled}
            value={continuation === 'autoplay'}
            onValueChange={onAutoplayChange}
            trackColor={{ false: colors.border, true: colors.accentSolid }}
            thumbColor={continuation === 'autoplay' ? colors.accentSoft : colors.textSecondary}
          />
        )}
      </View>
      {autoplayError !== null ? (
        <AppText
          testID="queue-autoplay-error"
          variant="callout"
          color="danger"
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
          style={styles.tailError}
        >
          {autoplayError}
        </AppText>
      ) : null}
    </View>
  );
}

/** Shared queue implementation used by both the root modal and Now Playing tab. */
export function QueueSurface({
  embedded = false,
  onClose,
  onOpenAlbum,
  onOpenArtist,
  onOpenParty,
}: QueueSurfaceProps) {
  const insets = useSafeAreaInsets();
  const isFocused = useIsFocused();
  const tv = useTvEnvironment();
  const tvFocusReturn = useTvFocusReturn({
    scope: 'queue',
    active: !embedded && isFocused,
    fallbackKey: QUEUE_TV_CLOSE_FOCUS_KEY,
    enabled: !embedded && tv.isTv,
  });
  const checkpointConsumedRef = useRef(false);
  const standaloneTvRef = useRef(!embedded && tv.isTv);
  const popFocusReturnRef = useRef(tvFocusReturn.popAndRestore);
  useEffect(() => {
    standaloneTvRef.current = !embedded && tv.isTv;
    popFocusReturnRef.current = tvFocusReturn.popAndRestore;
  }, [embedded, tv.isTv, tvFocusReturn.popAndRestore]);

  useEffect(
    () => () => {
      if (standaloneTvRef.current && !checkpointConsumedRef.current) {
        checkpointConsumedRef.current = true;
        popFocusReturnRef.current();
      }
    },
    [],
  );

  const consumeTvCheckpoint = useCallback(() => {
    if (embedded || !tv.isTv || checkpointConsumedRef.current) return;
    checkpointConsumedRef.current = true;
    tvFocusReturn.popAndRestore();
  }, [embedded, tv.isTv, tvFocusReturn]);
  const partyState = usePartySession();
  const connectState = useActiveConnectSnapshot();
  // While a party steers the player its queue is the party's: edit it there.
  const bannerParty = partyState.detached ? null : partyState.party;
  const followedParty = partyState.controlOnly ? null : bannerParty;
  const remoteActiveDevice = connectState.isControllingRemote ? connectState.activeDevice : null;
  const remotePlayback =
    connectState.isControllingRemote && connectState.state !== null
      ? connectState.state.playback
      : null;
  const playerError = usePlayerError();
  const { presentationFor } = useTrackPresentationResolver();
  const { queue: localQueue, status: snapshotStatus, setShuffle, refresh: refreshQueue } =
    useQueueSnapshot();
  const queue = useMemo(() => {
    if (remotePlayback === null) return localQueue;
    const remoteRows: QueueSnapshotRow[] = remotePlayback.queue.map((track, idx) => ({
      radio: false,
      recommended: false,
      stableId: `remote:${idx}:${track.id}`,
      track,
      origin: remotePlayback.origins[idx] === 'manual' ? 'manual' : 'context',
      context:
        remotePlayback.queue_context !== null
          ? { type: 'collection', id: 'connect', label: remotePlayback.queue_context }
          : null,
      originalContextOrder: idx,
    }));
    const activeIdx =
      remotePlayback.current_index >= 0 && remotePlayback.current_index < remoteRows.length
        ? remotePlayback.current_index
        : null;
    return { rows: remoteRows, activeIndex: activeIdx };
  }, [localQueue, remotePlayback]);
  const [mutationPending, setMutationPending] = useState(false);
  const mutationLock = useRef(false);
  const autoRadioEnabled = useAutoRadioEnabled();
  const playerSetUp = usePlayerIsSetup();
  const repeatMode = useRepeatMode();
  const [autoplayBusy, setAutoplayBusy] = useState(false);
  const [autoplayError, setAutoplayError] = useState<string | null>(null);
  const autoplayLock = useRef(false);
  // A dropped row is shown at its new place while the native move is being
  // confirmed. The override belongs to one snapshot: the next read replaces it.
  const [droppedOrder, setDroppedOrder] = useState<{
    snapshot: QueueSnapshotRow[];
    rows: QueueSnapshotRow[];
  } | null>(null);
  const rows =
    droppedOrder !== null && droppedOrder.snapshot === queue.rows ? droppedOrder.rows : queue.rows;
  /** The row whose move-up/move-down buttons are revealed. */
  const [moveControlsFor, setMoveControlsFor] = useState<string | null>(null);
  const [historyExpanded, setHistoryExpanded] = useState(false);
  /** Current + upcoming tracks captured for "Als Playlist speichern"; null while closed. */
  const [saveSnapshot, setSaveSnapshot] = useState<Track[] | null>(null);
  const metadataEnabled = snapshotStatus.hasSnapshot && rows.length > 0;
  const cachedTracksQuery = useQuery({
    ...musicQueries.cachedTrackIds(),
    enabled: metadataEnabled,
  });
  const expectedStableIds = useMemo(() => rows.map((candidate) => candidate.stableId), [rows]);
  const origins = useMemo(() => rows.map((candidate) => candidate.origin), [rows]);
  const presentation = useMemo(
    () => buildQueuePresentation(rows, queue.activeIndex),
    [queue.activeIndex, rows],
  );
  const locale = getActiveLocale();
  // Played tracks stay folded behind their heading until asked for, so the
  // queue opens on what is playing and what comes next.
  const sections: QueueUiSection[] = useMemo(
    () =>
      presentation.sections.map((section) => ({
        ...section,
        data: section.kind === 'history' && !historyExpanded ? [] : section.data,
        title: sectionTitle(section.kind, section.data),
      })),
    // `locale` ensures memoized section titles refresh when active language switches.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [presentation.sections, historyExpanded, locale],
  );
  const snapshotVisual = resolveQueueSnapshotVisualState({
    hasSnapshot: snapshotStatus.hasSnapshot,
    empty: rows.length === 0,
    refreshing: snapshotStatus.refreshing,
    error: snapshotStatus.error,
  });
  const metadataVisual = metadataEnabled
    ? resolveQueueMetadataVisualState({
        hasData: cachedTracksQuery.data !== undefined,
        empty: (cachedTracksQuery.data?.ids.length ?? 0) === 0,
        pending: cachedTracksQuery.isPending,
        fetching: cachedTracksQuery.isFetching,
        stale: cachedTracksQuery.isStale,
        fetchStatus: cachedTracksQuery.fetchStatus,
        error: cachedTracksQuery.error,
      })
    : null;

  const handleClose = useCallback(() => {
    consumeTvCheckpoint();
    onClose?.();
  }, [consumeTvCheckpoint, onClose]);

  const handleOpenAlbum = useCallback(
    (params: AlbumRouteParams) => {
      consumeTvCheckpoint();
      onOpenAlbum(params);
    },
    [consumeTvCheckpoint, onOpenAlbum],
  );

  const handleOpenArtist = useCallback(
    (params: ArtistRouteParams) => {
      consumeTvCheckpoint();
      onOpenArtist(params);
    },
    [consumeTvCheckpoint, onOpenArtist],
  );

  useBackHandler(
    isFocused && (moveControlsFor !== null || (!embedded && onClose !== undefined)),
    () => {
      if (moveControlsFor !== null) {
        triggerHaptic('tap');
        setMoveControlsFor(null);
        return true;
      }
      if (!embedded && onClose !== undefined) {
        handleClose();
        return true;
      }
      return false;
    },
  );

  const runMutation = useCallback(async (context: string, action: () => Promise<string>) => {
    if (mutationLock.current) return;
    mutationLock.current = true;
    setMutationPending(true);
    clearPlayerError();
    try {
      const announcement = await action();
      refreshQueue();
      AccessibilityInfo.announceForAccessibility(announcement);
    } catch (cause) {
      refreshQueue();
      // `context` names the track; it is detail, so the headline and its diagnostics record do not.
      reportPlayerError(strings.queue.changeFailed, new UserFacingPlayerError(context, { cause }));
    } finally {
      mutationLock.current = false;
      setMutationPending(false);
    }
  }, [refreshQueue]);

  // The two view refs are taken out of the controller: passing a member of an
  // object to `ref` would mark the whole object as a ref for the hooks linter.
  const editLocked = mutationPending || followedParty !== null;
  const { attachFrame, attachList, ...drag } = useQueueDrag({
    rows,
    activeIndex: queue.activeIndex,
    disabled: editLocked || tv.isTv,
    onTap: (stableId) =>
      setMoveControlsFor((current) => (current === stableId ? null : stableId)),
    onDrop: (fromIndex, toIndex) => {
      const title = rows[fromIndex].track.title;
      const up = toIndex < fromIndex;
      void runMutation(
        up ? strings.queue.moveUpFailed(title) : strings.queue.moveDownFailed(title),
        async () => {
          setDroppedOrder({ snapshot: queue.rows, rows: moveRow(rows, fromIndex, toIndex) });
          try {
            await effectiveMoveQueueItem(fromIndex, toIndex, expectedStableIds);
          } catch (cause) {
            setDroppedOrder(null);
            throw cause;
          }
          return up ? strings.queue.movedUp(title) : strings.queue.movedDown(title);
        },
      );
    },
  });

  const { attachRow, canDrag, draggingId, handlersFor } = drag;

  /** One queue row; `floating` is the copy that follows the finger during a drag. */
  const renderRow = useCallback((row: QueueSnapshotRow, nativeIndex: number, floating: boolean) => {
    const active = nativeIndex === queue.activeIndex;
    const range = queueDragRange(origins, queue.activeIndex, nativeIndex);
    const title = row.track.title;
    const resolvedPresentation = presentationFor({
      trackId: row.track.id,
      queueContext:
        row.context === null ? null : { type: row.context.type, id: row.context.id },
      originalContextOrder: row.originalContextOrder,
    });
    return (
      <MemoQueueRow
        track={row.track}
        testID={floating ? 'queue-drag-ghost-row' : `queue-row-${testIdPart(row.stableId)}`}
        active={active}
        // Queue-native index is authoritative even for duplicate manual or legacy ids.
        presentation={authoritativeQueueTrackPresentation(resolvedPresentation, active)}
        disabled={editLocked}
        canMoveUp={range !== null && nativeIndex > range.min}
        canMoveDown={range !== null && nativeIndex < range.max}
        rowRef={floating ? undefined : attachRow(row.stableId)}
        dragHandlers={
          floating ? {} : canDrag(nativeIndex) ? handlersFor(row.stableId) : undefined
        }
        dragging={!floating && draggingId === row.stableId}
        moveControlsOpen={!floating && moveControlsFor === row.stableId}
        isTv={tv.isTv}
        onToggleMoveControls={() =>
          setMoveControlsFor((current) => (current === row.stableId ? null : row.stableId))
        }
        onOpenAlbum={handleOpenAlbum}
        onOpenArtist={handleOpenArtist}
        recommended={!floating && row.recommended}
        onSkip={() =>
          void runMutation(strings.queue.skipFailed(title), async () => {
            await effectiveSkipToIndex(nativeIndex, expectedStableIds);
            return strings.queue.skippedTo(title);
          })
        }
        onMoveUp={() =>
          void runMutation(strings.queue.moveUpFailed(title), async () => {
            await effectiveMoveQueueItem(nativeIndex, nativeIndex - 1, expectedStableIds);
            return strings.queue.movedUp(title);
          })
        }
        onMoveDown={() =>
          void runMutation(strings.queue.moveDownFailed(title), async () => {
            await effectiveMoveQueueItem(nativeIndex, nativeIndex + 1, expectedStableIds);
            return strings.queue.movedDown(title);
          })
        }
        onRemove={() =>
          void runMutation(strings.queue.removeFailed(title), async () => {
            await effectiveRemoveQueueItem(nativeIndex, expectedStableIds);
            return strings.queue.removed(title);
          })
        }
        onTrackActions={() =>
          showTrackActions(row.track, reportTrackActionFailure, {
            // The row already is in the queue: "Als Nächstes" moves this entry
            // instead of adding a duplicate. Upcoming rows move to the start of
            // their origin run, the earliest slot `moveQueueItem` accepts.
            queueEntry: {
              moveNext:
                followedParty !== null ||
                queue.activeIndex === null ||
                nativeIndex <= queue.activeIndex ||
                range === null ||
                range.min === nativeIndex
                  ? null
                  : () =>
                      void runMutation(strings.queue.moveNextFailed(title), async () => {
                        await effectiveMoveQueueItem(nativeIndex, range.min, expectedStableIds);
                        return strings.queue.movedNext(title);
                      }),
            },
          })
        }
      />
    );
  }, [
    attachRow,
    canDrag,
    draggingId,
    editLocked,
    expectedStableIds,
    followedParty,
    handleOpenAlbum,
    handleOpenArtist,
    handlersFor,
    moveControlsFor,
    origins,
    presentationFor,
    queue.activeIndex,
    runMutation,
    tv.isTv,
  ]);

  const renderItem = useCallback(
    ({ item: { row, nativeIndex }, section }: SectionListRenderItemInfo<IndexedQueueRow<QueueSnapshotRow>, QueueUiSection>) =>
      section.kind === 'history' ? (
        <View style={styles.historyRow}>{renderRow(row, nativeIndex, false)}</View>
      ) : (
        renderRow(row, nativeIndex, false)
      ),
    [renderRow],
  );

  const historyCount = presentation.historyCount;
  const toggleHistory = useCallback(() => setHistoryExpanded((current) => !current), []);
  const renderSectionHeader = useCallback(
    ({ section }: { section: QueueUiSection }) => section.kind === 'history' ? (
      <QueueHistoryToggle
        testID={`queue-section-${section.kind}`}
        title={section.title}
        count={historyCount}
        expanded={historyExpanded}
        onToggle={toggleHistory}
      />
    ) : (
      <View testID={`queue-section-${section.kind}`} style={styles.sectionHeader}>
        <AppText
          accessibilityRole="header"
          variant="overline"
          color={section.kind === 'current' ? 'accent' : 'secondary'}
          numberOfLines={1}
          style={styles.sectionTitle}
        >
          {section.title}
        </AppText>
        <AppText variant="caption" color="muted">
          {strings.common.trackCount(section.data.length)}
        </AppText>
      </View>
    ),
    [historyCount, historyExpanded, toggleHistory],
  );

  const draggedIndex =
    draggingId === null
      ? -1
      : rows.findIndex((candidate) => candidate.stableId === draggingId);

  const upcomingCount = presentation.upcomingCount;
  const lastRow = rows.length === 0 ? null : rows[rows.length - 1];
  const tailContinuation = queueTailContinuation({
    lastRowIsRadio: lastRow === null || queue.activeIndex === null ? null : lastRow.radio,
    autoRadioEnabled,
    repeatOff: repeatMode === RepeatMode.Off,
    partyQueue: followedParty !== null || lastRow?.context?.type === 'party',
  });
  const changeTailAutoplay = (enabled: boolean) => {
    if (autoplayLock.current) return;
    autoplayLock.current = true;
    setAutoplayBusy(true);
    setAutoplayError(null);
    changeAutoplay(enabled).then(
      () => AccessibilityInfo.announceForAccessibility(
        enabled ? strings.profile.autoplayEnabled : strings.profile.autoplayDisabled,
      ),
      (cause: unknown) => {
        const detail = cause instanceof Error ? cause.message : String(cause);
        setAutoplayError(`${strings.profile.autoplayFailed} (${detail})`);
      },
    ).finally(() => {
      autoplayLock.current = false;
      setAutoplayBusy(false);
    });
  };
  const canClearUpcoming = upcomingCount > 0;
  const transparent = embedded ? styles.transparent : null;

  const listEmpty = useMemo(
    () => (
      <EmptyState
        layout="page"
        testID="queue-empty"
        icon="playlist-music-outline"
        title={strings.queue.emptyTitle}
        message={strings.queue.emptyDetail}
        style={transparent}
      />
    ),
    [transparent],
  );

  // TvShellLayout already applies the 5% TV overscan margins around RootStack.
  // Header, tools and banners bring their own page gutter, as on the phone.
  const surfacePadding = !embedded && tv.isTv
    ? {
        paddingTop: spacing.sm,
        // The list runs to the screen edge; its content ends with the overscan margin.
        paddingBottom: 0,
      }
    : queueSurfacePadding(embedded, insets.top, insets.bottom);

  const surface = (
    <View
      testID={embedded ? 'queue-panel' : 'queue-screen'}
      style={[
        styles.container,
        transparent,
        surfacePadding,
      ]}
    >
      <QueueSurfaceHeader
        embedded={embedded}
        upcomingCount={upcomingCount}
        onClose={onClose !== undefined ? handleClose : undefined}
        isTv={tv.isTv}
        tvPreferredCloseFocus={!embedded && tv.isTv && isFocused}
      />

      <QueueSurfaceTools
        busy={mutationPending}
        clearDisabled={editLocked || !canClearUpcoming}
        onClearUpcoming={() =>
          void runMutation(strings.queue.clearUpcomingFailed, async () => {
            await effectiveClearUpcoming(expectedStableIds);
            setShuffle(isContextShuffleEnabled());
            return strings.queue.clearedUpcoming(upcomingCount);
          })
        }
        saveDisabled={rows.length === 0}
        onSaveAsPlaylist={() =>
          setSaveSnapshot(queueTracksToSave(rows, queue.activeIndex))
        }
        isTv={tv.isTv}
      />
      {saveSnapshot !== null ? (
        <QueueSaveSheets
          tracks={saveSnapshot}
          onClose={() => setSaveSnapshot(null)}
        />
      ) : null}

      {remoteActiveDevice !== null ? (
        <PartyNotice
          testID="queue-connect-remote"
          tone="info"
          message={strings.connect.remoteQueueSubtitle(remoteActiveDevice.name)}
          actionLabel={strings.connect.title}
          onAction={() => showDevicePicker('devices')}
        />
      ) : null}

      {bannerParty !== null ? (
        <PartyNotice
          testID="queue-party-active"
          tone="info"
          title={strings.party.activeTitle(bannerParty.name.trim() === '' ? null : bannerParty.name)}
          message={partyState.controlOnly ? strings.party.controlOnly : strings.party.queueLocked}
          actionLabel={strings.party.openParty}
          onAction={() => onOpenParty(bannerParty.code)}
        />
      ) : null}

      <QueueSurfaceGlobalFeedback embedded={embedded} playerError={playerError} />

      {snapshotVisual.body === 'loading' ? (
        <TrackRowSkeleton testID="queue-loading" accessibilityLabel={strings.queue.loading} />
      ) : snapshotVisual.body === 'hard-error' ? (
        <ErrorState
          layout="page"
          testID="queue-snapshot-error"
          retryTestID="queue-snapshot-retry"
          message={strings.queue.loadFailed}
          onRetry={refreshQueue}
          retryBusy={snapshotStatus.refreshing}
          style={transparent}
        />
      ) : (
        <>
          <QueueSnapshotNoticeView
            notice={snapshotVisual.notice}
            retryBusy={snapshotStatus.refreshing}
            onRetry={refreshQueue}
          />
          <QueueMetadataNoticeView
            state={metadataVisual}
            retryBusy={cachedTracksQuery.fetchStatus === 'fetching'}
            onRetry={() => void cachedTracksQuery.refetch()}
          />

          <View
            ref={attachFrame}
            // Measured for drag-and-drop: Android must not flatten this view away.
            collapsable={false}
            onLayout={drag.onFrameLayout}
            style={styles.listFrame}
          >
            <SectionList
              ref={attachList}
              testID="queue-list"
              sections={sections}
              keyExtractor={keyExtractor}
              stickySectionHeadersEnabled={false}
              initialNumToRender={12}
              maxToRenderPerBatch={10}
              windowSize={7}
              removeClippedSubviews={false}
              onScroll={drag.onScroll}
              scrollEventThrottle={16}
              onContentSizeChange={drag.onContentSizeChange}
              contentContainerStyle={
                rows.length === 0
                  ? styles.emptyList
                  : [styles.list, !embedded && tv.isTv ? { paddingBottom: tv.overscan.bottom + layout.scrollEndGap } : null]
              }
              ListEmptyComponent={listEmpty}
              renderSectionHeader={renderSectionHeader}
              renderItem={renderItem}
              ListFooterComponent={
                remotePlayback !== null || tailContinuation === null || rows.length === 0 ? null : (
                  <QueueTailFooter
                    continuation={tailContinuation}
                    autoplayReady={playerSetUp}
                    autoplayBusy={autoplayBusy}
                    autoplayError={autoplayError}
                    onAutoplayChange={changeTailAutoplay}
                  />
                )
              }
            />
            <View
              testID="queue-drag-layer"
              accessible={false}
              importantForAccessibility="no-hide-descendants"
              pointerEvents="none"
              style={styles.dragLayer}
            >
              <Animated.View
                testID="queue-drop-indicator"
                style={[
                  styles.dropIndicator,
                  {
                    opacity: drag.indicatorOpacity,
                    transform: [{ translateY: drag.indicatorTop }],
                  },
                ]}
              />
              {draggedIndex >= 0 ? (
                <Animated.View
                  testID="queue-drag-ghost"
                  style={[styles.ghost, { transform: [{ translateY: drag.ghostTop }] }]}
                >
                  {renderRow(rows[draggedIndex], draggedIndex, true)}
                </Animated.View>
              ) : null}
            </View>
          </View>
        </>
      )}
    </View>
  );

  return embedded ? surface : <TvFocusScope scope="queue">{surface}</TvFocusScope>;
}

/** Preserve the navigation route contract as a thin standalone wrapper. */
export default function QueueScreen({ navigation }: ScreenProps) {
  return (
    <QueueSurface
      onClose={() => navigation.goBack()}
      onOpenAlbum={(params) => {
        if (openNowPlayingCatalogAlbum(params) !== 'opened') {
          reportPlayerError(
            strings.trackActions.navigationUnavailable,
            new Error(`Root navigation container is not ready to open album ${params.albumId}`),
          );
        }
      }}
      onOpenArtist={(params) => {
        if (openNowPlayingCatalogArtist(params) !== 'opened') {
          reportPlayerError(
            strings.trackActions.navigationUnavailable,
            new Error(`Root navigation container is not ready to open artist ${params.artistId}`),
          );
        }
      }}
      onOpenParty={(code) => navigation.navigate('Party', { code })}
    />
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  transparent: { backgroundColor: 'transparent' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: layout.pagePadding,
    paddingTop: spacing.sm,
    paddingBottom: spacing.sm,
  },
  headerCopy: { flex: 1, minWidth: 0 },
  tvCloseButton: {
    minHeight: metrics.minimumTouchTarget,
    minWidth: metrics.minimumTouchTarget,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radii.pill,
    backgroundColor: colors.fill,
    borderWidth: 1,
    borderColor: colors.hairline,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tools: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    paddingHorizontal: layout.pagePadding,
    paddingBottom: spacing.sm,
  },
  tool: {
    minHeight: metrics.minimumTouchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    backgroundColor: colors.fill,
  },
  toolLabel: { flexShrink: 1 },
  pressed: { opacity: opacity.pressed },
  disabled: { opacity: opacity.disabled },
  errorBanner: { marginHorizontal: layout.pagePadding, marginBottom: spacing.xs },
  listFrame: { flex: 1 },
  list: { paddingHorizontal: spacing.sm, paddingBottom: layout.scrollEndGap },
  dragLayer: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    overflow: 'hidden',
  },
  ghost: {
    position: 'absolute',
    top: 0,
    right: spacing.sm,
    left: spacing.sm,
    borderRadius: radii.card,
    backgroundColor: colors.surfaceElevated,
    ...elevation.floating,
  },
  dropIndicator: {
    position: 'absolute',
    top: -spacing.xxs / 4,
    right: spacing.md,
    left: spacing.md,
    height: spacing.xxs / 2,
    borderRadius: radii.pill,
    backgroundColor: colors.accent,
  },
  emptyList: { flexGrow: 1 },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.xs,
    paddingTop: spacing.lg,
    paddingBottom: spacing.xs,
  },
  sectionTitle: { flex: 1 },
  historyToggle: {
    minHeight: metrics.minimumTouchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.xs,
  },
  historyTitle: { flex: 1 },
  historyRow: { opacity: opacity.played },
  tailWrap: { paddingTop: spacing.lg, gap: spacing.xs },
  tail: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.sm,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.fill,
  },
  tailActive: { backgroundColor: colors.accentSubtle, borderColor: colors.accentSolid },
  tailGlyph: {
    width: layout.artwork.xs,
    height: layout.artwork.xs,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.fillStrong,
  },
  tailGlyphActive: { backgroundColor: colors.backgroundElevated },
  tailCopy: { flex: 1, minWidth: 0 },
  tailError: { paddingHorizontal: spacing.xs },
});
