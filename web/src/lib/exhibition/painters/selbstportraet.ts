import { EASE, win } from "../timeline";
import { t, type StringKey } from "../strings";
import { catmullRomClosed, selbstAxisAngle, selbstAxisRadius, selbstContourRadius } from "../geometry";
import { line, mono } from "../draw";
import { rgba } from "../color";
import type { PaintEnv } from "../scene";
import { altText, baseCopy, dist, need, type Painter } from "./common";

function center(env: PaintEnv) {
  const { A } = env;
  return { cx: A.x + A.w / 2, cy: A.y + A.h / 2 + 10 * env.u, R: 0.4 * Math.min(A.w, A.h) };
}

export const selbstportraet: Painter = {
  copy(env) {
    const { data } = env;
    const s = need(data.selbstportraet, "selbstportraet");
    const between = t("selbst.between", { archetype: s.archetype.name_de.toUpperCase(), neighbour: s.neighbour.name_de.toUpperCase() });
    const traits = s.traits.map((tr) => tr.text_de);
    return {
      ...baseCopy("selbstportraet"),
      eyebrow: t("selbst.eyebrow", { year: data.year }),
      title: s.archetype.name_de,
      titleAnim: "letters",
      lead: s.archetype.meaning_de,
      notes: [between, ...traits],
      material: t("selbst.material"),
      masse: t("selbst.masse"),
      windows: { eyebrow: [0.1, 0.4], title: [0.75, 0.9], lead: [0.85, 1], notes: [0.88, 1], werk: [0.85, 1] },
      alt: altText("selbstportraet", [`${s.archetype.name_de}.`, s.archetype.meaning_de, between + ".", ...traits]),
    };
  },
  paint(ctx, env, p) {
    const { data, u, colors } = env;
    const s = need(data.selbstportraet, "selbstportraet");
    const { cx, cy, R } = center(env);
    const focusAxis = env.opts.focus?.key.startsWith("axis-") && p >= 1 ? Number(env.opts.focus.key.slice(5)) : null;

    // Axes
    s.axes.forEach((axis, k) => {
      const e = EASE.settle(win(p, 0.1 + 0.08 * k, 0.18 + 0.08 * k));
      if (e <= 0) return;
      const a = selbstAxisAngle(k);
      ctx.save();
      if (axis.value === null) ctx.setLineDash([4 * u, 6 * u]);
      line(ctx, cx, cy, cx + Math.cos(a) * R * e, cy + Math.sin(a) * R * e, (focusAxis === k ? 2 : 1) * u, rgba(colors.muted, focusAxis === k ? 0.9 : 0.4));
      ctx.restore();
      const rk = selbstAxisRadius(axis.value, R);
      ctx.fillStyle = colors.ink;
      ctx.globalAlpha = e;
      ctx.beginPath();
      ctx.arc(cx + Math.cos(a) * rk * Math.min(1, e * 1.2), cy + Math.sin(a) * rk * Math.min(1, e * 1.2), 3.5 * u, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
      const lx = cx + Math.cos(a) * 1.12 * R;
      const ly = cy + Math.sin(a) * 1.12 * R;
      const align: CanvasTextAlign = Math.abs(Math.cos(a)) < 0.2 ? "center" : Math.cos(a) > 0 ? "left" : "right";
      mono(ctx, env, t(`selbst.axis.${axis.axis}` as StringKey), lx, ly, { size: 20, color: colors.ink, align, alpha: e });
      mono(ctx, env, axis.value === null ? t("selbst.notMeasured") : axis.raw_label_de.toUpperCase(), lx, ly + 26 * u, { size: 15, color: colors.muted, align, alpha: e });
    });

    // 40 contours, five pigments from the outside in
    const pts = (j: number) =>
      s.axes.map((axis, k) => {
        const rk = selbstAxisRadius(axis.value, R);
        const r = selbstContourRadius(rk, j, k, data.seed, R);
        const a = selbstAxisAngle(k);
        return { x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r };
      });
    ctx.lineWidth = 1.6 * u;
    for (let j = 0; j < 40; j++) {
      const a = win(p, 0.45 + 0.01 * j, 0.49 + 0.01 * j);
      if (a <= 0) continue;
      const segs = catmullRomClosed(pts(j));
      ctx.strokeStyle = colors.pigSolid(Math.floor(j / 8));
      ctx.globalAlpha = a * (0.55 + 0.45 * (1 - j / 40));
      ctx.beginPath();
      ctx.moveTo(segs[0].p0.x, segs[0].p0.y);
      for (const sg of segs) ctx.bezierCurveTo(sg.cp1.x, sg.cp1.y, sg.cp2.x, sg.cp2.y, sg.p1.x, sg.p1.y);
      ctx.closePath();
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    if (focusAxis !== null) {
      const axis = s.axes[focusAxis];
      const lines = [t(`selbst.formula.${axis.axis}` as StringKey)];
      mono(ctx, env, lines[0].toUpperCase(), cx, env.A.y + env.A.h - 4 * u, { size: 16, color: colors.ink, align: "center" });
    }
  },
  hit(env, x, y) {
    const s = need(env.data.selbstportraet, "selbstportraet");
    const { cx, cy, R } = center(env);
    let best = -1;
    let bestD = 60 * env.u;
    s.axes.forEach((_, k) => {
      const a = selbstAxisAngle(k);
      for (const f of [0.4, 0.7, 1.0, 1.12]) {
        const d = dist(x, y, cx + Math.cos(a) * R * f, cy + Math.sin(a) * R * f);
        if (d < bestD) {
          bestD = d;
          best = k;
        }
      }
    });
    if (best < 0) return null;
    const axis = s.axes[best];
    return {
      key: `axis-${best}`,
      lines: [
        `${t(`selbst.axis.${axis.axis}` as StringKey)} · ${axis.value === null ? t("selbst.notMeasured") : `${axis.value}/100`}`,
        axis.raw_label_de,
        t(`selbst.formula.${axis.axis}` as StringKey),
      ],
      x: cx + Math.cos(selbstAxisAngle(best)) * R,
      y: cy + Math.sin(selbstAxisAngle(best)) * R,
    };
  },
};
