/**
 * Pure layout and colour rules of the TV "Plakat": a two-ink print whose
 * colours come from the cover and whose type is set row by row to fill its
 * column, like a letterpress gig poster. Same rules as `web/src/lib/poster.ts`.
 */
import type { LyricsLine, LyricsWord } from '../api/types';
import type { ArtworkPaletteResult } from '../player/nativeAudioCraft';

export type Rgb = readonly [number, number, number];

export interface PosterInks {
  /** The bright stock the poster is printed on. */
  paper: Rgb;
  /** The one dark ink; always readable on `paper` and vice versa. */
  ink: Rgb;
}

/** Used for covers without any vivid colour (and until the cover is sampled). */
export const BRAND_INKS: PosterInks = { paper: [214, 255, 75], ink: [16, 20, 10] };

/** Well above WCAG AAA: the poster has to be read across a room. */
export const MIN_INK_CONTRAST = 8;

/* ---------------------------------------------------------------- colour -- */

function validateRgb(rgb: Rgb): void {
  if (rgb.length !== 3 || rgb.some((channel) => !Number.isInteger(channel) || channel < 0 || channel > 255)) {
    throw new RangeError(`Poster colour needs three integer channels between 0 and 255, got ${rgb.join(',')}`);
  }
}

/** WCAG relative luminance, calculated in linear sRGB rather than byte space. */
export function relativeLuminance(rgb: Rgb): number {
  validateRgb(rgb);
  const [r, g, b] = rgb.map((channel) => {
    const component = channel / 255;
    return component <= 0.04045 ? component / 12.92 : ((component + 0.055) / 1.055) ** 2.4;
  });
  return r * 0.2126 + g * 0.7152 + b * 0.0722;
}

