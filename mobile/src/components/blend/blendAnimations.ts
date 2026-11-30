import { Animated, Easing } from 'react-native';
import {
  BLEND_TIMING,
  REVEAL_CHIP_LIMIT,
  SHOCKWAVE_COUNT,
  STREAM_PARTICLES_PER_MEMBER,
  type BlendStage,
} from './blendChoreography';

/**
 * Every animated value of the creation overlay. All of them only ever feed
 * `transform` and `opacity`, so every animation runs on the native driver.
 */
export interface BlendAnimations {
  /** 0 transparent .. 1 deep dark. */
  backdrop: Animated.Value;
  /** 0 avatars off-screen at the sides .. 1 in orbit. */
  entry: Animated.Value;
  /** Orbit revolutions, looped 0..1 while mixing. */
  orbit: Animated.Value;
  /** Extra revolutions added while the avatars fall into the centre. */
  spin: Animated.Value;
  /** 0 wide orbit .. 1 tight orbit. */
  spiral: Animated.Value;
  /** Glow ring pulse 0..1. */
  pulse: Animated.Value;
  /** One value per stream particle slot, shared mirrored by both avatars. */
  stream: Animated.Value[];
  /** 0 in orbit .. 1 merged in the centre. */
  merge: Animated.Value;
  /** Impact flash 0..1. */
  flash: Animated.Value;
  /** Shockwave rings 0 (born) .. 1 (faded out). */
  shockwaves: Animated.Value[];
  /** Radial burst 0 (centre) .. 1 (faded out at full distance). */
  burst: Animated.Value;
  /** Cover spring 0 .. 1 (overshoots). */
  reveal: Animated.Value;
  /** Decorative halo revolutions, looped. */
  halo: Animated.Value;
  /** Sheen sweep across the cover 0..1, looped. */
  sheen: Animated.Value;
  /** Shared-artist chips 0 hidden .. 1 shown. */
  chips: Animated.Value[];
  /** Action buttons 0 hidden .. 1 shown. */
  actions: Animated.Value;
}

const NATIVE = { useNativeDriver: true } as const;

export function createBlendAnimations(): BlendAnimations {
  const value = () => new Animated.Value(0);
  return {
    backdrop: value(),
    entry: value(),
    orbit: value(),
    spin: value(),
    spiral: value(),
    pulse: value(),
    stream: Array.from({ length: STREAM_PARTICLES_PER_MEMBER }, value),
    merge: value(),
    flash: value(),
    shockwaves: Array.from({ length: SHOCKWAVE_COUNT }, value),
    burst: value(),
    reveal: value(),
    halo: value(),
    sheen: value(),
    chips: Array.from({ length: REVEAL_CHIP_LIMIT }, value),
    actions: value(),
  };
}

function setAll(values: readonly Animated.Value[], to: number): void {
  values.forEach((entry) => entry.setValue(to));
}

/** Puts every value back where the mixing scene starts (also after a failed attempt). */
function resetForMixing(anim: BlendAnimations): void {
  setAll(
    [
      anim.entry,
      anim.orbit,
      anim.spin,
      anim.spiral,
      anim.pulse,
      anim.merge,
      anim.flash,
      anim.burst,
      anim.reveal,
      anim.halo,
      anim.sheen,
      anim.actions,
      ...anim.stream,
      ...anim.shockwaves,
      ...anim.chips,
    ],
    0,
  );
}

function timing(
  value: Animated.Value,
  toValue: number,
  duration: number,
  easing: (t: number) => number = Easing.linear,
): Animated.CompositeAnimation {
  return Animated.timing(value, { toValue, duration, easing, ...NATIVE });
}

function mixing(anim: BlendAnimations): Animated.CompositeAnimation {
  resetForMixing(anim);
  const inOut = Easing.inOut(Easing.sin);
  return Animated.parallel([
    timing(anim.backdrop, 1, BLEND_TIMING.backdropInMs, Easing.out(Easing.quad)),
    Animated.sequence([
      Animated.delay(BLEND_TIMING.entryDelayMs),
      Animated.spring(anim.entry, { toValue: 1, friction: 7, tension: 38, ...NATIVE }),
    ]),
    Animated.loop(timing(anim.orbit, 1, BLEND_TIMING.orbitPeriodMs)),
    Animated.loop(
      Animated.sequence([
        timing(anim.spiral, 1, BLEND_TIMING.spiralHalfMs, inOut),
        timing(anim.spiral, 0, BLEND_TIMING.spiralHalfMs, inOut),
      ]),
    ),
    Animated.loop(
      Animated.sequence([
        timing(anim.pulse, 1, BLEND_TIMING.pulseHalfMs, inOut),
        timing(anim.pulse, 0, BLEND_TIMING.pulseHalfMs, inOut),
      ]),
    ),
    ...anim.stream.map((particle, index) =>
      Animated.sequence([
        Animated.delay(index * BLEND_TIMING.particleStaggerMs),
        Animated.loop(timing(particle, 1, BLEND_TIMING.particleMs, Easing.in(Easing.quad))),
      ]),
    ),
  ]);
}

