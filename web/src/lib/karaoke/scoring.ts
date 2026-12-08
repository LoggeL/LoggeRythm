/**
 * SingStar-style vocal pitch scoring engine.
 *
 * Pure TypeScript, zero DOM dependencies, deterministic and fast enough to
 * evaluate on every 60fps animation frame without GC pressure.
 */

import type { KaraokePitchNote } from "@/types";

export const PERFECT_SEMITONE_TOLERANCE = 0.65;
export const GOOD_SEMITONE_TOLERANCE = 1.15;
export const NOTE_COMPLETION_THRESHOLD = 0.55;
export const GOLDEN_NOTE_MULTIPLIER = 2;
export const MAX_SINGSTAR_SCORE = 10_000;

export type PitchHitQuality = "perfect" | "good" | "miss";
export type KaraokeRating = "S" | "A" | "B" | "C";

export interface PitchComparison {
  quality: PitchHitQuality;
  /** Signed semitone delta: positive = sharp (too high), negative = flat (too low). */
  signedError: number;
  /** Non-negative absolute semitone distance. */
  absError: number;
}

export interface KaraokeScoreSnapshot {
  /** Normalized 0..10000 SingStar score. */
  score: number;
  /** 0..1 accuracy over elapsed singable note duration. */
  accuracy: number;
  /** Current consecutive notes hit. */
  combo: number;
  /** Current combo multiplier (1..4). */
  multiplier: number;
  /** Best combo achieved so far. */
  maxCombo: number;
  /** Number of notes completed with >= 55% coverage. */
  notesHit: number;
  /** Total notes passed so far. */
  notesPassed: number;
  /** Total notes in the song. */
  totalNotes: number;
  /** Golden notes completed with >= 55% coverage. */
  goldenHits: number;
  /** Total golden notes in the song. */
  totalGolden: number;
  /** Current letter grade based on score. */
  rating: KaraokeRating;
}

export interface FrameEvaluation {
  activeNoteIndex: number;
  comparison: PitchComparison | null;
  hitNow: boolean;
  goldenNow: boolean;
}

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"] as const;

export function midiToHz(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}

export function hzToMidi(hz: number): number {
  if (!Number.isFinite(hz) || hz <= 0) {
    throw new RangeError(`Frequenz muss positiv sein; erhalten: ${hz}`);
  }
  return 69 + 12 * Math.log2(hz / 440);
}

export function midiToNoteName(midi: number): string {
  const rounded = Math.round(midi);
  const pc = ((rounded % 12) + 12) % 12;
  const octave = Math.floor(rounded / 12) - 1;
  return `${NOTE_NAMES[pc]}${octave}`;
}

export function formatPitchNotePill(midi: number): { noteName: string; cents: number; label: string } {
  const rounded = Math.round(midi);
  const cents = Math.round((midi - rounded) * 100);
  const noteName = midiToNoteName(rounded);
  const sign = cents > 0 ? "+" : "";
  return {
    noteName,
    cents,
    label: `${noteName} ${sign}${cents}¢`,
  };
}

/**
 * Compute semitone error between sung MIDI and reference target MIDI.
 * When `octaveTolerant` is true, folds error into [-6, +6) so baritone and
 * soprano voices match the same melody seamlessly.
 */
export function semitoneError(
  sungMidi: number,
  targetMidi: number,
  octaveTolerant: boolean,
): { signed: number; abs: number } {
  if (!octaveTolerant) {
    const signed = sungMidi - targetMidi;
    return { signed, abs: Math.abs(signed) };
  }
  const signed = ((((sungMidi - targetMidi + 6) % 12) + 12) % 12) - 6;
  return { signed, abs: Math.abs(signed) };
}

export const OCTAVE_SILENCE_RESET_SEC = 2.0;
export const OCTAVE_HYSTERESIS_BAND_ST = 8.5;
export const OCTAVE_HYSTERESIS_FRAMES = 12;

export interface OctaveDisplayState {
  shift: number | null;
  outOfRangeFrames: number;
  outOfRangeDir: -1 | 0 | 1;
  lastVoicedWallSec: number | null;
}

