/** Canvas drawing helpers shared by the exhibit painters. */
import type { Rect } from "./geometry";
import { exhibitionErrorStrings } from "./exhibitionErrorStrings";
import type { ColorMatrix } from "./geometry";
import { applyMatrix } from "./geometry";
import { inkOn, rgba } from "./color";
import type { PaintEnv } from "./scene";
import { applyCanvasTypography, canvasFont, fontSpec, type FontSpec } from "./layout";
import { t } from "./strings";

export type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export function setFont(ctx: Ctx, env: PaintEnv, font: FontSpec): void {
  ctx.font = canvasFont(font, env.scene.fonts);
  applyCanvasTypography(ctx as CanvasRenderingContext2D, font);
}

export interface MonoOptions {
  size?: number; // in u
  color?: string;
  align?: CanvasTextAlign;
  baseline?: CanvasTextBaseline;
  weight?: number;
  tracking?: number;
  alpha?: number;
}

/** Font size in frame pixels: `sizeU`·u, never below the story minimum (`minTextPx`). */
export function textPx(env: PaintEnv, sizeU: number): number {
  return Math.max(sizeU * env.u, env.opts.minTextPx);
}

/** Uppercase mono label (Geist Mono). */
export function mono(ctx: Ctx, env: PaintEnv, text: string, x: number, y: number, o: MonoOptions = {}): number {
  const size = textPx(env, o.size ?? 24);
  const font: FontSpec = { family: "mono", weight: o.weight ?? 500, size, condensed: false, tracking: o.tracking ?? 0.08, tabular: true, lineHeight: size * 1.3 };
  ctx.save();
  setFont(ctx, env, font);
  ctx.fillStyle = o.color ?? env.colors.muted;
  ctx.textAlign = o.align ?? "left";
  ctx.textBaseline = o.baseline ?? "alphabetic";
  if (o.alpha !== undefined) ctx.globalAlpha *= o.alpha;
  ctx.fillText(text, x, y);
  const w = ctx.measureText(text).width;
  ctx.restore();
  return w;
}

export function measureMono(ctx: Ctx, env: PaintEnv, text: string, size = 24, tracking = 0.08): number {
  ctx.save();
  const px = textPx(env, size);
  setFont(ctx, env, { family: "mono", weight: 500, size: px, condensed: false, tracking, tabular: true, lineHeight: px });
  const w = ctx.measureText(text).width;
  ctx.restore();
  return w;
}

/** Display-face text (Bricolage). */
export function displayText(
  ctx: Ctx,
  env: PaintEnv,
  text: string,
  x: number,
  y: number,
  o: { size: number; weight?: number; condensed?: boolean; color?: string; align?: CanvasTextAlign; baseline?: CanvasTextBaseline; tracking?: number },
): number {
  ctx.save();
  const px = textPx(env, o.size);
  setFont(ctx, env, {
    family: "display", weight: o.weight ?? 700, size: px, condensed: o.condensed ?? false,
    tracking: o.tracking ?? -0.02, tabular: true, lineHeight: px,
  });
  ctx.fillStyle = o.color ?? env.colors.ink;
  ctx.textAlign = o.align ?? "left";
  ctx.textBaseline = o.baseline ?? "alphabetic";
  ctx.fillText(text, x, y);
  const w = ctx.measureText(text).width;
  ctx.restore();
  return w;
}

export function sansText(ctx: Ctx, env: PaintEnv, text: string, x: number, y: number, o: { size: number; color?: string; align?: CanvasTextAlign; weight?: number }): void {
  ctx.save();
  setFont(ctx, env, { ...fontSpec("note", env.u, textPx(env, o.size)), weight: o.weight ?? 400 });
  ctx.fillStyle = o.color ?? env.colors.ink;
  ctx.textAlign = o.align ?? "left";
  ctx.fillText(text, x, y);
  ctx.restore();
}

export function line(ctx: Ctx, x1: number, y1: number, x2: number, y2: number, width: number, color: string): void {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.lineWidth = width;
  ctx.strokeStyle = color;
  ctx.stroke();
}

