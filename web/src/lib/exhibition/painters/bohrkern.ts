import { EASE, win } from "../timeline";
import { t, tn } from "../strings";
import { dateOfDayIndex, fmtDate, fmtDateMono, fmtDuration, fmtDurationLong, fmtHoursNumber, fmtInt, listeningAmount, monthShort, quote, yearPhrase } from "../format";
import { line, mono, wrapMono } from "../draw";
import { rgba } from "../color";
import type { PaintEnv } from "../scene";
import { altText, baseCopy, need, type Painter } from "./common";

interface Stratum {
  day: number;
  y: number;
  h: number;
  active: boolean;
}

function core(env: PaintEnv) {
  const { A } = env;
  const w = 0.24 * A.w;
  const x = A.x + 0.3 * A.w - w / 2;
  const top = A.y + 0.06 * A.h;
  const bottom = A.y + A.h;
  return { x, w, top, bottom, H: bottom - top };
}

export function strata(env: PaintEnv): Stratum[] {
  const { data, u } = env;
  const c = core(env);
  const inactive = data.calendar.filter((d) => d.plays === 0).length;
  // Spec: an inactive day is a 1.5u seam. Small formats (Quadrat, sparse
  // Hochformat) cannot fit hundreds of 1.5u seams, which would leave a
  // negative height for the active strata, so seams shrink until they take at
  // most half of the core.
  const seam = inactive > 0 ? Math.min(1.5 * u, (0.5 * c.H) / inactive) : 1.5 * u;
  const avail = c.H - seam * inactive;
  if (!(avail > 0)) throw new Error(`Exhibition: bohrkern has no room for active days (core ${c.H}px, ${inactive} seams).`);
  const total = data.totals.listening_sec;
  if (!(total > 0)) throw new Error("Exhibition: bohrkern without listening time.");
  let y = c.top;
  return data.calendar.map((day) => {
    const active = day.plays > 0;
    const h = active ? (avail * day.sec) / total : seam;
    const s = { day: day.day_index, y, h, active };
    y += h;
    return s;
  });
}

function callouts(env: PaintEnv): { day: number; text: string }[] {
  const { data, opts } = env;
  const b = need(data.bohrkern, "bohrkern");
  const items: { day: number; text: string }[] = [];
  const dayDate = fmtDateMono(b.heaviest_day.date, data.year);
  // The longest session on the heaviest day says it all — one callout, not two.
  const sameDay = b.longest_session !== null && b.longest_session.date === b.heaviest_day.date;
  if (!sameDay) items.push({
    day: b.heaviest_day.day_index,
    text: opts.zahlen ? t("bohrkern.calloutDay", { date: dayDate, dur: fmtDuration(b.heaviest_day.sec).toUpperCase() }) : t("bohrkern.calloutDayPlain", { date: dayDate }),
  });
  const gap = data.streaks.longest_gap;
  if (gap) {
    items.push({
      day: gap.start_index,
      text: tn("bohrkern.calloutGap", gap.days, { start: fmtDateMono(gap.start, data.year), end: fmtDateMono(gap.end, data.year), days: gap.days }),
    });
  }
  const s = b.longest_session;
  if (s) {
    const day = Math.round((Date.parse(`${s.date}T00:00:00Z`) - Date.UTC(data.year, 0, 1)) / 86400000);
    items.push({
      day,
      text: opts.zahlen
        ? tn("bohrkern.calloutSession", s.track_count, { date: fmtDateMono(s.date, data.year), dur: fmtDuration(s.duration_sec).toUpperCase(), n: s.track_count })
        : t("bohrkern.calloutSessionPlain", { date: fmtDateMono(s.date, data.year) }),
    });
  }
  return items.sort((a, b2) => a.day - b2.day);
}

