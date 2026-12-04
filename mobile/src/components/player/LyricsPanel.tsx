import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import type { LyricsVariant } from '../../api/endpoints';
import type { LyricsLine, LyricsResponse, LyricsWord, Track } from '../../api/types';
import { musicQueries } from '../../data';
import type { RemoteFetchStatus } from '../../data/remoteState';
import { triggerHaptic } from '../../hooks/useHaptics';
import { useReducedMotion } from '../../hooks/useReducedMotion';
import { getActiveLocale, strings } from '../../localization';
import { wave2Strings } from '../../localization/wave2Strings';
import { useEffectiveProgress } from '../../connect/effectivePlaybackState';
import { useBackHandler } from '../../hooks/useBackHandler';
import {
  extendLyricsSelection,
  isLineSelected,
  MAX_LYRICS_CARD_LINES,
  shareLyricsCard,
  startLyricsSelection,
  type LyricsSelection,
} from '../../share/lyricsCard';
import { colors, metrics, opacity, radii, spacing } from '../../theme';
import AppIcon from '../AppIcon';
import {
  ActionButton,
  AppText,
  createFocusRingController,
  EmptyState,
  type FocusRingController,
  ErrorState,
  FocusRingOverlay,
  IconButton,
  RetryButton,
  Skeleton,
} from '../ui';
import {
  activeLyricIndex,
  lyricLineKey,
  lyricsFollowTarget,
  lyricsSourceKind,
  needsWordTimings,
  resolveLyricsTranslation,
  resolveLyricsVisualState,
  type LyricsFollowIdentity,
  type LyricsTranslationView,
} from '../../screens/lyricsModel';
import { getConnectivitySnapshot, subscribeConnectivity } from '../../connectivity/store';

const EMPTY_LINES: readonly LyricsLine[] = Object.freeze([]);
const TRANSLATION_OFF: LyricsTranslationView = Object.freeze({ status: 'off', translations: null });
const DEEZER_TRACK_ID = /^\d+$/;

export interface LyricsPanelProps {
  track: Track;
  position: number;
  onSeek: (seconds: number) => void;
}

/**
 * The live playhead for one lyrics panel. Playback progress ticks about once a
 * second (twice while controlling a remote device), but the line list only
 * changes when the active line does: the panel derives its active index from
 * this source, and only the active karaoke line reads the position itself.
 */
export interface LyricsPositionSource {
  get(): number;
  subscribe(listener: () => void): () => void;
}

export interface MutableLyricsPositionSource extends LyricsPositionSource {
  set(position: number): void;
}

export function createLyricsPositionSource(initial: number): MutableLyricsPositionSource {
  let position = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => position,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(next) {
      if (Object.is(next, position)) return;
      position = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

export interface LiveLyricsPanelProps {
  track: Track;
  onSeek: (seconds: number) => void;
}

export interface LyricsSelectionMode {
  selection: LyricsSelection;
  /** The last tap reached past the line limit and was capped. */
  limited: boolean;
  busy: boolean;
  onSelectLine: (index: number) => void;
  onCancel: () => void;
  onShare: () => void;
}

export interface LyricsPanelViewProps {
  response: LyricsResponse | undefined;
  error: unknown;
  isPending: boolean;
  isFetching: boolean;
  isStale: boolean;
  fetchStatus: RemoteFetchStatus;
  activeIndex: number;
  /** Read only by the active karaoke line, so progress ticks re-render that one row. */
  positionSource: LyricsPositionSource;
  onSeek: (seconds: number) => void;
  onRetry: () => void;
  listRef?: React.RefObject<FlatList<LyricsLine> | null>;
  autoScrollPaused?: boolean;
  onUserScrollStart?: () => void;
  onSyncToCurrent?: () => void;
  variant?: LyricsVariant;
  showingStandardForAi?: boolean;
  onToggleVariant?: () => void;
  /** Long-press entry into lyrics-card selection mode. */
  onStartSelection?: (index: number) => void;
  /** Non-null puts the list into selection mode with its own action bar. */
  selectionMode?: LyricsSelectionMode | null;
  shareError?: string | null;
  /** Shown only when the parent can translate these lyrics. */
  onToggleTranslation?: () => void;
  translation?: LyricsTranslationView;
  onRetryTranslation?: () => void;
  /** Word times for the shown provider text are being computed. */
  wordsPending?: boolean;
  /** Why the word times could not be computed; the text stays line-timed. */
  wordsError?: string | null;
  onRetryWords?: () => void;
  onScrollToIndexFailed?: (info: {
    index: number;
    highestMeasuredFrameIndex: number;
    averageItemLength: number;
  }) => void;
}

function formatTimestamp(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds >= 0 ? seconds : 0;
  const minutes = Math.floor(safe / 60);
  const remainder = Math.floor(safe % 60);
  return `${minutes}:${remainder.toString().padStart(2, '0')}`;
}

function sourceLabel(response: LyricsResponse): string | null {
  switch (lyricsSourceKind(response.source)) {
    case 'lrclib':
      return strings.player.lyrics.source(strings.player.lyrics.sources.lrclib);
    case 'loggerythm-ai':
      return strings.player.lyrics.source(strings.player.lyrics.sources.loggerythmAi);
    case 'external':
      return strings.player.lyrics.source(strings.player.lyrics.sources.external);
    case null:
      return null;
  }
}

const SKELETON_LINES = ['72%', '54%', '86%', '61%', '78%', '47%'] as const;

/** Placeholder lines shaped like the lyric rows they stand in for. */
function LyricsSkeleton() {
  return (
    <View
      testID="lyrics-loading"
      accessibilityRole="progressbar"
      accessibilityLabel={strings.player.lyrics.loading}
      accessibilityLiveRegion="polite"
      style={styles.skeleton}
    >
      {SKELETON_LINES.map((width, index) => (
        <Skeleton key={index} width={width} height={22} />
      ))}
    </View>
  );
}

function Badge({
  testID,
  label,
  tone = 'accent',
}: {
  testID: string;
  label: string;
  tone?: 'accent' | 'secondary';
}) {
  return (
    <View testID={testID} style={styles.badge}>
      <AppText variant="micro" color={tone}>{label}</AppText>
    </View>
  );
}

interface HeaderToggleProps {
  testID: string;
  checked: boolean;
  icon: React.ComponentProps<typeof AppIcon>['name'];
  label: string;
  accessibilityLabel: string;
  onPress: () => void;
}

/** Compact on/off pill in the lyrics header (variant and translation toggles). */
function HeaderToggle({ testID, checked, icon, label, accessibilityLabel, onPress }: HeaderToggleProps) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="switch"
      accessibilityState={{ checked }}
      accessibilityLabel={accessibilityLabel}
      focusable
      onPress={onPress}
      style={({ pressed }) => [
        styles.variantPill,
        checked ? styles.variantPillActive : null,
        pressed ? styles.pressed : null,
      ]}
    >
      <AppIcon name={icon} size={14} color={checked ? colors.accentSoft : colors.textSecondary} />
      <AppText variant="micro" color={checked ? 'accent' : 'secondary'}>{label}</AppText>
    </Pressable>
  );
}

