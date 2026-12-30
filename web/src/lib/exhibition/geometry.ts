/**
 * Shared geometry of the exhibition (spec §5). Pure functions, no DOM: these mirror
 * `LoggeRythmWrappedGeometry.kt` one-to-one and are pinned by the parity vectors in
 * `tests/wrappedExhibition.test.mjs`, which the Kotlin test copies verbatim.
 */
import { exhibitionErrorStrings } from "./exhibitionErrorStrings";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Point {
  x: number;
  y: number;
}

/** `fract(sin(x)·43758.5453)` — the deterministic hash used by jitter and melt. */
export function hashFract(x: number): number {
  const v = Math.sin(x) * 43758.5453;
  return v - Math.floor(v);
}

// ---------------------------------------------------------------- 01 spiral --

export function spiralPoint(
  dayIndex: number,
  minuteOfDay: number,
  j: number,
  daysInYear: number,
  center: Point,
  R: number,
): Point {
  const t = (dayIndex + minuteOfDay / 1440 + 0.5) / daysInYear;
  let r = R * Math.sqrt(t);
  r += (hashFract(j * 12.9898) - 0.5) * 0.008 * R;
  const theta = (2 * Math.PI * minuteOfDay) / 1440 - Math.PI / 2;
  return { x: center.x + r * Math.cos(theta), y: center.y + r * Math.sin(theta) };
}

export function spiralRadius(art: Rect): number {
  return 0.46 * Math.min(art.w, art.h);
}

export function dotRadius(weight: number, u: number): number {
  return (1.2 + 0.9 * weight) * u;
}

// ------------------------------------------------------------- 05 year clock --

export interface RingArc {
  r: number;
  a0: number;
  a1: number;
  maxThickness: number;
}

const ARC_GAP = (0.6 * Math.PI) / 180;

export function ringArc(month0: number, hour: number, Ri: number, Ro: number): RingArc {
  const r = Ri + ((Ro - Ri) * (month0 + 0.5)) / 12;
  const start = -Math.PI / 2 + (2 * Math.PI * hour) / 24;
  return {
    r,
    a0: start + ARC_GAP / 2,
    a1: start + (2 * Math.PI) / 24 - ARC_GAP / 2,
    maxThickness: (0.86 * (Ro - Ri)) / 12,
  };
}

/** Stroke width and alpha of a clock cell. */
export function ringCellStyle(sec: number, maxSec: number, maxThickness: number): { width: number; alpha: number } {
  const k = maxSec > 0 ? Math.sqrt(sec / maxSec) : 0;
  return { width: maxThickness * k, alpha: 0.35 + 0.65 * k };
}

export function hourAngleMid(hour: number): number {
  return -Math.PI / 2 + (2 * Math.PI * (hour + 0.5)) / 24;
}

export function minuteAngle(minuteOfDay: number): number {
  return -Math.PI / 2 + (2 * Math.PI * minuteOfDay) / 1440;
}

// ----------------------------------------------------------------- 06 rug --

export function rugCell(dayIndex: number, jan1Weekday: number): { col: number; row: number } {
  const k = dayIndex + jan1Weekday;
  return { col: Math.floor(k / 7), row: k % 7 };
}

export function rugStitchCount(sec: number, maxSec: number): number {
  return 1 + Math.round(4 * Math.sqrt(maxSec > 0 ? sec / maxSec : 0));
}

// --------------------------------------------------------------- treemap --

function worstRatio(areas: number[], side: number): number {
  const s = areas.reduce((a, b) => a + b, 0);
  const max = Math.max(...areas);
  const min = Math.min(...areas);
  const s2 = s * s;
  const w2 = side * side;
  return Math.max((w2 * max) / s2, s2 / (w2 * min));
}

