/** The Signatur: every play as a dot on the year spiral (Vernissage, Finissage, particles). */
import type { WrappedExhibition } from "../contract";
import { dotRadius, spiralPoint, spiralRadius, type Rect } from "../geometry";
import type { Ctx } from "../draw";
import { mono } from "../draw";
import { rgba } from "../color";
import type { PaintEnv } from "../scene";
import { monthShort } from "../format";

export interface SignaturPoints {
  n: number;
  x: Float32Array;
  y: Float32Array;
  r: Float32Array;
  pig: Uint8Array;
  day: Uint16Array;
  minute: Uint16Array;
  R: number;
  cx: number;
  cy: number;
}

const cache = new Map<string, SignaturPoints>();

/** Positions of every Signatur point inside `rect` (cached per payload + rect). */
export function signaturPoints(data: WrappedExhibition, rect: Rect, u: number): SignaturPoints {
  const key = `${data.snapshot_id}|${rect.x.toFixed(1)}|${rect.y.toFixed(1)}|${rect.w.toFixed(1)}|${rect.h.toFixed(1)}|${u.toFixed(3)}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const v = data.vernissage;
  const n = v.point_count;
  const R = spiralRadius(rect);
  const center = { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
  const out: SignaturPoints = {
    n, R, cx: center.x, cy: center.y,
    x: new Float32Array(n), y: new Float32Array(n), r: new Float32Array(n),
    pig: new Uint8Array(n), day: new Uint16Array(n), minute: new Uint16Array(n),
  };
  for (let j = 0; j < n; j++) {
    const day = v.points[j * 4];
    const minute = v.points[j * 4 + 1];
    const pt = spiralPoint(day, minute, j, data.totals.days_in_year, center, R);
    out.x[j] = pt.x;
    out.y[j] = pt.y;
    out.r[j] = dotRadius(v.points[j * 4 + 3], u);
    out.pig[j] = v.points[j * 4 + 2];
    out.day[j] = day;
    out.minute[j] = minute;
  }
  if (cache.size > 12) cache.delete(cache.keys().next().value as string);
  cache.set(key, out);
  return out;
}

/** Faint calendar guide: quarter rings and the four clock hours. */
export function drawSignaturGuide(ctx: Ctx, env: PaintEnv, pts: SignaturPoints, alpha: number): void {
  if (alpha <= 0) return;
  const { u } = env;
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.strokeStyle = rgba(env.colors.muted, 0.16);
  ctx.lineWidth = 1 * u;
  ctx.setLineDash([2 * u, 7 * u]);
  for (const month of [1, 4, 7, 10]) {
    const dayStart = Math.round((new Date(Date.UTC(env.data.year, month - 1, 1)).getTime() - Date.UTC(env.data.year, 0, 1)) / 86400000);
    const r = pts.R * Math.sqrt((dayStart + 0.5) / env.data.totals.days_in_year);
    if (r < 6 * u) continue;
    ctx.beginPath();
    ctx.arc(pts.cx, pts.cy, r, 0, Math.PI * 2);
    ctx.stroke();
    mono(ctx, env, monthShort(month), pts.cx + 6 * u, pts.cy - r - 6 * u, { size: 16, color: rgba(env.colors.muted, 0.55) });
  }
  ctx.setLineDash([]);
  ctx.strokeStyle = rgba(env.colors.muted, 0.28);
  ctx.beginPath();
  ctx.arc(pts.cx, pts.cy, pts.R * 1.03, 0, Math.PI * 2);
  ctx.stroke();
  const labels = ["00", "06", "12", "18"];
  labels.forEach((label, i) => {
    const a = -Math.PI / 2 + (i * Math.PI) / 2;
    const r0 = pts.R * 1.03;
    ctx.beginPath();
    ctx.moveTo(pts.cx + Math.cos(a) * r0, pts.cy + Math.sin(a) * r0);
    ctx.lineTo(pts.cx + Math.cos(a) * (r0 + 10 * u), pts.cy + Math.sin(a) * (r0 + 10 * u));
    ctx.stroke();
    mono(ctx, env, label, pts.cx + Math.cos(a) * (r0 + 28 * u), pts.cy + Math.sin(a) * (r0 + 28 * u), {
      size: 18, color: rgba(env.colors.muted, 0.7), align: "center", baseline: "middle",
    });
  });
  ctx.restore();
}

/** Draw the first `count` points (chronological) with `alpha`; glow on the newest one while drawing. */
export function drawSignaturPoints(ctx: Ctx, env: PaintEnv, pts: SignaturPoints, count: number, alpha: number, leadGlow: boolean): void {
  const visible = Math.max(0, Math.min(pts.n, Math.floor(count)));
  if (visible === 0 || alpha <= 0) return;
  const paths: Path2D[] = Array.from({ length: 6 }, () => new Path2D());
  for (let j = 0; j < visible; j++) {
    const path = paths[pts.pig[j]];
    path.moveTo(pts.x[j] + pts.r[j], pts.y[j]);
    path.arc(pts.x[j], pts.y[j], pts.r[j], 0, Math.PI * 2);
  }
  ctx.save();
  ctx.globalAlpha *= alpha;
  for (let i = 0; i < 6; i++) {
    ctx.fillStyle = env.colors.pig(i);
    ctx.fill(paths[i]);
  }
  ctx.restore();
  if (leadGlow && visible < pts.n) {
    const j = visible - 1;
    const color = env.colors.pigSolid(pts.pig[j]);
    const g = ctx.createRadialGradient(pts.x[j], pts.y[j], 0, pts.x[j], pts.y[j], 16 * env.u);
    g.addColorStop(0, rgba(color, 0.9));
    g.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(pts.x[j], pts.y[j], 16 * env.u, 0, Math.PI * 2);
    ctx.fill();
  }
}

export function nearestPoint(pts: SignaturPoints, x: number, y: number, maxDist: number): number | null {
  let best = -1;
  let bestD = maxDist * maxDist;
  for (let j = 0; j < pts.n; j++) {
    const dx = pts.x[j] - x;
    const dy = pts.y[j] - y;
    const d = dx * dx + dy * dy;
    if (d < bestD) {
      bestD = d;
      best = j;
    }
  }
  return best < 0 ? null : best;
}