export function imageSize(img: CanvasImageSource): { w: number; h: number } {
  if (typeof ImageBitmap !== "undefined" && img instanceof ImageBitmap) return { w: img.width, h: img.height };
  if (typeof HTMLImageElement !== "undefined" && img instanceof HTMLImageElement) return { w: img.naturalWidth, h: img.naturalHeight };
  if (typeof HTMLCanvasElement !== "undefined" && img instanceof HTMLCanvasElement) return { w: img.width, h: img.height };
  if (typeof OffscreenCanvas !== "undefined" && img instanceof OffscreenCanvas) return { w: img.width, h: img.height };
  throw new Error("Exhibition: unknown image type.");
}

/** Center-crop `img` into `rect`. */
export function drawCropped(ctx: Ctx, img: CanvasImageSource, rect: Rect): void {
  const { w, h } = imageSize(img);
  const target = rect.w / rect.h;
  let sw = w;
  let sh = h;
  if (w / h > target) sw = h * target;
  else sh = w / target;
  ctx.drawImage(img, (w - sw) / 2, (h - sh) / 2, sw, sh, rect.x, rect.y, rect.w, rect.h);
}

export type ImageKind = "cover" | "portrait";

/**
 * Draw a cover/portrait into `rect`. Abstrakt: pigment field with „ABSTRAKT“.
 * Missing or failed: grisaille square with „COVER FEHLT“/„PORTRÄT FEHLT“ (visible state).
 * Returns whether the real image was drawn.
 */
export function drawImageSlot(
  ctx: Ctx,
  env: PaintEnv,
  url: string | null,
  rect: Rect,
  kind: ImageKind,
  pigment: number,
  o: { label?: boolean } = {},
): boolean {
  const label = o.label ?? true;
  if (env.opts.abstrakt) {
    ctx.fillStyle = env.colors.pigSolid(pigment);
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    if (label && rect.w > 80 * env.u) {
      mono(ctx, env, t("image.abstract"), rect.x + rect.w / 2, rect.y + rect.h / 2, {
        size: Math.min(24, rect.w / env.u / 9), color: inkOn(env.colors.pigSolid(pigment)), align: "center", baseline: "middle",
      });
    }
    return false;
  }
  const img = url ? env.scene.images.get(url) : null;
  if (!img) {
    ctx.fillStyle = env.colors.grisaille;
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    ctx.save();
    ctx.strokeStyle = rgba(env.colors.ink, 0.12);
    ctx.lineWidth = 1 * env.u;
    ctx.beginPath();
    ctx.moveTo(rect.x, rect.y);
    ctx.lineTo(rect.x + rect.w, rect.y + rect.h);
    ctx.moveTo(rect.x + rect.w, rect.y);
    ctx.lineTo(rect.x, rect.y + rect.h);
    ctx.stroke();
    ctx.restore();
    if (label && rect.w > 70 * env.u) {
      mono(ctx, env, t(kind === "cover" ? "image.coverMissing" : "image.portraitMissing"), rect.x + rect.w / 2, rect.y + rect.h / 2, {
        size: Math.min(22, rect.w / env.u / 10), color: inkOn(env.colors.grisaille), align: "center", baseline: "middle",
      });
    }
    return false;
  }
  drawCropped(ctx, img, rect);
  return true;
}

/** Linear gold gradient across a bbox (reserved for three uses, §4.4). */
export function goldGradient(ctx: Ctx, rect: Rect, gold: [string, string, string]): CanvasGradient {
  const g = ctx.createLinearGradient(rect.x, rect.y, rect.x + rect.w, rect.y + rect.h);
  g.addColorStop(0, gold[0]);
  g.addColorStop(0.5, gold[1]);
  g.addColorStop(1, gold[2]);
  return g;
}

