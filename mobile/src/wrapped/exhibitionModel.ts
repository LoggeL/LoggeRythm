import {
  EXHIBIT_IDS,
  type ExhibitId,
  type HallId,
  type WallId,
  type WrappedExhibition,
} from '../api/wrappedExhibitionTypes';
import type { AppLocale } from '../localization';
import { WRAPPED_EXHIBITION_CATALOGS, fillTemplate } from '../localization/wrappedExhibitionStrings';

/**
 * Pure choreography model of the Android Hörjahr story (spec §4.5, §5 timing table, §6.2).
 *
 * The native renderer paints every frame; this module decides which frames exist, how long each
 * stays, when the story may advance, which haptic fires on which frame and how the guess board's
 * touch targets line up with the painted candidates. No React, no native calls: everything here
 * is unit-tested.
 */

export type StoryFormat = 'story' | 'quadrat' | 'hochformat';
export type GuessResult = 'correct' | 'wrong' | 'none';
export type HapticCueStyle = 'click' | 'heavy' | 'tick' | 'success' | 'double' | 'selection';

export interface RenderOptions {
  wall: WallId;
  werkschild: boolean;
  zahlen: boolean;
  name: boolean;
  abstrakt: boolean;
  locale: AppLocale;
  mode: 'story_live' | 'poster';
  format: StoryFormat;
  step?: number;
  guessResult?: GuessResult;
  guessedTrack?: number;
  /** On-screen frames: no text smaller than 10 dp (in render pixels). Posters omit it. */
  minTextPx?: number;
}

interface Timing {
  frames: number;
  cadenceMs: number;
  dwellMs: number;
}

/** §5 timing table, Android column (frames × cadence) and dwell before beat quantisation. */
export const EXHIBIT_TIMING: Readonly<Record<ExhibitId | 'saal', Timing>> = {
  vernissage: { frames: 16, cadenceMs: 140, dwellMs: 11_000 },
  erster_ton: { frames: 8, cadenceMs: 120, dwellMs: 8_000 },
  pigment: { frames: 14, cadenceMs: 140, dwellMs: 11_000 },
  bohrkern: { frames: 12, cadenceMs: 120, dwellMs: 11_000 },
  jahresuhr: { frames: 12, cadenceMs: 140, dwellMs: 11_000 },
  webteppich: { frames: 12, cadenceMs: 140, dwellMs: 10_000 },
  fries: { frames: 12, cadenceMs: 160, dwellMs: 11_000 },
  fluss: { frames: 12, cadenceMs: 160, dwellMs: 12_000 },
  sternbild: { frames: 12, cadenceMs: 160, dwellMs: 12_000 },
  plattenregal: { frames: 10, cadenceMs: 120, dwellMs: 10_000 },
  salon: { frames: 14, cadenceMs: 140, dwellMs: 12_000 },
  relief: { frames: 10, cadenceMs: 160, dwellMs: 10_000 },
  die_fuenf: { frames: 8, cadenceMs: 120, dwellMs: 4_000 },
  ohrwurm: { frames: 14, cadenceMs: 160, dwellMs: 13_000 },
  selbstportraet: { frames: 12, cadenceMs: 140, dwellMs: 11_000 },
  finissage: { frames: 12, cadenceMs: 140, dwellMs: 0 },
  saal: { frames: 4, cadenceMs: 120, dwellMs: 1_600 },
};

export const REDUCED_MOTION_CROSSFADE_MS = 200;
export const CHAPTER_CROSSFADE_MS = 450;
export const GUESS_ADVANCE_DELAY_MS = 600;

export function beatMs(bpm: number): number {
  if (!Number.isFinite(bpm) || bpm < 40 || bpm > 220) throw new RangeError(`Hörjahr tempo out of range: ${bpm}`);
  return 60_000 / bpm;
}

/** Rounds a duration measured from chapter start up to the next whole beat (§4.5). */
export function quantizeToBeat(ms: number, bpm: number): number {
  if (!Number.isFinite(ms) || ms < 0) throw new RangeError(`Cannot quantise ${ms} ms`);
  const beat = beatMs(bpm);
  const beats = Math.ceil(ms / beat - 1e-9);
  return Math.round(beats * beat);
}