export function contrastRatio(first: Rgb, second: Rgb): number {
  const a = relativeLuminance(first);
  const b = relativeLuminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

export function rgbToHsl(rgb: Rgb): [number, number, number] {
  validateRgb(rgb);
  const [r, g, b] = rgb.map((channel) => channel / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const lightness = (max + min) / 2;
  if (delta === 0) return [0, 0, lightness];
  let hue = max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  hue = (hue * 60 + 360) % 360;
  return [hue, delta / (1 - Math.abs(2 * lightness - 1)), lightness];
}

export function hslToRgb(hue: number, saturation: number, lightness: number): Rgb {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const secondary = chroma * (1 - Math.abs(((hue / 60) % 2) - 1));
  const offset = lightness - chroma / 2;
  const [r, g, b] = hue < 60 ? [chroma, secondary, 0]
    : hue < 120 ? [secondary, chroma, 0]
      : hue < 180 ? [0, chroma, secondary]
        : hue < 240 ? [0, secondary, chroma]
          : hue < 300 ? [secondary, 0, chroma]
            : [chroma, 0, secondary];
  const byte = (channel: number) => Math.round((channel + offset) * 255);
  return [byte(r), byte(g), byte(b)];
}

export function parseHexColor(value: string): Rgb {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(value);
  if (!match) throw new Error(`Invalid cover colour "${value}": expected #rrggbb`);
  return [parseInt(match[1], 16), parseInt(match[2], 16), parseInt(match[3], 16)];
}

export const cssRgb = (rgb: Rgb): string => `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;

/** `weight` parts of `first`, the rest `second` (like CSS `color-mix`). */
export function mixRgb(first: Rgb, second: Rgb, weight: number): Rgb {
  if (!(weight >= 0 && weight <= 1)) throw new RangeError(`Mix weight must be 0–1, got ${weight}`);
  const channel = (index: 0 | 1 | 2) => Math.round(first[index] * weight + second[index] * (1 - weight));
  return [channel(0), channel(1), channel(2)];
}

/**
 * The colour a human would name the cover by, or null for a cover without any
 * vivid colour. Same thresholds as the web sampler.
 */
export function posterColorFromPalette(palette: ArtworkPaletteResult): Rgb | null {
  for (const hex of [palette.vibrant, palette.darkVibrant, palette.dominant, palette.muted]) {
    if (hex === null) continue;
    const rgb = parseHexColor(hex);
    const [, saturation, lightness] = rgbToHsl(rgb);
    if (saturation >= 0.18 && lightness >= 0.12 && lightness <= 0.92) return rgb;
  }
  return null;
}

export function posterInks(rgb: Rgb | null): PosterInks {
  if (rgb === null) return BRAND_INKS;
  const [hue, saturation] = rgbToHsl(rgb);
  const paperSaturation = Math.min(0.92, Math.max(0.72, saturation));
  const ink = hslToRgb(hue, 0.55, 0.07);
  for (let step = 62; step <= 100; step += 1) {
    const paper = hslToRgb(hue, paperSaturation, step / 100);
    if (contrastRatio(paper, ink) >= MIN_INK_CONTRAST) return { paper, ink };
  }
  throw new Error(`No readable poster inks for cover colour ${rgb.join(',')}`);
}

/** The colours the player draws with, as CSS strings. */
export interface PosterTheme {
  /** Type and filled controls. */
  fg: string;
  /** The stock behind them. */
  bg: string;
  /** Words still waiting to be sung and the unplayed part of the skyline. */
  faint: string;
  /** Secondary text. */
  soft: string;
  /** Resting fill of a focused control. */
  wash: string;
  /** The dark ink in both light modes, for chips that hold dark-theme controls. */
  dark: string;
}

/** Day prints ink on paper, "Licht aus" prints paper on ink. */
export function posterTheme({ paper, ink }: PosterInks, night: boolean): PosterTheme {
  const fg = night ? paper : ink;
  const bg = night ? ink : paper;
  return {
    fg: cssRgb(fg),
    bg: cssRgb(bg),
    faint: cssRgb(mixRgb(fg, bg, 0.3)),
    soft: cssRgb(mixRgb(fg, bg, 0.76)),
    wash: cssRgb(mixRgb(fg, bg, 0.16)),
    dark: cssRgb(ink),
  };
}

/** Index of the entry after `index`, or null at the end of a queue that does not repeat. */
export function nextQueueIndex(index: number, length: number, repeatAll: boolean): number | null {
  if (!Number.isInteger(index) || !Number.isInteger(length) || index < 0 || index >= length) {
    throw new RangeError(`Queue index ${index} is outside a queue of ${length}`);
  }
  if (index + 1 < length) return index + 1;
  return repeatAll && length > 1 ? 0 : null;
}

/* ------------------------------------------------------------------ type -- */

/** Words `[from, to)` set at `size` so the row fills the column. */
export interface PosterRow {
  from: number;
  to: number;
  size: number;
}

export interface FitOptions {
  /** Row height as a multiple of the font size. */
  lineHeight: number;
  maxRows: number;
  /** Upper bound for the font size, so a single short word stays in proportion. */
  maxSize: number;
}

/** Font size at which word widths are measured. */
export const MEASURE_SIZE = 100;

/** Splits the words into `rows` contiguous rows with the narrowest widest row. */
function balancedBreaks(widths: readonly number[], space: number, rows: number): number[] {
  const count = widths.length;
  const prefix = [0];
  for (const width of widths) prefix.push(prefix[prefix.length - 1] + width);
  const rowWidth = (from: number, to: number) => prefix[to] - prefix[from] + space * (to - from - 1);

  const best = Array.from({ length: rows + 1 }, () => new Array<number>(count + 1).fill(Infinity));
  const cut = Array.from({ length: rows + 1 }, () => new Array<number>(count + 1).fill(0));
  best[0][0] = 0;
  for (let row = 1; row <= rows; row += 1) {
    for (let to = row; to <= count; to += 1) {
      for (let from = row - 1; from < to; from += 1) {
        const widest = Math.max(best[row - 1][from], rowWidth(from, to));
        if (widest < best[row][to]) {
          best[row][to] = widest;
          cut[row][to] = from;
        }
      }
    }
  }
  const breaks = [count];
  for (let row = rows, to = count; row > 0; row -= 1) {
    to = cut[row][to];
    breaks.unshift(to);
  }
  return breaks;
}

/**
 * Chooses how many rows to use and the size of each so the block covers as much
 * of the box as possible. `widths` and `space` are measured at MEASURE_SIZE.
 * An empty result means there is no box yet.
 */
export function fitPosterRows(
  widths: readonly number[],
  space: number,
  box: { width: number; height: number },
  { lineHeight, maxRows, maxSize }: FitOptions,
): PosterRow[] {
  if (!widths.length || box.width <= 0 || box.height <= 0) return [];
  let chosen: PosterRow[] = [];
  let chosenArea = 0;
  for (let rows = 1; rows <= Math.min(maxRows, widths.length); rows += 1) {
    const breaks = balancedBreaks(widths, space, rows);
    const set = breaks.slice(1).map((to, i) => {
      const from = breaks[i];
      let natural = space * (to - from - 1);
      for (let w = from; w < to; w += 1) natural += widths[w];
      if (!(natural > 0)) throw new RangeError('Poster row without a measurable width');
      return { from, to, natural, size: Math.min(maxSize, (box.width / natural) * MEASURE_SIZE) };
    });
    const height = set.reduce((sum, row) => sum + row.size * lineHeight, 0);
    const shrink = Math.min(1, box.height / height);
    const area = set.reduce((sum, row) => {
      const size = row.size * shrink;
      return sum + (row.natural / MEASURE_SIZE) * size * size * lineHeight;
    }, 0);
    // More rows have to earn their place, so equal results keep the calmer one.
    if (area > chosenArea * 1.02) {
      chosenArea = area;
      chosen = set.map(({ from, to, size }) => ({ from, to, size: Math.floor(size * shrink * 100) / 100 }));
    }
  }
  return chosen;
}

/* ---------------------------------------------------------------- lyrics -- */

export interface PosterWord {
  text: string;
  /** Word timing when the transcription carries it, otherwise null. */
  timing: { t: number; end: number } | null;
}

/** Provider texts carry invisible characters that would set as words of no width. */
const INVISIBLE = /[\u200B-\u200D\u2060\uFEFF]/g;

export function posterWords(line: LyricsLine): PosterWord[] {
  const visible = (text: string) => text.replace(INVISIBLE, '').trim();
  const timed = (line.words ?? [])
    .map((word) => ({ text: visible(word.text), timing: { t: word.t, end: word.end } }))
    .filter((word) => word.text);
  if (timed.length) return timed;
  const words = line.text.split(/\s+/).map(visible).filter(Boolean);
  return (words.length ? words : ['♪']).map((text) => ({ text, timing: null }));
}

/** How much of `word` has been sung at `currentTime`, 0–1. */
export function wordProgress(word: Pick<LyricsWord, 't' | 'end'>, currentTime: number): number {
  if (!Number.isFinite(currentTime) || !Number.isFinite(word.t) || !Number.isFinite(word.end)) {
    throw new RangeError(`Invalid word timing: t=${word.t} end=${word.end} at ${currentTime}`);
  }
  if (currentTime <= word.t) return 0;
  const span = word.end - word.t;
  if (span <= 0.001 || currentTime >= word.end) return 1;
  return (currentTime - word.t) / span;
}

/**
 * When the singing of `line` ends: 0 before the first line, null when a sung
 * line carries no word timings, so nobody knows.
 */
export function sungUntil(line: LyricsLine | null): number | null {
  if (!line) return 0;
  if (line.words?.length) return line.words[line.words.length - 1].end;
  return line.text.trim() ? null : line.t;
}

export const COUNT_IN_SEC = 3;
/** Shorter breaks need no count-in. */
const COUNT_IN_MIN_GAP_SEC = 6;

/**
 * Lit dots (1–3) of the count-in before the next line, or null. `sungUntilSec`
 * is when the singing before it ended; null when that is unknown, and then there
 * is no count-in rather than a guessed one.
 */
export function countInDots(
  currentTime: number,
  nextStart: number | null,
  sungUntilSec: number | null,
): number | null {
  if (nextStart === null || sungUntilSec === null || nextStart - sungUntilSec < COUNT_IN_MIN_GAP_SEC) return null;
  const remaining = nextStart - currentTime;
  if (remaining <= 0 || remaining > COUNT_IN_SEC) return null;
  return COUNT_IN_SEC + 1 - Math.ceil(remaining);
}
