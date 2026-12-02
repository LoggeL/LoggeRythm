import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  AppState,
  Easing,
  Modal,
  PanResponder,
  PixelRatio,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
  type AccessibilityActionEvent,
  type GestureResponderHandlers,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { WrappedExhibition } from '../../api/wrappedExhibitionTypes';
import { BACKGROUND_FAILURE_CODES, reportBackgroundFailure } from '../../diagnostics/backgroundFailure';
import { triggerHapticStyle } from '../../hooks/useHaptics';
import { useReducedMotion } from '../../hooks/useReducedMotion';
import type { AppLocale } from '../../localization';
import { tx } from '../../localization/wrappedExhibitionStrings';
import { opacity as themeOpacity, spacing } from '../../theme';
import {
  beatMs as beatMsFor,
  buildStoryPlan,
  classifyStoryGesture,
  evaluateGuess,
  frameGrid,
  guessCandidateRects,
  guessCandidates,
  hapticCueFrames,
  initialStoryState,
  itemTiming,
  nativeItemId,
  renderOptionsFor,
  segmentIndexFor,
  storyReducer,
  TAP_MAX_MS,
  type GuessCandidate,
  type Rect,
  type RenderOptions,
  type StoryAction,
  type StoryItem,
  type StoryPlan,
  type StoryState,
} from '../../wrapped/exhibitionModel';
import { renderExhibitFrames, sharePosters, type RenderedFrames } from '../../wrapped/nativeExhibition';
import AppIcon from '../AppIcon';
import { AppText } from '../ui';
import { ExhibitFrames } from './ExhibitFrames';
import { GuessOverlay } from './GuessOverlay';

/** Render width cap in px: sharp on every phone, bounded memory per frame. */
const MAX_RENDER_WIDTH = 1080;
const TOP_BAR_DP = 56;
const BOTTOM_BAR_DP = 88;
/** Landscape / split screen: width of the chrome column beside the stage. */
const SIDE_PANEL_DP = 200;
/** Vertical breathing room above and below the stage in the side layout. */
const SIDE_STAGE_GAP_DP = 8;
/** Below this stage width the painted type would be illegible. */
const MIN_STAGE_DP = 160;
/** No painted text below 10 dp on screen (§4.2). */
const MIN_TEXT_DP = 10;

type RenderEntry =
  | { status: 'pending' }
  | { status: 'ready'; result: RenderedFrames }
  | { status: 'error'; message: string };

export type StoryStage =
  | { layout: 'stacked' | 'side'; width: number; height: number; pxW: number; pxH: number; pxPerDp: number }
  | { layout: 'too_small'; width: number };

/**
 * The 9:16 stage in dp, plus its render size in px. Portrait puts the chrome bars above and below
 * the stage (`stacked`); landscape and split screen put them in a column beside it (`side`),
 * whichever gives the larger stage. A rotated phone is an ordinary state, so a window too small
 * for either is reported as `too_small` (shown inline), never thrown during render.
 */
export function storyStage(
  window: { width: number; height: number },
  insets: { top: number; bottom: number; left: number; right: number },
  pixelRatio: number,
): StoryStage {
  const innerW = window.width - insets.left - insets.right;
  const innerH = window.height - insets.top - insets.bottom;
  const stackedW = Math.floor(Math.min(innerW, ((innerH - TOP_BAR_DP - BOTTOM_BAR_DP) * 9) / 16));
  const sideW = Math.floor(Math.min(innerW - SIDE_PANEL_DP, ((innerH - 2 * SIDE_STAGE_GAP_DP) * 9) / 16));
  const layout = stackedW >= sideW ? 'stacked' : 'side';
  const width = Math.max(stackedW, sideW);
  if (width < MIN_STAGE_DP) return { layout: 'too_small', width };
  const height = Math.floor((width * 16) / 9);
  const pxW = Math.min(MAX_RENDER_WIDTH, Math.round(width * pixelRatio));
  const pxH = Math.round((pxW * 16) / 9);
  return { layout, width, height, pxW, pxH, pxPerDp: pxW / width };
}