export type StoryItem =
  | { kind: 'saal'; key: string; hall: HallId; numbers: number[] }
  | { kind: 'exhibit'; key: string; id: ExhibitId; number: number; step: number | null; guessBoard: boolean };

export interface StoryPlan {
  items: StoryItem[];
  /** Available exhibits in order — one progress segment each (interstitials are not counted). */
  segments: ExhibitId[];
}

/**
 * Die Fünf opens with the guess, before anything is revealed: when the Ohrwurm (which reveals #1
 * with the result) is on show, step 0 is the guess board and steps 1..n−1 count down #n … #2.
 * Without the Ohrwurm nothing could answer the guess, so steps 0..n−1 simply count down #n … #1.
 * Either way the chapter has n steps. The native painter applies the same rule.
 */
export function dieFuenfStepCount(ex: WrappedExhibition): number {
  if (ex.die_fuenf === null) throw new Error('die_fuenf payload is missing');
  return ex.die_fuenf.entries.length;
}

/** Whether Die Fünf opens on the guess board (only when the Ohrwurm can answer it). */
export function dieFuenfHasGuess(ex: WrappedExhibition): boolean {
  return ex.ohrwurm !== null;
}

/** Rank shown at countdown step s (the guess board has no rank). */
export function dieFuenfRankAtStep(ex: WrappedExhibition, step: number): number {
  const n = dieFuenfStepCount(ex);
  const withGuess = dieFuenfHasGuess(ex);
  const first = withGuess ? 1 : 0;
  if (step < first || step > n - 1) throw new RangeError(`Die Fünf has no countdown step ${step}`);
  return withGuess ? n - step + 1 : n - step;
}

/** Step that shows `rank` in the countdown (#1 only exists as a step without the guess). */
export function dieFuenfStepOfRank(ex: WrappedExhibition, rank: number): number {
  const n = dieFuenfStepCount(ex);
  const withGuess = dieFuenfHasGuess(ex);
  const lowest = withGuess ? 2 : 1;
  if (rank < lowest || rank > n) throw new RangeError(`Die Fünf has no countdown step for #${rank}`);
  return withGuess ? n - rank + 1 : n - rank;
}

export function buildStoryPlan(ex: WrappedExhibition): StoryPlan {
  const items: StoryItem[] = [];
  const segments: ExhibitId[] = [];
  const seenHalls = new Set<HallId>();
  for (const state of ex.exhibits) {
    if (!state.available) continue;
    if (state.hall !== null && !seenHalls.has(state.hall)) {
      seenHalls.add(state.hall);
      const numbers = ex.exhibits.filter((s) => s.available && s.hall === state.hall).map((s) => s.number);
      items.push({ kind: 'saal', key: `saal:${state.hall}`, hall: state.hall, numbers });
    }
    segments.push(state.id);
    if (state.id === 'die_fuenf') {
      const n = dieFuenfStepCount(ex);
      const withGuess = dieFuenfHasGuess(ex);
      for (let step = 0; step <= n - 1; step += 1) {
        items.push({
          kind: 'exhibit',
          key: `die_fuenf:${step}`,
          id: 'die_fuenf',
          number: state.number,
          step,
          guessBoard: withGuess && step === 0,
        });
      }
    } else {
      items.push({ kind: 'exhibit', key: state.id, id: state.id, number: state.number, step: null, guessBoard: false });
    }
  }
  return { items, segments };
}

export interface ItemTiming {
  frameCount: number;
  cadenceMs: number;
  /** Total time on screen before auto-advance, beat-quantised; null = waits for the viewer. */
  dwellMs: number | null;
  crossfadeMs: number;
}

export function itemTiming(item: StoryItem, bpm: number, reducedMotion: boolean): ItemTiming {
  const timing = item.kind === 'saal' ? EXHIBIT_TIMING.saal : EXHIBIT_TIMING[item.id];
  const waits = item.kind === 'exhibit' && (item.id === 'finissage' || item.guessBoard);
  if (reducedMotion) {
    return { frameCount: 1, cadenceMs: REDUCED_MOTION_CROSSFADE_MS, dwellMs: null, crossfadeMs: REDUCED_MOTION_CROSSFADE_MS };
  }
  const drawMs = timing.frames * timing.cadenceMs;
  return {
    frameCount: timing.frames,
    cadenceMs: timing.cadenceMs,
    dwellMs: waits ? null : quantizeToBeat(Math.max(timing.dwellMs, drawMs), bpm),
    crossfadeMs: CHAPTER_CROSSFADE_MS,
  };
}

