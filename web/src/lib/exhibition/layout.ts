/**
 * Text layout of an exhibit: the copy model a painter produces, fitted into the frame
 * grid (§4.1/§4.2) as positioned runs. The same runs are drawn on canvas for posters
 * and rendered as DOM text (with reveal animation) on the story stage, so both read
 * identically.
 */
import type { ExhibitId, WrappedExhibition } from "./contract";
import type { Frame, Rect } from "./grid";
import { FOOT_LINE_U, FOOT_SIZE_U, PLATE_SIZE_U, WERK_LINE_U, WERK_SIZE_U } from "./grid";
import type { PaintOptions, WallPalette } from "./scene";
import { t } from "./strings";
import { dateOfLocal, exhibitNo, fmtDateMono } from "./format";
import { displayNumber, SHOWN_TOTAL } from "./timeline";

export type Window = [number, number];
export type RevealAnim = "fade" | "rise" | "letters" | "odometer" | "type" | "cut";

export interface ExhibitCopy {
  id: ExhibitId;
  /** Exhibit title for the plate and the Museumsschild (uppercased there). */
  werkTitle: string;
  /** Topic in plain words (mono, pigment colour). */
  eyebrow: string | null;
  /** Display numeral with its unit (Bricolage condensed); max one per exhibit. */
  display: string | null;
  displayAnim?: RevealAnim;
  /** Colour override for the numeral or title (pigment text colour). */
  displayColor?: string;
  title: string | null;
  titleAnim?: RevealAnim;
  subtitle: string | null;
  /** One full sentence that restates the number or name. */
  lead: string | null;
  /** At most two notes. */
  notes: string[];
  /** One- or two-line key of the art (mono, under the art box). */
  legend: string | null;
  material: string;
  masse: string;
  footnotes: string[];
  windows: Partial<Record<"eyebrow" | "display" | "title" | "subtitle" | "lead" | "notes" | "werk" | "legend", Window>>;
  alt: string;
  /** The painter draws all exhibit text itself (Finissage). */
  canvasText?: boolean;
}

export type FontFamilyRole = "display" | "sans" | "mono";

export interface FontSpec {
  family: FontFamilyRole;
  weight: number;
  size: number;
  condensed: boolean;
  /** Letter spacing in em. */
  tracking: number;
  tabular: boolean;
  /** Line advance in px. */
  lineHeight: number;
}

export interface TextRun {
  key: string;
  role: "eyebrow" | "display" | "title" | "subtitle" | "lead" | "note" | "werk" | "foot" | "header" | "brand" | "plate" | "legend";
  text: string;
  x: number;
  /** Baseline. */
  y: number;
  align: "left" | "right" | "center";
  font: FontSpec;
  color: string;
  reveal: Window;
  anim: RevealAnim;
  /** Ascent/descent of the font at this size (for DOM baseline placement). */
  ascent: number;
  descent: number;
}

export interface Measurer {
  width(text: string, font: FontSpec): number;
  metrics(font: FontSpec): { ascent: number; descent: number };
}

