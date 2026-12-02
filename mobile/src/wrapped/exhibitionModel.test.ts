import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { decodeWrappedExhibition } from '../data/mappers/wrappedExhibition';
import {
  buildStoryPlan,
  classifyStoryGesture,
  editionLabel,
  evaluateGuess,
  formatDate,
  formatDuration,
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
  it('opens each hall once with an interstitial and expands Die Fünf into countdown + guess board', () => {
    expect(plan.items.map((entry) => entry.key)).toEqual([
      'vernissage',
      'saal:saal_1',
      'erster_ton',
      'pigment',
      'bohrkern',
      'jahresuhr',
      'webteppich',
      'fries',
      'saal:saal_2',
      'fluss',
      'sternbild',
      'plattenregal',
      'salon',
      'saal:saal_3',
      'relief',
      'die_fuenf:0',
      'die_fuenf:1',
      'die_fuenf:2',
      'die_fuenf:3',
      'die_fuenf:4',
      'ohrwurm',
      'selbstportraet',
      'finissage',
    ]);
    expect(plan.segments).toHaveLength(16);
    expect(item('saal:saal_2')).toMatchObject({ numbers: [8, 9, 10, 11] });
    expect(item('die_fuenf:4')).toMatchObject({ guessBoard: true });
    expect(item('die_fuenf:3')).toMatchObject({ guessBoard: false });
    expect(nativeItemId(item('saal:saal_3'))).toBe('saal_3');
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
    expect(itemTiming(items[4], 120, false).dwellMs).not.toBeNull();
  });

  it('maps interstitials onto the next exhibit segment', () => {
    expect(segmentIndexFor(plan, 1)).toBe(1);
    expect(segmentIndexFor(plan, 0)).toBe(0);
    expect(segmentIndexFor(plan, plan.items.length - 1)).toBe(15);
  });

  it('prints every available exhibit and names poster files', () => {
    expect(printableExhibits(exhibition)).toHaveLength(16);
    expect(posterFileName(2026, 7, 'fries', 'quadrat')).toBe('loggerythm-2026-07-fries-quadrat.png');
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
    expect(itemTiming(item('die_fuenf:4'), 120, false).dwellMs).toBeNull();
    expect(itemTiming(item('finissage'), 120, false).dwellMs).toBeNull();
    expect(itemTiming(item('fries'), 120, true)).toEqual({ frameCount: 1, cadenceMs: 200, dwellMs: null, crossfadeMs: 200 });
  });

  it('uses p_i = (i+1)/N and fires cues on the first frame reaching p', () => {
    expect(frameProgress(0, 4)).toBe(0.25);
    expect(frameProgress(3, 4)).toBe(1);
    expect(frameIndexForProgress(0.25, 4)).toBe(0);
    expect(frameIndexForProgress(0.26, 4)).toBe(1);
    expect(frameIndexForProgress(0, 4)).toBe(0);
    const cues = hapticCueFrames(item('jahresuhr'), 12);
    expect(cues.get(11)).toEqual(['click', 'selection']);
    expect(hapticCueFrames(item('selbstportraet'), 12).get(1)).toEqual(['tick']);
    expect(hapticCueFrames(item('die_fuenf:4'), 8)).toEqual(new Map([[7, ['selection']]]));
  });
});

describe('render options', () => {
  const base = { wall: 'pigment', werkschild: true, zahlen: true, name: true, abstrakt: false, locale: 'de', mode: 'story_live', format: 'story' } as const;

  it('adds the countdown step and the guess outcome only where they matter', () => {
    const none = { result: 'none' as const, guessedTrack: null };
    expect(renderOptionsFor(item('die_fuenf:2'), base, none)).toMatchObject({ step: 2 });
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
  it('never taps past the guess board; a guess jumps to the Ohrwurm', () => {
    const board = plan.items.findIndex((entry) => entry.key === 'die_fuenf:4');
    const onBoard = { ...initialStoryState(board) };
    expect(storyReducer(plan, onBoard, { type: 'next' })).toBe(onBoard);
    const guessed = storyReducer(plan, onBoard, { type: 'guess', result: 'correct', guessedTrack: 7 });
    expect(plan.items[guessed.index].key).toBe('ohrwurm');
    expect(guessed.guess).toEqual({ result: 'correct', guessedTrack: 7 });
  });

  it('steps back over interstitials and replays with a new run', () => {
    const afterHall = initialStoryState(2);
    expect(storyReducer(plan, afterHall, { type: 'prev' }).index).toBe(0);
    const replay = storyReducer(plan, { ...afterHall, run: 3, closed: false }, { type: 'replay' });
    expect(replay).toMatchObject({ index: 0, run: 4 });
    expect(() => storyReducer(plan, afterHall, { type: 'jump', index: 99 })).toThrow(/99/);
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
    expect(formatDuration(59 * 60, 'de')).toContain('59');
    expect(editionLabel(exhibition, 'de')).toMatch(/^VORPREMIERE · STAND /);
  });
});
