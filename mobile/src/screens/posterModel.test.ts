import { describe, expect, it } from 'vitest';
import {
  BRAND_INKS,
  MIN_INK_CONTRAST,
  contrastRatio,
  countInDots,
  fitPosterRows,
  mixRgb,
  nextQueueIndex,
  parseHexColor,
  posterColorFromPalette,
  posterInks,
  posterTheme,
  posterWords,
  sungUntil,
  wordProgress,
} from './posterModel';

const palette = {
  vibrant: null,
  darkVibrant: null,
  muted: null,
  darkMuted: null,
  dominant: '#202020',
};

describe('posterModel colours', () => {
  it('keeps the brand inks for covers without a vivid colour', () => {
    expect(posterColorFromPalette(palette)).toBeNull();
    expect(posterInks(null)).toBe(BRAND_INKS);
  });

  it('takes the first vivid swatch and skips grey ones', () => {
    expect(posterColorFromPalette({ ...palette, vibrant: '#808080', darkVibrant: '#c02040' })).toEqual([192, 32, 64]);
    expect(posterColorFromPalette({ ...palette, vibrant: '#3366ff', darkVibrant: '#c02040' })).toEqual([51, 102, 255]);
  });

  it('mixes readable inks for any cover hue', () => {
    for (const hex of ['#ff0000', '#0000ff', '#00ff00', '#7a2d8c', '#e0c020', '#101080']) {
      const { paper, ink } = posterInks(parseHexColor(hex));
      expect(contrastRatio(paper, ink)).toBeGreaterThanOrEqual(MIN_INK_CONTRAST);
    }
  });

  it('rejects malformed colours and mix weights instead of guessing', () => {
    expect(() => parseHexColor('red')).toThrow('expected #rrggbb');
    expect(() => posterColorFromPalette({ ...palette, vibrant: '#fff' })).toThrow('expected #rrggbb');
    expect(() => mixRgb([0, 0, 0], [255, 255, 255], 2)).toThrow('Mix weight');
    expect(mixRgb([0, 0, 0], [200, 100, 50], 0.5)).toEqual([100, 50, 25]);
  });
});

describe('posterModel theme and queue', () => {
  it('swaps ink and paper for night mode and keeps the dark chip ink', () => {
    const day = posterTheme(BRAND_INKS, false);
    const night = posterTheme(BRAND_INKS, true);
    expect([day.fg, day.bg]).toEqual([night.bg, night.fg]);
    expect(day.dark).toBe('rgb(16, 20, 10)');
    expect(night.dark).toBe(day.dark);
  });

  it('names the next entry only when there is one', () => {
    expect(nextQueueIndex(0, 3, false)).toBe(1);
    expect(nextQueueIndex(2, 3, false)).toBeNull();
    expect(nextQueueIndex(2, 3, true)).toBe(0);
    expect(nextQueueIndex(0, 1, true)).toBeNull();
    expect(() => nextQueueIndex(3, 3, false)).toThrow('outside a queue');
  });
});

describe('posterModel type setting', () => {
  const options = { lineHeight: 1, maxRows: 4, maxSize: 1000 };

  it('fills the box with as many rows as pay off', () => {
    // Four equal words (width 200 at size 100): two rows of two beat one row of four.
    const rows = fitPosterRows([200, 200, 200, 200], 0, { width: 400, height: 200 }, options);
    expect(rows.map(({ from, to }) => [from, to])).toEqual([[0, 2], [2, 4]]);
    for (const row of rows) expect(row.size).toBe(100);
    const wide = fitPosterRows([200, 200, 200, 200], 0, { width: 800, height: 100 }, options);
    expect(wide.map(({ from, to }) => [from, to])).toEqual([[0, 4]]);
  });

  it('never exceeds the box height or the size cap', () => {
    const [row] = fitPosterRows([100], 0, { width: 1000, height: 50 }, { ...options, maxSize: 200 });
    expect(row.size).toBeLessThanOrEqual(50);
  });

  it('sets nothing without a box and refuses unmeasured words', () => {
    expect(fitPosterRows([100], 10, { width: 0, height: 100 }, options)).toEqual([]);
    expect(() => fitPosterRows([0], 0, { width: 10, height: 10 }, options)).toThrow('measurable');
  });
});

describe('posterModel lyrics', () => {
  it('splits a line into words and keeps word timings', () => {
    expect(posterWords({ t: 1, text: 'one  two' })).toEqual([
      { text: 'one', timing: null },
      { text: 'two', timing: null },
    ]);
    expect(posterWords({ t: 1, text: 'one', words: [{ t: 1, end: 2, text: ' one ' }] })).toEqual([
      { text: 'one', timing: { t: 1, end: 2 } },
    ]);
    expect(posterWords({ t: 1, text: '  ' })).toEqual([{ text: '♪', timing: null }]);
    expect(posterWords({ t: 1, text: 'one \u200B' })).toEqual([{ text: 'one', timing: null }]);
  });

  it('reports sung progress per word', () => {
    const word = { t: 10, end: 12 };
    expect(wordProgress(word, 9)).toBe(0);
    expect(wordProgress(word, 11)).toBe(0.5);
    expect(wordProgress(word, 13)).toBe(1);
    expect(() => wordProgress(word, Number.NaN)).toThrow('Invalid word timing');
  });

  it('counts in only after a long, known break', () => {
    expect(sungUntil(null)).toBe(0);
    expect(sungUntil({ t: 5, text: 'sung' })).toBeNull();
    expect(sungUntil({ t: 5, text: '' })).toBe(5);
    expect(countInDots(7.5, 10, 0)).toBe(1);
    expect(countInDots(9.5, 10, 0)).toBe(3);
    expect(countInDots(6, 10, 0)).toBeNull();
    expect(countInDots(9, 10, 6)).toBeNull();
    expect(countInDots(9, 10, null)).toBeNull();
  });
});
