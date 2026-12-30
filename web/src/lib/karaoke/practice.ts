import type { LyricsLine } from "@/types";
import { singingStrings } from "./singingStrings";

export interface PracticePhrase {
  /** Original lyrics index, even for an out-of-order provider timestamp. */
  index: number;
  start: number;
  end: number;
  text: string;
}

export interface PracticeRange {
  first: PracticePhrase;
  last: PracticePhrase;
  start: number;
  end: number;
}

/** An instrumental marker can bound a preceding line but is never a practice target. */
export function timedPhrases(lines: readonly LyricsLine[], duration: number): PracticePhrase[] {
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new RangeError(singingStrings.practice.noDuration);
  }
  const timed = lines.map((line, index) => {
    const words = line.words;
    const start = words?.length ? words[0].t : line.t;
    const end = words?.length ? words[words.length - 1].end : undefined;
    if (!Number.isFinite(start) || (end !== undefined && !Number.isFinite(end))) {
      throw new RangeError(singingStrings.practice.invalidLineTime(index + 1));
    }
    return { index, text: line.text.trim(), start: Math.max(0, start), end };
  }).sort((a, b) => a.start - b.start);
  const phrases: PracticePhrase[] = [];
  for (let i = 0; i < timed.length; i++) {
    const { index, text, start, end } = timed[i];
    if (!text || /^[♫♪♬\s]+$/u.test(text) || start >= duration) continue;
    // Untimed words inherit the interval of their synchronized parent line.
    let next = i + 1;
    while (next < timed.length && timed[next].start === start) next++;
    const stop = end !== undefined && end > start ? end : timed[next]?.start ?? duration;
    phrases.push({ index, text, start, end: Math.min(duration, stop) });
  }
  return phrases;
}

export function selectRange(phrases: readonly PracticePhrase[], from: number, to: number): PracticeRange {
  const first = phrases[Math.min(from, to)];
  const last = phrases[Math.max(from, to)];
  if (!first || !last) throw new RangeError(singingStrings.practice.linesGone);
  const end = Math.max(...phrases.slice(Math.min(from, to), Math.max(from, to) + 1).map(p => p.end));
  return { first, last, start: first.start, end };
}

/** Pick the next line during a break, or the last line after the final phrase. */
export function practiceStart(phrases: readonly PracticePhrase[], time: number): number {
  if (!phrases.length || !Number.isFinite(time)) throw new RangeError(singingStrings.practice.invalidPosition);
  const index = phrases.findIndex(phrase => phrase.end > time);
  return index < 0 ? phrases.length - 1 : index;
}

/** A scorecard suggestion refers to the original lyric index, not its position after sorting. */
export function practiceSelection(
  phrases: readonly PracticePhrase[],
  time: number,
  active: PracticeRange | undefined,
  suggestedLine?: number,
) {
  if (suggestedLine === undefined && !active) {
    const from = practiceStart(phrases, time);
    return { from, to: Math.min(phrases.length - 1, from + 1) };
  }
  const first = suggestedLine ?? active?.first.index;
  const last = suggestedLine ?? active?.last.index;
  const from = phrases.findIndex(phrase => phrase.index === first);
  const to = phrases.findIndex(phrase => phrase.index === last);
  if (from < 0 || to < from) throw new RangeError(singingStrings.practice.linesOutside);
  return { from, to };
}

export interface PracticeResult {
  count: number;
  best: number | null;
  recent: (number | null)[];
}

export function recordAttempt(previous: PracticeResult, accuracy: number | null): PracticeResult {
  if (accuracy !== null && (!Number.isFinite(accuracy) || accuracy < 0 || accuracy > 1)) {
    throw new RangeError(singingStrings.practice.invalidAccuracy);
  }
  return {
    count: previous.count + 1,
    best: accuracy === null ? previous.best : Math.max(accuracy, previous.best ?? 0),
    recent: [...previous.recent.slice(-2), accuracy],
  };
}
