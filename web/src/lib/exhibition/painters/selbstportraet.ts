import { EASE, win } from "../timeline";
import { serverText } from "../format";
import { t, type StringKey } from "../strings";
import { catmullRomClosed, selbstAxisAngle, selbstAxisRadius, selbstContourRadius } from "../geometry";
import { fitMono, line, measureMono, mono, wrapMono } from "../draw";
import { rgba } from "../color";
import type { PaintEnv } from "../scene";
import { altText, baseCopy, dist, need, type Painter } from "./common";

/** Centre and radius: the axis labels (name + value, up to 38u below the label radius 1.12·R) stay inside A. */
function center(env: PaintEnv) {
  const { A, u } = env;
  const R = Math.min(0.4 * Math.min(A.w, A.h), (A.h / 2 - 38 * u) / 1.12);
  if (R <= 0) throw new Error(`Exhibition: selbstportraet has too little height (${Math.round(A.h / u)}u).`);
  return { cx: A.x + A.w / 2, cy: A.y + A.h / 2, R };
}

export const selbstportraet: Painter = {
  copy(env) {
    const { data } = env;
    const s = need(data.selbstportraet, "selbstportraet");
    const name = serverText(s.archetype, "name");
    const meaning = serverText(s.archetype, "meaning");
    const traits = s.traits.slice(0, 2).map((tr) => serverText(tr, "text"));
    return {
      ...baseCopy("selbstportraet"),
      eyebrow: t("selbst.eyebrow"),
      title: name,
      titleAnim: "letters",
      lead: meaning,
      notes: traits,
      legend: t("selbst.legend"),
      material: t("selbst.material"),
      masse: t("selbst.masse"),
      windows: { eyebrow: [0.1, 0.4], title: [0.75, 0.9], lead: [0.85, 1], notes: [0.88, 1], werk: [0.85, 1] },
      alt: altText("selbstportraet", [t("selbst.eyebrow") + ":", `${name}.`, meaning, ...traits]),
    };
  },
  paint(ctx, env, p) {
    const { data, u, colors, A } = env;
    const s = need(data.selbstportraet, "selbstportraet");
    const { cx, cy, R } = center(env);
    // Half width of the top and bottom axis labels (centred): the corner labels stay clear of them.
    const halfOf = (upper: boolean) => {
      const k = s.axes.findIndex((_, i) => Math.abs(Math.cos(selbstAxisAngle(i))) < 0.2 && Math.sin(selbstAxisAngle(i)) < 0 === upper);
      if (k < 0) return 0;
      const axis = s.axes[k];
      return Math.max(
        measureMono(ctx, env, t(`selbst.axis.${axis.axis}` as StringKey), 26),
        measureMono(ctx, env, axis.value === null ? t("selbst.notMeasured") : serverText(axis, "raw_label").toUpperCase(), 24),
      ) / 2;
    };
    const topHalf = halfOf(true);
    const bottomHalf = halfOf(false);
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
      const name = t(`selbst.axis.${axis.axis}` as StringKey);
      const value = axis.value === null ? t("selbst.notMeasured") : serverText(axis, "raw_label").toUpperCase();
      const cos = Math.cos(a);
      if (Math.abs(cos) > 0.5) {
        // The side axes reach almost to the art box's edge: their labels move into the corners
        // (on the row of the top or bottom axis label) with a leader line to the axis tip.
        const right = cos > 0;
        const upper = Math.sin(a) < 0;
        const lx = right ? A.x + A.w : A.x;
        const ly = upper ? cy - 1.12 * R : cy + 1.12 * R;
        const align: CanvasTextAlign = right ? "right" : "left";
        const width = A.w / 2 - (upper ? topHalf : bottomHalf) - 24 * u;
        const lines = [name, ...wrapMono(ctx, env, value, width, 24).slice(0, 2)];
        lines.forEach((text, li) => {
          mono(ctx, env, li === 0 ? text : fitMono(ctx, env, text, width, 24), lx, ly + li * 32 * u, { size: li === 0 ? 26 : 24, color: li === 0 ? colors.ink : colors.muted, align, alpha: e });
        });
        const blockW = Math.max(...lines.map((text, li) => measureMono(ctx, env, text, li === 0 ? 26 : 24)));
        const fromX = right ? lx - blockW / 2 : lx + blockW / 2;
        const fromY = upper ? ly + (lines.length - 1) * 32 * u + 14 * u : ly - 30 * u;
        line(ctx, fromX, fromY, cx + cos * 1.04 * R, cy + Math.sin(a) * 1.04 * R, 1 * u, rgba(colors.muted, 0.5 * e));
        return;
      }
      const lx = cx + cos * 1.12 * R;
      const ly = cy + Math.sin(a) * 1.12 * R;
      const align: CanvasTextAlign = Math.abs(cos) < 0.2 ? "center" : cos > 0 ? "left" : "right";
      mono(ctx, env, name, lx, ly, { size: 26, color: colors.ink, align, alpha: e });
      mono(ctx, env, value, lx, ly + 32 * u, { size: 24, color: colors.muted, align, alpha: e });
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
      mono(ctx, env, fitMono(ctx, env, lines[0].toUpperCase(), env.A.w, 24), cx, env.A.y + env.A.h - 4 * u, { size: 24, color: colors.ink, align: "center" });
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
        serverText(axis, "raw_label"),
        t(`selbst.formula.${axis.axis}` as StringKey),
      ],
      x: cx + Math.cos(selbstAxisAngle(best)) * R,
      y: cy + Math.sin(selbstAxisAngle(best)) * R,
    };
  },
};