export function fontSpec(role: TextRun["role"], u: number, size?: number): FontSpec {
  switch (role) {
    case "display": {
      const s = size ?? 240 * u;
      return { family: "display", weight: 300, size: s, condensed: true, tracking: -0.04, tabular: true, lineHeight: s * 0.92 };
    }
    case "title": {
      const s = size ?? 104 * u;
      return { family: "display", weight: 700, size: s, condensed: false, tracking: -0.02, tabular: false, lineHeight: s * 1.02 };
    }
    case "subtitle": {
      const s = size ?? 34 * u;
      return { family: "sans", weight: 400, size: s, condensed: false, tracking: 0, tabular: false, lineHeight: s * 1.3 };
    }
    case "lead": {
      const s = size ?? 44 * u;
      return { family: "sans", weight: 400, size: s, condensed: false, tracking: -0.005, tabular: false, lineHeight: s * 1.25 };
    }
    case "note": {
      const s = size ?? 30 * u;
      return { family: "sans", weight: 400, size: s, condensed: false, tracking: 0, tabular: false, lineHeight: s * 1.32 };
    }
    case "eyebrow":
    case "header": {
      const s = size ?? 32 * u;
      return { family: "mono", weight: 500, size: s, condensed: false, tracking: 0.12, tabular: true, lineHeight: s * 1.25 };
    }
    case "werk": {
      const s = size ?? WERK_SIZE_U * u;
      return { family: "mono", weight: 500, size: s, condensed: false, tracking: 0.04, tabular: true, lineHeight: WERK_LINE_U * u };
    }
    case "foot": {
      const s = size ?? FOOT_SIZE_U * u;
      return { family: "mono", weight: 400, size: s, condensed: false, tracking: 0.04, tabular: true, lineHeight: FOOT_LINE_U * u };
    }
    case "plate": {
      const s = size ?? PLATE_SIZE_U * u;
      return { family: "mono", weight: 500, size: s, condensed: false, tracking: 0.08, tabular: true, lineHeight: s * 1.2 };
    }
    case "legend": {
      const s = size ?? LEGEND_SIZE_U * u;
      return { family: "mono", weight: 500, size: s, condensed: false, tracking: 0.04, tabular: true, lineHeight: LEGEND_LINE_U * u };
    }
    case "brand": {
      const s = size ?? 28 * u;
      return { family: "mono", weight: 500, size: s, condensed: false, tracking: 0.12, tabular: true, lineHeight: s * 1.2 };
    }
  }
}

/** Raise a font to the story minimum (`minPx` frame pixels); line height scales along. */
export function clampFont(font: FontSpec, minPx: number): FontSpec {
  if (font.size >= minPx) return font;
  return { ...font, size: minPx, lineHeight: (font.lineHeight * minPx) / font.size };
}

export const LEGEND_SIZE_U = 26;
export const LEGEND_LINE_U = 34;
/** Space between the art and its legend. */
export const LEGEND_GAP_U = 18;
/** Smallest legend size (u) before a too-long key is cut visibly with „…“. */
const LEGEND_MIN_U = 22;

/**
 * Legend lines of an exhibit and their font: wrapped at „ · “ boundaries (then words) into
 * the art width, at most two lines. A key that needs more shrinks (not below 22u, never
 * under the story minimum); only then is the second line cut visibly with „…“.
 */
export function legendLayout(legend: string | null, width: number, u: number, minPx: number, m: Measurer): { lines: string[]; font: FontSpec } {
  let font = clampFont(fontSpec("legend", u), minPx);
  if (!legend) return { lines: [], font };
  const split = (f: FontSpec): string[] => {
    const lines: string[] = [];
    for (const part of legend.split(" · ")) {
      const last = lines[lines.length - 1];
      if (last !== undefined && m.width(`${last} · ${part}`, f) <= width) lines[lines.length - 1] = `${last} · ${part}`;
      else if (m.width(part, f) <= width) lines.push(part);
      else lines.push(...wrapWords(part, width, f, m));
    }
    return lines;
  };
  let lines = split(font);
  const floor = Math.max(LEGEND_MIN_U * u, minPx);
  while (lines.length > 2 && font.size > floor) {
    const size = Math.max(floor, font.size * 0.94);
    font = { ...font, size, lineHeight: (font.lineHeight * size) / font.size };
    lines = split(font);
  }
  return { lines: clampLines(lines, 2, width, font, m), font };
}

/** Height (px) the legend takes below the art, gap included; 0 without a legend. */
export function legendHeight(layout: { lines: string[]; font: FontSpec }, u: number): number {
  if (layout.lines.length === 0) return 0;
  return LEGEND_GAP_U * u + layout.lines.length * layout.font.lineHeight;
}

/** The art box minus the legend under it (what the painter draws into). */
export function artRect(A: Rect, legend: { lines: string[]; font: FontSpec }, u: number): Rect {
  return { x: A.x, y: A.y, w: A.w, h: A.h - legendHeight(legend, u) };
}

/**
 * Footnote lines (at most two): each note wraps into the foot width; past two lines the
 * last one is cut visibly with „…“ (the full notes stay in the alt text).
 */