export function star4(ctx: Ctx, x: number, y: number, r: number): void {
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4 - Math.PI / 2;
    const rr = i % 2 === 0 ? r : r * 0.28;
    const px = x + Math.cos(a) * rr;
    const py = y + Math.sin(a) * rr;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

// ------------------------------------------------------- matrix-filtered images --

const matrixCache = new Map<string, HTMLCanvasElement | OffscreenCanvas>();

function makeCanvas(w: number, h: number): HTMLCanvasElement | OffscreenCanvas {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

/** Image resampled to `size`×`size` (center-crop) and filtered through a 4×5 colour matrix, per pixel. */
export function matrixImage(img: CanvasImageSource, cacheKey: string, size: number, matrix: ColorMatrix): CanvasImageSource {
  const key = `${cacheKey}|${size}|${matrix.map((v) => v.toFixed(4)).join(",")}`;
  const cached = matrixCache.get(key);
  if (cached) return cached;
  const canvas = makeCanvas(size, size);
  const c = canvas.getContext("2d") as Ctx | null;
  if (!c) throw new Error(exhibitionErrorStrings.canvas);
  drawCropped(c, img, { x: 0, y: 0, w: size, h: size });
  const data = c.getImageData(0, 0, size, size);
  const px = data.data;
  for (let i = 0; i < px.length; i += 4) {
    const [r, g, b, a] = applyMatrix(matrix, px[i], px[i + 1], px[i + 2], px[i + 3]);
    px[i] = r;
    px[i + 1] = g;
    px[i + 2] = b;
    px[i + 3] = a;
  }
  c.putImageData(data, 0, 0);
  if (matrixCache.size > 96) matrixCache.delete(matrixCache.keys().next().value as string);
  matrixCache.set(key, canvas);
  return canvas;
}

/** Tiny (16×16) image upscaled with smoothing: the guess-board blur (§5/13). */
export function blurredImage(img: CanvasImageSource, cacheKey: string): CanvasImageSource {
  const key = `blur|${cacheKey}`;
  const cached = matrixCache.get(key);
  if (cached) return cached;
  const canvas = makeCanvas(16, 16);
  const c = canvas.getContext("2d") as Ctx | null;
  if (!c) throw new Error(exhibitionErrorStrings.canvas);
  c.imageSmoothingEnabled = true;
  c.imageSmoothingQuality = "high";
  drawCropped(c, img, { x: 0, y: 0, w: 16, h: 16 });
  matrixCache.set(key, canvas);
  return canvas;
}

/** Ease helper for visible-character counts in typed labels. */
export function typed(text: string, e: number): string {
  return text.slice(0, Math.round(text.length * Math.max(0, Math.min(1, e))));
}

/**
 * Mono label wrapped into `maxW`: breaks at „ · “ first, then between words. A single word
 * wider than `maxW` stays whole (visible overflow beats a silent cut).
 */
export function wrapMono(ctx: Ctx, env: PaintEnv, text: string, maxW: number, size: number, tracking = 0.08): string[] {
  const lines: string[] = [];
  for (const part of text.split(" · ")) {
    const last = lines[lines.length - 1];
    if (last !== undefined && measureMono(ctx, env, `${last} · ${part}`, size, tracking) <= maxW) {
      lines[lines.length - 1] = `${last} · ${part}`;
      continue;
    }
    let line = "";
    for (const word of part.split(" ")) {
      const candidate = line ? `${line} ${word}` : word;
      if (line && measureMono(ctx, env, candidate, size, tracking) > maxW) {
        lines.push(line);
        line = word;
      } else line = candidate;
    }
    if (line) lines.push(line);
  }
  return lines;
}

/** Mono label cut visibly with „…“ to fit `maxW` (for captions under a fixed cell). */
export function fitMono(ctx: Ctx, env: PaintEnv, text: string, maxW: number, size: number, tracking = 0.08): string {
  if (measureMono(ctx, env, text, size, tracking) <= maxW) return text;
  let chars = Array.from(text);
  while (chars.length > 1 && measureMono(ctx, env, `${chars.join("").trimEnd()}…`, size, tracking) > maxW) chars = chars.slice(0, -1);
  return `${chars.join("").trimEnd()}…`;
}