export function createOctaveDisplayState(): OctaveDisplayState {
  return {
    shift: null,
    outOfRangeFrames: 0,
    outOfRangeDir: 0,
    lastVoicedWallSec: null,
  };
}

/**
 * Persistent hysteresis octave shift for PitchHighway display.
 *
 * Unlike per-frame `foldMidiNearTarget`, this initializes `shift` once against
 * the song's `medianMidi` (or after > 2.0s silence) and keeps `sungMidi + shift`
 * fixed across note changes. It only steps by ±12 semitones if the displayed
 * note stays outside `[activeTargetMidi - 8.5, activeTargetMidi + 8.5]` for at
 * least 12 consecutive frames (~200 ms), completely eliminating ±12/±24 st
 * visual teleporting.
 */
export function resolveDisplayOctaveMidi(
  state: OctaveDisplayState,
  sungMidi: number | null,
  activeTargetMidi: number,
  songMedianMidi: number,
  wallSec: number,
  octaveTolerant: boolean,
): number | null {
  if (sungMidi === null || !Number.isFinite(sungMidi)) {
    state.outOfRangeFrames = 0;
    state.outOfRangeDir = 0;
    return null;
  }

  if (!octaveTolerant) {
    state.shift = null;
    state.outOfRangeFrames = 0;
    state.outOfRangeDir = 0;
    state.lastVoicedWallSec = wallSec;
    return sungMidi;
  }

  const silenceReset =
    state.lastVoicedWallSec !== null &&
    (wallSec - state.lastVoicedWallSec > OCTAVE_SILENCE_RESET_SEC ||
      wallSec < state.lastVoicedWallSec - 0.5);

  if (state.shift === null || silenceReset) {
    const anchor =
      Number.isFinite(songMedianMidi) && songMedianMidi > 0 ? songMedianMidi : activeTargetMidi;
    state.shift = Number.isFinite(anchor) ? Math.round((anchor - sungMidi) / 12) * 12 : 0;
    state.outOfRangeFrames = 0;
    state.outOfRangeDir = 0;
  }

  state.lastVoicedWallSec = wallSec;

  let displayMidi = sungMidi + state.shift;

  if (Number.isFinite(activeTargetMidi)) {
    if (displayMidi > activeTargetMidi + OCTAVE_HYSTERESIS_BAND_ST) {
      if (state.outOfRangeDir === -1) {
        state.outOfRangeFrames += 1;
      } else {
        state.outOfRangeDir = -1;
        state.outOfRangeFrames = 1;
      }
      if (state.outOfRangeFrames >= OCTAVE_HYSTERESIS_FRAMES) {
        state.shift -= 12;
        state.outOfRangeFrames = 0;
        state.outOfRangeDir = 0;
        displayMidi = sungMidi + state.shift;
      }
    } else if (displayMidi < activeTargetMidi - OCTAVE_HYSTERESIS_BAND_ST) {
      if (state.outOfRangeDir === 1) {
        state.outOfRangeFrames += 1;
      } else {
        state.outOfRangeDir = 1;
        state.outOfRangeFrames = 1;
      }
      if (state.outOfRangeFrames >= OCTAVE_HYSTERESIS_FRAMES) {
        state.shift += 12;
        state.outOfRangeFrames = 0;
        state.outOfRangeDir = 0;
        displayMidi = sungMidi + state.shift;
      }
    } else {
      state.outOfRangeFrames = 0;
      state.outOfRangeDir = 0;
    }
  }

  return displayMidi;
}

export function classifyPitchHit(
  sungMidi: number,
  targetMidi: number,
  octaveTolerant = true,
): PitchComparison {
  const { signed, abs } = semitoneError(sungMidi, targetMidi, octaveTolerant);
  let quality: PitchHitQuality = "miss";
  if (abs <= PERFECT_SEMITONE_TOLERANCE + 1e-9) {
    quality = "perfect";
  } else if (abs <= GOOD_SEMITONE_TOLERANCE + 1e-9) {
    quality = "good";
  }
  return {
    quality,
    signedError: signed,
    absError: abs,
  };
}

export function comboMultiplier(streak: number): number {
  if (streak >= 12) return 4;
  if (streak >= 6) return 3;
  if (streak >= 3) return 2;
  return 1;
}

