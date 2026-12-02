/**
 * Motion model of the exhibition (spec §4.5/§4.6): easings, layer windows, beat
 * quantisation, draw/dwell table and the walk sequence (the 14 shown pictures).
 */
import type { ExhibitId, HallId, WrappedExhibition } from "./contract";

// ------------------------------------------------------------------ easing --

/** CSS-compatible cubic-bezier easing (Newton + bisection on x). */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sampleX = (t: number) => ((ax * t + bx) * t + cx) * t;
  const sampleY = (t: number) => ((ay * t + by) * t + cy) * t;
  const slopeX = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
  return (x: number) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i++) {
      const err = sampleX(t) - x;
      if (Math.abs(err) < 1e-6) return sampleY(t);
      const d = slopeX(t);
      if (Math.abs(d) < 1e-6) break;
      t -= err / d;
    }
    let lo = 0;
    let hi = 1;
    t = x;
    for (let i = 0; i < 30; i++) {
      const v = sampleX(t);
      if (Math.abs(v - x) < 1e-6) break;
      if (v < x) lo = t;
      else hi = t;
      t = (lo + hi) / 2;
    }
    return sampleY(t);
  };
}

export const EASE = {
  settle: cubicBezier(0.16, 1, 0.3, 1),
  dissolve: cubicBezier(0.4, 0, 1, 1),
  draw: (t: number) => clamp01(t),
} as const;

export const EASE_CSS = {
  settle: "cubic-bezier(.16,1,.3,1)",
  dissolve: "cubic-bezier(.4,0,1,1)",
  draw: "linear",
} as const;

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Layer progress inside window [a, b] (linear, unclamped p ∈ [0,1]). */
export function win(p: number, a: number, b: number): number {
  if (b <= a) return p >= a ? 1 : 0;
  return clamp01((p - a) / (b - a));
}

/** Layer progress with the settle easing. */
export function winSettle(p: number, a: number, b: number): number {
  return EASE.settle(win(p, a, b));
}

// -------------------------------------------------------------------- beat --

export function beatMs(bpm: number): number {
  if (!Number.isFinite(bpm) || bpm <= 0) throw new Error(`Hörjahr-Takt: ungültige BPM ${bpm}.`);
  return 60000 / bpm;
}

/** Round a duration up to the next whole beat (spec: bpm 120, 3100 ms → 3500 ms). */
export function quantizeUp(ms: number, beat: number): number {
  if (ms <= 0) return 0;
  const n = Math.ceil(ms / beat - 1e-9);
  return n * beat;
}

/** Start time (ms from chapter start) of a reveal that begins at window start `a`. */
export function revealStartMs(a: number, drawMs: number, beat: number): number {
  return quantizeUp(a * drawMs, beat);
}

/** Breathing scale of the art layer after the draw completes. */
export function breathScale(tMs: number, beat: number): number {
  return 1 + 0.015 * ((1 - Math.cos((2 * Math.PI * tMs) / beat)) / 2);
}

// ------------------------------------------------------------- timing table --

export type StageId = ExhibitId;

/** Web draw time per exhibit (ms); Die Fünf is per step. */
export const DRAW_MS: Record<StageId, number> = {
  vernissage: 3200,
  erster_ton: 1600,
  pigment: 3600,
  bohrkern: 2600,
  jahresuhr: 3000,
  webteppich: 3400,
  fries: 3600,
  fluss: 2800,
  sternbild: 3400,
  plattenregal: 2400,
  salon: 4200,
  relief: 2800,
  die_fuenf: 2800,
  ohrwurm: 3800,
  selbstportraet: 3200,
  finissage: 3000,
};

/** Black lead-in before the Vernissage draw starts. */
export const VERNISSAGE_LEAD_MS = 2500;

/** Dwell (s) before beat quantisation; `null` = never auto-advances. */
export const DWELL_S: Record<StageId, number | null> = {
  vernissage: 11,
  erster_ton: 8,
  pigment: 11,
  bohrkern: 11,
  jahresuhr: 11,
  webteppich: 10,
  fries: 11,
  fluss: 12,
  sternbild: 12,
  plattenregal: 10,
  salon: 12,
  relief: 10,
  die_fuenf: 4,
  ohrwurm: 13,
  selbstportraet: 11,
  finissage: null,
};

export const MOTION = {
  settleMs: 900,
  dissolveMs: 600,
  chapterTransitionMs: 1100,
  reducedCrossfadeMs: 200,
  letterStaggerMs: 30,
  odometerMs: 1200,
  odometerDigitStaggerMs: 40,
  particleDissolveMs: 300,
  particleDelaySpreadMs: 300,
} as const;

/** Dwell in ms quantised up to the beat; `null` when the item never auto-advances. */
export function dwellMs(id: StageId, bpm: number, opts: { guessBoard?: boolean; reducedMotion?: boolean } = {}): number | null {
  if (opts.reducedMotion) return null;
  if (opts.guessBoard) return null;
  const dwell = DWELL_S[id];
  if (dwell === null) return null;
  const lead = id === "vernissage" ? VERNISSAGE_LEAD_MS : 0;
  return lead + quantizeUp(dwell * 1000, beatMs(bpm));
}