interface CachedNoticeProps {
  testID: string;
  message: string;
  retryBusy: boolean;
  onRetry: () => void;
}

/** Warning under still-valid cached lyrics, with the shared retry control. */
function CachedNotice({ testID, message, retryBusy, onRetry }: CachedNoticeProps) {
  return (
    <View
      testID={testID}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      style={styles.notice}
    >
      <AppText variant="caption" color="warning" style={styles.noticeCopy}>{message}</AppText>
      <RetryButton
        testID="lyrics-retry"
        accessibilityLabel={strings.player.lyrics.retry}
        busy={retryBusy}
        onRetry={onRetry}
      />
    </View>
  );
}

export function KaraokeWordsLine({
  words,
  position,
}: {
  words: readonly LyricsWord[];
  position: number;
}) {
  const leadPosition = position + 0.12;
  return (
    <AppText testID="lyrics-karaoke-line" variant="section" color="muted">
      {words.map((word, idx) => {
        const isCurrent = leadPosition >= word.t && position <= word.end + 0.08;
        const isSung = position > word.end + 0.08;
        const color = isCurrent
          ? colors.accent
          : isSung
            ? colors.textPrimary
            : colors.textMuted;
        return (
          <Text
            key={`${word.t}-${idx}`}
            style={{ color, fontWeight: isCurrent ? '700' : '600' }}
          >
            {idx > 0 ? ' ' : ''}
            {word.text}
          </Text>
        );
      })}
    </AppText>
  );
}

function LiveKaraokeWordsLine({
  words,
  positionSource,
}: {
  words: readonly LyricsWord[];
  positionSource: LyricsPositionSource;
}) {
  const position = useSyncExternalStore(
    positionSource.subscribe,
    positionSource.get,
    positionSource.get,
  );
  return <KaraokeWordsLine words={words} position={position} />;
}

/** One focus ring controller per line object, stable across row re-renders. */
const lineFocusControllers = new WeakMap<LyricsLine, FocusRingController>();

function lineFocusController(line: LyricsLine): FocusRingController {
  let controller = lineFocusControllers.get(line);
  if (controller === undefined) {
    controller = createFocusRingController();
    lineFocusControllers.set(line, controller);
  }
  return controller;
}

export interface LyricLineRowProps {
  line: LyricsLine;
  index: number;
  isSynced: boolean;
  active: boolean;
  /** Trimmed translation for this line; empty when there is none. */
  translated: string;
  /** `off` outside lyrics-card selection mode. */
  selection: 'off' | 'selected' | 'unselected';
  onSelectLine?: (index: number) => void;
  onStartSelection?: (index: number) => void;
  onSeek: (seconds: number) => void;
  positionSource: LyricsPositionSource;
}

/**
 * One lyric line. Memoized with primitive props, so a line change re-renders
 * only the previous and the new active row, and a progress tick re-renders
 * nothing but the active karaoke line.
 */
