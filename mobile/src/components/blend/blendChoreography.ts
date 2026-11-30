/**
 * Timing and sequencing for the Taste Blend creation overlay. Everything in
 * here is plain TypeScript (no React, no Animated) so the choreography can be
 * tested with fake timers.
 *
 *   mixing     starts on tap, loops while the request is pending and lasts at
 *              least MIN_MIXING_MS even when the server answers faster
 *   collision  avatars spiral into the centre, flash, shockwaves, burst
 *   reveal     the BlendCover springs in, match % counts up, chips stagger in
 *   error      loops stop, the error and its detail stay on screen
 */

export type BlendStage = 'mixing' | 'collision' | 'reveal' | 'error';
export type BlendRequestStatus = 'pending' | 'success' | 'error';

export const BLEND_TIMING = {
  /** Backdrop fade to deep dark. */
  backdropInMs: 320,
  /** Pause before the avatars start flying in from the screen edges. */
  entryDelayMs: 60,
  /** One full revolution of the orbit. */
  orbitPeriodMs: 1600,
  /** Spiral tightening (and, mirrored, relaxing) half-cycle. */
  spiralHalfMs: 1400,
  /** Glow ring pulse half-cycle. */
  pulseHalfMs: 650,
  /** Lifetime of one stream particle from avatar to centre. */
  particleMs: 1100,
  /** Offset between stream particles of the same avatar. */
  particleStaggerMs: 220,
  /**
   * A failure stops the mixing scene wherever it was; this settles the
   * backdrop fade and avatar fly-in so the error never sits over a
   * half-transparent screen (a fast failure can arrive before the 320 ms fade).
   */
  errorSettleMs: 180,
  /** Mixing never ends before this, even if the server is faster. */
  minMixingMs: 1800,
  /** Avatars spin up and fall into the centre. */
  mergeMs: 460,
  /** Flash ramp up / fade out after the impact. */
  flashInMs: 90,
  flashOutMs: 420,
  /** One shockwave ring, and the offset between rings. */
  shockwaveMs: 760,
  shockwaveStaggerMs: 120,
  /** Radial particle burst. */
  burstMs: 700,
  /** Collision stage length; the reveal starts while the rings still fade. */
  collisionMs: 900,
  /** Reveal carries the still-fading shockwaves (burst and flash: half) to their end. */
  impactTailMs: 560,
  /** Reveal: match count-up. */
  countUpDelayMs: 250,
  countUpMs: 1200,
  /** Reveal: shared-artist chips. */
  chipsDelayMs: 650,
  chipStaggerMs: 80,
  chipMs: 320,
  /** Reveal: action buttons. */
  actionsDelayMs: 950,
  actionsMs: 300,
  /** Reveal idle: decorative halo revolution and sheen sweep. */
  haloPeriodMs: 14000,
  sheenSweepMs: 2400,
  sheenPauseMs: 1800,
} as const;

/** Stream particles per member while mixing. */
export const STREAM_PARTICLES_PER_MEMBER = 5;
/** Shockwave rings at the impact. */
export const SHOCKWAVE_COUNT = 3;
/** Particles of the radial burst at the impact. */
export const BURST_PARTICLE_COUNT = 20;
/** Shared-artist chips shown in the reveal. */
export const REVEAL_CHIP_LIMIT = 6;

/** Direction (degrees) of every burst particle, evenly spread around the circle. */
export function burstAngles(count: number = BURST_PARTICLE_COUNT): number[] {
  if (!Number.isInteger(count) || count <= 0) {
    throw new Error(`Blend burst needs a positive particle count, got ${String(count)}`);
  }
  return Array.from({ length: count }, (_, index) => (index * 360) / count);
}

export function easeOutCubic(progress: number): number {
  const t = Math.min(1, Math.max(0, progress));
  return 1 - (1 - t) ** 3;
}

/** The whole percent shown `elapsedMs` into the count-up toward `target`. */
export function countUpValue(elapsedMs: number, durationMs: number, target: number): number {
  assertMatchPercent(target);
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    throw new Error(`Blend count-up duration must be positive, got ${String(durationMs)}`);
  }
  return Math.round(target * easeOutCubic(elapsedMs / durationMs));
}

export function assertMatchPercent(percent: number): void {
  if (typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0 || percent > 100) {
    throw new Error(`Blend match_percent must be a number from 0 to 100, got ${String(percent)}`);
  }
}

/**
 * The stage the overlay shows for the sequencer's stage and the request's
 * current status. A failure is shown the moment it arrives (never delayed by
 * the minimum mixing time), and a retry shows the mixing scene right away
 * while the sequencer catches up in its effect.
 */
export function visibleBlendStage(stage: BlendStage, status: BlendRequestStatus): BlendStage {
  if (status === 'error') return 'error';
  // After a retry the sequencer restarts mixing in its effect, one render later.
  if (stage === 'error') return 'mixing';
  if ((stage === 'collision' || stage === 'reveal') && status !== 'success') {
    throw new Error(`Blend overlay reached the ${stage} stage while the request is ${status}`);
  }
  return stage;
}

export interface BlendSequencerOptions {
  /** Read on every success so a change of the OS setting applies right away. */
  reducedMotion: () => boolean;
  onStage: (stage: BlendStage) => void;
  now?: () => number;
}

export interface BlendSequencer {
  readonly stage: BlendStage;
  /** Feed the request's current status; repeated statuses are ignored. */
  update(status: BlendRequestStatus): void;
  /** Cancels pending stage timers; no onStage call happens afterwards. */
  dispose(): void;
}

export function createBlendSequencer({
  reducedMotion,
  onStage,
  now = Date.now,
}: BlendSequencerOptions): BlendSequencer {
  let stage: BlendStage = 'mixing';
  let startedAt = now();
  let lastStatus: BlendRequestStatus | null = null;
  let disposed = false;
  const timers = new Set<ReturnType<typeof setTimeout>>();

  function clearTimers(): void {
    timers.forEach((timer) => clearTimeout(timer));
    timers.clear();
  }

  function enter(next: BlendStage): void {
    if (disposed) return;
    stage = next;
    onStage(next);
  }

  function after(delayMs: number, run: () => void): void {
    const timer = setTimeout(() => {
      timers.delete(timer);
      run();
    }, delayMs);
    timers.add(timer);
  }

  function beginMixing(): void {
    clearTimers();
    startedAt = now();
    enter('mixing');
  }

  function succeed(): void {
    if (reducedMotion()) {
      clearTimers();
      enter('reveal');
      return;
    }
    const remaining = Math.max(0, BLEND_TIMING.minMixingMs - (now() - startedAt));
    after(remaining, () => {
      enter('collision');
      after(BLEND_TIMING.collisionMs, () => enter('reveal'));
    });
  }

  return {
    get stage() {
      return stage;
    },
    update(status) {
      if (disposed) {
        throw new Error('Blend sequencer was updated after it was disposed');
      }
      if (status === lastStatus) return;
      const previous = lastStatus;
      lastStatus = status;
      if (status === 'pending') {
        beginMixing();
        return;
      }
      if (status === 'error') {
        clearTimers();
        enter('error');
        return;
      }
      if (previous === 'error') beginMixing();
      succeed();
    },
    dispose() {
      disposed = true;
      clearTimers();
    },
  };
}
