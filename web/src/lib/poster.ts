/**
 * Pure layout and colour rules of the fullscreen "Plakat": a two-ink print
 * whose colours come from the cover and whose type is set row by row to fill
 * its column, like a letterpress gig poster.
 */

import { contrastRatio, hslToRgb, rgbToHsl, type Rgb } from "./fullscreenTheme";
import type { LyricsLine, LyricsWord } from "../types";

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

export function posterInks(rgb: Rgb | null): PosterInks {
  if (rgb === null) return BRAND_INKS;
  const [hue, saturation] = rgbToHsl(rgb);
  const paperSaturation = Math.min(0.92, Math.max(0.72, saturation));
  const ink = hslToRgb(hue, 0.55, 0.07);
  for (let step = 62; step <= 100; step += 1) {
    const paper = hslToRgb(hue, paperSaturation, step / 100);
    if (contrastRatio(paper, ink) >= MIN_INK_CONTRAST) return { paper, ink };
  }
  throw new Error(`Für die Cover-Farbe ${rgb.join(",")} ließ sich kein lesbares Plakat mischen.`);
}

export const cssRgb = (rgb: Rgb): string => `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;

/* ------------------------------------------------------------------ type -- */

/** Words `[from, to)` set at `size` px so the row fills the column. */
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

/** Width at which word measurements are taken. */
export const MEASURE_SIZE = 100;

/** Splits the words into `rows` contiguous rows with the narrowest widest row. */
function balancedBreaks(widths: readonly number[], space: number, rows: number): number[] {
  const count = widths.length;
  const prefix = [0];
  for (const width of widths) prefix.push(prefix[prefix.length - 1] + width);
  const rowWidth = (from: number, to: number) => prefix[to] - prefix[from] + space * (to - from - 1);

  const best: number[][] = Array.from({ length: rows + 1 }, () => new Array(count + 1).fill(Infinity));
  const cut: number[][] = Array.from({ length: rows + 1 }, () => new Array(count + 1).fill(0));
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
      if (!(natural > 0)) throw new RangeError("Plakatzeile ohne messbare Breite.");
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

/** Keep an apostrophe or punctuation token attached when it is attached
 * in the actual line. Keep separate word timings in scripts without spaces. */
export function displayWords(line: LyricsLine): LyricsWord[] {
  const words = (line.words ?? []).map((w) => ({ ...w, text: w.text.trim() })).filter((w) => w.text);
  if (words.length < 2 || !words.some((w) => /^\p{P}+$/u.test(w.text))) return words;
  const original = line.text.trim().split(/\s+/);
  if (original.join("") !== words.map((w) => w.text).join("")) return words;
  const grouped: LyricsWord[] = [];
  let index = 0;
  for (const text of original) {
    const first = index;
    let length = 0;
    while (length < text.length && index < words.length) length += words[index++].text.length;
    if (length !== text.length) return words;
    const tokens = words.slice(first, index);
    if (tokens.filter((w) => /[\p{L}\p{N}]/u.test(w.text)).length > 1) grouped.push(...tokens);
    else grouped.push({ text, t: words[first].t, end: words[index - 1].end });
  }
  return grouped;
}

export function posterWords(line: LyricsLine): PosterWord[] {
  if (line.words?.length) {
    return displayWords(line).map((word) => ({ text: word.text, timing: { t: word.t, end: word.end } }));
  }
  const words = line.text.split(/\s+/).filter(Boolean);
  return (words.length ? words : ["♪"]).map((text) => ({ text, timing: null }));
}

/** Heard words may start a line this much before its provider timestamp. */
const MAX_EARLY_START_SEC = 1;

/** When `line` takes over: its timestamp, or just before it if the first word is already sung. */
export function lineStartsAt(line: LyricsLine): number {
  if (!line.words?.length) return line.t;
  return Math.max(line.t - MAX_EARLY_START_SEC, Math.min(line.t, line.words[0].t));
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
 * Lit dots (1–3) of the count-in before the next line, or null. `sungUntil` is
 * when the singing before it ended; null when that is unknown, and then there
 * is no count-in rather than a guessed one.
 */
export function countInDots(currentTime: number, nextStart: number | null, sungUntil: number | null): number | null {
  if (nextStart === null || sungUntil === null || nextStart - sungUntil < COUNT_IN_MIN_GAP_SEC) return null;
  const remaining = nextStart - currentTime;
  if (remaining <= 0 || remaining > COUNT_IN_SEC) return null;
  return COUNT_IN_SEC + 1 - Math.ceil(remaining);
}

/* ---------------------------------------------------------------- raster -- */

/**
 * Strength of the bass ripple at `distance` (0 centre … 1 corner). `history`
 * holds the latest levels, newest first; the wave travels outwards through it.
 */
export function rippleAt(history: readonly number[], distance: number): number {
  if (!history.length) return 0;
  const clamped = Math.max(0, Math.min(1, distance));
  const level = history[Math.min(history.length - 1, Math.round(clamped * (history.length - 1)))];
  return level * (1 - clamped * 0.45);
}

/** Deterministic horizontal position in [14%, 85%] derived from a reaction ID. */
export function reactionLeftPct(reactionId: string): number {
  let hash = 0;
  for (let i = 0; i < reactionId.length; i++) {
    hash = (hash * 31 + reactionId.charCodeAt(i)) >>> 0;
  }
  return 14 + (hash % 72);
}
