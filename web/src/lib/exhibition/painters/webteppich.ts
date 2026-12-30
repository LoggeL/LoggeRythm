import { win } from "../timeline";
import { t, tn } from "../strings";
import { dateOfDayIndex, fmtDate, fmtDuration, fmtInt, monthShort, quote } from "../format";
import { rugCell, rugStitchCount } from "../geometry";
import { line, measureMono, mono } from "../draw";
import { rgba } from "../color";
import type { PaintEnv } from "../scene";
import { altText, baseCopy, need, type Painter } from "./common";

function grid(env: PaintEnv) {
  const { A } = env;
  const weeks = need(env.data.webteppich, "webteppich").weeks;
  const h = 0.62 * A.h;
  const y = A.y + (A.h - h) / 2 - 20 * env.u;
  const fringe = 24 * env.u;
  // Weekday labels (MO … SO) take a column left of the left fringe.
  const labels = 48 * env.u;
  const x = A.x + labels + fringe;
  const w = A.w - labels - 2 * fringe;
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
    if (!longest) throw new Error("Exhibition: webteppich is available but has no longest streak.");
    const lead = tn("webteppich.lead", longest.days, { days: longest.days, start: fmtDate(longest.start, data.year), end: fmtDate(longest.end, data.year) });
    const notes: string[] = [];
    if (data.streaks.current) notes.push(tn("webteppich.current", data.streaks.current.days, { days: data.streaks.current.days }));
    const gap = data.streaks.longest_gap;
    if (gap) {
      notes.push(
        opts.abstrakt
          ? tn("webteppich.gapAbstract", gap.days, { days: gap.days, date: fmtDate(gap.comeback.date, data.year) })
          : tn("webteppich.gap", gap.days, { days: gap.days, title: data.tracks[gap.comeback.track].title, date: fmtDate(gap.comeback.date, data.year) }),
      );
    }
    const display = tn("webteppich.display", longest.days, { days: longest.days });
    return {
      ...baseCopy("webteppich"),
      eyebrow: t("webteppich.eyebrow"),
      display,
      lead,
      notes,
      legend: t("webteppich.legend"),
      material: t("webteppich.material", { active_days: fmtInt(data.totals.active_days) }),
      masse: t("webteppich.masse", { weeks: w.weeks }),
      windows: { eyebrow: [0.7, 0.9], display: [0.75, 0.92], lead: [0.85, 1], notes: [0.9, 1], werk: [0.9, 1] },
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

    // The longest streak: an outline around its cells, labelled under the rug
    const longest = data.streaks.longest;
    const ge = win(p, 0.75, 0.92);
    const below: { x: number; text: string; color: string }[] = [];
    if (longest && ge > 0) {
      const inStreak = (day: number) => day >= longest.start_index && day <= longest.end_index;
      ctx.save();
      ctx.globalAlpha = ge;
      ctx.strokeStyle = colors.pigText(0);
      ctx.lineWidth = 3 * u;
      ctx.lineCap = "square";
      ctx.beginPath();
      let minX = Infinity;
      for (let d = longest.start_index; d <= longest.end_index; d++) {
        const { col, row } = rugCell(d, data.totals.jan1_weekday);
        const x0 = g.x + col * g.cw;
        const y0 = g.y + row * g.ch;
        minX = Math.min(minX, x0);
        // Draw each cell edge whose neighbour lies outside the streak.
        if (row === 0 || !inStreak(d - 1)) { ctx.moveTo(x0, y0); ctx.lineTo(x0 + g.cw, y0); }
        if (row === 6 || !inStreak(d + 1)) { ctx.moveTo(x0, y0 + g.ch); ctx.lineTo(x0 + g.cw, y0 + g.ch); }
        if (!inStreak(d - 7)) { ctx.moveTo(x0, y0); ctx.lineTo(x0, y0 + g.ch); }
        if (!inStreak(d + 7)) { ctx.moveTo(x0 + g.cw, y0); ctx.lineTo(x0 + g.cw, y0 + g.ch); }
      }
      ctx.stroke();
      ctx.restore();
      below.push({ x: minX, text: tn("webteppich.streakLabel", longest.days, { days: longest.days }), color: colors.pigText(0) });
    }

    // Comeback after the longest break
    const ke = win(p, 0.9, 1);
    const gap = data.streaks.longest_gap;
    if (gap && ke > 0) {
      const c = cellCenter(env, gap.comeback.day_index);
      ctx.save();
      ctx.globalAlpha = ke;
      ctx.strokeStyle = colors.ink;
      ctx.lineWidth = 2 * u;
      ctx.beginPath();
      ctx.arc(c.x, c.y, Math.min(g.cw, g.ch) * 0.7, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      below.push({ x: c.x - Math.min(g.cw, g.ch) * 0.7, text: t("webteppich.comeback"), color: colors.ink });
    }
    // Labels under the rug, stacked when they would collide
    const rowEnd: number[] = [];
    below.forEach((label) => {
      const w = measureMono(ctx, env, label.text, 26);
      const x = Math.max(env.A.x, Math.min(env.A.x + env.A.w - w, label.x));
      let row = rowEnd.findIndex((end) => x > end + 16 * u);
      if (row < 0) row = rowEnd.length;
      rowEnd[row] = x + w;
      const alpha = label.color === colors.ink ? ke : ge;
      mono(ctx, env, label.text, x, g.y + g.h + 46 * u + row * 36 * u, { size: 26, color: label.color, alpha });
    });

    const labelA = win(p, 0, 0.15);
    for (let m = 1; m <= 12; m++) {
      const day = Math.round((Date.UTC(data.year, m - 1, 1) - Date.UTC(data.year, 0, 1)) / 86400000);
      const { col } = rugCell(day, data.totals.jan1_weekday);
      if (m % 2 === 0 && g.cw * 4.3 < measureMono(ctx, env, "MMM", 24) * 1.2) continue;
      mono(ctx, env, monthShort(m), g.x + col * g.cw, g.y - 18 * u, { size: 24, color: colors.muted, alpha: labelA });
    }
    t("webteppich.weekdays").split(" ").forEach((d, i) => {
      mono(ctx, env, d, env.A.x + 40 * u, g.y + (i + 0.5) * g.ch, { size: 24, color: colors.muted, alpha: labelA, align: "right", baseline: "middle" });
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
    if (cell.plays === 0) lines.push(t("hit.noMusic"));
    else {
      if (env.opts.zahlen) lines.push(fmtDuration(cell.sec));
      if (cell.top_track !== null && !env.opts.abstrakt) lines.push(quote(env.data.tracks[cell.top_track].title));
    }
    const c = cellCenter(env, day);
    return { key: `day-${day}`, lines, x: c.x, y: c.y };
  },
};
