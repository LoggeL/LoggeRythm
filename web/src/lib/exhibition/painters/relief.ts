import { win } from "../timeline";
import { t } from "../strings";
import { fmtInt, monthName, monthShort } from "../format";
import { contourLevels, marchingSquares } from "../geometry";
import { line, mono } from "../draw";
import { mixHex, rgba } from "../color";
import type { PaintEnv } from "../scene";
import { altText, baseCopy, need, type Painter } from "./common";

function gridBox(env: PaintEnv) {
  const { A, u } = env;
  const x = A.x + 52 * u;
  const y = A.y + 24 * u;
  const w = A.w - 52 * u;
  const h = A.h - 24 * u - 70 * u;
  return { x, y, w, h, cw: w / 24, ch: h / 12 };
}

export function reliefDayparts(env: PaintEnv): string | null {
  const d = need(env.data.relief, "relief").dayparts;
  const parts: string[] = [];
  if (d.morgens !== null) parts.push(t("relief.daypart.morgens", { bpm: d.morgens }));
  if (d.tags !== null) parts.push(t("relief.daypart.tags", { bpm: d.tags }));
  if (d.abends !== null) parts.push(t("relief.daypart.abends", { bpm: d.abends }));
  if (d.nachts !== null) parts.push(t("relief.daypart.nachts", { bpm: d.nachts }));
  const list = parts.join(", ");
  return parts.length ? t("relief.dayparts", { parts: list.charAt(0).toUpperCase() + list.slice(1) }) : null;
}

