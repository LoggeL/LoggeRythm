import type { KaraokePitchNote } from "@/types";
import type { KaraokeStemEngine } from "./stemEngine";
import { KaraokeScorer } from "./scoring";
import { recordAttempt, type PracticeRange, type PracticeResult } from "./practice";
import { singingStrings } from "./singingStrings";

export interface PracticeView extends PracticeResult {
  range: PracticeRange;
  countdown: number;
  paused: boolean;
  demonstration: boolean;
}

type PracticeAudio = Pick<KaraokeStemEngine,
  "getState" | "getCurrentTime" | "play" | "pause" | "seek" | "setPlaybackRange" |
  "setVocalsGain" | "setInstrumentalGain">;

/**
 * Owns a bounded section of the stem engine until the singer returns to the
 * song. The full-song scorer, song position and microphone take stay separate.
 * Web Audio signals the end of each pass, even when the tab isn't repainting.
 */
export class PracticeSession {
  readonly scorer: KaraokeScorer;
  private readonly origin: number;
  private readonly engine: PracticeAudio;
  private readonly update: (view: PracticeView) => void;
  private readonly reportError: (message: string) => void;
  private readonly mix: { vocals: number; instrumental: number };
  private view: PracticeView;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private generation = 0;
  private closed = false;

  constructor(
    engine: PracticeAudio,
    notes: KaraokePitchNote[],
    octaveTolerant: boolean,
    range: PracticeRange,
    demonstrate: boolean,
    update: (view: PracticeView) => void,
    reportError: (message: string) => void,
  ) {
    this.engine = engine;
    this.update = update;
    this.reportError = reportError;
    this.scorer = new KaraokeScorer(notes, { octaveTolerant });
    this.view = { range, countdown: 3, paused: true, demonstration: demonstrate, count: 0, recent: [], best: null };
    engine.pause();
    this.origin = engine.getCurrentTime();
    const state = engine.getState();
    this.mix = { vocals: state.vocalsGain, instrumental: state.instrumentalGain };
    engine.setPlaybackRange({ start: range.start, end: range.end });
    if (demonstrate) {
      engine.setInstrumentalGain(1);
      engine.setVocalsGain(1);
    }
  }

  get demonstrating() {
    return this.view.demonstration;
  }

  includes(time: number): boolean {
    return time >= this.view.range.start && time < this.view.range.end;
  }

  private cancelCountdown() {
    this.generation++;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private setState(change: Partial<PracticeView>) {
    this.view = { ...this.view, ...change };
    this.update(this.view);
  }

  private countIn(beats: number) {
    this.setState({ countdown: beats, paused: false });
    const generation = this.generation;
    if (beats > 0) {
      this.timer = setTimeout(() => {
        if (this.closed || this.generation !== generation) return;
        this.timer = null;
        this.countIn(beats - 1);
      }, 700);
      return;
    }
    void this.engine.play().catch((cause: unknown) => {
      if (this.closed || this.generation !== generation) return;
      this.pause();
      this.reportError(singingStrings.practice.startFailed(cause instanceof Error ? cause.message : String(cause)));
    });
  }

  pause() {
    this.cancelCountdown();
    this.engine.pause();
    this.setState({ paused: true });
  }

  toggle() {
    if (this.view.paused) this.countIn(this.view.countdown);
    else this.pause();
  }

  restart() {
    this.cancelCountdown();
    this.engine.pause();
    this.engine.seek(this.view.range.start);
    this.scorer.reset();
    this.countIn(3);
  }

  private restoreMix() {
    this.engine.setVocalsGain(this.mix.vocals);
    this.engine.setInstrumentalGain(this.mix.instrumental);
  }

  completePass() {
    if (this.closed || this.view.paused || this.view.countdown > 0) return;
    if (this.view.demonstration) {
      this.restoreMix();
      this.view = { ...this.view, demonstration: false };
    } else {
      const result = recordAttempt(this.view, this.scorer.hasEvaluation() ? this.scorer.getSnapshot().accuracy : null);
      this.view = { ...this.view, ...result };
    }
    this.restart();
  }

  /** Stop timers on unmount without mutating a disposed or freshly loaded engine. */
  dispose() {
    this.closed = true;
    this.cancelCountdown();
  }

  exit() {
    this.dispose();
    this.engine.pause();
    this.engine.setPlaybackRange(null);
    this.restoreMix();
    this.engine.seek(this.origin);
  }
}
