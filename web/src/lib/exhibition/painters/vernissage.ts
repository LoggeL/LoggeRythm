import { win } from "../timeline";
import { t, tn } from "../strings";
import { dateOfDayIndex, dateOfLocal, fmtDateMono, fmtDecimal, fmtInt, fmtMinuteOfDay, fmtWeekdayDate, yearPhrase } from "../format";
import type { PaintEnv } from "../scene";
import { altText, baseCopy, type Painter } from "./common";
import { drawSignaturGuide, drawSignaturPoints, nearestPoint, signaturPoints, signaturUnit, vernissageRect } from "./signatur";

export function vernissageLead(env: PaintEnv): string {
  return t("vernissage.lead", { year_phrase: yearPhrase(env.data.edition, env.data.year) });
}

/** How to read the spiral (one dot per play, or per n plays when sampled). */
export function vernissageHowto(env: PaintEnv): string {
  const v = env.data.vernissage;
  return v.sampled ? t("vernissage.howtoSampled", { plays_per_point: fmtDecimal(v.plays_per_point, 1) }) : t("vernissage.howto");
}

export const vernissage: Painter = {
  copy(env) {
    const { data, opts } = env;
    const eyebrow = data.edition === "vorpremiere"
      ? t("vernissage.eyebrowPreview", { year: data.year, date: fmtDateMono(dateOfLocal(data.cutoff_local), data.year) })
      : t("vernissage.eyebrow", { year: data.year });
    const display = opts.zahlen ? fmtInt(data.totals.play_count) : null;
    const title = opts.zahlen ? null : t("vernissage.titleNoNumbers", { year: data.year });
    const lead = opts.zahlen ? vernissageLead(env) : null;
    const howto = vernissageHowto(env);
    return {
      ...baseCopy("vernissage"),
      eyebrow,
      display,
      displayAnim: "odometer",
      title,
      lead,
      notes: [howto],
      material: t("vernissage.material", {
        play_count: tn("count.playsCaps", data.totals.play_count, { n: fmtInt(data.totals.play_count) }),
        active_days: tn("count.daysCaps", data.totals.active_days, { n: fmtInt(data.totals.active_days) }),
      }),
      masse: t("vernissage.masse", { days_in_year: data.totals.days_in_year }),
      footnotes: data.vernissage.grisaille_pct > 0 ? [t("vernissage.footnote", { grisaille_pct: data.vernissage.grisaille_pct })] : [],
      windows: { eyebrow: [0.55, 0.75], display: [0.6, 0.85], title: [0.6, 0.85], lead: [0.7, 0.9], notes: [0.8, 1], werk: [0.85, 1] },
      alt: altText("vernissage", [eyebrow + ".", display ? `${display}.` : title, lead, howto]),
    };
  },
  paint(ctx, env, p) {
    const rect = vernissageRect(env);
    const pts = signaturPoints(env.data, rect, signaturUnit(env, rect));
    drawSignaturGuide(ctx, env, pts, win(p, 0, 0.2));
    const e = win(p, 0, 0.7);
    if (!env.opts.particleDots) drawSignaturPoints(ctx, env, pts, pts.n * e, 0.85, e > 0 && e < 1);
  },
  hit(env, x, y) {
    const rect = vernissageRect(env);
    const pts = signaturPoints(env.data, rect, signaturUnit(env, rect));
    const j = nearestPoint(pts, x, y, 14 * env.u);
    if (j === null) return null;
    const date = dateOfDayIndex(env.data.year, pts.day[j]);
    return {
      key: `pt-${j}`,
      lines: [`${fmtWeekdayDate(date, env.data.year)} · ${fmtMinuteOfDay(pts.minute[j])}`],
      x: pts.x[j],
      y: pts.y[j],
    };
  },
};
