import { EASE, win } from "../timeline";
import { t, tn } from "../strings";
import { dateOfDayIndex, fmtDate, fmtDateMono, fmtDuration, fmtHoursNumber, fmtInt, quote } from "../format";
import { line, measureMono, mono } from "../draw";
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
  if (!(avail > 0)) throw new Error(`Hörjahr: Bohrkern ohne Platz für aktive Tage (Kern ${c.H}px, ${inactive} Nähte).`);
  const total = data.totals.listening_sec;
  if (!(total > 0)) throw new Error("Hörjahr: Bohrkern ohne Hörzeit.");
  let y = c.top;
  return data.calendar.map((day) => {
    const active = day.plays > 0;
    const h = active ? (avail * day.sec) / total : seam;
    const s = { day: day.day_index, y, h, active };
    y += h;
    return s;
  });
}

function numeralBottom(env: PaintEnv): number {
  return env.A.y + 0.06 * env.A.h + 240 * env.u * 0.86 + 70 * env.u;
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
        ? t("bohrkern.calloutSession", { date: fmtDateMono(s.date, data.year), dur: fmtDuration(s.duration_sec).toUpperCase(), n: s.track_count })
        : t("bohrkern.calloutSessionPlain", { date: fmtDateMono(s.date, data.year) }),
    });
  }
  return items.sort((a, b2) => a.day - b2.day);
}

export const bohrkern: Painter = {
  copy(env) {
    const { data, opts, A } = env;
    const b = need(data.bohrkern, "bohrkern");
    const tot = data.totals;
    const notes: string[] = [];
    if (opts.zahlen && !opts.abstrakt) {
      for (const eq of b.equivalents) {
        if (eq.kind === "top_track_loops" && eq.track !== null) {
          notes.push(t("bohrkern.eqTrack", { title: data.tracks[eq.track].title, times: fmtInt(eq.times) }));
        } else if (eq.kind === "top_album_runs" && eq.album_title !== null) {
          notes.push(t("bohrkern.eqAlbum", { album: eq.album_title, times: fmtInt(eq.times), len: fmtDuration(eq.unit_sec) }));
        }
      }
    }
    const lead = opts.zahlen
      ? t("bohrkern.lead", { active_days: fmtInt(tot.active_days), total_days: fmtInt(tot.total_days), avg: fmtDuration(tot.avg_active_day_sec) })
      : null;
    const hours = fmtHoursNumber(tot.listening_sec);
    return {
      ...baseCopy("bohrkern"),
      eyebrow: t("bohrkern.eyebrow"),
      display: opts.zahlen ? hours : null,
      displayAnim: "odometer",
      displayAt: opts.zahlen ? { x: A.x + 0.5 * A.w, y: A.y + 0.06 * A.h, w: 0.5 * A.w } : null,
      title: opts.zahlen ? null : "Bohrkern",
      lead,
      notes,
      material: t("bohrkern.material", { hours }),
      masse: t("bohrkern.masse", { active_days: fmtInt(tot.active_days) }),
      footnotes: [t("bohrkern.footnote")],
      windows: { display: [0, 0.55], title: [0.6, 0.85], eyebrow: [0.5, 0.75], lead: [0.75, 1], notes: [0.8, 1], werk: [0.8, 1] },
      alt: altText("bohrkern", [opts.zahlen ? `${hours} Stunden.` : null, lead, ...notes]),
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
          mono(ctx, env, ["JAN", "APR", "JUL", "OKT"][(m - 1) / 3], c.x - 24 * u, s.y + 6 * u, { size: 16, color: colors.muted, align: "right", alpha: tickA });
        }
      }
    }

    // Unit label under the numeral
    if (env.opts.zahlen) {
      mono(ctx, env, t("bohrkern.unit"), A.x + 0.5 * A.w + 6 * u, A.y + 0.06 * A.h + 240 * u * 0.86 + 24 * u, { size: 22, color: colors.muted, alpha: win(p, 0.3, 0.55) });
    }

    // Callouts
    const items = callouts(env);
    const lx = A.x + 0.5 * A.w + 6 * u;
    const y0 = numeralBottom(env) + 30 * u;
    items.forEach((item, i) => {
      const lp = win(p, 0.55 + i * 0.07, 0.68 + i * 0.07);
      if (lp <= 0) return;
      const s = list[Math.min(item.day, list.length - 1)];
      const sy = s.y + s.h / 2;
      const ly = y0 + i * 74 * u;
      const x1 = c.x + c.w + 8 * u;
      const xm = lx - 30 * u;
      const pathLen = Math.min(1, lp * 1.6);
      ctx.save();
      ctx.strokeStyle = rgba(colors.ink, 0.6);
      ctx.lineWidth = 1.2 * u;
      ctx.beginPath();
      ctx.moveTo(x1, sy);
      const midX = x1 + (xm - x1) * Math.min(1, pathLen * 2);
      ctx.lineTo(midX, sy + (ly - 8 * u - sy) * Math.max(0, Math.min(1, pathLen * 2 - 0.6)));
      if (pathLen > 0.5) ctx.lineTo(xm + (lx - 6 * u - xm) * (pathLen - 0.5) * 2, ly - 8 * u);
      ctx.stroke();
      ctx.fillStyle = colors.ink;
      ctx.beginPath();
      ctx.arc(x1, sy, 2.5 * u, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      const te = win(p, 0.62 + i * 0.07, 0.8);
      if (te > 0) {
        // Wrap inside the art box; the callout never runs past the passe-partout.
        const maxW = A.x + A.w - lx;
        const lines: string[] = [];
        for (const word of item.text.split(" ")) {
          const last = lines[lines.length - 1];
          if (last !== undefined && measureMono(ctx, env, `${last} ${word}`, 21) <= maxW) lines[lines.length - 1] = `${last} ${word}`;
          else lines.push(word);
        }
        let shown = Math.round(item.text.length * te);
        lines.forEach((text, li) => {
          if (shown <= 0) return;
          mono(ctx, env, text.slice(0, shown), lx, ly + li * 27 * u, { size: 21, color: colors.ink });
          shown -= text.length + 1;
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
    if (cell.plays === 0) lines.push("Stille");
    else {
      if (env.opts.zahlen) lines.push(`${fmtDuration(cell.sec)} · ${fmtInt(cell.plays)} Plays`);
      if (cell.top_track !== null && !env.opts.abstrakt) lines.push(quote(env.data.tracks[cell.top_track].title));
    }
    return { key: `day-${s.day}`, lines, x: c.x + c.w, y: s.y + s.h / 2 };
  },
};
