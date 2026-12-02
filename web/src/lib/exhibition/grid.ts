/**
 * Frame grid of every exhibit and poster (spec §4.1). All values in pixels of the
 * target surface; `u = W / 1080`.
 */
import type { Format, Rect } from "./geometry";

export type { Format, Rect };

export const FORMAT_SIZE: Record<Format, [number, number]> = {
  story: [1080, 1920],
  quadrat: [1080, 1080],
  hochformat: [1080, 1350],
  a4: [2480, 3508],
};

export const FORMAT_LABEL: Record<Format, string> = {
  story: "Story",
  quadrat: "Quadrat",
  hochformat: "Hochformat",
  a4: "Druck A4",
};

const MARGIN: Record<Format, number> = { story: 0.06, quadrat: 0.07, hochformat: 0.07, a4: 0.08 };
const ART_RATIO: Record<Format, number> = { story: 0.56, quadrat: 0.58, hochformat: 0.58, a4: 0.56 };

/**
 * Minimum height of the text block T (in u) for poster formats. The spec ratios leave
 * T at 36u (Quadrat) and 149u (Hochformat), too small for numeral + lead; there the
 * art box gives up height so T reaches this minimum (documented deviation).
 */
const T_MIN_U: Record<Format, number> = { story: 0, quadrat: 230, hochformat: 260, a4: 260 };

export const WERK_LINE_U = 38;
export const WERK_SIZE_U = 28;
export const WERK_LINES = 5;
export const FOOT_SIZE_U = 24;
export const FOOT_LINE_U = 32;
export const PLATE_SIZE_U = 24;
export const CHIP_U = 22;
export const CHIP_GAP_U = 6;

export interface Frame {
  format: Format;
  W: number;
  H: number;
  u: number;
  /** Passe-partout margin. */
  m: number;
  /** Inner box: frame inset by m + 24u. */
  B: Rect;
  /** Art box. */
  A: Rect;
  /** Text block. */
  T: Rect;
  /** Werkschild block (5 lines), top = rule; height 0 when hidden. */
  werk: Rect;
  /** Footnote area: above the Werkschild rule, or above the plate when the Werkschild is off. */
  foot: Rect;
  /** One-line plate „04 · BOHRKERN“ (bottom-left, on the brand baseline); `null` with the Werkschild. */
  plate: Rect | null;
  /** Pigment chip row (bottom-right). */
  chips: Rect;
  /** Baseline of „LOGGERYTHM“ under the chips. */
  brandBaseline: number;
  /** Baseline of the header row. */
  headerBaseline: number;
  werkschild: boolean;
}

export interface FrameOptions {
  werkschild: boolean;
  /** Footnote lines above the Werkschild rule (0–2). */
  footnoteLines: number;
}

export function computeFrame(format: Format, W: number = FORMAT_SIZE[format][0], options: FrameOptions): Frame {
  const [fw, fh] = FORMAT_SIZE[format];
  if (!(W > 0)) throw new Error(`Hörjahr-Raster: ungültige Breite ${W}.`);
  const H = (W * fh) / fw;
  const u = W / (format === "a4" ? 1080 : fw);
  const m = MARGIN[format] * W;
  const inset = m + 24 * u;
  const B: Rect = { x: inset, y: inset, w: W - 2 * inset, h: H - 2 * inset };
  const Bbottom = B.y + B.h;

  const chipsW = 5 * CHIP_U * u + 4 * CHIP_GAP_U * u;
  const brandBaseline = Bbottom - 2 * u;
  const chips: Rect = { x: B.x + B.w - chipsW, y: brandBaseline - 28 * u - 14 * u - CHIP_U * u, w: chipsW, h: CHIP_U * u };

  // Footnotes are always drawn when present (no silent failures), with or without the Werkschild.
  const footLines = Math.max(0, Math.min(2, options.footnoteLines));
  const footH = footLines * FOOT_LINE_U * u;
  const werkH = options.werkschild ? 12 * u + WERK_LINES * WERK_LINE_U * u : 0;
  const werk: Rect = { x: B.x, y: Bbottom - werkH, w: 0.62 * B.w, h: werkH };
  let foot: Rect;
  let plate: Rect | null;
  let textBottom: number;
  if (options.werkschild) {
    plate = null;
    foot = { x: B.x, y: werk.y - 10 * u - footH, w: 0.62 * B.w, h: footH };
    textBottom = foot.y - 32 * u + (footH === 0 ? 10 * u : 0);
  } else {
    const plateTop = brandBaseline - 28 * u;
    // Plate and footnotes run up to the pigment chips (they share the bottom band).
    const w = chips.x - 24 * u - B.x;
    plate = { x: B.x, y: plateTop, w, h: 28 * u };
    foot = { x: B.x, y: plateTop - 10 * u - footH, w, h: footH };
    // The text block also stays clear of the pigment chips on the right.
    textBottom = Math.min(footH > 0 ? foot.y : plateTop, chips.y) - 24 * u;
  }
  const artTop = B.y + 72 * u;
  let artH = B.h * ART_RATIO[format];
  const tMin = T_MIN_U[format] * u;
  const tTop = () => artTop + artH + 40 * u;
  if (tMin > 0 && textBottom - tTop() < tMin) {
    artH = Math.max(B.h * 0.3, textBottom - tMin - 40 * u - artTop);
  }
  const A: Rect = { x: B.x, y: artTop, w: B.w, h: artH };
  const T: Rect = { x: B.x, y: tTop(), w: B.w, h: Math.max(0, textBottom - tTop()) };

  return {
    format, W, H, u, m, B, A, T, werk, foot, plate, chips, brandBaseline,
    headerBaseline: B.y + 26 * u,
    werkschild: options.werkschild,
  };
}

/** Story stage fitted into a viewport box (letterboxed 9:16). */
export function fitStage(viewW: number, viewH: number): { x: number; y: number; w: number; h: number } {
  const w = Math.min(viewW, (viewH * 9) / 16);
  const h = (w * 16) / 9;
  return { x: (viewW - w) / 2, y: (viewH - h) / 2, w, h };
}