/** p of frame i (0-based) when an exhibit is rendered in n frames: p_i = (i+1)/n (§4.6). */
export function frameProgress(index: number, frameCount: number): number {
  return (index + 1) / frameCount;
}

/** First frame whose p reaches `p` (§5 haptic cues: "fires when its p is first reached"). */
export function frameIndexForProgress(p: number, frameCount: number): number {
  return Math.min(frameCount - 1, Math.max(0, Math.ceil(p * frameCount - 1e-9) - 1));
}

const CUES: Readonly<Partial<Record<ExhibitId, readonly { p: number; style: HapticCueStyle }[]>>> = {
  jahresuhr: [{ p: 0.92, style: 'click' }],
  salon: [{ p: 0.55, style: 'heavy' }],
  die_fuenf: [{ p: 0.7, style: 'click' }],
  ohrwurm: [{ p: 0.35, style: 'heavy' }],
  selbstportraet: [0.1, 0.18, 0.26, 0.34, 0.42, 0.5].map((p) => ({ p, style: 'tick' as const })),
};

/**
 * Haptic per frame index for one story item. The last frame always ends on `selection`.
 * The guess is made before the countdown, so its outcome is felt only when the Ohrwurm reveals #1:
 * the reveal cue becomes `success` (right) or `double` (wrong) instead of `heavy`.
 */
export function hapticCueFrames(item: StoryItem, frameCount: number, guess: GuessResult): Map<number, HapticCueStyle[]> {
  const out = new Map<number, HapticCueStyle[]>();
  const add = (index: number, style: HapticCueStyle) => out.set(index, [...(out.get(index) ?? []), style]);
  if (item.kind === 'exhibit' && !item.guessBoard) {
    for (const cue of CUES[item.id] ?? []) {
      const style = item.id === 'ohrwurm' && guess !== 'none' ? (guess === 'correct' ? 'success' : 'double') : cue.style;
      add(frameIndexForProgress(cue.p, frameCount), style);
    }
  }
  add(frameCount - 1, 'selection');
  return out;
}

export function renderOptionsFor(
  item: StoryItem,
  base: Omit<RenderOptions, 'step' | 'guessResult' | 'guessedTrack'>,
  guess: { result: GuessResult; guessedTrack: number | null },
): RenderOptions {
  if (item.kind === 'saal') return { ...base };
  if (item.id === 'die_fuenf') return { ...base, step: item.step ?? 0 };
  if (item.id === 'ohrwurm') {
    return guess.guessedTrack === null
      ? { ...base, guessResult: guess.result }
      : { ...base, guessResult: guess.result, guessedTrack: guess.guessedTrack };
  }
  return { ...base };
}

/** Native id of a story item (`saal_1` … or an exhibit id). */
export function nativeItemId(item: StoryItem): string {
  return item.kind === 'saal' ? item.hall : item.id;
}

// ---------------------------------------------------------------------------------------------
// Frame grid (§4.1) and the guess board geometry (§5/13) — mirrored 1:1 in Kotlin.

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const FORMAT_SIZE: Readonly<Record<StoryFormat, { w: number; h: number }>> = {
  story: { w: 1080, h: 1920 },
  quadrat: { w: 1080, h: 1080 },
  hochformat: { w: 1080, h: 1350 },
};

const MARGIN: Readonly<Record<StoryFormat, number>> = { story: 0.06, quadrat: 0.07, hochformat: 0.07 };
const ART_SHARE: Readonly<Record<StoryFormat, number>> = { story: 0.56, quadrat: 0.58, hochformat: 0.58 };

export interface FrameGrid {
  u: number;
  margin: number;
  box: Rect;
  art: Rect;
}

export function frameGrid(format: StoryFormat, widthPx: number, heightPx: number): FrameGrid {
  const u = widthPx / 1080;
  const margin = MARGIN[format] * widthPx;
  const inset = margin + 24 * u;
  const box = { x: inset, y: inset, w: widthPx - 2 * inset, h: heightPx - 2 * inset };
  const art = { x: box.x, y: box.y + 72 * u, w: box.w, h: box.h * ART_SHARE[format] };
  return { u, margin, box, art };
}