export function LyricLineRow({
  line,
  index,
  isSynced,
  active,
  translated,
  selection,
  onSelectLine,
  onStartSelection,
  onSeek,
  positionSource,
}: LyricLineRowProps) {
  const rawText = line.text.trim();
  const text = rawText || strings.player.lyrics.instrumentalLine;
  const translationLine = translated.length > 0 ? (
    <AppText
      testID={`lyrics-translation-${index}`}
      variant="caption"
      color={active ? 'secondary' : 'muted'}
      style={styles.translation}
    >
      {translated}
    </AppText>
  ) : null;
  if (selection !== 'off') {
    if (onSelectLine === undefined) {
      throw new Error(`Lyrics line ${index} is in selection mode without a select handler`);
    }
    const selected = selection === 'selected';
    return (
      <Pressable
        testID={`lyrics-line-${index}`}
        accessibilityRole="checkbox"
        accessibilityLabel={text}
        accessibilityHint={strings.player.lyrics.extendSelectionHint}
        accessibilityState={{ checked: selected }}
        focusable
        onPress={() => onSelectLine(index)}
        style={({ pressed }) => [
          styles.line,
          selected ? styles.lineSelected : null,
          pressed ? styles.pressed : null,
        ]}
      >
        <AppText variant="section" color={selected ? 'primary' : 'muted'}>
          {text}
        </AppText>
        {translationLine}
      </Pressable>
    );
  }
  const canSelect = onStartSelection !== undefined && rawText.length > 0;
  const selectAction = canSelect
    ? [{ name: 'longpress', label: strings.player.lyrics.selectLines }]
    : undefined;
  const handleSelectAction = canSelect
    ? (event: { nativeEvent: { actionName: string } }) => {
        if (event.nativeEvent.actionName === 'longpress') onStartSelection(index);
      }
    : undefined;
  if (!isSynced) {
    if (!canSelect) {
      return (
        <View testID={`lyrics-line-${index}`} style={styles.line}>
          <AppText variant="section" color="primary">
            {text}
          </AppText>
          {translationLine}
        </View>
      );
    }
    return (
      <Pressable
        testID={`lyrics-line-${index}`}
        accessibilityHint={strings.player.lyrics.selectLinesHint}
        accessibilityActions={selectAction}
        onAccessibilityAction={handleSelectAction}
        onLongPress={() => onStartSelection(index)}
        style={({ pressed }) => [styles.line, pressed ? styles.pressed : null]}
      >
        <AppText variant="section" color="primary">
          {text}
        </AppText>
        {translationLine}
      </Pressable>
    );
  }
  const focusController = lineFocusController(line);
  return (
    <Pressable
      testID={`lyrics-line-${index}`}
      accessibilityRole="button"
      accessibilityLabel={strings.player.lyrics.lineLabel(
        translated.length > 0 ? `${text}. ${translated}` : text,
        formatTimestamp(line.t),
      )}
      accessibilityHint={
        canSelect
          ? `${strings.player.lyrics.lineSeekHint}. ${strings.player.lyrics.selectLinesHint}`
          : strings.player.lyrics.lineSeekHint
      }
      accessibilityActions={selectAction}
      accessibilityState={{ selected: active }}
      focusable
      onAccessibilityAction={handleSelectAction}
      onFocus={() => focusController.setFocused(true)}
      onBlur={() => focusController.setFocused(false)}
      onPress={() => onSeek(line.t)}
      onLongPress={canSelect ? () => onStartSelection(index) : undefined}
      style={({ pressed }) => [styles.line, pressed ? styles.pressed : null]}
    >
      {active && line.words !== undefined && line.words.length > 0 ? (
        <LiveKaraokeWordsLine words={line.words} positionSource={positionSource} />
      ) : (
        <AppText variant="section" color={active ? 'primary' : 'muted'}>
          {text}
        </AppText>
      )}
      {translationLine}
      <FocusRingOverlay controller={focusController} borderRadius={radii.sm} />
    </Pressable>
  );
}

const MemoLyricLineRow = React.memo(LyricLineRow);