/** Key of one render: an item in one run, with the guess outcome for the Ohrwurm. */
export function renderKey(item: StoryItem, run: number, guess: StoryState['guess']): string {
  const base = `${item.key}#${run}`;
  if (item.kind === 'exhibit' && item.id === 'ohrwurm') return `${base}#${guess.result}-${guess.guessedTrack ?? 'x'}`;
  return base;
}

export interface ExhibitionStoryViewProps {
  locale: AppLocale;
  wall: { bg: string; ink: string; muted: string };
  insets: { top: number; bottom: number; left: number; right: number };
  /** `side`: chrome in a column beside the stage (landscape, split screen). */
  layout: 'stacked' | 'side';
  stage: { width: number; height: number };
  segments: number;
  segmentIndex: number;
  /** 0..1 fill of the current segment (Animated during playback). */
  segmentFill: Animated.AnimatedInterpolation<number> | Animated.Value | number;
  stageOpacity: Animated.Value | number;
  progressLabel: string;
  paused: boolean;
  content:
    | { kind: 'loading'; label: string }
    | { kind: 'error'; message: string; onRetry: () => void }
    | { kind: 'frames'; node: React.ReactNode };
  guess: React.ReactNode;
  finissage: { onStudio: () => void; onShare: () => void; onReplay: () => void; sharing: boolean; shareError: string | null } | null;
  panHandlers: GestureResponderHandlers;
  onClose: () => void;
  onAccessibilityAction: (event: AccessibilityActionEvent) => void;
}