export const bohrkern: Painter = {
  copy(env) {
    const { data, opts } = env;
    const b = need(data.bohrkern, "bohrkern");
    const tot = data.totals;
    const totalDays = tot.total_days;
    const notes: string[] = [];
    let display: string | null = null;
    let title: string | null = null;
    let lead: string;
    if (opts.zahlen) {
      const amount = listeningAmount(tot.listening_sec);
      display = amount.unit === "hours"
        ? tn("bohrkern.display", amount.n, { hours: fmtInt(amount.n) })
        : tn("bohrkern.displayMinutes", amount.n, { minutes: fmtInt(amount.n) });
      lead = t("bohrkern.lead", { year_phrase: yearPhrase(data.edition, data.year) });
      notes.push(t("bohrkern.days", {
        active_days: fmtInt(tot.active_days),
        total_days: fmtInt(totalDays),
        avg: fmtDurationLong(tot.listening_sec / Math.max(1, tot.active_days)),
      }));
      if (!opts.abstrakt) {
        const eq = b.equivalents.find((e) => e.kind === "top_track_loops" && e.track !== null);
        if (eq && eq.track !== null) notes.push(tn("bohrkern.eqTrack", eq.times, { title: data.tracks[eq.track].title, times: fmtInt(eq.times) }));
      }
    } else {
      title = t("bohrkern.titleNoNumbers");
      lead = t("bohrkern.leadNoNumbers", { pct: Math.round((100 * tot.active_days) / Math.max(1, totalDays)) });
    }
    return {
      ...baseCopy("bohrkern"),
      eyebrow: t("bohrkern.eyebrow"),
      display,
      displayAnim: "odometer",
      title,
      lead,
      notes,
      legend: t("bohrkern.legend"),
      material: t("bohrkern.material", { hours: fmtHoursNumber(tot.listening_sec) }),
      masse: t("bohrkern.masse", { active_days: fmtInt(tot.active_days) }),
      footnotes: [t("bohrkern.footnote")],
      windows: { eyebrow: [0.5, 0.7], display: [0.55, 0.8], title: [0.6, 0.85], lead: [0.75, 1], notes: [0.8, 1], werk: [0.8, 1] },
      alt: altText("bohrkern", [display ? `${display}.` : title, lead, ...notes]),
    };
  },
  paint(ctx, env, p) {
    const { u, colors, data, A } = env;
    const c = core(env);
    const list = strata(env);
    const days = Math.max(1, data.calendar.length);
    const e = EASE.settle(win(p, 0, 0.55));
    const cal = data.calendar;

    ctx.save();
    ctx.beginPath();
    ctx.rect(c.x, c.top, c.w, c.H);
    ctx.clip();
    for (const s of list) {
      const start = s.day / days;
      if (start > e) break;
      const q = Math.min(1, (e - start) * 14);
      const dy = -12 * u * (1 - EASE.settle(q));
      ctx.globalAlpha = q;
      ctx.fillStyle = s.active ? colors.pigSolid(cal[s.day].pigment ?? 5) : rgba(colors.grisaille, 0.7);
      ctx.fillRect(c.x, s.y + dy, c.w, Math.max(s.h, 0.6) + 0.4);
    }
    ctx.globalAlpha = 1;
    // Cylinder shading
    const g = ctx.createLinearGradient(c.x, 0, c.x + c.w, 0);
    g.addColorStop(0, "rgba(0,0,0,0.35)");
    g.addColorStop(0.35, "rgba(0,0,0,0)");
    g.addColorStop(0.55, "rgba(255,255,255,0.12)");
    g.addColorStop(1, "rgba(0,0,0,0.45)");
    ctx.fillStyle = g;
    ctx.fillRect(c.x, c.top, c.w, c.H * e + 1);
    ctx.restore();

    // Top cap (P5 licht)
    const capA = win(p, 0, 0.08);
    if (capA > 0) {
      ctx.save();
      ctx.globalAlpha = capA;
      ctx.fillStyle = colors.pigSolid(4);
      ctx.beginPath();
      ctx.ellipse(c.x + c.w / 2, c.top, c.w / 2, 0.12 * c.w, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = rgba(colors.ink, 0.25);
      ctx.lineWidth = 1 * u;
      ctx.stroke();
      ctx.restore();
    }

    // Depth scale: month ticks on the core's left side
    const tickA = win(p, 0.3, 0.6);
    if (tickA > 0) {
      for (let m = 1; m <= 12; m++) {
        const dayStart = Math.round((Date.UTC(data.year, m - 1, 1) - Date.UTC(data.year, 0, 1)) / 86400000);
        const s = list[dayStart];
        if (!s) continue;
        line(ctx, c.x - 18 * u, s.y, c.x - 6 * u, s.y, 1 * u, rgba(colors.muted, 0.6 * tickA));
        if (m % 3 === 1) {
          mono(ctx, env, monthShort(m), c.x - 24 * u, s.y + 8 * u, { size: 24, color: colors.muted, align: "right", alpha: tickA });
        }
      }
    }

    // Callouts in the right half of the art (the numeral sits in the text block)
    const items = callouts(env);
    const lx = A.x + 0.5 * A.w + 6 * u;
    const maxW = A.x + A.w - lx;
    const SIZE = 26;
    const LINE = 34 * u;
    let ly = A.y + 0.1 * A.h;
    items.forEach((item, i) => {
      const lines = wrapMono(ctx, env, item.text, maxW, SIZE);
      const top = ly;
      ly += lines.length * LINE + 30 * u;
      const lp = win(p, 0.55 + i * 0.07, 0.68 + i * 0.07);
      if (lp <= 0) return;
      const s = list[Math.min(item.day, list.length - 1)];
      const sy = s.y + s.h / 2;
      const anchorY = top - 9 * u;
      const x1 = c.x + c.w + 8 * u;
      const xm = lx - 30 * u;
      const pathLen = Math.min(1, lp * 1.6);
      ctx.save();
      ctx.strokeStyle = rgba(colors.ink, 0.6);
      ctx.lineWidth = 1.2 * u;
      ctx.beginPath();
      ctx.moveTo(x1, sy);
      const midX = x1 + (xm - x1) * Math.min(1, pathLen * 2);
      ctx.lineTo(midX, sy + (anchorY - sy) * Math.max(0, Math.min(1, pathLen * 2 - 0.6)));
      if (pathLen > 0.5) ctx.lineTo(xm + (lx - 6 * u - xm) * (pathLen - 0.5) * 2, anchorY);
      ctx.stroke();
      ctx.fillStyle = colors.ink;
      ctx.beginPath();
      ctx.arc(x1, sy, 2.5 * u, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      const te = win(p, 0.62 + i * 0.07, 0.8);
      if (te > 0) {
        let shown = Math.round(item.text.length * te);
        lines.forEach((text, li) => {
          if (shown <= 0) return;
          mono(ctx, env, text.slice(0, shown), lx, top + li * LINE, { size: SIZE, color: li === 0 ? colors.ink : rgba(colors.ink, 0.85) });
          shown -= text.length + 3;
        });
      }
    });

    // Scrub highlight
    const focus = env.opts.focus;
    if (focus && focus.key.startsWith("day-") && p >= 1) {
      const s = list[Number(focus.key.slice(4))];
      ctx.strokeStyle = colors.ink;
      ctx.lineWidth = 2 * u;
      ctx.strokeRect(c.x - 4 * u, s.y - 2 * u, c.w + 8 * u, Math.max(4 * u, s.h + 4 * u));
    }
  },
  hit(env, x, y) {
    const c = core(env);
    if (x < c.x - 40 * env.u || x > c.x + c.w + 40 * env.u || y < c.top || y > c.bottom) return null;
    const list = strata(env);
    const s = list.find((st) => y >= st.y && y <= st.y + Math.max(st.h, 1));
    if (!s) return null;
    const cell = env.data.calendar[s.day];
    const date = dateOfDayIndex(env.data.year, s.day);
    const lines = [fmtDate(date, env.data.year)];
    if (cell.plays === 0) lines.push(t("hit.noMusic"));
    else {
      if (env.opts.zahlen) lines.push(`${fmtDuration(cell.sec)} · ${tn("count.plays", cell.plays, { n: fmtInt(cell.plays) })}`);
      if (cell.top_track !== null && !env.opts.abstrakt) lines.push(quote(env.data.tracks[cell.top_track].title));
    }
    return { key: `day-${s.day}`, lines, x: c.x + c.w, y: s.y + s.h / 2 };
  },
};