export const relief: Painter = {
  tilt: true,
  copy(env) {
    const { data, opts } = env;
    const r = need(data.relief, "relief");
    const lead = [t("relief.lead", { median: r.median_bpm }), reliefDayparts(env)].filter(Boolean).join(" ");
    const notes: string[] = [];
    if (!opts.abstrakt) {
      notes.push(t("relief.extremes", { t: data.tracks[r.slowest.track].title, a: r.slowest.bpm, t2: data.tracks[r.fastest.track].title, b: r.fastest.bpm }));
    }
    const display = t("relief.display", { median: r.median_bpm });
    return {
      ...baseCopy("relief"),
      display,
      lead,
      notes,
      material: t("relief.material", { measured: fmtInt(r.measured_plays), coverage: r.coverage_pct }),
      masse: t("relief.masse"),
      windows: { display: [0.6, 0.85], lead: [0.85, 1], notes: [0.9, 1], werk: [0.85, 1] },
      alt: altText("relief", [display + ".", lead, ...notes, t("relief.coverage", { coverage: r.coverage_pct })]),
    };
  },
  paint(ctx, env, p) {
    const { data, u, colors } = env;
    const r = need(data.relief, "relief");
    const g = gridBox(env);
    const low = colors.pigSolid(3);
    const high = colors.pigSolid(2);
    const span = Math.max(1, r.max_bpm - r.min_bpm);

    // Fills
    const fa = win(p, 0, 0.3);
    for (let m = 0; m < 12; m++) {
      for (let h = 0; h < 24; h++) {
        const v = r.grid[m][h];
        const x = g.x + h * g.cw;
        const y = g.y + m * g.ch;
        const delay = (m * 24 + h) / (12 * 24);
        const a = Math.min(1, fa * 1.6 - delay * 0.6);
        if (a <= 0) continue;
        if (v === null) {
          ctx.save();
          ctx.globalAlpha = a;
          ctx.beginPath();
          ctx.rect(x, y, g.cw, g.ch);
          ctx.clip();
          ctx.strokeStyle = rgba(colors.muted, 0.3);
          ctx.lineWidth = 1 * u;
          for (let k = -g.ch; k < g.cw + g.ch; k += 8 * u) {
            ctx.beginPath();
            ctx.moveTo(x + k, y + g.ch);
            ctx.lineTo(x + k + g.ch, y);
            ctx.stroke();
          }
          ctx.restore();
        } else {
          ctx.globalAlpha = a;
          ctx.fillStyle = mixHex(low, high, Math.max(0, Math.min(1, (v - r.min_bpm) / span)));
          ctx.fillRect(x, y, g.cw + 0.5, g.ch + 0.5);
          ctx.globalAlpha = 1;
        }
      }
    }

    // Contours (marching squares over cell centres)
    const levels = contourLevels(r.min_bpm, r.max_bpm, 5);
    ctx.save();
    ctx.lineWidth = 1.2 * u;
    ctx.lineCap = "round";
    levels.forEach((level, i) => {
      const t0 = 0.2 + (0.65 * i) / Math.max(1, levels.length);
      const a = win(p, t0, t0 + 0.06);
      if (a <= 0) return;
      ctx.strokeStyle = rgba(colors.ink, 0.55 * a);
      ctx.beginPath();
      for (const seg of marchingSquares(r.grid, level)) {
        ctx.moveTo(g.x + (seg.a.x + 0.5) * g.cw, g.y + (seg.a.y + 0.5) * g.ch);
        ctx.lineTo(g.x + (seg.b.x + 0.5) * g.cw, g.y + (seg.b.y + 0.5) * g.ch);
      }
      ctx.stroke();
    });
    ctx.restore();

    // Labels, peak
    const la = win(p, 0.85, 1);
    for (let m = 0; m < 12; m++) {
      mono(ctx, env, monthShort(m + 1), g.x - 12 * u, g.y + (m + 0.5) * g.ch + 5 * u, { size: 14, color: colors.muted, align: "right", alpha: win(p, 0, 0.2) });
    }
    for (const h of [0, 6, 12, 18, 23]) {
      mono(ctx, env, String(h).padStart(2, "0"), g.x + (h + 0.5) * g.cw, g.y + g.h + 22 * u, { size: 14, color: colors.muted, align: "center", alpha: win(p, 0, 0.2) });
    }
    if (la > 0) {
      const px = g.x + (r.peak.hour + 0.5) * g.cw;
      const py = g.y + (r.peak.month - 1 + 0.5) * g.ch;
      ctx.save();
      ctx.globalAlpha = la;
      ctx.fillStyle = colors.ink;
      ctx.beginPath();
      ctx.moveTo(px, py - 9 * u);
      ctx.lineTo(px + 8 * u, py + 6 * u);
      ctx.lineTo(px - 8 * u, py + 6 * u);
      ctx.closePath();
      ctx.fill();
      const right = px < g.x + g.w * 0.55;
      const lx = right ? px + 70 * u : px - 70 * u;
      const ly = py - 40 * u < g.y + 20 * u ? py + 50 * u : py - 40 * u;
      line(ctx, px, py, lx, ly, 1 * u, rgba(colors.ink, 0.8));
      ctx.restore();
      mono(ctx, env, t("relief.peak", { bpm: r.peak.bpm, month: monthName(r.peak.month).toUpperCase(), hour: r.peak.hour }), lx + (right ? 6 * u : -6 * u), ly + 5 * u, {
        size: 16, color: colors.ink, align: right ? "left" : "right", alpha: la,
      });
      mono(ctx, env, t("relief.coverage", { coverage: r.coverage_pct }), g.x, g.y + g.h + 54 * u, { size: 16, color: colors.muted, alpha: la });
      // legend: low → high
      const lgW = 160 * u;
      const lgX = g.x + g.w - lgW;
      const lgY = g.y + g.h + 42 * u;
      const lg = ctx.createLinearGradient(lgX, 0, lgX + lgW, 0);
      lg.addColorStop(0, low);
      lg.addColorStop(1, high);
      ctx.globalAlpha = la;
      ctx.fillStyle = lg;
      ctx.fillRect(lgX, lgY, lgW, 8 * u);
      ctx.globalAlpha = 1;
      mono(ctx, env, `${r.min_bpm}`, lgX, lgY + 28 * u, { size: 13, color: colors.muted, alpha: la });
      mono(ctx, env, `${r.max_bpm} BPM`, lgX + lgW, lgY + 28 * u, { size: 13, color: colors.muted, align: "right", alpha: la });
    }
  },
};