export function footnoteLines(footnotes: string[], width: number, u: number, minPx: number, m: Measurer): string[] {
  const font = clampFont(fontSpec("foot", u), minPx);
  const lines = footnotes.flatMap((note) => wrapWords(note, width, font, m));
  return clampLines(lines, 2, width, font, m);
}

/** A bare number, ordinal or time („34“, „1.633“, „7.“, „23:00“). */
const NUMBER_WORD = /^[\d.,:]*\d[.,:]?$/;

/**
 * Words for wrapping: split on regular spaces only (a no-break space U+00A0 holds), and a
 * number never ends a line — it stays with the word it counts („34 Stunden“, „7. Januar“,
 * „8 %“).
 */
export function wrapUnits(text: string): string[] {
  const words = text.split(/[ \t\n\r]+/).filter(Boolean);
  const units: string[] = [];
  for (let i = 0; i < words.length; i++) {
    let unit = words[i];
    while (NUMBER_WORD.test(words[i]) && i + 1 < words.length) unit = `${unit} ${words[++i]}`;
    units.push(unit);
  }
  return units;
}

/** Greedy word wrap (see `wrapUnits`). */
export function wrapWords(text: string, maxWidth: number, font: FontSpec, m: Measurer): string[] {
  const words = wrapUnits(text);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (!line || m.width(candidate, font) <= maxWidth) {
      line = candidate;
    } else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * Clamp wrapped lines to `maxLines`: the words past the last line join it and
 * the line is cut (by code point) until it fits with an ellipsis, so a long
 * title visibly ends in „…“ instead of losing words silently.
 */
export function clampLines(lines: string[], maxLines: number, maxWidth: number, font: FontSpec, m: Measurer): string[] {
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines - 1);
  let rest = Array.from(lines.slice(maxLines - 1).join(" "));
  while (rest.length > 1 && m.width(`${rest.join("").trimEnd()}…`, font) > maxWidth) rest = rest.slice(0, -1);
  return [...kept, `${rest.join("").trimEnd()}…`];
}

/** Shrink a single line's font until it fits `maxWidth` (not below `minSize`), else ellipsize. */
export function fitLine(text: string, maxWidth: number, font: FontSpec, minSize: number, m: Measurer): { text: string; font: FontSpec } {
  let f = font;
  while (m.width(text, f) > maxWidth && f.size > minSize) {
    const size = Math.max(minSize, f.size * 0.95);
    f = { ...f, size, lineHeight: (f.lineHeight * size) / f.size };
  }
  if (m.width(text, f) <= maxWidth) return { text, font: f };
  let cut = text;
  while (cut.length > 1 && m.width(`${cut}…`, f) > maxWidth) cut = cut.slice(0, -1);
  return { text: `${cut.trimEnd()}…`, font: f };
}

export interface LayoutResult {
  runs: TextRun[];
  /** Notes that did not fit the text block (kept in the alt text). */
  dropped: string[];
}

interface Block {
  role: TextRun["role"];
  lines: string[];
  font: FontSpec;
  color: string;
  window: Window;
  anim: RevealAnim;
  gapBefore: number;
}

/** Museumsschild lines (§4.7), numbered by the shown walk. */
export function werkLines(copy: ExhibitCopy, data: WrappedExhibition, opts: PaintOptions): string[] {
  return [
    t("werk.number", { nn: exhibitNo(displayNumber(copy.id)), total: SHOWN_TOTAL }),
    copy.werkTitle.toUpperCase(),
    opts.zahlen ? t("werk.material", { material: copy.material }) : t("werk.materialPrivate", { year: data.year }),
    t("werk.masse", { masse: copy.masse }),
    t("werk.unikat", { unikat: data.unikat, year: data.year }),
  ];
}

/** One-line plate „04 · BOHRKERN“ (bottom-left) of the story and of posters without Museumsschild. */
export function plateText(copy: ExhibitCopy): string {
  return t("werk.plate", { nn: exhibitNo(displayNumber(copy.id)), title: copy.werkTitle.toUpperCase() });
}