/** Squarified treemap (Bruls, Huizing, van Wijk) in input order. */
export function squarify(values: number[], rect: Rect): Rect[] {
  const total = values.reduce((a, b) => a + b, 0);
  if (!(total > 0)) throw new Error("Exhibition geometry: the treemap needs positive values.");
  const scale = (rect.w * rect.h) / total;
  const areas = values.map((v) => {
    if (!(v > 0)) throw new Error(`Exhibition geometry: treemap value ${v} is not positive.`);
    return v * scale;
  });
  const out: Rect[] = new Array(values.length);
  let { x, y, w, h } = rect;
  let i = 0;
  while (i < areas.length) {
    const side = Math.min(w, h);
    const row = [areas[i]];
    let best = worstRatio(row, side);
    let j = i + 1;
    while (j < areas.length) {
      const next = worstRatio([...row, areas[j]], side);
      if (next > best) break;
      row.push(areas[j]);
      best = next;
      j++;
    }
    const sum = row.reduce((a, b) => a + b, 0);
    if (w >= h) {
      const stripW = sum / h;
      let yy = y;
      for (let k = 0; k < row.length; k++) {
        const hk = row[k] / stripW;
        out[i + k] = { x, y: yy, w: stripW, h: hk };
        yy += hk;
      }
      x += stripW;
      w -= stripW;
    } else {
      const stripH = sum / w;
      let xx = x;
      for (let k = 0; k < row.length; k++) {
        const wk = row[k] / stripH;
        out[i + k] = { x: xx, y, w: wk, h: stripH };
        xx += wk;
      }
      y += stripH;
      h -= stripH;
    }
    i = j;
  }
  return out;
}

// -------------------------------------------------------- Catmull–Rom curves --

export interface Bezier {
  p0: Point;
  cp1: Point;
  cp2: Point;
  p1: Point;
}

/** Uniform Catmull–Rom through `pts`, as cubic Béziers with clamped ends. */
export function catmullRom(pts: Point[]): Bezier[] {
  const n = pts.length;
  const at = (i: number) => pts[Math.max(0, Math.min(n - 1, i))];
  const out: Bezier[] = [];
  for (let i = 0; i < n - 1; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    out.push({
      p0: p1,
      cp1: { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 },
      cp2: { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 },
      p1: p2,
    });
  }
  return out;
}

/** Closed uniform Catmull–Rom loop. */
export function catmullRomClosed(pts: Point[]): Bezier[] {
  const n = pts.length;
  const at = (i: number) => pts[((i % n) + n) % n];
  const out: Bezier[] = [];
  for (let i = 0; i < n; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    out.push({
      p0: p1,
      cp1: { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 },
      cp2: { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 },
      p1: p2,
    });
  }
  return out;
}

// ------------------------------------------------------- marching squares --

export interface Segment {
  a: Point;
  b: Point;
}

/**
 * Marching squares at `level` over a grid of cell-centre values; coordinates are
 * in grid units (x = column, y = row). A square with any `null` corner emits nothing.
 * Corner bits: tl = 8, tr = 4, br = 2, bl = 1 (value ≥ level).
 */
export function marchingSquares(grid: (number | null)[][], level: number): Segment[] {
  const out: Segment[] = [];
  for (let r = 0; r < grid.length - 1; r++) {
    for (let c = 0; c < grid[r].length - 1; c++) {
      const tl = grid[r][c];
      const tr = grid[r][c + 1];
      const br = grid[r + 1][c + 1];
      const bl = grid[r + 1][c];
      if (tl === null || tr === null || br === null || bl === null) continue;
      const code = (tl >= level ? 8 : 0) | (tr >= level ? 4 : 0) | (br >= level ? 2 : 0) | (bl >= level ? 1 : 0);
      if (code === 0 || code === 15) continue;
      const lerp = (v0: number, v1: number) => (v1 === v0 ? 0.5 : (level - v0) / (v1 - v0));
      const top: Point = { x: c + lerp(tl, tr), y: r };
      const right: Point = { x: c + 1, y: r + lerp(tr, br) };
      const bottom: Point = { x: c + lerp(bl, br), y: r + 1 };
      const left: Point = { x: c, y: r + lerp(tl, bl) };
      switch (code) {
        case 1: case 14: out.push({ a: left, b: bottom }); break;
        case 2: case 13: out.push({ a: bottom, b: right }); break;
        case 3: case 12: out.push({ a: left, b: right }); break;
        case 4: case 11: out.push({ a: top, b: right }); break;
        case 6: case 9: out.push({ a: top, b: bottom }); break;
        case 7: case 8: out.push({ a: left, b: top }); break;
        case 5: out.push({ a: left, b: top }, { a: bottom, b: right }); break;
        case 10: out.push({ a: top, b: right }, { a: left, b: bottom }); break;
      }
    }
  }
  return out;
}