/** Pure layout of the open story: progress bars, close, stage, finissage actions (§6.2). */
export function ExhibitionStoryView({
  locale,
  wall,
  insets,
  layout,
  stage,
  segments,
  segmentIndex,
  segmentFill,
  stageOpacity,
  progressLabel,
  paused,
  content,
  guess,
  finissage,
  panHandlers,
  onClose,
  onAccessibilityAction,
}: ExhibitionStoryViewProps) {
  const t = (key: string, values: Record<string, string | number> = {}) => tx(key, values, locale);
  const side = layout === 'side';
  const topBar = (
      <View style={styles.topBar}>
        <View
          testID="story-progress"
          style={styles.segments}
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel={progressLabel}
        >
          {Array.from({ length: segments }, (_, i) => (
            <View key={i} style={[styles.segment, { backgroundColor: wall.muted }]}>
              <Animated.View
                testID={`story-segment-${i}`}
                style={[
                  styles.segmentFill,
                  { backgroundColor: wall.ink },
                  i < segmentIndex
                    ? null
                    : i === segmentIndex
                      ? { transform: [{ scaleX: segmentFill }] }
                      : { transform: [{ scaleX: 0 }] },
                ]}
              />
            </View>
          ))}
        </View>
        <Pressable
          testID="story-close"
          accessibilityRole="button"
          accessibilityLabel={t('chrome.close')}
          onPress={onClose}
          hitSlop={8}
          style={({ pressed }) => [styles.close, pressed ? styles.pressed : null]}
        >
          <AppIcon name="close" size={24} color={wall.ink} />
        </Pressable>
      </View>
  );
  const stageNode = (
      <View style={side ? styles.stageSide : styles.stageRow}>
        <Animated.View
          testID="story-stage"
          {...panHandlers}
          style={[styles.stage, { width: stage.width, height: stage.height, opacity: stageOpacity }]}
          accessible
          accessibilityLabel={progressLabel}
          accessibilityHint={t('chrome.storyHint')}
          accessibilityActions={[
            { name: 'activate', label: t('chrome.next') },
            { name: 'increment', label: t('chrome.next') },
            { name: 'decrement', label: t('chrome.previous') },
          ]}
          onAccessibilityAction={onAccessibilityAction}
        >
          {content.kind === 'frames' ? (
            content.node
          ) : content.kind === 'loading' ? (
            <View testID="story-loading" style={styles.centered}>
              <ActivityIndicator accessible={false} color={wall.muted} />
              <AppText variant="caption" style={[styles.mono, { color: wall.muted }]}>
                {content.label}
              </AppText>
            </View>
          ) : (
            <View testID="story-error" style={styles.centered}>
              <AppText variant="callout" style={{ color: wall.ink }} selectable>
                {content.message}
              </AppText>
              <Pressable
                testID="story-retry"
                accessibilityRole="button"
                accessibilityLabel={t('chrome.retry')}
                onPress={content.onRetry}
                style={({ pressed }) => [styles.action, { borderColor: wall.muted }, pressed ? styles.pressed : null]}
              >
                <AppText variant="label" style={{ color: wall.ink }}>
                  {t('chrome.retry')}
                </AppText>
              </Pressable>
            </View>
          )}
          {guess}
        </Animated.View>
      </View>
  );
  const bottomBar = (
      <View style={styles.bottomBar}>
        {finissage !== null ? (
          <View testID="story-finissage-actions" style={styles.finActions}>
            <Pressable
              testID="story-fin-studio"
              accessibilityRole="button"
              accessibilityLabel={t('chrome.finStudio')}
              onPress={finissage.onStudio}
              style={({ pressed }) => [styles.action, { backgroundColor: wall.ink, borderColor: wall.ink }, pressed ? styles.pressed : null]}
            >
              <AppText variant="label" style={{ color: wall.bg }}>
                {t('chrome.finStudio')}
              </AppText>
            </Pressable>
            <Pressable
              testID="story-fin-share"
              accessibilityRole="button"
              accessibilityLabel={t('chrome.finShare')}
              accessibilityState={{ busy: finissage.sharing, disabled: finissage.sharing }}
              disabled={finissage.sharing}
              onPress={finissage.onShare}
              style={({ pressed }) => [styles.action, { borderColor: wall.muted }, pressed ? styles.pressed : null]}
            >
              <AppText variant="label" style={{ color: wall.ink }}>
                {finissage.sharing ? t('chrome.sharing') : t('chrome.finShare')}
              </AppText>
            </Pressable>
            <Pressable
              testID="story-fin-replay"
              accessibilityRole="button"
              accessibilityLabel={t('chrome.finReplay')}
              onPress={finissage.onReplay}
              style={({ pressed }) => [styles.action, { borderColor: wall.muted }, pressed ? styles.pressed : null]}
            >
              <AppText variant="label" style={{ color: wall.ink }}>
                {t('chrome.finReplay')}
              </AppText>
            </Pressable>
            {finissage.shareError !== null ? (
              <AppText testID="story-fin-share-error" variant="caption" color="danger" selectable>
                {finissage.shareError}
              </AppText>
            ) : null}
          </View>
        ) : paused ? (
          <AppText testID="story-paused" variant="caption" style={[styles.mono, { color: wall.muted }]}>
            {t('chrome.paused').toUpperCase()}
          </AppText>
        ) : null}
      </View>
  );
  return (
    <View
      testID="story-root"
      style={[
        styles.root,
        side ? styles.rootSide : null,
        { backgroundColor: wall.bg, paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right },
      ]}
    >
      {side ? (
        <>
          {stageNode}
          <View testID="story-side-panel" style={styles.sidePanel}>
            {topBar}
            {bottomBar}
          </View>
        </>
      ) : (
        <>
          {topBar}
          {stageNode}
          {bottomBar}
        </>
      )}
    </View>
  );
}

/** The window cannot fit a legible stage (tiny split screen): say so, keep the way out. */
export function ExhibitionStoryTooSmall({
  locale,
  wall,
  insets,
  onClose,
}: {
  locale: AppLocale;
  wall: { bg: string; ink: string; muted: string };
  insets: { top: number; bottom: number; left: number; right: number };
  onClose: () => void;
}) {
  return (
    <View
      testID="story-too-small"
      style={[
        styles.root,
        styles.tooSmall,
        { backgroundColor: wall.bg, paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right },
      ]}
    >
      <AppText variant="callout" style={{ color: wall.ink, textAlign: 'center' }}>
        {tx('chrome.tooSmall', {}, locale)}
      </AppText>
      <Pressable
        testID="story-close"
        accessibilityRole="button"
        accessibilityLabel={tx('chrome.close', {}, locale)}
        onPress={onClose}
        style={({ pressed }) => [styles.action, { borderColor: wall.muted }, pressed ? styles.pressed : null]}
      >
        <AppText variant="label" style={{ color: wall.ink }}>
          {tx('chrome.close', {}, locale)}
        </AppText>
      </Pressable>
    </View>
  );
}