export function ratingForScore(score: number): KaraokeRating {
  if (score >= 8500) return "S";
  if (score >= 7000) return "A";
  if (score >= 5000) return "B";
  return "C";
}

export class KaraokeScorer {
  private readonly notes: readonly KaraokePitchNote[];
  private readonly noteDurations: Float64Array;
  private readonly noteHitDuration: Float64Array;
  private readonly noteCreditedDuration: Float64Array;
  private readonly noteResolved: Uint8Array;
  private readonly noteCountedHit: Uint8Array;
  private readonly maxRawPoints: number;
  private readonly totalGolden: number;

  private octaveTolerant: boolean;
  private rawPoints = 0;
  private totalHitDuration = 0;
  private totalElapsedNoteDuration = 0;
  private combo = 0;
  private maxCombo = 0;
  private notesHit = 0;
  private notesPassed = 0;
  private goldenHits = 0;
  private lastEvaluatedTime = -1;

  constructor(
    notes: readonly KaraokePitchNote[],
    options: { octaveTolerant?: boolean } = {},
  ) {
    this.notes = notes;
    this.octaveTolerant = options.octaveTolerant ?? true;
    this.noteDurations = new Float64Array(notes.length);
    this.noteHitDuration = new Float64Array(notes.length);
    this.noteCreditedDuration = new Float64Array(notes.length);
    this.noteResolved = new Uint8Array(notes.length);
    this.noteCountedHit = new Uint8Array(notes.length);

    let maxPoints = 0;
    let golden = 0;
    for (let i = 0; i < notes.length; i += 1) {
      const dur = Math.max(0, notes[i].end - notes[i].start);
      this.noteDurations[i] = dur;
      const gMult = notes[i].golden ? GOLDEN_NOTE_MULTIPLIER : 1;
      if (notes[i].golden) golden += 1;
      // Perfect singer has streak == i when entering note i.
      maxPoints += dur * gMult * comboMultiplier(i);
    }
    this.maxRawPoints = maxPoints;
    this.totalGolden = golden;
  }

  setOctaveTolerant(enabled: boolean): void {
    this.octaveTolerant = enabled;
  }

  getOctaveTolerant(): boolean {
    return this.octaveTolerant;
  }

  reset(): void {
    this.noteHitDuration.fill(0);
    this.noteCreditedDuration.fill(0);
    this.noteResolved.fill(0);
    this.noteCountedHit.fill(0);
    this.rawPoints = 0;
    this.totalHitDuration = 0;
    this.totalElapsedNoteDuration = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.notesHit = 0;
    this.notesPassed = 0;
    this.goldenHits = 0;
    this.lastEvaluatedTime = -1;
  }

  /**
   * Call when the user seeks manually so we don't credit a huge dt jump and
   * so replaying from 0 starts fresh cleanly.
   */
  handleSeek(targetTimeSec: number): void {
    if (targetTimeSec <= 0.15) {
      this.reset();
      return;
    }
    this.lastEvaluatedTime = targetTimeSec;
  }

