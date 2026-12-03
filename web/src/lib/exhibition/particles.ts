/**
 * Particle states of the story stage (spec §7.2): every play of the Vernissage is a
 * particle that condenses into the Signatur, the pigment fields or drifting dust.
 * Pure target computation; the WebGL renderer lives in ParticleField.tsx.
 */
import type { Rect } from "./geometry";
import { dotRadius } from "./geometry";
import { parseHex } from "./color";
import type { PaintEnv, StageKey } from "./scene";
import { signaturPoints, signaturUnit, vernissageRect } from "./painters/signatur";
import { pigmentFieldRects } from "./painters/pigment";

export type ParticleState = "spiral" | "pigment" | "dust";

export function particleStateFor(key: StageKey | null): ParticleState {
  if (key === "vernissage" || key === "finissage") return "spiral";
  if (key === "pigment") return "pigment";
  return "dust";
}

export interface ParticleTargets {
  n: number;
  x: Float32Array;
  y: Float32Array;
  size: Float32Array;
  /** rgba 0..1, 4 per particle (alpha included). */
  color: Float32Array;
  /** 1 when the particle drifts (dust), else 0. */
  drift: Float32Array;
}

/** mulberry32 — seeded uniform PRNG. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pigmentRgba(env: PaintEnv, pig: number, alpha: number): [number, number, number, number] {
  const [r, g, b] = parseHex(env.colors.pigSolid(pig));
  return [r / 255, g / 255, b / 255, pig === 5 ? alpha * 0.35 : alpha];
}

/**
 * Targets for a state in the coordinate space of `env.frame` (the particle canvas).
 * `spiralRect` overrides the art box for the spiral (Finissage draws it elsewhere).
 */
export function computeTargets(state: ParticleState, env: PaintEnv, spiralRect: Rect | null = null): ParticleTargets {
  const { data, frame, u } = env;
  const v = data.vernissage;
  const n = v.point_count;
  const out: ParticleTargets = {
    n,
    x: new Float32Array(n),
    y: new Float32Array(n),
    size: new Float32Array(n),
    color: new Float32Array(n * 4),
    drift: new Float32Array(n),
  };
  if (state === "spiral") {
    const rect = spiralRect ?? vernissageRect(env);
    const pts = signaturPoints(data, rect, signaturUnit(env, rect));
    for (let j = 0; j < n; j++) {
      out.x[j] = pts.x[j];
      out.y[j] = pts.y[j];
      out.size[j] = pts.r[j] * 2;
      out.color.set(pigmentRgba(env, pts.pig[j], 0.85), j * 4);
    }
    return out;
  }
  const rand = seededRandom(data.seed ^ (state === "pigment" ? 0x51ed27 : 0x2545f491));
  if (state === "pigment") {
    const fields = pigmentFieldRects(env);
    for (let j = 0; j < n; j++) {
      const pig = v.points[j * 4 + 2];
      const field = fields[pig === 5 ? 4 : pig];
      out.x[j] = field.x + rand() * field.w;
      out.y[j] = field.y + rand() * field.h;
      out.size[j] = dotRadius(v.points[j * 4 + 3], u) * 1.6;
      out.color.set(pigmentRgba(env, pig, 0.55), j * 4);
    }
    return out;
  }
  for (let j = 0; j < n; j++) {
    const pig = v.points[j * 4 + 2];
    out.x[j] = rand() * frame.W;
    out.y[j] = rand() * frame.H;
    out.size[j] = Math.max(1, u * 2.2);
    out.color.set(pigmentRgba(env, pig, 0.12), j * 4);
    out.color[j * 4 + 3] = 0.12;
    out.drift[j] = 1;
  }
  return out;
}

/** Control point of a particle's Bézier flight: midpoint offset by a seeded curl of ±8 % of the frame. */
export function flightControl(fromX: number, fromY: number, toX: number, toY: number, j: number, W: number, H: number, seed: number): [number, number] {
  const a = Math.sin((j + 1) * 12.9898 + seed * 0.000013) * 43758.5453;
  const b = Math.sin((j + 1) * 78.233 + seed * 0.000017) * 43758.5453;
  const ox = (a - Math.floor(a) - 0.5) * 2 * 0.08 * W;
  const oy = (b - Math.floor(b) - 0.5) * 2 * 0.08 * H;
  return [(fromX + toX) / 2 + ox, (fromY + toY) / 2 + oy];
}