/** Pure rendering contract; network state and auto-follow ownership live outside it. */
export function LyricsPanelView({
  response,
  error,
  isPending,
  isFetching,
  isStale,
  fetchStatus,
  activeIndex,
  positionSource,
  onSeek,
  onRetry,
  listRef,
  autoScrollPaused = false,
  onUserScrollStart,
  onSyncToCurrent,
  variant = 'default',
  showingStandardForAi = false,
  onToggleVariant,
  onStartSelection,
  selectionMode = null,
  shareError = null,
  onToggleTranslation,
  translation = TRANSLATION_OFF,
  onRetryTranslation,
  wordsPending = false,
  wordsError = null,
  onRetryWords,
  onScrollToIndexFailed,
}: LyricsPanelViewProps) {
  const selection = selectionMode?.selection ?? null;
  const selecting = selectionMode !== null;
  const translationOn = translation.status !== 'off';
  const translations = translation.translations;
  const visual = resolveLyricsVisualState({
    data: response,
    error,
    isPending,
    isFetching,
    isStale,
    fetchStatus,
  });
  const refreshLabel = showingStandardForAi ? strings.player.lyrics.aiPending : strings.player.lyrics.refreshing;
  const lines = response?.lines ?? EMPTY_LINES;
  const isSynced = response?.synced === true;
  const isInstrumental = response?.instrumental === true;
  const hasWordTimings = isSynced && lines.some((line) => (line.words?.length ?? 0) > 0);
  const alignment = isSynced ? response?.word_alignment : undefined;
  const partlyWordTimed =
    alignment !== undefined && alignment.aligned_lines < alignment.text_lines;
  const provider = response === undefined ? null : sourceLabel(response);
  const showSyncAction =
    !selecting
    && !isInstrumental
    && visual.body === 'content'
    && isSynced
    && autoScrollPaused
    && onSyncToCurrent !== undefined;

  return (
    <View testID="lyrics-panel" style={styles.panel}>
      <View style={styles.header}>
        <AppText accessibilityRole="header" variant="overline" color="secondary">
          {strings.player.lyrics.title}
        </AppText>
        {onToggleVariant !== undefined ? (
          <HeaderToggle
            testID="lyrics-variant-toggle"
            checked={variant === 'ai'}
            icon="auto-fix"
            label={
              variant === 'ai'
                ? strings.player.lyrics.aiVariant
                : strings.player.lyrics.standardVariant
            }
            accessibilityLabel={
              variant === 'ai'
                ? strings.player.lyrics.switchToStandard
                : strings.player.lyrics.switchToAi
            }
            onPress={onToggleVariant}
          />
        ) : null}
        {onToggleTranslation !== undefined ? (
          <HeaderToggle
            testID="lyrics-translate-toggle"
            checked={translationOn}
            icon="translate"
            label={strings.player.lyrics.translate}
            accessibilityLabel={
              translationOn
                ? strings.player.lyrics.hideTranslation
                : strings.player.lyrics.showTranslation
            }
            onPress={onToggleTranslation}
          />
        ) : null}
        {response !== undefined ? (
          <View testID="lyrics-metadata" style={styles.badges}>
            {isSynced ? (
              <Badge testID="lyrics-synced" label={strings.player.lyrics.synchronized} />
            ) : (
              <Badge
                testID="lyrics-unsynced"
                label={strings.player.lyrics.notSynchronized}
                tone="secondary"
              />
            )}
            {hasWordTimings ? (
              <Badge
                testID="lyrics-karaoke"
                label={
                  partlyWordTimed
                    ? wave2Strings.lyrics.wordLines(alignment.aligned_lines, alignment.text_lines)
                    : wave2Strings.lyrics.karaokeBadge
                }
              />
            ) : alignment !== undefined ? (
              <Badge
                testID="lyrics-line-by-line"
                label={wave2Strings.lyrics.lineByLine}
                tone="secondary"
              />
            ) : null}
            {response.ai_generated ? (
              <Badge testID="lyrics-ai-generated" label={strings.player.lyrics.aiGenerated} />
            ) : null}
            {response.cached ? (
              <View
                testID="lyrics-cached"
                accessible
                focusable={false}
                accessibilityRole="image"
                accessibilityLabel={strings.player.lyrics.cached}
                style={styles.badge}
              >
                <AppIcon name="database-check-outline" color={colors.textSecondary} size={14} />
              </View>
            ) : null}
            {provider !== null ? (
              <AppText testID="lyrics-source" variant="micro" color="muted" numberOfLines={1}>
                {provider}
              </AppText>
            ) : null}
          </View>
        ) : null}
      </View>

      {visual.body === 'loading' ? <LyricsSkeleton /> : null}

      {visual.body === 'hard-error' || visual.body === 'offline' ? (
        <ErrorState
          testID={visual.body === 'offline' ? 'lyrics-offline' : 'lyrics-error'}
          retryTestID="lyrics-retry"
          kind={visual.body === 'offline' ? 'offline' : 'error'}
          message={
            visual.body === 'offline'
              ? strings.player.lyrics.offline
              : strings.player.lyrics.loadFailed
          }
          retryAccessibilityLabel={strings.player.lyrics.retry}
          retryBusy={isFetching}
          onRetry={onRetry}
          style={styles.error}
        />
      ) : null}

      {isInstrumental && (visual.body === 'empty' || visual.body === 'content') ? (
        <EmptyState
          testID="lyrics-instrumental"
          icon="music-note"
          title={wave2Strings.lyrics.instrumentalTitle}
          message={wave2Strings.lyrics.instrumentalBody}
          style={styles.empty}
        />
      ) : null}

      {!isInstrumental && visual.body === 'empty' ? (
        <EmptyState
          testID="lyrics-empty"
          icon="text-box-remove-outline"
          title={strings.player.lyrics.empty}
          style={styles.empty}
        />
      ) : null}

      {!isInstrumental && visual.body === 'content' ? (
        <View style={styles.listWrap}>
          <FlatList
            ref={listRef}
            testID="lyrics-list"
            style={styles.list}
            data={lines as LyricsLine[]}
            keyExtractor={lyricLineKey}
            contentContainerStyle={[
              isSynced ? styles.listContent : styles.unsyncedListContent,
              // Unsynced lists have little tail room; keep the last line clear of the bar.
              selecting && !isSynced ? styles.selectingListContent : null,
            ]}
            showsVerticalScrollIndicator={false}
            removeClippedSubviews={false}
            onScrollBeginDrag={onUserScrollStart}
            onScrollToIndexFailed={onScrollToIndexFailed}
            extraData={selection}
            renderItem={({ item, index }) => (
              <MemoLyricLineRow
                line={item}
                index={index}
                isSynced={isSynced}
                active={isSynced && index === activeIndex}
                translated={translations?.[index]?.trim() ?? ''}
                selection={
                  selectionMode === null
                    ? 'off'
                    : isLineSelected(selection, index)
                      ? 'selected'
                      : 'unselected'
                }
                onSelectLine={selectionMode?.onSelectLine}
                onStartSelection={onStartSelection}
                onSeek={onSeek}
                positionSource={positionSource}
              />
            )}
          />
          {showSyncAction ? (
            <View
              testID="lyrics-auto-scroll-paused"
              accessibilityLiveRegion="polite"
              style={styles.syncOverlay}
            >
              <ActionButton
                testID="lyrics-sync-button"
                variant="secondary"
                icon="crosshairs-gps"
                label={strings.player.lyrics.syncToCurrent}
                accessibilityLabel={strings.player.lyrics.followActiveLine}
                accessibilityHint={strings.player.lyrics.autoScrollPaused}
                focusable
                onPress={onSyncToCurrent}
                style={styles.syncButton}
              />
            </View>
          ) : null}
          {selectionMode !== null ? (
            <View
              testID="lyrics-selection-bar"
              accessibilityLiveRegion="polite"
              style={styles.selectionBar}
            >
              <IconButton
                testID="lyrics-selection-cancel"
                icon="close"
                size="sm"
                accessibilityLabel={strings.player.lyrics.cancelSelection}
                onPress={selectionMode.onCancel}
              />
              <AppText
                testID="lyrics-selection-count"
                variant="caption"
                color={selectionMode.limited ? 'warning' : 'secondary'}
                numberOfLines={1}
                style={styles.selectionCount}
              >
                {selectionMode.limited
                  ? strings.player.lyrics.selectionLimit(MAX_LYRICS_CARD_LINES)
                  : strings.player.lyrics.selectionCount(
                      selectionMode.selection.end - selectionMode.selection.start + 1,
                      MAX_LYRICS_CARD_LINES,
                    )}
              </AppText>
              <ActionButton
                testID="lyrics-selection-share"
                variant="accent"
                icon="share-variant"
                label={strings.player.lyrics.share}
                accessibilityLabel={strings.player.lyrics.shareCard}
                busy={selectionMode.busy}
                onPress={selectionMode.onShare}
              />
            </View>
          ) : null}
        </View>
      ) : null}

      {visual.notice === 'refreshing' ? (
        <AppText
          testID="lyrics-refreshing"
          accessibilityRole="progressbar"
          accessibilityLabel={refreshLabel}
          accessibilityLiveRegion="polite"
          variant="caption"
          color="secondary"
          align="center"
          style={styles.status}
        >
          {refreshLabel}
        </AppText>
      ) : null}

      {visual.notice === 'cached-refresh-error' ? (
        <CachedNotice
          testID="lyrics-cached-error"
          message={showingStandardForAi ? strings.player.lyrics.aiFailed : strings.player.lyrics.cachedRefreshFailed}
          retryBusy={isFetching}
          onRetry={onRetry}
        />
      ) : null}

      {visual.notice === 'cached-offline' ? (
        <CachedNotice
          testID="lyrics-cached-offline"
          message={strings.player.lyrics.cachedOffline}
          retryBusy={isFetching}
          onRetry={onRetry}
        />
      ) : null}

      {wordsPending ? (
        <AppText
          testID="lyrics-words-pending"
          accessibilityRole="progressbar"
          accessibilityLabel={wave2Strings.lyrics.wordsPending}
          accessibilityLiveRegion="polite"
          variant="caption"
          color="secondary"
          align="center"
          style={styles.status}
        >
          {wave2Strings.lyrics.wordsPending}
        </AppText>
      ) : null}

      {wordsError !== null && onRetryWords !== undefined ? (
        <CachedNotice
          testID="lyrics-words-error"
          message={wave2Strings.lyrics.wordsFailed(wordsError)}
          retryBusy={false}
          onRetry={onRetryWords}
        />
      ) : null}

      {translation.status === 'loading' ? (
        <AppText
          testID="lyrics-translating"
          accessibilityRole="progressbar"
          accessibilityLabel={strings.player.lyrics.translating}
          accessibilityLiveRegion="polite"
          variant="caption"
          color="secondary"
          align="center"
          style={styles.status}
        >
          {strings.player.lyrics.translating}
        </AppText>
      ) : null}

      {(translation.status === 'failed' || translation.status === 'mismatch')
        && onRetryTranslation !== undefined ? (
        <CachedNotice
          testID="lyrics-translation-error"
          message={
            translation.status === 'mismatch'
              ? strings.player.lyrics.translationMismatch
              : strings.player.lyrics.translationFailed
          }
          retryBusy={false}
          onRetry={onRetryTranslation}
        />
      ) : null}

      {translation.status === 'unavailable' || translation.status === 'already-in-language' ? (
        <AppText
          testID="lyrics-translation-info"
          accessibilityLiveRegion="polite"
          variant="caption"
          color="secondary"
          align="center"
          style={styles.status}
        >
          {translation.status === 'unavailable'
            ? strings.player.lyrics.translationUnavailable
            : strings.player.lyrics.translationAlreadyInLanguage}
        </AppText>
      ) : null}

      {shareError !== null ? (
        <AppText
          testID="lyrics-share-error"
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
          variant="caption"
          color="danger"
          align="center"
          style={styles.status}
        >
          {shareError}
        </AppText>
      ) : null}

      {showingStandardForAi && !isPending && !isFetching && !error && fetchStatus !== 'paused' ? (
        <AppText accessibilityLiveRegion="polite" variant="caption" color="secondary" style={styles.status}>
          {strings.player.lyrics.aiUnavailable}
        </AppText>
      ) : null}
      {visual.notice === 'stale' && !showingStandardForAi ? (
        <AppText
          testID="lyrics-stale"
          accessibilityLiveRegion="polite"
          variant="caption"
          color="secondary"
          align="center"
          style={styles.status}
        >
          {strings.player.lyrics.stale}
        </AppText>
      ) : null}
    </View>
  );
}