export interface ExhibitionStoryModalProps {
  visible: boolean;
  exhibition: WrappedExhibition;
  snapshotId: string;
  locale: AppLocale;
  onClose: () => void;
  onOpenStudio: () => void;
}

/** Full-screen Hörjahr story (§6.2). A new session (state, timers) starts on every open. */
export function ExhibitionStoryModal({ visible, exhibition, snapshotId, locale, onClose, onOpenStudio }: ExhibitionStoryModalProps) {
  return (
    <Modal
      visible={visible}
      animationType="fade"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onClose}
    >
      {visible ? (
        <ExhibitionStorySession
          exhibition={exhibition}
          snapshotId={snapshotId}
          locale={locale}
          onClose={onClose}
          onOpenStudio={onOpenStudio}
        />
      ) : null}
    </Modal>
  );
}

/**
 * The live touch of the story stage. It lives once per session, outside the responder, so a
 * responder rebuilt by a re-render (a new onClose, a rotation) still sees the touch that began on
 * its predecessor and its pending hold timer.
 */
class StoryTouch {
  private grant: { at: number; x: number; holdTimer: ReturnType<typeof setTimeout> } | null = null;

  start(at: number, x: number, onHold: () => void): void {
    this.end();
    this.grant = { at, x, holdTimer: setTimeout(onHold, TAP_MAX_MS) };
  }

  end(): { at: number; x: number } | null {
    const started = this.grant;
    this.grant = null;
    if (started !== null) clearTimeout(started.holdTimer);
    return started;
  }
}

/**
 * Story gestures (§6.2): tap thirds, hold-to-pause after TAP_MAX_MS, swipe down to close.
 * Durations come from the touch events' own timestamps.
 */
function createStoryResponder(input: {
  width: number;
  touch: StoryTouch;
  onClose: () => void;
  dispatch: (action: StoryAction) => void;
}) {
  return PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dy) > 8,
    onPanResponderGrant: (event) => {
      input.touch.start(event.nativeEvent.timestamp, event.nativeEvent.locationX, () => input.dispatch({ type: 'hold' }));
    },
    onPanResponderRelease: (event, g) => {
      const started = input.touch.end();
      if (started === null) throw new Error('Hörjahr story: touch released without a grant');
      const gesture = classifyStoryGesture({
        dx: g.dx,
        dy: g.dy,
        durationMs: event.nativeEvent.timestamp - started.at,
        x: started.x,
        width: input.width,
      });
      if (gesture === 'close') input.onClose();
      else if (gesture === 'back') input.dispatch({ type: 'prev' });
      else if (gesture === 'forward') input.dispatch({ type: 'next' });
      else input.dispatch({ type: 'release' });
    },
    onPanResponderTerminate: () => {
      input.touch.end();
      input.dispatch({ type: 'release' });
    },
  });
}

