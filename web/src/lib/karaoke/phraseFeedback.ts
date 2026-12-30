import type { KaraokeLyricsData, KaraokePitchData, KaraokePitchNote } from "@/types";
import { timedPhrases, type PracticePhrase } from "./practice";
import { type KaraokeScorer, midiToNoteName, NOTE_COMPLETION_THRESHOLD } from "./scoring";
import { singingStrings } from "./singingStrings";

interface ScoredPhrase extends PracticePhrase {
  percent: number;
}

export interface PhraseFeedback {
  best: ScoredPhrase | null;
  practice: (ScoredPhrase & { tip: string }) | null;
}

function practiceTip(note: KaraokePitchNote, rap: boolean): string {
  const { tips } = singingStrings;
  const words = note.text?.trim();
  if (rap) return words ? tips.speakWords(words) : tips.speakSyllables;
  const target = midiToNoteName(note.midi);
  if (note.end - note.start >= 0.5) return words ? tips.holdAt(target, words) : tips.hold(target);
  return words ? tips.hitAt(target, words) : tips.hit(target);
}

/**
 * Score each lyric using the same hit time / evaluated time ratio as the live HUD.
 * A note crossing two lines belongs only to the one it overlaps most. Skipping a
 * section or muting the mic must never turn it into a practice recommendation.
 */
export function getPhraseFeedback(
  lyrics: KaraokeLyricsData,
  pitch: KaraokePitchData,
  duration: number,
  scorer: KaraokeScorer,
): PhraseFeedback | null {
  const { notes } = pitch;
  const snapshot = scorer.getSnapshot();
  if (notes.length !== snapshot.totalNotes) {
    throw new Error(singingStrings.tips.notesMismatch);
  }
  if (!lyrics.synced || !lyrics.lines.length || !notes.length || snapshot.accuracy === 0) {
    return null;
  }
  const rows = timedPhrases(lyrics.lines, duration).map((phrase) => ({
    phrase,
    duration: 0,
    evaluated: 0,
    hits: 0,
    biggestMiss: 0,
    targetIndex: -1,
  }));
  let first = 0;
  for (const [index, note] of notes.entries()) {
    while (first < rows.length && rows[first].phrase.end <= note.start) first++;
    let bestOverlap = 0;
    let row: (typeof rows)[number] | undefined;
    for (let i = first; i < rows.length && rows[i].phrase.start < note.end; i++) {
      const { start, end } = rows[i].phrase;
      const overlap = Math.min(end, note.end) - Math.max(start, note.start);
      if (overlap > bestOverlap) {
        row = rows[i];
        bestOverlap = overlap;
      }
    }
    if (!row) continue; // Outside the timed lyrics, e.g. a backing vocal.
    const noteDuration = note.end - note.start;
    const evaluated = scorer.getNoteCreditedDuration(index);
    const hits = scorer.getNoteCoverage(index) * noteDuration;
    row.duration += noteDuration;
    row.evaluated += evaluated;
    row.hits += hits;
    if (evaluated - hits > row.biggestMiss) {
      row.biggestMiss = evaluated - hits;
      row.targetIndex = index;
    }
  }

  // Avoid ranking a few isolated frames or a line the singer mostly skipped.
  const measured = rows.filter((row) => row.evaluated >= 0.35 && row.evaluated >= row.duration / 2);
  if (measured.length < 2) return null;
  const ranked = measured.map(({ phrase, evaluated, hits, targetIndex }) => ({
    ...phrase,
    percent: Math.round((100 * hits) / evaluated),
    targetIndex,
  })).sort((a, b) => b.percent - a.percent);
  const firstLine = ranked[0];
  const lastLine = ranked[ranked.length - 1];
  // If the displayed percentages tie, don't present two identical scores as
  // contrasting results. Offer another pass only when there is room to improve.
  const best = firstLine.percent / 100 >= NOTE_COMPLETION_THRESHOLD ? firstLine : null;
  const practice =
    lastLine.percent < 90 && (!best || firstLine.percent !== lastLine.percent)
      ? {
          ...lastLine,
          tip: practiceTip(notes[lastLine.targetIndex], scorer.isNoteRap(lastLine.targetIndex)),
        }
      : null;
  return { best, practice };
}
