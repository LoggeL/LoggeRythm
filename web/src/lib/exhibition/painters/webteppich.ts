import { win } from "../timeline";
import { t, tn } from "../strings";
import { dateOfDayIndex, fmtDate, fmtDuration, fmtInt, monthName, monthShort, quote } from "../format";
import { rugCell, rugStitchCount } from "../geometry";
import { goldGradient, line, mono } from "../draw";
import { rgba } from "../color";
import type { PaintEnv } from "../scene";
import { altText, baseCopy, need, type Painter } from "./common";

function grid(env: PaintEnv) {
  const { A } = env;
  const weeks = need(env.data.webteppich, "webteppich").weeks;
  const h = 0.62 * A.h;
  const y = A.y + (A.h - h) / 2;
  const fringe = 30 * env.u;
  const x = A.x + fringe;
  const w = A.w - 2 * fringe;
  return { x, y, w, h, cw: w / weeks, ch: h / 7, weeks };
}

function cellCenter(env: PaintEnv, day: number) {
  const g = grid(env);
  const { col, row } = rugCell(day, env.data.totals.jan1_weekday);
  return { x: g.x + (col + 0.5) * g.cw, y: g.y + (row + 0.5) * g.ch, col, row };
}

export const webteppich: Painter = {
  copy(env) {
    const { data, opts } = env;
    const w = need(data.webteppich, "webteppich");
    const longest = data.streaks.longest;
    if (!longest) throw new Error("Hörjahr: Webteppich verfügbar, aber ohne längste Serie.");
    const lead = tn("webteppich.lead", longest.days, { days: longest.days, start: fmtDate(longest.start, data.year), end: fmtDate(longest.end, data.year) });
    const notes: string[] = [];
    const gap = data.streaks.longest_gap;
    if (gap && !opts.abstrakt) {
      notes.push(tn("webteppich.gap", gap.days, { days: gap.days, title: data.tracks[gap.comeback.track].title, date: fmtDate(gap.comeback.date, data.year) }));
    }
    if (data.streaks.current) notes.push(tn("webteppich.current", data.streaks.current.days, { days: data.streaks.current.days }));
    notes.push(tn("webteppich.month", w.busiest_month.active_days, { month: monthName(w.busiest_month.month), n: w.busiest_month.active_days }));
    const display = tn("webteppich.display", longest.days, { days: longest.days });
    return {
      ...baseCopy("webteppich"),
      display,
      lead,
      notes,
      material: t("webteppich.material", { active_days: fmtInt(data.totals.active_days) }),
      masse: t("webteppich.masse", { weeks: w.weeks }),
      windows: { display: [0.75, 0.92], lead: [0.85, 1], notes: [0.9, 1], werk: [0.9, 1] },
      alt: altText("webteppich", [display + ".", lead, ...notes]),
    };
  },
  paint(ctx, env, p) {
    const { data, u, colors } = env;
    const g = grid(env);
    const cal = data.calendar;
    const max = Math.max(1, ...cal.map((c) => c.sec));

    // Warp threads
    const warpA = win(p, 0, 0.1);
    for (let c = 0; c <= g.weeks; c++) {
      const x = g.x + c * g.cw;
      line(ctx, x, g.y - 6 * u, x, g.y + g.h + 6 * u, 0.8 * u, rgba(colors.muted, 0.25 * warpA));
    }
    // Fringes
    for (let r = 0; r < 7; r++) {
      const y = g.y + (r + 0.5) * g.ch;
      for (const side of [-1, 1]) {
        const x0 = side < 0 ? g.x : g.x + g.w;
        ctx.beginPath();
        for (let k = 0; k <= 12; k++) {
          const xx = x0 + side * (k / 12) * 24 * u;
          const yy = y + Math.sin(k * 0.9 + r) * 2.2 * u;
          if (k === 0) ctx.moveTo(xx, yy);
          else ctx.lineTo(xx, yy);
        }
        ctx.strokeStyle = rgba(colors.muted, 0.45 * warpA);
        ctx.lineWidth = 1 * u;
        ctx.stroke();
      }
    }

    // Weaving row by row
    const weaveEnd = 0.75;
    for (const cell of cal) {
      const { col, row } = rugCell(cell.day_index, data.totals.jan1_weekday);
      const rw = win(p, (row / 7) * weaveEnd, ((row + 1) / 7) * weaveEnd);
      if (rw <= 0) continue;
      const cx = g.x + col * g.cw;
      if (cx > g.x + rw * g.w) continue;
      const cy = g.y + row * g.ch;
      if (cell.plays === 0) {
        ctx.fillStyle = rgba(colors.muted, 0.18);
        ctx.fillRect(cx + g.cw * 0.45, cy + g.ch * 0.45, g.cw * 0.1, g.ch * 0.1);
        continue;
      }
      const n = rugStitchCount(cell.sec, max);
      const innerY = cy + g.ch * 0.1;
      const innerH = g.ch * 0.8;
      const barH = 0.12 * g.ch;
      ctx.fillStyle = colors.pigSolid(cell.pigment ?? 5);
      for (let k = 0; k < n; k++) {
        const by = n === 1 ? innerY + (innerH - barH) / 2 : innerY + (k * (innerH - barH)) / (n - 1);
        ctx.fillRect(cx + g.cw * 0.1, by, g.cw * 0.8, barH);
      }
    }
    // Shuttle line on the active row
    if (p < weaveEnd) {
      const row = Math.min(6, Math.floor((p / weaveEnd) * 7));
      const rw = win(p, (row / 7) * weaveEnd, ((row + 1) / 7) * weaveEnd);
      const x = g.x + rw * g.w;
      line(ctx, x, g.y + row * g.ch - 4 * u, x, g.y + (row + 1) * g.ch + 4 * u, 2 * u, colors.ink);
    }

    // Gold thread along the longest streak
    const longest = data.streaks.longest;
    const ge = win(p, 0.75, 0.92);
    if (longest && ge > 0) {
      const pts = [];
      for (let d = longest.start_index; d <= longest.end_index; d++) pts.push(cellCenter(env, d));
      const segs = pts.length - 1;
      const upto = ge * Math.max(1, segs);
      const minX = Math.min(...pts.map((pt) => pt.x));
      const maxX = Math.max(...pts.map((pt) => pt.x));
      const minY = Math.min(...pts.map((pt) => pt.y));
      const maxY = Math.max(...pts.map((pt) => pt.y));
      ctx.save();
      ctx.strokeStyle = goldGradient(ctx, { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) }, colors.gold);
      ctx.lineWidth = 4 * u;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.shadowColor = rgba(colors.gold[1], 0.5);
      ctx.shadowBlur = 8 * u;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) {
        if (i > upto + 1) break;
        const f = Math.min(1, upto - (i - 1));
        ctx.lineTo(pts[i - 1].x + (pts[i].x - pts[i - 1].x) * f, pts[i - 1].y + (pts[i].y - pts[i - 1].y) * f);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Knot and month labels
    const ke = win(p, 0.9, 1);
    if (ke > 0) {
      const gap = data.streaks.longest_gap;
      if (gap) {
        const c = cellCenter(env, gap.comeback.day_index);
        ctx.save();
        ctx.globalAlpha = ke;
        ctx.strokeStyle = colors.ink;
        ctx.lineWidth = 2 * u;
        ctx.beginPath();
        ctx.arc(c.x, c.y, 9 * u, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }
    const labelA = win(p, 0, 0.15);
    for (let m = 1; m <= 12; m++) {
      const day = Math.round((Date.UTC(data.year, m - 1, 1) - Date.UTC(data.year, 0, 1)) / 86400000);
      const { col } = rugCell(day, data.totals.jan1_weekday);
      mono(ctx, env, monthShort(m), g.x + col * g.cw, g.y - 18 * u, { size: 16, color: colors.muted, alpha: labelA });
    }
    ["MO", "SO"].forEach((d, i) => {
      mono(ctx, env, d, g.x - 30 * u, g.y + (i === 0 ? 0.5 : 6.5) * g.ch + 5 * u, { size: 13, color: colors.muted, alpha: labelA * 0.7, align: "right" });
    });

    const focus = env.opts.focus;
    if (focus && focus.key.startsWith("day-") && p >= 1) {
      const c = cellCenter(env, Number(focus.key.slice(4)));
      ctx.strokeStyle = colors.ink;
      ctx.lineWidth = 2 * u;
      ctx.strokeRect(c.x - g.cw / 2, c.y - g.ch / 2, g.cw, g.ch);
    }
  },
  hit(env, x, y) {
    const g = grid(env);
    if (x < g.x || x > g.x + g.w || y < g.y || y > g.y + g.h) return null;
    const col = Math.floor((x - g.x) / g.cw);
    const row = Math.floor((y - g.y) / g.ch);
    const day = col * 7 + row - env.data.totals.jan1_weekday;
    if (day < 0 || day >= env.data.calendar.length) return null;
    const cell = env.data.calendar[day];
    const lines = [fmtDate(dateOfDayIndex(env.data.year, day), env.data.year)];
    if (cell.plays === 0) lines.push("Stille");
    else {
      if (env.opts.zahlen) lines.push(fmtDuration(cell.sec));
      if (cell.top_track !== null && !env.opts.abstrakt) lines.push(quote(env.data.tracks[cell.top_track].title));
    }
    const c = cellCenter(env, day);
    return { key: `day-${day}`, lines, x: c.x, y: c.y };
  },
};