/** The three blurred candidates of the guess board inside art box A. */
export function guessCandidateRects(art: Rect, u: number): Rect[] {
  const side = 0.28 * art.w;
  if (art.w < 900 * u) {
    const gap = (art.h - 3 * side) / 4;
    const x = art.x + (art.w - side) / 2;
    return [0, 1, 2].map((i) => ({ x, y: art.y + gap + i * (side + gap), w: side, h: side }));
  }
  const gap = (art.w - 3 * side) / 4;
  const y = art.y + (art.h - side) / 2 - 20 * u;
  return [0, 1, 2].map((i) => ({ x: art.x + gap + i * (side + gap), y, w: side, h: side }));
}

export const GUESS_LABELS = ['A', 'B', 'C'] as const;

export interface GuessCandidate {
  label: (typeof GUESS_LABELS)[number];
  rank: number;
  track: number;
}

export function guessCandidates(ex: WrappedExhibition): GuessCandidate[] {
  if (ex.die_fuenf === null) throw new Error('die_fuenf payload is missing');
  const entries = ex.die_fuenf.entries;
  return ex.die_fuenf.guess_ranks.map((rank, i) => {
    const entry = entries[rank - 1];
    if (entry === undefined) throw new Error(`guess_ranks[${i}] = ${rank} has no entry`);
    return { label: GUESS_LABELS[i], rank, track: entry.track };
  });
}

export function evaluateGuess(candidate: GuessCandidate): GuessResult {
  return candidate.rank === 1 ? 'correct' : 'wrong';
}

// ---------------------------------------------------------------------------------------------
// Gestures and the story state machine (§6.2 ExhibitionStoryModal).

export type StoryGesture = 'back' | 'forward' | 'close' | 'release' | 'none';

export const TAP_MAX_MS = 200;
export const TAP_MAX_MOVE_DP = 10;
export const CLOSE_SWIPE_DP = 120;

export function classifyStoryGesture(input: {
  dx: number;
  dy: number;
  durationMs: number;
  x: number;
  width: number;
}): StoryGesture {
  if (input.dy > CLOSE_SWIPE_DP) return 'close';
  const moved = Math.hypot(input.dx, input.dy);
  if (input.durationMs < TAP_MAX_MS && moved < TAP_MAX_MOVE_DP) {
    return input.x < input.width / 3 ? 'back' : 'forward';
  }
  if (input.durationMs >= TAP_MAX_MS) return 'release';
  return 'none';
}

export interface StoryState {
  index: number;
  paused: boolean;
  closed: boolean;
  guess: { result: GuessResult; guessedTrack: number | null };
  /** Bumped on every replay so frame caches can key renders per run. */
  run: number;
}

export type StoryAction =
  | { type: 'next' }
  | { type: 'prev' }
  | { type: 'jump'; index: number }
  | { type: 'hold' }
  | { type: 'release' }
  | { type: 'close' }
  | { type: 'guess'; result: GuessResult; guessedTrack: number | null }
  | { type: 'replay' };

export function initialStoryState(startIndex = 0): StoryState {
  return { index: startIndex, paused: false, closed: false, guess: { result: 'none', guessedTrack: null }, run: 0 };
}

export function storyReducer(plan: StoryPlan, state: StoryState, action: StoryAction): StoryState {
  const last = plan.items.length - 1;
  const current = plan.items[state.index];
  switch (action.type) {
    case 'next':
      // The guess board never advances by tapping: only a guess or „Überspringen“ leaves it.
      if (current?.kind === 'exhibit' && current.guessBoard) return state;
      return state.index >= last ? state : { ...state, index: state.index + 1, paused: false };
    case 'prev': {
      let index = Math.max(0, state.index - 1);
      // Going back over an interstitial lands on the exhibit before it.
      while (index > 0 && plan.items[index]?.kind === 'saal') index -= 1;
      return { ...state, index, paused: false };
    }
    case 'jump':
      if (action.index < 0 || action.index > last) throw new RangeError(`No story item ${action.index}`);
      return { ...state, index: action.index, paused: false };
    case 'hold':
      return { ...state, paused: true };
    case 'release':
      return { ...state, paused: false };
    case 'close':
      return { ...state, closed: true };
    case 'guess': {
      // The guess opens Die Fünf: it is only stored here, the countdown #n … #2 follows and the
      // Ohrwurm reveals #1 with the result.
      if (current?.kind !== 'exhibit' || !current.guessBoard) {
        throw new Error(`A guess can only be made on the guess board, not on story item ${state.index}`);
      }
      const guess = { result: action.result, guessedTrack: action.guessedTrack };
      return { ...state, guess, index: Math.min(last, state.index + 1), paused: false };
    }
    case 'replay':
      return { ...initialStoryState(0), run: state.run + 1 };
  }
}