const MemoLyricsPanelView = React.memo(LyricsPanelView);

interface LyricsPanelCoreProps {
  track: Track;
  positionSource: LyricsPositionSource;
  onSeek: (seconds: number) => void;
}

/** Own the lazy lyrics query and visual auto-follow for exactly one active track. */
const LyricsPanelCore = React.memo(function LyricsPanelCore({
  track,
  positionSource,
  onSeek,
}: LyricsPanelCoreProps) {
  const [variantState, setVariantState] = useState<{
    trackId: string;
    variant: LyricsVariant;
  }>({ trackId: track.id, variant: 'default' });
  const [shareError, setShareError] = useState<string | null>(null);
  const variant: LyricsVariant =
    variantState.trackId === track.id ? variantState.variant : 'default';
  const lookup = { album: track.album, durationSec: track.duration_sec };
  const standard = useQuery(musicQueries.lyrics(track.artist, track.title, track.id, 'default', lookup));
  const ai = useQuery({
    ...musicQueries.lyrics(track.artist, track.title, track.id, 'ai', lookup),
    enabled: variant === 'ai',
  });
  const query = variant === 'ai' ? ai : standard;
  const showingStandardForAi = variant === 'ai' && !!standard.data?.lines?.length &&
    !ai.data?.lines?.length && !ai.data?.instrumental;
  // The server transcribes the track once to time the provider's words.
  const connectivity = useSyncExternalStore(
    subscribeConnectivity,
    getConnectivitySnapshot,
    getConnectivitySnapshot,
  );
  const wantWords =
    variant === 'default' && DEEZER_TRACK_ID.test(track.id) && needsWordTimings(standard.data);
  const words = useQuery({
    ...musicQueries.lyrics(track.artist, track.title, track.id, 'words', lookup),
    enabled: wantWords && connectivity.status !== 'offline',
  });
  const wordTimed = wantWords && words.data?.lines?.length ? words.data : undefined;
  const response = showingStandardForAi ? standard.data : (wordTimed ?? query.data);
  const wordsPending = wantWords && words.isFetching;
  const wordsError =
    !wantWords || words.isFetching || !words.error
      ? null
      : words.error instanceof Error
        ? words.error.message
        : String(words.error);
  useEffect(() => {
    if (wordsError !== null) {
      console.error(`[LoggeRythm] Word timing for track ${track.id} failed: ${wordsError}`);
    }
  }, [track.id, wordsError]);
  const reducedMotion = useReducedMotion();
  const isSynced = response?.synced === true;
  const lines = response?.lines ?? EMPTY_LINES;
  // A primitive selection: progress ticks re-render this panel only when the
  // active line changes, not on every tick.
  const readActiveIndex = (): number =>
    isSynced ? activeLyricIndex(lines, positionSource.get()) : -1;
  const activeIndex = useSyncExternalStore(
    positionSource.subscribe,
    readActiveIndex,
    readActiveIndex,
  );
  const [translationOn, setTranslationOn] = useState(false);
  const canTranslate =
    DEEZER_TRACK_ID.test(track.id)
    && response !== undefined
    && response.instrumental !== true
    && lines.some((line) => line.text.trim().length > 0);
  // The standard lyrics stand in while the AI transcription is unavailable;
  // translate exactly what is on screen.
  const translationVariant: LyricsVariant = showingStandardForAi ? 'default' : variant;
  const translationQuery = useQuery({
    ...musicQueries.lyricsTranslation(track.id, getActiveLocale(), translationVariant),
    enabled: translationOn && canTranslate,
  });
  const translation = useMemo(
    () => resolveLyricsTranslation({
      enabled: translationOn && canTranslate,
      lines,
      data: translationQuery.data,
      error: translationQuery.error,
      isFetching: translationQuery.isFetching,
    }),
    [
      canTranslate,
      lines,
      translationOn,
      translationQuery.data,
      translationQuery.error,
      translationQuery.isFetching,
    ],
  );
  useEffect(() => {
    if (translation.status === 'mismatch') {
      console.error(
        `[LoggeRythm] Lyrics translation for track ${track.id} does not align with the displayed lyrics.`,
      );
    } else if (translation.status === 'failed') {
      console.error('[LoggeRythm] Lyrics translation failed:', translationQuery.error);
    }
  }, [track.id, translation.status, translationQuery.error]);
  const listRef = useRef<FlatList<LyricsLine>>(null);
  const previousFollow = useRef<LyricsFollowIdentity | null>(null);
  const [pausedTrackId, setPausedTrackId] = useState<string | null>(null);
  const autoScrollPaused = isSynced && pausedTrackId === track.id;

  const handleToggleVariant = useCallback(() => {
    triggerHaptic('tap');
    setShareError(null);
    setPausedTrackId(null);
    setVariantState((current) => {
      const currentVariant = current.trackId === track.id ? current.variant : 'default';
      return {
        trackId: track.id,
        variant: currentVariant === 'ai' ? 'default' : 'ai',
      };
    });
  }, [track.id]);

  const handleToggleTranslation = useCallback(() => {
    triggerHaptic('tap');
    setTranslationOn((current) => !current);
  }, []);

  const handleRetryTranslation = useCallback(() => {
    void translationQuery.refetch();
  }, [translationQuery]);

  // Selection belongs to one track + lyrics variant; switching either ends it.
  const [selectionState, setSelectionState] = useState<{
    trackId: string;
    variant: LyricsVariant;
    selection: LyricsSelection;
    limited: boolean;
  } | null>(null);
  const [shareBusy, setShareBusy] = useState(false);
  const activeSelection =
    selectionState !== null
    && selectionState.trackId === track.id
    && selectionState.variant === variant
      ? selectionState
      : null;
  const selecting = activeSelection !== null;

  const handleStartSelection = useCallback(
    (index: number) => {
      triggerHaptic('commit');
      setShareError(null);
      // Keep the list where the user picked; "Zur aktuellen Zeile" resumes following.
      if (isSynced) setPausedTrackId(track.id);
      setSelectionState({
        trackId: track.id,
        variant,
        selection: startLyricsSelection(lines, index),
        limited: false,
      });
    },
    [isSynced, lines, track.id, variant],
  );

  const handleSelectLine = useCallback(
    (index: number) => {
      triggerHaptic('tap');
      setSelectionState((current) => {
        if (current === null) {
          throw new Error('Lyrics line selection tapped outside selection mode');
        }
        const update = extendLyricsSelection(lines, current.selection, index);
        return { ...current, selection: update.selection, limited: update.limited };
      });
    },
    [lines],
  );

  const handleCancelSelection = useCallback(() => {
    setSelectionState(null);
    setShareError(null);
  }, []);

  useBackHandler(selecting, handleCancelSelection);

  const handleShareSelection = useCallback(() => {
    if (activeSelection === null || shareBusy) return;
    triggerHaptic('tap');
    setShareError(null);
    setShareBusy(true);
    shareLyricsCard(track, lines, activeSelection.selection)
      .then(() => {
        setSelectionState(null);
      })
      .catch((cause: unknown) => {
        console.error('[LoggeRythm] Failed to share a lyrics card:', cause);
        const detail = cause instanceof Error ? cause.message : String(cause);
        setShareError(strings.player.lyrics.shareCardFailed(detail));
      })
      .finally(() => {
        setShareBusy(false);
      });
  }, [activeSelection, lines, shareBusy, track]);

  const selectionMode = useMemo(
    () =>
      activeSelection === null
        ? null
        : {
            selection: activeSelection.selection,
            limited: activeSelection.limited,
            busy: shareBusy,
            onSelectLine: handleSelectLine,
            onCancel: handleCancelSelection,
            onShare: handleShareSelection,
          },
    [activeSelection, handleCancelSelection, handleSelectLine, handleShareSelection, shareBusy],
  );

  useEffect(() => {
    if (!isSynced) {
      previousFollow.current = { trackId: track.id, activeIndex: -1 };
      return;
    }
    const current = { trackId: track.id, activeIndex };
    const target = lyricsFollowTarget(previousFollow.current, current);
    previousFollow.current = current;
    if (target === null || autoScrollPaused || selecting) return;
    listRef.current?.scrollToIndex({
      index: target.index,
      viewPosition: 0.5,
      animated: target.animated && !reducedMotion,
    });
  }, [activeIndex, autoScrollPaused, isSynced, reducedMotion, selecting, track.id]);

  const handleUserScrollStart = useCallback(() => {
    if (!isSynced || activeIndex < 0) return;
    setPausedTrackId(track.id);
  }, [activeIndex, isSynced, track.id]);

  const handleSyncToCurrent = useCallback(() => {
    setPausedTrackId(null);
    if (!isSynced || activeIndex < 0) return;
    listRef.current?.scrollToIndex({
      index: activeIndex,
      viewPosition: 0.5,
      animated: !reducedMotion,
    });
  }, [activeIndex, isSynced, reducedMotion]);

  const handleSeek = useCallback(
    (seconds: number) => {
      triggerHaptic('tap');
      setPausedTrackId(null);
      onSeek(seconds);
    },
    [onSeek],
  );

  const handleRetry = useCallback(() => {
    void query.refetch();
  }, [query]);

  const handleRetryWords = useCallback(() => {
    void words.refetch();
  }, [words]);

  const handleScrollFailure = useCallback(
    (info: { index: number; averageItemLength: number }) => {
      // Variable lyric line heights can be unmeasured on first render. Move to
      // the closest measured estimate; the next active line resumes centering.
      listRef.current?.scrollToOffset({
        offset: Math.max(0, info.averageItemLength * Math.max(0, info.index - 2)),
        animated: false,
      });
    },
    [],
  );

  return (
    <MemoLyricsPanelView
      response={response}
      showingStandardForAi={showingStandardForAi}
      error={query.error}
      isPending={query.isPending}
      isFetching={query.isFetching}
      isStale={query.isStale}
      fetchStatus={query.fetchStatus}
      activeIndex={activeIndex}
      positionSource={positionSource}
      onSeek={handleSeek}
      onRetry={handleRetry}
      listRef={listRef}
      autoScrollPaused={autoScrollPaused}
      onUserScrollStart={handleUserScrollStart}
      onSyncToCurrent={handleSyncToCurrent}
      variant={variant}
      onToggleVariant={handleToggleVariant}
      onStartSelection={handleStartSelection}
      selectionMode={selectionMode}
      shareError={shareError}
      onToggleTranslation={canTranslate ? handleToggleTranslation : undefined}
      translation={translation}
      onRetryTranslation={handleRetryTranslation}
      wordsPending={wordsPending}
      wordsError={wordsError}
      onRetryWords={handleRetryWords}
      onScrollToIndexFailed={handleScrollFailure}
    />
  );
});