  /**
   * Find the note index overlapping `timeSec`, or -1 when between notes.
   */
  findActiveNoteIndex(timeSec: number): number {
    let lo = 0;
    let hi = this.notes.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const note = this.notes[mid];
      if (timeSec < note.start) {
        hi = mid - 1;
      } else if (timeSec > note.end) {
        lo = mid + 1;
      } else {
        return mid;
      }
    }
    return -1;
  }

  /**
   * Per-note hit fill coverage in [0, 1] for progressive canvas bar rendering.
   */
  getNoteCoverage(index: number): number {
    if (index < 0 || index >= this.notes.length) return 0;
    const dur = this.noteDurations[index];
    if (dur <= 0) return 0;
    return Math.max(0, Math.min(1, this.noteHitDuration[index] / dur));
  }

  /**
   * Evaluate one animation frame at latency-compensated `songTimeSec`.
   */
  evaluateFrame(
    songTimeSec: number,
    sungMidi: number | null,
    frameDtSec?: number,
  ): FrameEvaluation {
    let dt = frameDtSec;
    if (dt === undefined) {
      if (this.lastEvaluatedTime < 0 || songTimeSec < this.lastEvaluatedTime) {
        dt = 0;
      } else {
        dt = songTimeSec - this.lastEvaluatedTime;
      }
    }
    this.lastEvaluatedTime = songTimeSec;
    // Clamp dt so background tab stalls or pauses never dump artificial time onto one note.
    const safeDt = Math.max(0, Math.min(0.08, dt));

    // Resolve any notes whose end time has passed before checking the current note.
    for (let i = 0; i < this.notes.length; i += 1) {
      if (this.noteResolved[i]) continue;
      if (this.notes[i].end <= songTimeSec) {
        this.resolveNote(i);
      } else if (this.notes[i].start > songTimeSec) {
        break;
      }
    }

    const activeIdx = this.findActiveNoteIndex(songTimeSec);
    if (activeIdx < 0) {
      return {
        activeNoteIndex: -1,
        comparison: null,
        hitNow: false,
        goldenNow: false,
      };
    }

    const note = this.notes[activeIdx];
    const dur = this.noteDurations[activeIdx];
    const remainingBudget = Math.max(0, dur - this.noteCreditedDuration[activeIdx]);
    const stepDt = Math.min(safeDt, remainingBudget);

    if (stepDt > 0) {
      this.noteCreditedDuration[activeIdx] += stepDt;
      this.totalElapsedNoteDuration += stepDt;
    }

    if (sungMidi === null || !Number.isFinite(sungMidi)) {
      return {
        activeNoteIndex: activeIdx,
        comparison: null,
        hitNow: false,
        goldenNow: note.golden,
      };
    }

    const comparison = classifyPitchHit(sungMidi, note.midi, this.octaveTolerant);
    const qualityFactor =
      comparison.quality === "perfect" ? 1.0 : comparison.quality === "good" ? 0.72 : 0;

    if (qualityFactor > 0 && stepDt > 0) {
      const hitDelta = stepDt * qualityFactor;
      const roomForHit = Math.max(0, dur - this.noteHitDuration[activeIdx]);
      const appliedHit = Math.min(hitDelta, roomForHit);
      this.noteHitDuration[activeIdx] += appliedHit;
      this.totalHitDuration += appliedHit;

      const gMult = note.golden ? GOLDEN_NOTE_MULTIPLIER : 1;
      const cMult = comboMultiplier(this.combo);
      this.rawPoints += appliedHit * gMult * cMult;
    }

    return {
      activeNoteIndex: activeIdx,
      comparison,
      hitNow: qualityFactor > 0,
      goldenNow: note.golden,
    };
  }

  /** Resolve any remaining trailing notes when the song ends. */
  finalizeSong(): void {
    for (let i = 0; i < this.notes.length; i += 1) {
      if (!this.noteResolved[i]) {
        this.resolveNote(i);
      }
    }
  }

  private resolveNote(index: number): void {
    this.noteResolved[index] = 1;
    this.notesPassed += 1;
    const coverage = this.getNoteCoverage(index);
    if (coverage >= NOTE_COMPLETION_THRESHOLD) {
      this.noteCountedHit[index] = 1;
      this.notesHit += 1;
      if (this.notes[index].golden) {
        this.goldenHits += 1;
      }
      this.combo += 1;
      if (this.combo > this.maxCombo) {
        this.maxCombo = this.combo;
      }
    } else {
      this.combo = 0;
    }
  }

  getSnapshot(): KaraokeScoreSnapshot {
    const score =
      this.maxRawPoints > 0
        ? Math.min(MAX_SINGSTAR_SCORE, Math.round((this.rawPoints / this.maxRawPoints) * MAX_SINGSTAR_SCORE))
        : 0;
    const accuracy =
      this.totalElapsedNoteDuration > 0
        ? Math.max(0, Math.min(1, this.totalHitDuration / this.totalElapsedNoteDuration))
        : 0;
    return {
      score,
      accuracy,
      combo: this.combo,
      multiplier: comboMultiplier(this.combo),
      maxCombo: this.maxCombo,
      notesHit: this.notesHit,
      notesPassed: this.notesPassed,
      totalNotes: this.notes.length,
      goldenHits: this.goldenHits,
      totalGolden: this.totalGolden,
      rating: ratingForScore(score),
    };
  }
}