/** Progress segment (0-based) of the item at `index`; interstitials belong to the next exhibit. */
export function segmentIndexFor(plan: StoryPlan, index: number): number {
  for (let i = index; i < plan.items.length; i += 1) {
    const item = plan.items[i];
    if (item.kind === 'exhibit') return plan.segments.indexOf(item.id);
  }
  return plan.segments.length - 1;
}

// ---------------------------------------------------------------------------------------------
// Formatting (§4.3).

export function formatInt(value: number, locale: AppLocale): string {
  const sign = value < 0 ? '-' : '';
  const digits = String(Math.abs(Math.trunc(value)));
  const sep = locale === 'de' ? '.' : ',';
  return sign + digits.replace(/\B(?=(\d{3})+(?!\d))/gu, sep);
}

export function formatDuration(seconds: number, locale: AppLocale): string {
  const t = WRAPPED_EXHIBITION_CATALOGS[locale].templates;
  const totalMinutes = Math.floor(seconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  if (hours >= 10) return fillTemplate(t['fmt.hours'], { h: formatInt(hours, locale) });
  if (hours >= 1) return fillTemplate(t['fmt.hoursMinutes'], { h: hours, m: totalMinutes % 60 });
  return fillTemplate(t['fmt.minutes'], { m: totalMinutes });
}

/** `14. März` (DE) / `14 March` (EN); the year is added when it differs from the exhibition's. */
export function formatDate(isoDate: string, exhibitionYear: number, locale: AppLocale): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/u.exec(isoDate);
  if (match === null) throw new Error(`Not an ISO date: ${isoDate}`);
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const catalog = WRAPPED_EXHIBITION_CATALOGS[locale];
  const values = { d: day, month: catalog.months[month - 1], year };
  return fillTemplate(catalog.templates[year === exhibitionYear ? 'fmt.dateDay' : 'fmt.dateDayYear'], values);
}

/** `02:41` from an ISO local datetime or a minute of day. */
export function formatTime(value: string | number): string {
  if (typeof value === 'number') {
    return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
  }
  const match = /T(\d{2}):(\d{2})/u.exec(value);
  if (match === null) throw new Error(`Not an ISO datetime: ${value}`);
  return `${match[1]}:${match[2]}`;
}

export function editionLabel(ex: WrappedExhibition, locale: AppLocale): string {
  const t = WRAPPED_EXHIBITION_CATALOGS[locale].templates;
  if (ex.edition === 'jahresausgabe') return t['edition.jahresausgabe'];
  return fillTemplate(t['edition.vorpremiere'], { date: formatDate(ex.cutoff_local.slice(0, 10), ex.year, locale).toUpperCase() });
}

export function availableExhibitCount(ex: WrappedExhibition): number {
  return ex.exhibits.filter((state) => state.available).length;
}

export function exhibitTitle(id: ExhibitId, locale: AppLocale): string {
  return WRAPPED_EXHIBITION_CATALOGS[locale].templates[`title.${id}`];
}

/** All exhibits that can be printed (available ones), in number order. */
export function printableExhibits(ex: WrappedExhibition): ExhibitId[] {
  return EXHIBIT_IDS.filter((id) => ex.exhibits.find((state) => state.id === id)?.available === true);
}

/** `loggerythm-{year}-{nn}-{id}-{format}.png` (§6.1 wrappedSharePosters). */
export function posterFileName(year: number, number: number, id: ExhibitId, format: StoryFormat): string {
  return `loggerythm-${year}-${String(number).padStart(2, '0')}-${id}-${format}.png`;
}
