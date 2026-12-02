import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { decodeWrappedExhibition } from '../data/mappers/wrappedExhibition';
import {
  buildStoryPlan,
  dieFuenfRankAtStep,
  dieFuenfStepOfRank,
  classifyStoryGesture,
  displayNumber,
  editionLabel,
  evaluateGuess,
  formatDate,
  formatDuration,
  formatDurationLong,
  formatInt,
  formatTime,
  frameGrid,
  frameIndexForProgress,
  frameProgress,
  guessCandidateRects,
  guessCandidates,
  hapticCueFrames,
  initialStoryState,
  itemTiming,
  nativeItemId,
  posterFileName,
  printableExhibits,
  quantizeToBeat,
  renderOptionsFor,
  SHOWN_ORDER,
  SHOWN_TOTAL,
  segmentIndexFor,
  storyReducer,
  type StoryItem,
} from './exhibitionModel';

const exhibition = decodeWrappedExhibition(
  JSON.parse(readFileSync('src/test/fixtures/wrappedExhibition.json', 'utf8')),
);
const plan = buildStoryPlan(exhibition);

function item(key: string): StoryItem {
  const found = plan.items.find((candidate) => candidate.key === key);
  if (found === undefined) throw new Error(`no plan item ${key}`);
  return found;
}

