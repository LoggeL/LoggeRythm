import type { PitchComparison } from "./scoring";
import { singingStrings } from "./singingStrings";

type Direction = "higher" | "lower" | "center";
export type PitchCue = "idle" | Direction | "hold" | "rhythm" | "inTime";

interface CoachFrame {
  activeNoteIndex: number;
  playing: boolean;
  micActive: boolean;
  sungMidi: number | null;
  comparison: PitchComparison | null;
  rapNow: boolean;
  hitNow: boolean;
}

const SETTLE_MS = 95;
const HOLD_MS = 400;
const DISTANCE_UPDATE_MS = 125;
const FRAME_GAP_MS = 180;

/** A visual aid only. Use the scorer's octave-aware comparison, never the displayed ribbon. */
export class PitchCoach {
  cue: PitchCue = "idle";
  distance = "";
  private note = -1;
  private previousMs = -Infinity;
  private candidate: Direction | null = null;
  private sinceMs = 0;
  private distanceMs = -Infinity;

  reset(): void {
    this.note = -1;
    this.candidate = null;
    this.cue = "idle";
    this.distance = "";
  }

  update(frame: CoachFrame, nowMs: number): void {
    if (!frame.playing || !frame.micActive || frame.activeNoteIndex < 0) {
      this.reset();
      return;
    }

    if (frame.activeNoteIndex !== this.note || nowMs - this.previousMs > FRAME_GAP_MS) {
      this.reset();
      this.note = frame.activeNoteIndex;
    }
    this.previousMs = nowMs;

    // A consonant can score a rap note without ever producing a stable MIDI pitch.
    if (frame.rapNow) {
      this.cue = frame.hitNow || this.cue === "inTime" ? "inTime" : "rhythm";
      this.distance = "";
      this.candidate = null;
      return;
    }

    const result = frame.comparison;
    if (!result || frame.sungMidi === null) {
      this.reset();
      return;
    }
    const direction = result.quality === "perfect" ? "center" : result.signedError > 0 ? "lower" : "higher";
    if (this.candidate !== direction) {
      this.candidate = direction;
      this.sinceMs = nowMs;
      this.distanceMs = -Infinity;
      this.distance = "";
      this.cue = "idle";
    }

    // Wait out attacks, vibrato and transient pitch estimates before giving advice.
    const stableMs = nowMs - this.sinceMs;
    if (stableMs < SETTLE_MS) return;
    if (direction === "center") {
      this.cue = stableMs >= HOLD_MS ? "hold" : "center";
      return;
    }
    this.cue = direction;
    if (nowMs - this.distanceMs >= DISTANCE_UPDATE_MS) {
      this.distanceMs = nowMs;
      const semitones = Math.round(result.absError * 10) / 10;
      this.distance = singingStrings.semitones(semitones);
    }
  }
}