export interface MotionPlan {
  /** Start every exhibit at p = 1. */
  drawAtFull: boolean;
  transitionMs: number;
  autoAdvance: boolean;
  breathing: boolean;
  particlesMove: boolean;
}

export function motionPlan(reducedMotion: boolean): MotionPlan {
  return reducedMotion
    ? { drawAtFull: true, transitionMs: MOTION.reducedCrossfadeMs, autoAdvance: false, breathing: false, particlesMove: false }
    : { drawAtFull: false, transitionMs: MOTION.chapterTransitionMs, autoAdvance: true, breathing: true, particlesMove: true };
}

// ---------------------------------------------------------------- sequence --

/**
 * The pictures the exhibition shows, in walk order (both platforms identical). The
 * Salon comes before the Fluss: the artist of the year first, then the year around them.
 * Sternbild and Tempo-Relief are retired from every walk, picker and catalogue (the
 * server still sends them; their painters stay unreachable).
 */
export const SHOWN_ORDER = [
  "vernissage", "erster_ton", "pigment", "bohrkern", "jahresuhr", "webteppich", "fries",
  "salon", "fluss", "plattenregal", "die_fuenf", "ohrwurm", "selbstportraet", "finissage",
] as const satisfies readonly ExhibitId[];

export type ShownId = (typeof SHOWN_ORDER)[number];

/** Number of pictures in the exhibition (the Finissage is always the last). */
export const SHOWN_TOTAL = SHOWN_ORDER.length;

export function isShown(id: ExhibitId): id is ShownId {
  return (SHOWN_ORDER as readonly ExhibitId[]).includes(id);
}

/** 1-based position of a shown picture (fixed, independent of availability). */
export function displayNumber(id: ExhibitId): number {
  const index = (SHOWN_ORDER as readonly ExhibitId[]).indexOf(id);
  if (index < 0) throw new Error(`Hörjahr: ${id} wird nicht mehr ausgestellt und hat keine Bildnummer.`);
  return index + 1;
}

/** Section headings of the Rundgang and the Übersicht (Vernissage and Finissage stand outside). */
export const SHOWN_HALLS: readonly { hall: HallId; ids: readonly ShownId[] }[] = [
  { hall: "saal_1", ids: ["erster_ton", "pigment", "bohrkern", "jahresuhr", "webteppich", "fries"] },
  { hall: "saal_2", ids: ["salon", "fluss", "plattenregal"] },
  { hall: "saal_3", ids: ["die_fuenf", "ohrwurm", "selbstportraet"] },
];

export type StageItem = { kind: "exhibit"; id: ShownId; number: number; step: number; steps: number; guessBoard: boolean };

/** Number of steps of an exhibit in the walk (Die Fünf: guess board + countdown #n…#2, or #n…#1 without the guess). */
export function stepsOf(data: WrappedExhibition, id: ExhibitId): number {
  if (id !== "die_fuenf") return 1;
  if (!data.die_fuenf) throw new Error("Hörjahr: Die Fünf ist verfügbar, aber ohne Daten.");
  return data.die_fuenf.entries.length; // the guess board + (n − 1) countdown steps (or #n…#1 without the Ohrwurm)
}

function stateOf(data: WrappedExhibition, id: ExhibitId) {
  const state = data.exhibits.find((s) => s.id === id);
  if (!state) throw new Error(`Hörjahr: Exponat ${id} fehlt in der Ausstellung.`);
  return state;
}

/** The walk: every available shown picture in {@link SHOWN_ORDER}; no hall interstitials. */
export function buildSequence(data: WrappedExhibition): StageItem[] {
  const items: StageItem[] = [];
  for (const id of availableExhibits(data)) {
    const steps = stepsOf(data, id);
    for (let step = 0; step < steps; step++) {
      items.push({
        kind: "exhibit",
        id,
        number: displayNumber(id),
        step,
        steps,
        // The guess comes first, before anything is revealed (so #1 cannot be found by elimination).
        // Without the Ohrwurm nothing could answer it: the countdown then runs on to #1.
        guessBoard: id === "die_fuenf" && data.ohrwurm !== null && step === 0,
      });
    }
  }
  return items;
}

/** Shown pictures that are available, in walk order. */
export function availableExhibits(data: WrappedExhibition): ShownId[] {
  return SHOWN_ORDER.filter((id) => stateOf(data, id).available);
}

/** Shown pictures the server marked unavailable (listed on the Finissage). */
export function missingExhibits(data: WrappedExhibition): ShownId[] {
  return SHOWN_ORDER.filter((id) => !stateOf(data, id).available);
}

/** Index of the first walk item of an exhibit (for „Hier einsteigen“). */
export function sequenceIndexOf(sequence: StageItem[], id: ExhibitId): number {
  const index = sequence.findIndex((item) => item.id === id);
  if (index < 0) throw new Error(`Hörjahr: Exponat ${id} ist nicht im Rundgang (nicht verfügbar).`);
  return index;
}