function requireItem(plan: StoryPlan, index: number): StoryItem {
  const item = plan.items[index];
  if (item === undefined) throw new Error(`Hörjahr story has no item ${index}`);
  return item;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function ExhibitionStorySession(props: Omit<ExhibitionStoryModalProps, 'visible'>) {
  const window = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const stage = useMemo(() => storyStage(window, insets, PixelRatio.get()), [window, insets]);
  if (stage.layout === 'too_small') {
    return (
      <ExhibitionStoryTooSmall
        locale={props.locale}
        wall={props.exhibition.palette.walls[props.exhibition.palette.default_wall]}
        insets={insets}
        onClose={props.onClose}
      />
    );
  }
  return <ExhibitionStoryPlayer {...props} stage={stage} insets={insets} />;
}

function ExhibitionStoryPlayer({
  exhibition,
  snapshotId,
  locale,
  onClose,
  onOpenStudio,
  stage,
  insets,
}: Omit<ExhibitionStoryModalProps, 'visible'> & {
  stage: Exclude<StoryStage, { layout: 'too_small' }>;
  insets: { top: number; bottom: number; left: number; right: number };
}) {
  const reducedMotion = useReducedMotion();
  const plan: StoryPlan = useMemo(() => buildStoryPlan(exhibition), [exhibition]);
  const [state, dispatch] = useReducer(
    (current: StoryState, action: StoryAction) => storyReducer(plan, current, action),
    undefined,
    () => initialStoryState(0),
  );
  const item = requireItem(plan, state.index);
  const bpm = exhibition.tempo_clock.bpm;
  const beat = beatMsFor(bpm);
  const timing = itemTiming(item, bpm, reducedMotion);
  // The exhibition's own wall (§4.4): „tag“ unless the year was listened to mostly at night.
  const wallId = exhibition.palette.default_wall;
  const wall = exhibition.palette.walls[wallId];

  const baseOptions = useMemo<Omit<RenderOptions, 'step' | 'guessResult' | 'guessedTrack'>>(
    () => ({
      wall: wallId,
      werkschild: true,
      zahlen: true,
      name: true,
      abstrakt: false,
      locale,
      mode: 'story_live',
      format: 'story',
      minTextPx: Math.round(MIN_TEXT_DP * stage.pxPerDp),
    }),
    [locale, stage.pxPerDp, wallId],
  );

  // ----------------------------------------------------------------- frame renders
  const [renders, setRenders] = useState<Record<string, RenderEntry>>({});
  const inFlight = useRef(new Set<string>());
  const startRender = useCallback(
    (target: StoryItem, key: string, frameCount: number) => {
      if (inFlight.current.has(key)) return;
      inFlight.current.add(key);
      const options = renderOptionsFor(target, baseOptions, state.guess);
      void renderExhibitFrames({
        snapshotId,
        itemId: nativeItemId(target),
        width: stage.pxW,
        height: stage.pxH,
        frameCount,
        options,
      }).then(
        (result) => {
          inFlight.current.delete(key);
          setRenders((prev) => ({ ...prev, [key]: { status: 'ready', result } }));
        },
        (error: unknown) => {
          inFlight.current.delete(key);
          reportBackgroundFailure(BACKGROUND_FAILURE_CODES.wrappedRender, `Hörjahr render ${key}`, error);
          setRenders((prev) => ({ ...prev, [key]: { status: 'error', message: errorMessage(error) } }));
        },
      );
    },
    [baseOptions, snapshotId, stage.pxH, stage.pxW, state.guess],
  );
  const requestRender = useCallback(
    (target: StoryItem, key: string, frameCount: number) => {
      if (renders[key] !== undefined) return;
      startRender(target, key, frameCount);
    },
    [renders, startRender],
  );
  const retryRender = useCallback(
    (target: StoryItem, key: string, frameCount: number) => {
      setRenders((prev) => ({ ...prev, [key]: { status: 'pending' } }));
      startRender(target, key, frameCount);
    },
    [startRender],
  );

  const currentKey = renderKey(item, state.run, state.guess);
  const current = renders[currentKey];
  const nextItem = plan.items[state.index + 1];
  const nextKey = nextItem === undefined ? null : renderKey(nextItem, state.run, state.guess);

  useEffect(() => {
    requestRender(item, currentKey, timing.frameCount);
  }, [currentKey, item, requestRender, timing.frameCount]);

  // Prefetch the next item once the current one is on screen (the native renderer is serial).
  useEffect(() => {
    if (current?.status !== 'ready' || nextItem === undefined || nextKey === null) return;
    requestRender(nextItem, nextKey, itemTiming(nextItem, bpm, reducedMotion).frameCount);
  }, [bpm, current?.status, nextItem, nextKey, reducedMotion, requestRender]);

  // ----------------------------------------------------------------- frame clock
  const [frameClock, setFrameClock] = useState<{ key: string; index: number }>({ key: currentKey, index: 0 });
  const frameIndex = frameClock.key === currentKey ? frameClock.index : 0;
  const ready = current?.status === 'ready';
  const frameCount = ready ? current.result.frames.length : timing.frameCount;
  useEffect(() => {
    if (!ready || state.paused || frameIndex >= frameCount - 1) return undefined;
    const timer = setTimeout(() => setFrameClock({ key: currentKey, index: frameIndex + 1 }), timing.cadenceMs);
    return () => clearTimeout(timer);
  }, [currentKey, frameCount, frameIndex, ready, state.paused, timing.cadenceMs]);

  // Haptic cues fire when their frame is first shown (§5).
  const cues = useMemo(() => hapticCueFrames(item, frameCount, state.guess.result), [item, frameCount, state.guess.result]);
  useEffect(() => {
    if (!ready) return;
    for (const style of cues.get(frameIndex) ?? []) triggerHapticStyle(style);
  }, [cues, frameIndex, ready]);

  // ----------------------------------------------------------------- dwell + progress
  const remaining = useRef<number | null>(null);
  const [segmentProgress] = useState(() => new Animated.Value(0));
  useEffect(() => {
    remaining.current = timing.dwellMs;
    segmentProgress.setValue(timing.dwellMs === null ? 1 : 0);
  }, [currentKey, segmentProgress, timing.dwellMs]);
  useEffect(() => {
    if (!ready || state.paused || remaining.current === null) return undefined;
    const startedAt = Date.now();
    const left = Math.max(0, remaining.current);
    const fill = Animated.timing(segmentProgress, {
      toValue: 1,
      duration: left,
      easing: Easing.linear,
      useNativeDriver: true,
    });
    fill.start();
    const timer = setTimeout(() => dispatch({ type: 'next' }), left);
    return () => {
      clearTimeout(timer);
      fill.stop();
      if (remaining.current !== null) remaining.current = Math.max(0, left - (Date.now() - startedAt));
    };
  }, [ready, state.paused, currentKey, segmentProgress]);

  // ----------------------------------------------------------------- chapter crossfade
  const [stageOpacity] = useState(() => new Animated.Value(1));
  useEffect(() => {
    stageOpacity.setValue(0);
    const fade = Animated.timing(stageOpacity, {
      toValue: 1,
      duration: timing.crossfadeMs,
      easing: Easing.bezier(0.16, 1, 0.3, 1),
      useNativeDriver: true,
    });
    fade.start();
    return () => fade.stop();
  }, [state.index, state.run, stageOpacity, timing.crossfadeMs]);

  // ----------------------------------------------------------------- app state
  // Leaving the app pauses the story like a hold: no exhibit is skipped by an overdue dwell timer
  // on return, and headless playback tasks cannot advance (and render) it while nobody watches.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      dispatch({ type: next === 'active' ? 'release' : 'hold' });
    });
    if (AppState.currentState !== 'active') dispatch({ type: 'hold' });
    return () => subscription.remove();
  }, []);

  // ----------------------------------------------------------------- gestures
  const [touch] = useState(() => new StoryTouch());
  useEffect(() => () => void touch.end(), [touch]);
  const panResponder = useMemo(
    () => createStoryResponder({ width: stage.width, touch, onClose, dispatch }),
    [onClose, stage.width, touch],
  );

  const onAccessibilityAction = useCallback((event: AccessibilityActionEvent) => {
    const name = event.nativeEvent.actionName;
    if (name === 'activate' || name === 'increment') dispatch({ type: 'next' });
    else if (name === 'decrement') dispatch({ type: 'prev' });
  }, []);

  // ----------------------------------------------------------------- guess board
  const grid = frameGrid('story', stage.width, stage.height);
  const onGuess = useCallback(
    (candidate: GuessCandidate) => {
      const result = evaluateGuess(candidate);
      // Neutral on the pick: the countdown follows, and the Ohrwurm's reveal cue tells right or wrong.
      triggerHapticStyle('selection');
      dispatch({ type: 'guess', result, guessedTrack: result === 'correct' ? null : candidate.track });
    },
    [],
  );
  const guessNode =
    item.kind === 'exhibit' && item.guessBoard && ready ? (
      <GuessOverlay
        locale={locale}
        rects={guessCandidateRects(grid.art, grid.u) as Rect[]}
        candidates={guessCandidates(exhibition)}
        titles={guessCandidates(exhibition).map((c) => exhibition.tracks[c.track]?.title ?? '')}
        abstrakt={false}
        ink={wall.ink}
        muted={wall.muted}
        skipTop={grid.box.y + grid.box.h - 228 * grid.u - 56}
        onGuess={onGuess}
        onSkip={() => dispatch({ type: 'guess', result: 'none', guessedTrack: null })}
      />
    ) : null;

  // ----------------------------------------------------------------- finissage
  const [sharing, setSharing] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const shareSignatur = useCallback(() => {
    setSharing(true);
    setShareError(null);
    const count = exhibition.exhibits.filter((s) => s.available).length;
    void sharePosters({
      snapshotId,
      posters: [{ id: 'vernissage' }],
      options: {
        wall: baseOptions.wall,
        werkschild: baseOptions.werkschild,
        zahlen: baseOptions.zahlen,
        name: baseOptions.name,
        abstrakt: baseOptions.abstrakt,
        locale: baseOptions.locale,
        mode: 'poster',
        format: 'story',
      },
      shareText: tx('chrome.shareText', { year: exhibition.year, count }, locale),
      chooserTitle: tx('chrome.shareChooser', {}, locale),
    }).then(
      () => setSharing(false),
      (error: unknown) => {
        setSharing(false);
        setShareError(tx('chrome.shareFailed', { message: errorMessage(error) }, locale));
      },
    );
  }, [baseOptions, exhibition, locale, snapshotId]);

  const isFinissage = item.kind === 'exhibit' && item.id === 'finissage';
  const segmentIndex = segmentIndexFor(plan, state.index);
  const stepFill =
    item.kind === 'exhibit' && item.id === 'die_fuenf' && item.step !== null
      ? Animated.multiply(Animated.add(segmentProgress, item.step), 1 / Math.max(1, plan.items.filter((i) => i.kind === 'exhibit' && i.id === 'die_fuenf').length))
      : item.kind === 'saal'
        ? 0
        : segmentProgress;

  const content: ExhibitionStoryViewProps['content'] =
    current === undefined || current.status === 'pending'
      ? { kind: 'loading', label: tx('chrome.loadingFrames', {}, locale) }
      : current.status === 'error'
        ? {
            kind: 'error',
            message: tx('chrome.renderFailed', { message: current.message }, locale),
            onRetry: () => retryRender(item, currentKey, timing.frameCount),
          }
        : {
            kind: 'frames',
            node: (
              <ExhibitFrames
                width={stage.width}
                height={stage.height}
                frames={current.result.frames}
                frameIndex={Math.min(frameIndex, current.result.frames.length - 1)}
                cadenceMs={timing.cadenceMs}
                finalArt={current.result.finalArt}
                finalText={current.result.finalText}
                breathe={!reducedMotion}
                beatMs={beat}
                alt={current.result.alt}
              />
            ),
          };

  return (
    <ExhibitionStoryView
      locale={locale}
      wall={wall}
      insets={insets}
      layout={stage.layout}
      stage={stage}
      segments={plan.segments.length}
      segmentIndex={segmentIndex}
      segmentFill={stepFill}
      stageOpacity={stageOpacity}
      progressLabel={tx('chrome.progress', { current: segmentIndex + 1, total: plan.segments.length }, locale)}
      paused={state.paused}
      content={content}
      guess={guessNode}
      finissage={
        isFinissage
          ? { onStudio: onOpenStudio, onShare: shareSignatur, onReplay: () => dispatch({ type: 'replay' }), sharing, shareError }
          : null
      }
      panHandlers={panResponder.panHandlers}
      onClose={onClose}
      onAccessibilityAction={onAccessibilityAction}
    />
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  rootSide: {
    flexDirection: 'row',
  },
  sidePanel: {
    width: SIDE_PANEL_DP,
    justifyContent: 'space-between',
  },
  tooSmall: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
    padding: spacing.lg,
  },
  topBar: {
    height: TOP_BAR_DP,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    gap: spacing.sm,
  },
  segments: {
    flex: 1,
    flexDirection: 'row',
    gap: 3,
  },
  segment: {
    flex: 1,
    height: 2,
    overflow: 'hidden',
  },
  segmentFill: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    transformOrigin: 'left',
  },
  close: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: {
    opacity: themeOpacity.pressed,
  },
  stageRow: {
    alignItems: 'center',
  },
  stageSide: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stage: {
    overflow: 'hidden',
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    padding: spacing.xl,
  },
  mono: {
    fontFamily: 'monospace',
    letterSpacing: 1.4,
  },
  bottomBar: {
    minHeight: BOTTOM_BAR_DP,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
  },
  finActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: spacing.xs,
  },
  action: {
    minHeight: 48,
    paddingHorizontal: spacing.md,
    justifyContent: 'center',
    borderWidth: 1,
  },
});