/** Header row text: „HÖRJAHR 2026 · STAND 2. DEZEMBER“ for a Vorpremiere. */
export function headerText(data: WrappedExhibition): string {
  return data.edition === "vorpremiere"
    ? t("frame.headerPreview", { year: data.year, date: fmtDateMono(dateOfLocal(data.cutoff_local), data.year) })
    : t("frame.header", { year: data.year });
}

export function layoutExhibit(
  copy: ExhibitCopy,
  frame: Frame,
  data: WrappedExhibition,
  opts: PaintOptions,
  colors: WallPalette,
  m: Measurer,
): LayoutResult {
  const { u, T, B } = frame;
  const minPx = opts.minTextPx;
  const fs = (role: TextRun["role"], size?: number) => clampFont(fontSpec(role, u, size), minPx);
  const runs: TextRun[] = [];
  const push = (run: Omit<TextRun, "ascent" | "descent">) => {
    const met = m.metrics(run.font);
    runs.push({ ...run, ascent: met.ascent, descent: met.descent });
  };

  // Header row
  const headerFont = fs("header");
  const showName = opts.name && data.user.display_name.trim().length > 0;
  const headerLeft = fitLine(headerText(data), showName ? B.w * 0.62 : B.w, headerFont, Math.max(20 * u, minPx), m);
  const chromeWindow: Window = [0, 0];
  push({ key: "header-left", role: "header", text: headerLeft.text, x: B.x, y: frame.headerBaseline, align: "left", font: headerLeft.font, color: colors.muted, reveal: chromeWindow, anim: "fade" });
  if (showName) {
    const name = fitLine(data.user.display_name.toUpperCase(), B.w * 0.34, headerFont, Math.max(20 * u, minPx), m);
    push({ key: "header-right", role: "header", text: name.text, x: B.x + B.w, y: frame.headerBaseline, align: "right", font: name.font, color: colors.muted, reveal: chromeWindow, anim: "fade" });
  }

  // Brand under the chips
  push({ key: "brand", role: "brand", text: t("frame.brand"), x: B.x + B.w, y: frame.brandBaseline, align: "right", font: fs("brand"), color: colors.muted, reveal: chromeWindow, anim: "fade" });

  const smallWindow = copy.windows.werk ?? [0.85, 1];
  // Museumsschild (posters, on request) or the one-line plate
  if (opts.werkschild && frame.werk.h > 0) {
    werkLines(copy, data, opts).forEach((line, i) => {
      const fitted = fitLine(line, frame.werk.w, fs("werk"), Math.max(20 * u, minPx), m);
      push({
        key: `werk-${i}`, role: "werk", text: fitted.text, x: frame.werk.x,
        y: frame.werk.y + 12 * u + (i + 1) * WERK_LINE_U * u - 10 * u, align: "left", font: fitted.font,
        color: i === 1 ? colors.ink : colors.muted, reveal: smallWindow, anim: "fade",
      });
    });
  } else if (frame.plate && copy.id !== "finissage") {
    // The summary card has its own head; no „14 · FINISSAGE“ plate under it.
    const fitted = fitLine(plateText(copy), frame.plate.w, fs("plate"), Math.max(20 * u, minPx), m);
    push({ key: "plate", role: "plate", text: fitted.text, x: frame.plate.x, y: frame.brandBaseline, align: "left", font: fitted.font, color: colors.muted, reveal: chromeWindow, anim: "fade" });
  }

  // Footnotes: always drawn when present (no silent failures)
  const footFont = fs("foot");
  footnoteLines(copy.footnotes, frame.foot.w, u, minPx, m).forEach((line, i) => {
    push({
      key: `foot-${i}`, role: "foot", text: line, x: frame.foot.x,
      y: frame.foot.y + i * footFont.lineHeight + footFont.size * 0.8, align: "left", font: footFont,
      color: colors.muted, reveal: smallWindow, anim: "fade",
    });
  });

  // Art legend under the art box
  const legend = legendLayout(copy.legend, frame.A.w, u, minPx, m);
  if (legend.lines.length > 0) {
    const top = frame.A.y + frame.A.h - legendHeight(legend, u) + LEGEND_GAP_U * u;
    legend.lines.forEach((line, i) => {
      push({
        key: `legend-${i}`, role: "legend", text: line, x: frame.A.x, y: top + i * legend.font.lineHeight + legend.font.size * 0.8,
        align: "left", font: legend.font, color: colors.muted, reveal: copy.windows.legend ?? [0.5, 0.8], anim: "fade",
      });
    });
  }

  if (copy.canvasText) return { runs, dropped: [] };

  // Text block T
  const isStory = frame.format === "story";
  const minDisplay = (isStory ? 150 : 96) * u;
  const minTitle = (isStory ? 64 : 52) * u;
  const minLead = (isStory ? 36 : 30) * u;
  const minNote = 24 * u;

  let displaySize = 240 * u;
  let titleSize = 104 * u;
  let leadSize = 44 * u;
  let noteSize = 30 * u;
  let eyebrowSize = 32 * u;
  const notes = copy.notes.slice(0, 2);
  const dropped: string[] = copy.notes.slice(2);

  const build = (): { blocks: Block[]; height: number } => {
    const blocks: Block[] = [];
    if (copy.eyebrow) {
      const f = fitLine(copy.eyebrow, T.w, fs("eyebrow", eyebrowSize), Math.max(22 * u, minPx), m);
      blocks.push({ role: "eyebrow", lines: [f.text], font: f.font, color: colors.pigText(0), window: copy.windows.eyebrow ?? [0.7, 0.9], anim: "type", gapBefore: 0 });
    }
    if (copy.display) {
      let font = fs("display", displaySize);
      const w = m.width(copy.display, font);
      if (w > T.w) font = fs("display", (font.size * T.w) / w);
      blocks.push({ role: "display", lines: [copy.display], font, color: copy.displayColor ?? colors.ink, window: copy.windows.display ?? [0.6, 0.85], anim: copy.displayAnim ?? "letters", gapBefore: blocks.length ? 10 * u : 0 });
    }
    if (copy.title) {
      const font = fs("title", titleSize);
      const lines = m.width(copy.title, font) <= T.w ? [copy.title] : clampLines(wrapWords(copy.title, T.w, font, m), 2, T.w, font, m);
      blocks.push({ role: "title", lines, font, color: copy.display ? colors.ink : copy.displayColor ?? colors.ink, window: copy.windows.title ?? [0.6, 0.85], anim: copy.titleAnim ?? "letters", gapBefore: blocks.length ? 18 * u : 0 });
    }
    if (copy.subtitle) {
      const font = fs("subtitle");
      blocks.push({ role: "subtitle", lines: wrapWords(copy.subtitle, T.w, font, m), font, color: colors.muted, window: copy.windows.subtitle ?? copy.windows.title ?? [0.65, 0.9], anim: "fade", gapBefore: 10 * u });
    }
    if (copy.lead) {
      const font = fs("lead", leadSize);
      blocks.push({ role: "lead", lines: wrapWords(copy.lead, T.w, font, m), font, color: colors.ink, window: copy.windows.lead ?? [0.75, 1], anim: "rise", gapBefore: blocks.length ? 24 * u : 0 });
    }
    notes.forEach((note) => {
      const font = fs("note", noteSize);
      blocks.push({ role: "note", lines: wrapWords(note, T.w, font, m), font, color: colors.muted, window: copy.windows.notes ?? [0.8, 1], anim: "rise", gapBefore: 12 * u });
    });
    const height = blocks.reduce((h, b) => h + b.gapBefore + b.lines.length * b.font.lineHeight, 0);
    return { blocks, height };
  };

  const leadLines = () => (copy.lead ? wrapWords(copy.lead, T.w, fs("lead", leadSize), m).length : 0);
  let result = build();
  // Lead: max 2 lines — shrink to the minimum before anything else gives way.
  while (leadLines() > 2 && leadSize > minLead) {
    leadSize = Math.max(minLead, leadSize - 2 * u);
    result = build();
  }
  // Title: max 2 lines — shrink to the minimum before the rest is cut with „…“.
  const titleLines = () => (copy.title ? wrapWords(copy.title, T.w, fs("title", titleSize), m).length : 0);
  while (titleLines() > 2 && titleSize > minTitle) {
    titleSize = Math.max(minTitle, titleSize - 4 * u);
    result = build();
  }
  let guard = 0;
  while (result.height > T.h && guard++ < 200) {
    if (displaySize > minDisplay && copy.display) displaySize = Math.max(minDisplay, displaySize - 6 * u);
    else if (titleSize > minTitle && copy.title) titleSize = Math.max(minTitle, titleSize - 4 * u);
    else if (noteSize > minNote && notes.length) noteSize = Math.max(minNote, noteSize - 1 * u);
    else if (leadSize > minLead && copy.lead) leadSize = Math.max(minLead, leadSize - 2 * u);
    else if (eyebrowSize > 24 * u && copy.eyebrow) eyebrowSize = Math.max(24 * u, eyebrowSize - 2 * u);
    else if (notes.length) dropped.unshift(notes.pop() as string);
    else break;
    result = build();
  }
  if (result.height > T.h + 0.5) {
    throw new Error(`Hörjahr: Text von ${copy.id} passt nicht ins Format ${frame.format} (${Math.round(result.height / u)}u > ${Math.round(T.h / u)}u).`);
  }

  let y = T.y;
  result.blocks.forEach((block, bi) => {
    y += block.gapBefore;
    block.lines.forEach((line, li) => {
      const baseline = y + block.font.size * (block.role === "display" ? 0.8 : block.role === "title" ? 0.82 : 0.78);
      push({
        key: `${block.role}-${bi}-${li}`, role: block.role, text: line, x: T.x, y: baseline, align: "left",
        font: block.font, color: block.color, reveal: block.window, anim: block.anim,
      });
      y += block.font.lineHeight;
    });
  });
  return { runs, dropped };
}