/** Contour levels every `step` BPM strictly inside [min, max]. */
export function contourLevels(min: number, max: number, step = 5): number[] {
  const levels: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max; v += step) {
    if (v > min && v < max) levels.push(v);
  }
  return levels;
}

// ------------------------------------------------------------- 13 groove --

export function rillenPoint(dayIndex: number, daysInYear: number, Rd: number): { r: number; theta: number } {
  return {
    r: 0.74 * Rd + (0.24 * Rd * dayIndex) / daysInYear,
    theta: -Math.PI / 2 + (2 * Math.PI * 12 * dayIndex) / daysInYear,
  };
}

export function rillenNotchLength(plays: number, Rd: number): number {
  return 0.012 * Rd * Math.min(plays, 8);
}

// --------------------------------------------------------------- 11 salon --

export type SalonSlot = [cx: number, cy: number, side: number];

export const SALON_TALL: SalonSlot[] = [
  [0.5, 0.45, 0.4], [0.17, 0.2, 0.26], [0.83, 0.22, 0.26], [0.16, 0.62, 0.22], [0.84, 0.66, 0.24],
  [0.38, 0.86, 0.2], [0.64, 0.88, 0.18], [0.4, 0.1, 0.16], [0.6, 0.11, 0.14],
];

export const SALON_WIDE: SalonSlot[] = [
  [0.5, 0.48, 0.7], [0.16, 0.28, 0.4], [0.85, 0.3, 0.42], [0.15, 0.76, 0.36], [0.85, 0.76, 0.36],
  [0.33, 0.92, 0.16], [0.67, 0.92, 0.16], [0.33, 0.07, 0.12], [0.67, 0.07, 0.12],
];

/** Frame rect (square) of the salon portrait with `rank` (1-based). */
export function salonFrame(art: Rect, rank: number, sec: number, maxSec: number): Rect {
  const table = art.w / art.h < 1.2 ? SALON_TALL : SALON_WIDE;
  const slot = table[rank - 1];
  if (!slot) throw new Error(exhibitionErrorStrings.noSalonPlace(rank));
  const slotSide = slot[2] * Math.min(art.w, art.h);
  const side = rank === 1 ? slotSide : slotSide * (0.62 + 0.38 * Math.sqrt(maxSec > 0 ? sec / maxSec : 0));
  const cx = art.x + slot[0] * art.w;
  const cy = art.y + slot[1] * art.h;
  return { x: cx - side / 2, y: cy - side / 2, w: side, h: side };
}

// ------------------------------------------------------------ colour matrices --

/** 4×5 colour matrix, rows R,G,B,A; offsets in 0..1 units (Android multiplies by 255). */
export type ColorMatrix = number[];

export function duotoneMatrix(dark: [number, number, number], light: [number, number, number]): ColorMatrix {
  const m: number[] = [];
  for (let c = 0; c < 3; c++) {
    const d = dark[c] / 255;
    const k = (light[c] - dark[c]) / 255;
    m.push(k * 0.2126, k * 0.7152, k * 0.0722, 0, d);
  }
  m.push(0, 0, 0, 1, 0);
  return m;
}

const TINT = [1.0, 0.78, 0.55];

/** Negative → positive develop: M(d) = (1 − d)·M_neg + d·I. */
export function developMatrix(d: number): ColorMatrix {
  const m: number[] = [];
  for (let c = 0; c < 3; c++) {
    const row = [0, 0, 0, 0, 0];
    row[c] = (1 - d) * -TINT[c] + d;
    row[4] = (1 - d) * TINT[c];
    m.push(...row);
  }
  m.push(0, 0, 0, 1, 0);
  return m;
}