/**
 * Lyrics for one track at `position`. Each new position only updates the
 * panel's position source; the memoized panel re-renders when the active line
 * changes, and the active karaoke line follows every tick on its own.
 */
export default function LyricsPanel({ track, position, onSeek }: LyricsPanelProps) {
  const [positionSource] = useState(() => createLyricsPositionSource(position));
  useLayoutEffect(() => {
    positionSource.set(position);
  }, [position, positionSource]);
  return <LyricsPanelCore track={track} positionSource={positionSource} onSeek={onSeek} />;
}

/**
 * Progress-isolated LyricsPanel wrapper. Keeps `useEffectiveProgress(0.5)`
 * strictly scoped to active-line tracking so parent screens never re-render at
 * 1Hz while staying in sync during both local and Connect remote playback.
 */
export const LiveLyricsPanel = React.memo(function LiveLyricsPanel({
  track,
  onSeek,
}: LiveLyricsPanelProps) {
  const { position } = useEffectiveProgress(0.5);
  return <LyricsPanel track={track} position={position} onSeek={onSeek} />;
});

const BADGE_HEIGHT = 24;

const styles = StyleSheet.create({
  panel: { flex: 1, minHeight: 0, paddingTop: spacing.sm },
  header: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: BADGE_HEIGHT,
    paddingBottom: spacing.xs,
  },
  badges: {
    flex: 1,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: spacing.xxs,
  },
  badge: {
    minHeight: BADGE_HEIGHT,
    justifyContent: 'center',
    paddingHorizontal: spacing.xs,
    borderRadius: radii.pill,
    backgroundColor: colors.fill,
  },
  variantPill: {
    minHeight: BADGE_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xxs,
    paddingHorizontal: spacing.xs,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.fill,
  },
  variantPillActive: {
    borderColor: colors.accent,
    backgroundColor: colors.accentSubtle,
  },
  skeleton: { flex: 1, gap: spacing.lg, paddingTop: spacing.xl },
  error: { marginTop: spacing.md },
  empty: { flex: 1, justifyContent: 'center' },
  listWrap: { flex: 1, minHeight: 0, position: 'relative' },
  list: { flex: 1, minHeight: 0 },
  // Head and tail room lets the first and last line reach the vertical centre.
  listContent: { paddingTop: spacing.xxxl, paddingBottom: spacing.xxxl * 3 },
  unsyncedListContent: { paddingTop: spacing.md, paddingBottom: spacing.xxxl },
  selectingListContent: { paddingBottom: spacing.xxxl * 2 },
  line: {
    minHeight: metrics.minimumTouchTarget,
    justifyContent: 'center',
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.xxs,
    borderRadius: radii.sm,
  },
  syncOverlay: {
    position: 'absolute',
    right: 0,
    bottom: spacing.sm,
    left: 0,
    alignItems: 'center',
    pointerEvents: 'box-none',
  },
  lineSelected: { backgroundColor: colors.accentSubtle },
  selectionBar: {
    position: 'absolute',
    right: 0,
    bottom: spacing.sm,
    left: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingVertical: spacing.xxs,
    paddingLeft: spacing.xxs,
    paddingRight: spacing.xxs,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceElevated,
  },
  selectionCount: { flex: 1 },
  syncButton: {
    backgroundColor: colors.surfaceElevated,
    borderColor: colors.border,
  },
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingVertical: spacing.xxs,
  },
  noticeCopy: { flex: 1 },
  translation: { marginTop: spacing.xxs },
  status: { paddingVertical: spacing.xxs },
  pressed: { opacity: opacity.pressed },
});
