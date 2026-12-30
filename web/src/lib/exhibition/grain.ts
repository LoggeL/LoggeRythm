/** Procedural film grain (from the previous Wrapped canvas), 3 % on the night wall only. */
import type { Ctx } from "./draw";
import { exhibitionErrorStrings } from "./exhibitionErrorStrings";

let grainTile: HTMLCanvasElement | OffscreenCanvas | null = null;

function tile(): HTMLCanvasElement | OffscreenCanvas {
  if (grainTile) return grainTile;
  const size = 160;
  const canvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(size, size) : Object.assign(document.createElement("canvas"), { width: size, height: size });
  const g = canvas.getContext("2d") as Ctx | null;
  if (!g) throw new Error(exhibitionErrorStrings.grainCanvas);
  const img = g.createImageData(size, size);
  let seed = 0x9e3779b9;
  for (let i = 0; i < img.data.length; i += 4) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const v = seed & 0xff;
    img.data[i] = v;
    img.data[i + 1] = v;
    img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  grainTile = canvas;
  return canvas;
}

export function drawGrain(ctx: Ctx, w: number, h: number, wall: string): void {
  if (wall !== "nacht") return;
  const pattern = ctx.createPattern(tile(), "repeat");
  if (!pattern) throw new Error(exhibitionErrorStrings.grainPattern);
  ctx.save();
  ctx.globalAlpha = 0.03;
  ctx.globalCompositeOperation = "overlay";
  ctx.fillStyle = pattern;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
}