function collision(anim: BlendAnimations): Animated.CompositeAnimation {
  const impact = Animated.parallel([
    Animated.sequence([
      timing(anim.flash, 1, BLEND_TIMING.flashInMs, Easing.out(Easing.quad)),
      timing(anim.flash, 0, BLEND_TIMING.flashOutMs, Easing.in(Easing.quad)),
    ]),
    Animated.stagger(
      BLEND_TIMING.shockwaveStaggerMs,
      anim.shockwaves.map((ring) =>
        timing(ring, 1, BLEND_TIMING.shockwaveMs, Easing.out(Easing.cubic)),
      ),
    ),
    timing(anim.burst, 1, BLEND_TIMING.burstMs, Easing.out(Easing.cubic)),
  ]);
  return Animated.parallel([
    // The orbit loop is stopped where it was; spin adds an accelerating last lap.
    timing(anim.spin, 0.85, BLEND_TIMING.mergeMs, Easing.in(Easing.cubic)),
    timing(anim.merge, 1, BLEND_TIMING.mergeMs, Easing.in(Easing.quad)),
    Animated.sequence([Animated.delay(BLEND_TIMING.mergeMs), impact]),
  ]);
}

function reveal(anim: BlendAnimations): Animated.CompositeAnimation {
  return Animated.parallel([
    // The collision is stopped when the reveal starts, mid-fade: carry its
    // rings, burst and flash on from wherever they stopped to fully faded.
    timing(anim.flash, 0, BLEND_TIMING.impactTailMs / 2, Easing.out(Easing.quad)),
    timing(anim.burst, 1, BLEND_TIMING.impactTailMs / 2, Easing.out(Easing.quad)),
    ...anim.shockwaves.map((ring) =>
      timing(ring, 1, BLEND_TIMING.impactTailMs, Easing.out(Easing.cubic)),
    ),
    Animated.spring(anim.reveal, { toValue: 1, friction: 4.5, tension: 70, ...NATIVE }),
    Animated.loop(timing(anim.halo, 1, BLEND_TIMING.haloPeriodMs)),
    Animated.loop(
      Animated.sequence([
        timing(anim.sheen, 1, BLEND_TIMING.sheenSweepMs, Easing.inOut(Easing.quad)),
        Animated.delay(BLEND_TIMING.sheenPauseMs),
      ]),
    ),
    Animated.sequence([
      Animated.delay(BLEND_TIMING.chipsDelayMs),
      Animated.stagger(
        BLEND_TIMING.chipStaggerMs,
        anim.chips.map((chip) => timing(chip, 1, BLEND_TIMING.chipMs, Easing.out(Easing.cubic))),
      ),
    ]),
    Animated.sequence([
      Animated.delay(BLEND_TIMING.actionsDelayMs),
      timing(anim.actions, 1, BLEND_TIMING.actionsMs, Easing.out(Easing.quad)),
    ]),
  ]);
}

/**
 * Error: the caller has stopped the mixing loops wherever they were. Only the
 * entry pose is finished: a fully dark backdrop and both avatars in place, so
 * the failure text and buttons never sit over the half-faded profile screen.
 */
function errorSettle(anim: BlendAnimations): Animated.CompositeAnimation {
  const out = Easing.out(Easing.quad);
  return Animated.parallel([
    timing(anim.backdrop, 1, BLEND_TIMING.errorSettleMs, out),
    timing(anim.entry, 1, BLEND_TIMING.errorSettleMs, out),
  ]);
}

/** The animation that plays during `stage`. */
export function blendStageAnimation(
  anim: BlendAnimations,
  stage: BlendStage,
): Animated.CompositeAnimation {
  switch (stage) {
    case 'mixing':
      return mixing(anim);
    case 'collision':
      return collision(anim);
    case 'reveal':
      return reveal(anim);
    case 'error':
      return errorSettle(anim);
  }
}

/**
 * Reduced motion: no loops, no flight, no burst. Every value jumps to the
 * calm end pose of `stage` (avatars side by side, cover and chips shown).
 */
export function settleBlendAnimations(anim: BlendAnimations, stage: BlendStage): void {
  resetForMixing(anim);
  anim.backdrop.setValue(1);
  anim.entry.setValue(1);
  if (stage === 'reveal') {
    anim.merge.setValue(1);
    anim.reveal.setValue(1);
    anim.actions.setValue(1);
    setAll(anim.chips, 1);
  }
}