/** CSS font shorthand for canvas. */
export function canvasFont(font: FontSpec, families: { display: string; sans: string; mono: string }): string {
  return `${font.weight} ${font.size.toFixed(2)}px ${families[font.family]}`;
}

/** Draw runs onto a canvas (posters, thumbnails). */
export function drawRuns(ctx: CanvasRenderingContext2D, runs: TextRun[], families: { display: string; sans: string; mono: string }): void {
  for (const run of runs) {
    ctx.save();
    ctx.font = canvasFont(run.font, families);
    applyCanvasTypography(ctx, run.font);
    ctx.fillStyle = run.color;
    ctx.textAlign = run.align;
    ctx.textBaseline = "alphabetic";
    ctx.fillText(run.text, run.x, run.y);
    ctx.restore();
  }
}

export function applyCanvasTypography(ctx: CanvasRenderingContext2D, font: FontSpec): void {
  const c = ctx as CanvasRenderingContext2D & { letterSpacing?: string; fontStretch?: string; fontVariantNumeric?: string };
  if ("letterSpacing" in c) c.letterSpacing = `${(font.tracking * font.size).toFixed(2)}px`;
  if ("fontStretch" in c) c.fontStretch = font.condensed ? "condensed" : "normal";
}

/** Canvas-backed measurer (browser). */
export function canvasMeasurer(families: { display: string; sans: string; mono: string }): Measurer {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Hörjahr: Canvas 2D ist nicht verfügbar.");
  const metricCache = new Map<string, { ascent: number; descent: number }>();
  const setFont = (font: FontSpec) => {
    ctx.font = canvasFont(font, families);
    applyCanvasTypography(ctx, font);
  };
  return {
    width(text, font) {
      setFont(font);
      return ctx.measureText(text).width;
    },
    metrics(font) {
      const key = `${font.family}|${font.weight}|${font.size}|${font.condensed}`;
      const cached = metricCache.get(key);
      if (cached) return cached;
      setFont(font);
      const tm = ctx.measureText("Hg");
      if (typeof tm.fontBoundingBoxAscent !== "number" || typeof tm.fontBoundingBoxDescent !== "number") {
        throw new Error("Hörjahr: Der Browser liefert keine Schriftmetriken (fontBoundingBoxAscent).");
      }
      const value = { ascent: tm.fontBoundingBoxAscent, descent: tm.fontBoundingBoxDescent };
      metricCache.set(key, value);
      return value;
    },
  };
}
