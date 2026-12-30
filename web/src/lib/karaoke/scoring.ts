/**
 * SingStar-style vocal pitch scoring engine.
 *
 * Pure TypeScript, zero DOM dependencies, deterministic and fast enough to
 * evaluate on every 60fps animation frame without GC pressure.
 */

import type { KaraokePitchNote } from "@/types";
import { singingStrings } from "./singingStrings";

export const PERFECT_SEMITONE_TOLERANCE = 0.65;
export const GOOD_SEMITONE_TOLERANCE = 1.15;
export const NOTE_COMPLETION_THRESHOLD = 0.55;
export const GOLDEN_NOTE_MULTIPLIER = 2;
export const MAX_SINGSTAR_SCORE = 10_000;
export const RAP_PERCUSSIVE_RMS = 0.012;
export const RAP_NOISE_FLOOR_MULT = 2.5;

// Exact 1:1 parity constants with `api/app/services/karaoke/pitch.py::classify_rap_notes`.
export const RAP_WINDOW_S = 3.5;
export const RAP_MIN_NEIGHBORS = 4;
export const RAP_MAX_NOTE_DUR_S = 0.36;
export const RAP_MEDIAN_DUR_S = 0.20;
export const RAP_MAX_NEIGHBOR_DUR_S = 0.48;
export const RAP_SHORT_DUR_S = 0.22;
export const RAP_MIN_SHORT_FRAC = 0.60;
export const RAP_BRIDGE_GAP_S = 1.5;
export const RAP_MIN_RUN = 4;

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
  /** Spoken/rap notes completed with >= 55% coverage. */
  rapNotesHit: number;
  /** Spoken/rap notes passed so far. */
  rapNotesPassed: number;
  /** Total spoken/rap notes in the song. */
  totalRapNotes: number;
  /** Melodic notes completed with >= 55% coverage. */
  melodicNotesHit: number;
  /** Melodic notes passed so far. */
  melodicNotesPassed: number;
  /** Total melodic notes in the song. */
  totalMelodicNotes: number;
  /** 0..1 accuracy over elapsed rap note duration. */
  rapAccuracy: number;
  /** 0..1 accuracy over elapsed melodic note duration. */
  melodicAccuracy: number;
  /** Current letter grade based on score. */
  rating: KaraokeRating;
}

export interface FrameEvaluation {
  activeNoteIndex: number;
  comparison: PitchComparison | null;
  hitNow: boolean;
  goldenNow: boolean;
  rapNow: boolean;
}

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"] as const;

export function midiToHz(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}