describe('story plan', () => {
  it('walks the 14 shown pictures in a fixed order and expands Die Fünf into guess board + countdown', () => {
    expect(plan.items.map((entry) => entry.key)).toEqual([
      'vernissage',
      'erster_ton',
      'pigment',
      'bohrkern',
      'jahresuhr',
      'webteppich',
      'fries',
      'salon',
      'fluss',
      'plattenregal',
      'die_fuenf:0',
      'die_fuenf:1',
      'die_fuenf:2',
      'die_fuenf:3',
      'die_fuenf:4',
      'ohrwurm',
      'selbstportraet',
      'finissage',
    ]);
    expect(plan.segments).toEqual([...SHOWN_ORDER]);
    expect(SHOWN_TOTAL).toBe(14);
    // The plate number is the place in the walk, the same in every year.
    expect(item('salon')).toMatchObject({ number: 8 });
    expect(item('die_fuenf:3')).toMatchObject({ number: 11 });
    expect(item('finissage')).toMatchObject({ number: 14 });
    expect(displayNumber('fluss')).toBe(9);
    expect(() => displayNumber('sternbild')).toThrow(/sternbild/);
    expect(() => displayNumber('relief')).toThrow(/relief/);
    // The guess opens Die Fünf, before any rank is revealed; the countdown #5 … #2 follows.
    expect(item('die_fuenf:0')).toMatchObject({ guessBoard: true });
    for (const key of ['die_fuenf:1', 'die_fuenf:2', 'die_fuenf:3', 'die_fuenf:4']) expect(item(key)).toMatchObject({ guessBoard: false });
    expect([1, 2, 3, 4].map((step) => dieFuenfRankAtStep(exhibition, step))).toEqual([5, 4, 3, 2]);
    expect(() => dieFuenfRankAtStep(exhibition, 0)).toThrow(/step 0/);
    expect(() => dieFuenfRankAtStep(exhibition, 5)).toThrow(/step 5/);
    expect(dieFuenfStepOfRank(exhibition, 2)).toBe(4);
    expect(() => dieFuenfStepOfRank(exhibition, 1)).toThrow(/#1/);
    expect(nativeItemId(item('die_fuenf:2'))).toBe('die_fuenf');
  });

  it('runs Die Fünf on to #1 without a guess when no Ohrwurm can answer it', () => {
    const noOhrwurm = {
      ...exhibition,
      ohrwurm: null,
      exhibits: exhibition.exhibits.map((state) => (state.id === 'ohrwurm' ? { ...state, available: false } : state)),
    };
    const items = buildStoryPlan(noOhrwurm).items.filter((entry) => entry.kind === 'exhibit' && entry.id === 'die_fuenf');
    expect(items).toHaveLength(5);
    expect(items.every((entry) => entry.kind === 'exhibit' && !entry.guessBoard)).toBe(true);
    expect(itemTiming(items[0], 120, false).dwellMs).not.toBeNull();
    expect(itemTiming(items[4], 120, false).dwellMs).not.toBeNull();
    expect([0, 1, 2, 3, 4].map((step) => dieFuenfRankAtStep(noOhrwurm, step))).toEqual([5, 4, 3, 2, 1]);
    expect(dieFuenfStepOfRank(noOhrwurm, 2)).toBe(3);
  });

  it('maps the Die Fünf steps onto one progress segment', () => {
    expect(segmentIndexFor(plan, 0)).toBe(0);
    const board = plan.items.findIndex((entry) => entry.key === 'die_fuenf:0');
    expect(segmentIndexFor(plan, board)).toBe(10);
    expect(segmentIndexFor(plan, board + 4)).toBe(10);
    expect(segmentIndexFor(plan, plan.items.length - 1)).toBe(13);
    expect(() => segmentIndexFor(plan, plan.items.length)).toThrow();
  });

  it('prints every shown picture and names poster files by their walk number', () => {
    expect(printableExhibits(exhibition)).toEqual([...SHOWN_ORDER]);
    expect(posterFileName(2026, 'fries', 'quadrat')).toBe('loggerythm-2026-07-fries-quadrat.png');
    expect(posterFileName(2026, 'finissage', 'story')).toBe('loggerythm-2026-14-finissage-story.png');
  });
});

describe('timing', () => {
  it('quantises dwell up to the next whole beat', () => {
    expect(quantizeToBeat(3100, 120)).toBe(3500);
    expect(quantizeToBeat(3000, 120)).toBe(3000);
    expect(() => quantizeToBeat(1000, 300)).toThrow(/tempo/);
  });

  it('waits on the guess board and the finissage, and collapses to one frame under reduced motion', () => {
    expect(itemTiming(item('fries'), 120, false)).toEqual({ frameCount: 12, cadenceMs: 160, dwellMs: 11_000, crossfadeMs: 450 });
    expect(itemTiming(item('die_fuenf:0'), 120, false).dwellMs).toBeNull();
    expect(itemTiming(item('die_fuenf:4'), 120, false).dwellMs).not.toBeNull();
    expect(itemTiming(item('finissage'), 120, false).dwellMs).toBeNull();
    expect(itemTiming(item('fries'), 120, true)).toEqual({ frameCount: 1, cadenceMs: 200, dwellMs: null, crossfadeMs: 200 });
  });

  it('uses p_i = (i+1)/N and fires cues on the first frame reaching p', () => {
    expect(frameProgress(0, 4)).toBe(0.25);
    expect(frameProgress(3, 4)).toBe(1);
    expect(frameIndexForProgress(0.25, 4)).toBe(0);
    expect(frameIndexForProgress(0.26, 4)).toBe(1);
    expect(frameIndexForProgress(0, 4)).toBe(0);
    const cues = hapticCueFrames(item('jahresuhr'), 12, 'none');
    expect(cues.get(11)).toEqual(['click', 'selection']);
    expect(hapticCueFrames(item('selbstportraet'), 12, 'none').get(1)).toEqual(['tick']);
    expect(hapticCueFrames(item('die_fuenf:0'), 8, 'none')).toEqual(new Map([[7, ['selection']]]));
    expect(hapticCueFrames(item('die_fuenf:4'), 8, 'none').get(5)).toEqual(['click']);
  });

  it('lets the Ohrwurm reveal tell right from wrong, not the pick on the guess board', () => {
    const reveal = frameIndexForProgress(0.35, 12);
    expect(hapticCueFrames(item('ohrwurm'), 12, 'none').get(reveal)).toEqual(['heavy']);
    expect(hapticCueFrames(item('ohrwurm'), 12, 'correct').get(reveal)).toEqual(['success']);
    expect(hapticCueFrames(item('ohrwurm'), 12, 'wrong').get(reveal)).toEqual(['double']);
    expect(hapticCueFrames(item('die_fuenf:1'), 8, 'wrong').get(5)).toEqual(['click']);
  });
});

describe('render options', () => {
  const base = { wall: 'pigment', werkschild: true, zahlen: true, name: true, abstrakt: false, locale: 'de', mode: 'story_live', format: 'story' } as const;

  it('adds the countdown step and the guess outcome only where they matter', () => {
    const none = { result: 'none' as const, guessedTrack: null };
    expect(renderOptionsFor(item('die_fuenf:2'), base, none)).toMatchObject({ step: 2 });
    expect(renderOptionsFor(item('die_fuenf:0'), base, none)).toMatchObject({ step: 0 });
    expect(renderOptionsFor(item('ohrwurm'), base, { result: 'wrong', guessedTrack: 4 })).toMatchObject({ guessResult: 'wrong', guessedTrack: 4 });
    expect(renderOptionsFor(item('ohrwurm'), base, none)).not.toHaveProperty('guessedTrack');
    expect(renderOptionsFor(item('fries'), base, none)).toEqual(base);
  });
});

describe('geometry parity with LoggeRythmWrappedGeometryTest.kt', () => {
  it('story 1080×1920 art box and horizontal guess row', () => {
    const grid = frameGrid('story', 1080, 1920);
    expect(grid.art.x).toBeCloseTo(88.8, 6);
    expect(grid.art.y).toBeCloseTo(160.8, 6);
    expect(grid.art.w).toBeCloseTo(902.4, 6);
    expect(grid.art.h).toBeCloseTo(975.744, 6);
    const rects = guessCandidateRects(grid.art, grid.u);
    expect(rects.map((rect) => rect.x)).toEqual([124.896, 413.664, 702.432].map((x) => expect.closeTo(x, 6)));
    for (const rect of rects) {
      expect(rect.y).toBeCloseTo(502.336, 6);
      expect(rect.w).toBeCloseTo(252.672, 6);
    }
  });

  it('stacks candidates vertically when the art box is narrower than 900u', () => {
    const grid = frameGrid('quadrat', 1080, 1080);
    const rects = guessCandidateRects(grid.art, grid.u);
    expect(new Set(rects.map((rect) => rect.x)).size).toBe(1);
    expect(rects[1].y).toBeGreaterThan(rects[0].y);
  });
});

describe('guess', () => {
  it('maps guess ranks onto labelled candidates and evaluates the winner', () => {
    const candidates = guessCandidates(exhibition);
    expect(candidates.map((candidate) => [candidate.label, candidate.rank])).toEqual([
      ['A', 3],
      ['B', 1],
      ['C', 2],
    ]);
    expect(evaluateGuess(candidates[1])).toBe('correct');
    expect(evaluateGuess(candidates[0])).toBe('wrong');
  });
});

describe('story reducer and gestures', () => {
  it('never taps past the guess board; a guess starts the countdown, the Ohrwurm reveals it', () => {
    const board = plan.items.findIndex((entry) => entry.key === 'die_fuenf:0');
    const onBoard = { ...initialStoryState(board) };
    expect(storyReducer(plan, onBoard, { type: 'next' })).toBe(onBoard);
    const guessed = storyReducer(plan, onBoard, { type: 'guess', result: 'wrong', guessedTrack: 7 });
    expect(plan.items[guessed.index].key).toBe('die_fuenf:1');
    expect(guessed.guess).toEqual({ result: 'wrong', guessedTrack: 7 });
    let walk = guessed;
    for (const key of ['die_fuenf:2', 'die_fuenf:3', 'die_fuenf:4', 'ohrwurm']) {
      walk = storyReducer(plan, walk, { type: 'next' });
      expect(plan.items[walk.index].key).toBe(key);
    }
    expect(walk.guess).toEqual({ result: 'wrong', guessedTrack: 7 });
    const skipped = storyReducer(plan, onBoard, { type: 'guess', result: 'none', guessedTrack: null });
    expect(plan.items[skipped.index].key).toBe('die_fuenf:1');
    expect(() => storyReducer(plan, guessed, { type: 'guess', result: 'correct', guessedTrack: null })).toThrow(/guess board/);
  });

  it('steps back one picture and replays with a new run', () => {
    const second = initialStoryState(2);
    expect(storyReducer(plan, second, { type: 'prev' }).index).toBe(1);
    const replay = storyReducer(plan, { ...second, run: 3, closed: false }, { type: 'replay' });
    expect(replay).toMatchObject({ index: 0, run: 4 });
    expect(() => storyReducer(plan, second, { type: 'jump', index: 99 })).toThrow(/99/);
  });

  it('classifies taps by third, long presses, and the downward close swipe', () => {
    expect(classifyStoryGesture({ dx: 2, dy: 2, durationMs: 80, x: 50, width: 360 })).toBe('back');
    expect(classifyStoryGesture({ dx: 2, dy: 2, durationMs: 80, x: 300, width: 360 })).toBe('forward');
    expect(classifyStoryGesture({ dx: 0, dy: 0, durationMs: 600, x: 300, width: 360 })).toBe('release');
    expect(classifyStoryGesture({ dx: 0, dy: 160, durationMs: 300, x: 300, width: 360 })).toBe('close');
    expect(classifyStoryGesture({ dx: 60, dy: 0, durationMs: 120, x: 300, width: 360 })).toBe('none');
  });
});

describe('formatting', () => {
  it('formats numbers, durations, dates and times per locale', () => {
    expect(formatInt(1234567, 'de')).toBe('1.234.567');
    expect(formatInt(1234567, 'en')).toBe('1,234,567');
    expect(formatDate('2026-03-14', 2026, 'de')).toBe('14. März');
    expect(formatDate('2025-03-14', 2026, 'en')).toContain('2025');
    expect(formatTime('2026-03-14T02:41:00')).toBe('02:41');
    expect(formatTime(161)).toBe('02:41');
    // Short form for labels (mono), long form for sentences; minutes round like the web.
    expect(formatDuration(912 * 3600 + 59, 'de')).toBe('912 Std.');
    expect(formatDuration(6 * 3600 + 12 * 60, 'de')).toBe('6 Std. 12 Min.');
    expect(formatDuration(47 * 60 + 30, 'de')).toBe('48 Min.');
    expect(formatDuration(6 * 3600 + 12 * 60, 'en')).toBe('6 h 12 min');
    expect(formatDurationLong(97 * 3600 + 1200, 'de')).toBe('97 Stunden');
    expect(formatDurationLong(3600, 'de')).toBe('1 Stunde');
    expect(formatDurationLong(4 * 3600 + 14 * 60, 'de')).toBe('4 Std. 14 Min.');
    expect(formatDurationLong(70, 'de')).toBe('1 Minute');
    expect(formatDurationLong(58 * 60, 'en')).toBe('58 minutes');
    expect(editionLabel(exhibition, 'de')).toMatch(/^STAND \d/u);
  });
});
