/**
 * Per-item clock of the story stage. One instance drives the canvas painter, the
 * particle field and the text reveals, so pause / hold-to-speed-up stay in sync.
 */
import { exhibitionErrorStrings } from "./exhibitionErrorStrings";

export interface ClockSpec {
  /** Transition before the item starts (particles flying, previous item dissolving). */
  startDelayMs: number;
  /** Black lead-in before p starts (Vernissage). */
  leadMs: number;
  drawMs: number;
  /** Reduced motion: p is 1 from the start. */
  instant: boolean;
}

type Listener = () => void;

export class StageClock {
  readonly spec: ClockSpec;
  private accumulated = 0;
  private segmentStart: number;
  private rate = 1;
  private paused = false;
  private readonly listeners = new Set<Listener>();
  private readonly now: () => number;

  constructor(spec: ClockSpec, now: () => number = () => performance.now()) {
    this.spec = spec;
    this.now = now;
    this.segmentStart = now();
  }

  /** Milliseconds since the item was created (scaled by rate, frozen while paused). */
  elapsed(): number {
    if (this.paused) return this.accumulated;
    return this.accumulated + (this.now() - this.segmentStart) * this.rate;
  }

  private settle(): void {
    this.accumulated = this.elapsed();
    this.segmentStart = this.now();
  }

  isPaused(): boolean {
    return this.paused;
  }

  playbackRate(): number {
    return this.rate;
  }

  pause(): void {
    if (this.paused) return;
    this.settle();
    this.paused = true;
    this.emit();
  }

  resume(): void {
    if (!this.paused) return;
    this.segmentStart = this.now();
    this.paused = false;
    this.emit();
  }

  setRate(rate: number): void {
    if (!(rate > 0)) throw new Error(exhibitionErrorStrings.invalidRate(rate));
    if (rate === this.rate) return;
    this.settle();
    this.rate = rate;
    this.emit();
  }

  /** Time since the item's own content started (after the transition). */
  itemElapsed(): number {
    return Math.max(0, this.elapsed() - this.spec.startDelayMs);
  }

  /** Draw progress p ∈ [0, 1]. */
  progress(): number {
    if (this.spec.instant) return 1;
    const t = this.itemElapsed() - this.spec.leadMs;
    if (t <= 0) return 0;
    return Math.min(1, t / this.spec.drawMs);
  }

  /** Milliseconds since p reached 1 (ambient motion), 0 before. */
  ambientMs(): number {
    if (this.spec.instant) return 0;
    return Math.max(0, this.itemElapsed() - this.spec.leadMs - this.spec.drawMs);
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }
}