/** Apply a 4×5 matrix to one RGBA pixel (0..255). */
export function applyMatrix(m: ColorMatrix, r: number, g: number, b: number, a: number): [number, number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const an = a / 255;
  const out: number[] = [];
  for (let row = 0; row < 4; row++) {
    const o = row * 5;
    const v = m[o] * rn + m[o + 1] * gn + m[o + 2] * bn + m[o + 3] * an + m[o + 4];
    out.push(Math.max(0, Math.min(255, Math.round(v * 255))));
  }
  return [out[0], out[1], out[2], out[3]];
}

// ------------------------------------------------------------ 15 self-portrait --

export function selbstAxisAngle(k: number): number {
  return -Math.PI / 2 + (k * Math.PI) / 3;
}

export function selbstAxisRadius(value: number | null, R: number): number {
  const v = value === null ? 50 : value;
  return R * (0.18 + (0.82 * v) / 100);
}

export function selbstContourRadius(rk: number, j: number, k: number, seed: number, R: number): number {
  const s = 1 - 0.022 * j;
  return rk * s + Math.sin(0.7 * j + 1.3 * k + (seed % 628) / 100) * 0.006 * R;
}

// --------------------------------------------------------------- 07 frieze --

export type Format = "story" | "quadrat" | "hochformat" | "a4";

export function friezeGrid(format: Format): { cols: number; rows: number } {
  return format === "story" || format === "a4" ? { cols: 3, rows: 4 } : { cols: 4, rows: 3 };
}

/** Cell rect, panel rect (bottom-aligned skyline) and caption band of month index m0. */
export function friezeCell(
  art: Rect,
  format: Format,
  m0: number,
  sec: number,
  maxSec: number,
  u: number,
): { cell: Rect; panel: Rect; caption: Rect } {
  const { cols, rows } = friezeGrid(format);
  const gap = 12 * u;
  const cw = (art.w - gap * (cols - 1)) / cols;
  const ch = (art.h - gap * (rows - 1)) / rows;
  const col = m0 % cols;
  const row = Math.floor(m0 / cols);
  const cell = { x: art.x + col * (cw + gap), y: art.y + row * (ch + gap), w: cw, h: ch };
  const band = 40 * u;
  const ph = (ch - band) * (0.35 + 0.65 * (maxSec > 0 ? sec / maxSec : 0));
  const panel = { x: cell.x, y: cell.y + ch - band - ph, w: cw, h: ph };
  const caption = { x: cell.x, y: cell.y + ch - band, w: cw, h: band };
  return { cell, panel, caption };
}

// ------------------------------------------------------------- 08 river --

export function riverX(art: Rect, month0: number): number {
  return art.x + (art.w * month0) / 11;
}

/** Map a stream value onto A's middle 80 %, inverted (larger y_value = higher). */
export function riverY(art: Rect, value: number, yMin: number, yMax: number): number {
  const span = yMax - yMin || 1;
  const top = art.y + 0.1 * art.h;
  const h = 0.8 * art.h;
  return top + h - ((value - yMin) / span) * h;
}

// ------------------------------------------------------------- 10 shelf --

/** Spine height fraction from the album id (sha256 hex prefix, spec §5/10). */
export function spineHeightFactor(albumId: string): number {
  const h = sha256Hex(albumId);
  const v = parseInt(h.slice(0, 8), 16) / 2 ** 32;
  return 0.55 + 0.2 * (v - Math.floor(v));
}

// ------------------------------------------------------------- sha256 (sync) --

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** Synchronous SHA-256 of a UTF-8 string, lowercase hex. */
export function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const total = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(total);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(total - 8, Math.floor(bitLen / 2 ** 32));
  view.setUint32(total - 4, bitLen >>> 0);
  const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const W = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  return Array.from(H, (x) => x.toString(16).padStart(8, "0")).join("");
}
