import { win } from "../timeline";
import { t, tn } from "../strings";
import { dateOfDayIndex, editionLabel, fmtDecimal, fmtInt, fmtMinuteOfDay, fmtWeekdayDate, yearPhrase } from "../format";
import type { PaintEnv } from "../scene";
import { altText, baseCopy, type Painter } from "./common";
import { drawSignaturGuide, drawSignaturPoints, nearestPoint, signaturPoints } from "./signatur";

export function vernissageLead(env: PaintEnv): string {
  const { data } = env;
  const v = data.vernissage;
  const vars = { play_count: fmtInt(data.totals.play_count), year_phrase: yearPhrase(data.edition, data.year) };
  return v.sampled
    ? t("vernissage.leadSampled", { ...vars, plays_per_point: fmtDecimal(v.plays_per_point, 1) })
    : t("vernissage.lead", vars);
}

export const vernissage: Painter = {
  copy(env) {
    const { data, opts } = env;
    const available = data.exhibits.filter((s) => s.available).length;
    const title = opts.name && data.user.display_name.trim()
      ? t("vernissage.title", { display_name: data.user.display_name })
      : t("vernissage.titleAnonymous", { year: data.year });
    const lead = opts.zahlen ? vernissageLead(env) : null;
    const eyebrow = t("vernissage.eyebrow", { year: data.year, edition_label: editionLabel(data.edition, data.cutoff_local, data.year) });
    const subtitle = t("vernissage.subtitle", { available_count: available });
    return {
      ...baseCopy("vernissage"),
      eyebrow,
      title,
      subtitle,
      lead,
      material: t("vernissage.material", {
        play_count: tn("count.playsCaps", data.totals.play_count, { n: fmtInt(data.totals.play_count) }),
        active_days: tn("count.daysCaps", data.totals.active_days, { n: fmtInt(data.totals.active_days) }),
      }),
      masse: t("vernissage.masse", { days_in_year: data.totals.days_in_year }),
      footnotes: data.vernissage.grisaille_pct > 0 ? [t("vernissage.footnote", { grisaille_pct: data.vernissage.grisaille_pct })] : [],
      windows: { title: [0.6, 0.85], subtitle: [0.65, 0.9], eyebrow: [0.7, 0.9], lead: [0.7, 0.9], werk: [0.85, 1] },
      alt: altText("vernissage", [title, subtitle, lead]),
    };
  },
  paint(ctx, env, p) {
    const pts = signaturPoints(env.data, env.A, env.u);
    drawSignaturGuide(ctx, env, pts, win(p, 0, 0.2));
    const e = win(p, 0, 0.7);
    if (!env.opts.particleDots) drawSignaturPoints(ctx, env, pts, pts.n * e, 0.85, e > 0 && e < 1);
  },
  hit(env, x, y) {
    const pts = signaturPoints(env.data, env.A, env.u);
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
