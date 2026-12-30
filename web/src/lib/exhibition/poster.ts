/**
 * Composition of one exhibit onto a surface: wall, passe-partout, Werkschild chrome,
 * the painter's art and the laid-out text. Used for posters (PNG export, thumbnails)
 * and, minus the text, for the story stage.
 */
import type { ExhibitId, WrappedExhibition } from "./contract";
import { exhibitionErrorStrings } from "./exhibitionErrorStrings";
import { computeFrame, FORMAT_SIZE, type Format, type Frame } from "./grid";
import {
  artRect,
  canvasMeasurer,
  drawRuns,
  footnoteLines,
  layoutExhibit,
  legendLayout,
  type ExhibitCopy,
  type LayoutResult,
  type Measurer,
} from "./layout";
import { makeEnv, type PaintEnv, type PaintOptions, type Scene, type StageKey } from "./scene";
import { PAINTERS, type Painter } from "./painters";
import { fuenfPosterStep } from "./painters/dieFuenf";
import { goldGradient, type Ctx } from "./draw";
import { drawGrain } from "./grain";
import { rgba } from "./color";
import { exhibitNo } from "./format";
import { displayNumber } from "./timeline";

export interface Composition {
  env: PaintEnv;
  painter: Painter;
  copy: ExhibitCopy;
  frame: Frame;
}

/**
 * The Museumsschild is a poster option only: the story never shows it, and the Finissage
 * (a summary card) never carries one.
 */
function werkschildFor(key: StageKey, opts: PaintOptions): boolean {
  if (key === "finissage" || opts.mode === "story") return false;
  return opts.werkschild;
}

export function compose(scene: Scene, key: StageKey, format: Format, width: number, opts: PaintOptions, m: Measurer = canvasMeasurer(scene.fonts)): Composition {
  const painter = PAINTERS[key];
  const werkschild = werkschildFor(key, opts);
  const o = { ...opts, werkschild };
  const frame0 = computeFrame(format, width, { werkschild, footnoteLines: 0 });
  const copy0 = painter.copy(makeEnv(scene, frame0, o));
  const footLines = footnoteLines(copy0.footnotes, frame0.foot.w, frame0.u, o.minTextPx, m).length;
  const frame = computeFrame(format, width, { werkschild, footnoteLines: footLines });
  // The painter draws into the art box minus its legend (the legend is a text run under it).
  const legend = legendLayout(copy0.legend, frame.A.w, frame.u, o.minTextPx, m);
  const env = makeEnv(scene, frame, o, artRect(frame.A, legend, frame.u));
  const copy = painter.copy(env);
  return { env, painter, copy, frame };
}

/** Wall background (+ grain on the night wall). */
export function drawWall(ctx: Ctx, env: PaintEnv): void {
  const { frame, colors } = env;
  ctx.fillStyle = colors.bg;
  ctx.fillRect(0, 0, frame.W, frame.H);
  drawGrain(ctx, frame.W, frame.H, env.opts.wall);
}

/** Passe-partout hairline, Werkschild rule and pigment chips. */
export function drawChrome(ctx: Ctx, comp: Composition, alpha = 1): void {
  const { env, painter, frame } = comp;
  const { u, colors } = env;
  const m = frame.m;
  ctx.save();
  ctx.globalAlpha *= alpha;
  if (painter.goldFrame) {
    const rect = { x: m, y: m, w: frame.W - 2 * m, h: frame.H - 2 * m };
    ctx.strokeStyle = goldGradient(ctx, rect, colors.gold);
    ctx.lineWidth = 5 * u;
    ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
    ctx.lineWidth = 1.2 * u;
    ctx.strokeRect(rect.x + 10 * u, rect.y + 10 * u, rect.w - 20 * u, rect.h - 20 * u);
  } else {
    ctx.strokeStyle = rgba(colors.muted, 0.4);
    ctx.lineWidth = 2 * u;
    ctx.strokeRect(m, m, frame.W - 2 * m, frame.H - 2 * m);
  }
  if (frame.werkschild && frame.werk.h > 0) {
    ctx.fillStyle = colors.muted;
    ctx.fillRect(frame.werk.x, frame.werk.y, frame.werk.w, 2 * u);
  }
  for (let i = 0; i < 5; i++) {
    ctx.fillStyle = colors.pigSolid(i);
    ctx.fillRect(frame.chips.x + i * (frame.chips.h + 6 * u), frame.chips.y, frame.chips.h, frame.chips.h);
  }
  ctx.restore();
}

export function layoutFor(comp: Composition): LayoutResult {
  return layoutExhibit(comp.copy, comp.frame, comp.env.data, comp.env.opts, comp.env.colors, canvasMeasurer(comp.env.scene.fonts));
}

/**
 * Render a full poster (p = 1) into a new canvas. Die Fünf always prints #2 ({@link fuenfPosterStep},
 * same as Android): the guess board that opens the story chapter is never a poster.
 */
export function renderPosterCanvas(scene: Scene, key: StageKey, format: Format, opts: PaintOptions, width = FORMAT_SIZE[format][0]): HTMLCanvasElement {
  const step = key === "die_fuenf" ? fuenfPosterStep(scene.data) : opts.step;
  const comp = compose(scene, key, format, width, { ...opts, step, mode: "poster", focus: null, ambientMs: 0, particleDots: false });
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(comp.frame.W);
  canvas.height = Math.round(comp.frame.H);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error(exhibitionErrorStrings.canvas);
  drawWall(ctx, comp.env);
  drawChrome(ctx, comp);
  ctx.save();
  comp.painter.paint(ctx, comp.env, 1);
  ctx.restore();
  drawRuns(ctx, layoutFor(comp).runs, scene.fonts);
  return canvas;
}

export function canvasToPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error(exhibitionErrorStrings.pngExport));
    }, "image/png");
  });
}

export async function renderPoster(scene: Scene, id: ExhibitId, format: Format, opts: PaintOptions): Promise<Blob> {
  return canvasToPng(renderPosterCanvas(scene, id, format, opts));
}

export function posterFileName(data: WrappedExhibition, id: ExhibitId, format: Format): string {
  return `loggerythm-${data.year}-${exhibitNo(displayNumber(id))}-${id}-${format}.png`;
}