export function hzToMidi(hz: number): number {
  if (!Number.isFinite(hz) || hz <= 0) {
    throw new RangeError(`The frequency must be positive; got ${hz}`);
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
  activeTargetMidi: number | null,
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
      activeTargetMidi !== null && Number.isFinite(activeTargetMidi) && activeTargetMidi > 0
        ? activeTargetMidi
        : songMedianMidi;
    state.shift = Number.isFinite(anchor) ? Math.round((anchor - sungMidi) / 12) * 12 : 0;
    state.outOfRangeFrames = 0;
    state.outOfRangeDir = 0;
  }

  state.lastVoicedWallSec = wallSec;

  let displayMidi = sungMidi + state.shift;

  if (activeTargetMidi !== null && Number.isFinite(activeTargetMidi)) {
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

/**
 * Deterministic SingStar/UltraStar Rap-Note fallback classifier matching
 * `api/app/services/karaoke/pitch.py::classify_rap_notes` 1:1.
 *
 * Used automatically when a cached HomeBox v2 `pitch.json` omits explicit
 * boolean `rap` fields on its notes.
 */
export function classifyRapNotes(notes: readonly KaraokePitchNote[]): boolean[] {
  const n = notes.length;
  if (n < RAP_MIN_RUN) {
    return new Array<boolean>(n).fill(false);
  }

  const mids = new Float64Array(n);
  const durs = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    mids[i] = 0.5 * (notes[i].start + notes[i].end);
    durs[i] = Math.max(0, notes[i].end - notes[i].start);
  }

  const raw = new Array<boolean>(n).fill(false);
  let left = 0;
  let right = 0;
  for (let i = 0; i < n; i += 1) {
    const mid = mids[i];
    while (left < n && mid - mids[left] > RAP_WINDOW_S) left += 1;
    while (right < n && mids[right] - mid <= RAP_WINDOW_S) right += 1;

    if (durs[i] >= RAP_MAX_NOTE_DUR_S || notes[i].golden) continue;
    const count = right - left;
    if (count < RAP_MIN_NEIGHBORS) continue;

    const winDurs = new Array<number>(count);
    let shortCount = 0;
    for (let j = left; j < right; j += 1) {
      const d = durs[j];
      winDurs[j - left] = d;
      if (d <= RAP_SHORT_DUR_S) shortCount += 1;
    }
    winDurs.sort((a, b) => a - b);
    const med = winDurs[count >> 1]; // Exact upper-middle index matching Python `sorted[len // 2]`
    const maxD = winDurs[count - 1];
    const shortFrac = shortCount / count;

    if (med <= RAP_MEDIAN_DUR_S && maxD < RAP_MAX_NEIGHBOR_DUR_S && shortFrac >= RAP_MIN_SHORT_FRAC) {
      raw[i] = true;
    }
  }

  // Bridge isolated 1-note gaps inside a rapid rap phrase.
  const out = raw.slice();
  for (let i = 1; i <= n - 2; i += 1) {
    if (
      !out[i] &&
      out[i - 1] &&
      out[i + 1] &&
      durs[i] < RAP_MAX_NOTE_DUR_S &&
      !notes[i].golden &&
      notes[i + 1].start - notes[i - 1].end <= RAP_BRIDGE_GAP_S
    ) {
      out[i] = true;
    }
  }

  // Clear isolated runs shorter than RAP_MIN_RUN (4) consecutive rap notes.
  let runStart = -1;
  for (let i = 0; i <= n; i += 1) {
    if (i < n && out[i]) {
      if (runStart < 0) runStart = i;
    } else if (runStart >= 0) {
      if (i - runStart < RAP_MIN_RUN) {
        for (let k = runStart; k < i; k += 1) {
          out[k] = false;
        }
      }
      runStart = -1;
    }
  }

  return out;
}

/**
 * Resolve per-note rap flags: respects explicit server boolean `note.rap` labels
 * when present (`typeof note.rap === "boolean"`), and falls back to 1:1 parity
 * `classifyRapNotes` for older cached v2 `pitch.json` payloads where `rap` is null/omitted.
 */
export function resolveNoteRapFlags(notes: readonly KaraokePitchNote[]): boolean[] {
  const hasExplicit = notes.some((note) => typeof note.rap === "boolean");
  if (hasExplicit) {
    return notes.map((note) => note.rap === true);
  }
  return classifyRapNotes(notes);
}

export class KaraokeScorer {
  private readonly notes: readonly KaraokePitchNote[];
  private readonly noteIsRap: Uint8Array;
  private readonly noteDurations: Float64Array;
  private readonly noteHitDuration: Float64Array;
  private readonly noteCreditedDuration: Float64Array;
  private readonly noteResolved: Uint8Array;
  private readonly noteCountedHit: Uint8Array;
  private readonly maxRawPoints: number;
  private readonly totalGolden: number;
  private readonly totalRapNotes: number;
  private readonly totalMelodicNotes: number;

  private octaveTolerant: boolean;
  private rawPoints = 0;
  private totalHitDuration = 0;
  private totalElapsedNoteDuration = 0;
  private totalRapHitDuration = 0;
  private totalRapElapsedDuration = 0;
  private totalMelodicHitDuration = 0;
  private totalMelodicElapsedDuration = 0;
  private combo = 0;
  private maxCombo = 0;
  private notesHit = 0;
  private notesPassed = 0;
  private goldenHits = 0;
  private rapNotesHit = 0;
  private rapNotesPassed = 0;
  private melodicNotesHit = 0;
  private melodicNotesPassed = 0;
  private lastEvaluatedTime = -1;

  constructor(
    notes: readonly KaraokePitchNote[],
    options: { octaveTolerant?: boolean } = {},
  ) {
    this.notes = notes;
    this.octaveTolerant = options.octaveTolerant ?? true;
    const rapFlags = resolveNoteRapFlags(notes);
    this.noteIsRap = Uint8Array.from(rapFlags, (flag) => (flag ? 1 : 0));
    this.noteDurations = new Float64Array(notes.length);
    this.noteHitDuration = new Float64Array(notes.length);
    this.noteCreditedDuration = new Float64Array(notes.length);
    this.noteResolved = new Uint8Array(notes.length);
    this.noteCountedHit = new Uint8Array(notes.length);

    let maxPoints = 0;
    let golden = 0;
    let rapCount = 0;
    for (let i = 0; i < notes.length; i += 1) {
      const dur = Math.max(0, notes[i].end - notes[i].start);
      this.noteDurations[i] = dur;
      const isRap = this.noteIsRap[i] === 1;
      if (isRap) rapCount += 1;
      const gMult = !isRap && notes[i].golden ? GOLDEN_NOTE_MULTIPLIER : 1;
      if (!isRap && notes[i].golden) golden += 1;
      // Perfect singer has streak == i when entering note i.
      maxPoints += dur * gMult * comboMultiplier(i);
    }
    this.maxRawPoints = maxPoints;
    this.totalGolden = golden;
    this.totalRapNotes = rapCount;
    this.totalMelodicNotes = notes.length - rapCount;
  }

  isNoteRap(index: number): boolean {
    if (index < 0 || index >= this.noteIsRap.length) return false;
    return this.noteIsRap[index] === 1;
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
    this.totalRapHitDuration = 0;
    this.totalRapElapsedDuration = 0;
    this.totalMelodicHitDuration = 0;
    this.totalMelodicElapsedDuration = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.notesHit = 0;
    this.notesPassed = 0;
    this.goldenHits = 0;
    this.rapNotesHit = 0;
    this.rapNotesPassed = 0;
    this.melodicNotesHit = 0;
    this.melodicNotesPassed = 0;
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

  /** Seconds actually evaluated, including misses but excluding skipped or unplayed sections. */
  getNoteCreditedDuration(index: number): number {
    if (!Number.isInteger(index) || index < 0 || index >= this.notes.length) {
      throw new RangeError(singingStrings.invalidNoteIndex(index));
    }
    return this.noteCreditedDuration[index];
  }

  /**
   * Evaluate one animation frame at latency-compensated `songTimeSec`.
   * Melodic notes enforce strict SingStar pitch tolerance (`±0.65 / ±1.15 st`),
   * while `rap` notes reward vocal timing & percussive consonant presence
   * (`midi !== null` -> 1.0 perfect; `sungRms >= max(0.012, noiseRms * 2.5)` -> 0.80 good).
   */
  evaluateFrame(
    songTimeSec: number,
    sungMidi: number | null,
    frameDtSec?: number,
    sungRms?: number,
    noiseRms?: number,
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
        rapNow: false,
      };
    }

    const note = this.notes[activeIdx];
    const isRap = this.noteIsRap[activeIdx] === 1;
    const isGolden = !isRap && note.golden;
    const dur = this.noteDurations[activeIdx];
    const remainingBudget = Math.max(0, dur - this.noteCreditedDuration[activeIdx]);
    const stepDt = Math.min(safeDt, remainingBudget);

    if (stepDt > 0) {
      this.noteCreditedDuration[activeIdx] += stepDt;
      this.totalElapsedNoteDuration += stepDt;
      if (isRap) {
        this.totalRapElapsedDuration += stepDt;
      } else {
        this.totalMelodicElapsedDuration += stepDt;
      }
    }

    let comparison: PitchComparison | null = null;
    let qualityFactor = 0;

    if (isRap) {
      const safeNoise =
        noiseRms !== undefined && Number.isFinite(noiseRms) && noiseRms > 0 ? noiseRms : 0;
      const rapRmsGate = Math.max(RAP_PERCUSSIVE_RMS, safeNoise * RAP_NOISE_FLOOR_MULT);
      if (sungMidi !== null && Number.isFinite(sungMidi)) {
        comparison = { quality: "perfect", signedError: 0, absError: 0 };
        qualityFactor = 1.0;
      } else if (sungRms !== undefined && Number.isFinite(sungRms) && sungRms >= rapRmsGate) {
        comparison = { quality: "good", signedError: 0, absError: 0 };
        qualityFactor = 0.8;
      }
    } else if (sungMidi !== null && Number.isFinite(sungMidi)) {
      comparison = classifyPitchHit(sungMidi, note.midi, this.octaveTolerant);
      qualityFactor =
        comparison.quality === "perfect" ? 1.0 : comparison.quality === "good" ? 0.72 : 0;
    }

    if (qualityFactor > 0 && stepDt > 0) {
      const hitDelta = stepDt * qualityFactor;
      const roomForHit = Math.max(0, dur - this.noteHitDuration[activeIdx]);
      const appliedHit = Math.min(hitDelta, roomForHit);
      this.noteHitDuration[activeIdx] += appliedHit;
      this.totalHitDuration += appliedHit;
      if (isRap) {
        this.totalRapHitDuration += appliedHit;
      } else {
        this.totalMelodicHitDuration += appliedHit;
      }

      const gMult = isGolden ? GOLDEN_NOTE_MULTIPLIER : 1;
      const cMult = comboMultiplier(this.combo);
      this.rawPoints += appliedHit * gMult * cMult;
    }

    return {
      activeNoteIndex: activeIdx,
      comparison,
      hitNow: qualityFactor > 0,
      goldenNow: isGolden,
      rapNow: isRap,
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
    const isRap = this.noteIsRap[index] === 1;
    if (isRap) {
      this.rapNotesPassed += 1;
    } else {
      this.melodicNotesPassed += 1;
    }
    const coverage = this.getNoteCoverage(index);
    if (coverage >= NOTE_COMPLETION_THRESHOLD) {
      this.noteCountedHit[index] = 1;
      this.notesHit += 1;
      if (isRap) {
        this.rapNotesHit += 1;
      } else {
        this.melodicNotesHit += 1;
        if (this.notes[index].golden) {
          this.goldenHits += 1;
        }
      }
      this.combo += 1;
      if (this.combo > this.maxCombo) {
        this.maxCombo = this.combo;
      }
    } else {
      this.combo = 0;
    }
  }

  /** A silent evaluated phrase is a real zero. A disabled mic has no score. */
  hasEvaluation(): boolean {
    return this.totalElapsedNoteDuration > 0;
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
    const rapAccuracy =
      this.totalRapElapsedDuration > 0
        ? Math.max(0, Math.min(1, this.totalRapHitDuration / this.totalRapElapsedDuration))
        : 0;
    const melodicAccuracy =
      this.totalMelodicElapsedDuration > 0
        ? Math.max(0, Math.min(1, this.totalMelodicHitDuration / this.totalMelodicElapsedDuration))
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
      rapNotesHit: this.rapNotesHit,
      rapNotesPassed: this.rapNotesPassed,
      totalRapNotes: this.totalRapNotes,
      melodicNotesHit: this.melodicNotesHit,
      melodicNotesPassed: this.melodicNotesPassed,
      totalMelodicNotes: this.totalMelodicNotes,
      rapAccuracy,
      melodicAccuracy,
      rating: ratingForScore(score),
    };
  }
}
