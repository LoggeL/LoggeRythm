import { EASE, win } from "../timeline";
import { t } from "../strings";
import { fmtDate, fmtDuration, fmtInt, fmtTimeOf, quote } from "../format";
import { hourAngleMid, minuteAngle, ringArc, ringCellStyle } from "../geometry";
import { line, mono, star4, wrapMono, type Ctx } from "../draw";
import { rgba } from "../color";
import type { PaintEnv } from "../scene";
import { altText, baseCopy, need, type Painter } from "./common";

function dial(env: PaintEnv) {
  const { A } = env;
  // Leaves room for the hour labels (26u) above and below the outermost ring.
  const Ro = 0.5 * Math.min(A.w, A.h) - 64 * env.u;
  return { cx: A.x + A.w / 2, cy: A.y + A.h / 2, Ro, Ri: 0.16 * Ro };
}

/** A corner note of the dial: one line per „ · “ part, top-left or top-right of the art. */
function cornerNote(ctx: Ctx, env: PaintEnv, text: string, side: "left" | "right", alpha: number): void {
  const { A, u, colors } = env;
  const x = side === "left" ? A.x : A.x + A.w;
  const maxW = 0.34 * A.w;
  text.split(" · ").flatMap((part) => wrapMono(ctx, env, part, maxW, 24)).forEach((lineText, i) => {
    mono(ctx, env, lineText, x, A.y + 22 * u + i * 30 * u, { size: 24, color: i === 0 ? colors.ink : colors.muted, align: side, alpha });
  });
}

export const jahresuhr: Painter = {
  copy(env) {
    const { data, opts } = env;
    const j = need(data.jahresuhr, "jahresuhr");
    const lead = t("jahresuhr.lead", { peak_hour: j.peak_hour });
    const notes = [t("jahresuhr.night", { night_share_pct: j.night_share_pct })];
    if (!opts.abstrakt && j.weekday_top_track !== null && j.weekend_top_track !== null) {
      const a = data.tracks[j.weekday_top_track].title;
      const b = data.tracks[j.weekend_top_track].title;
      // Only when they differ: „Werktags „X“ … am Wochenende „X““ says nothing.
      if (j.weekday_top_track !== j.weekend_top_track && a !== b) notes.push(t("jahresuhr.split", { a, b }));
    }
    const display = t("jahresuhr.display", { peak_hour: j.peak_hour });
    return {
      ...baseCopy("jahresuhr"),
      eyebrow: t("jahresuhr.eyebrow"),
      display,
      lead,
      notes,
      legend: t("jahresuhr.legend"),
      material: t("jahresuhr.material", { play_count: fmtInt(data.totals.play_count) }),
      masse: t("jahresuhr.masse"),
      windows: { eyebrow: [0.75, 0.9], display: [0.8, 0.95], lead: [0.85, 1], notes: [0.9, 1], werk: [0.9, 1] },
      alt: altText("jahresuhr", [display + ".", lead, ...notes]),
    };
  },
  paint(ctx, env, p) {
    const { data, u, colors } = env;
    const j = need(data.jahresuhr, "jahresuhr");
    const d = dial(env);
    const max = Math.max(1, ...j.matrix.flat());
    const focusHour = env.opts.focus?.key.startsWith("hour-") && p >= 1 ? Number(env.opts.focus.key.slice(5)) : null;

    // Hour ticks and labels
    const tickA = win(p, 0, 0.15);
    for (let h = 0; h < 24; h++) {
      const a = -Math.PI / 2 + (2 * Math.PI * h) / 24;
      const len = h % 6 === 0 ? 16 * u : 8 * u;
      line(ctx, d.cx + Math.cos(a) * (d.Ro + 8 * u), d.cy + Math.sin(a) * (d.Ro + 8 * u), d.cx + Math.cos(a) * (d.Ro + 8 * u + len), d.cy + Math.sin(a) * (d.Ro + 8 * u + len), 1.2 * u, rgba(colors.muted, 0.6 * tickA));
      if (h % 6 === 0) {
        const label = h === 0 ? t("dial.hour0") : String(h);
        const r = d.Ro + (h % 12 === 0 ? 44 : 50) * u;
        mono(ctx, env, label, d.cx + Math.cos(a) * r, d.cy + Math.sin(a) * r, {
          size: 26, color: colors.muted, align: "center", baseline: "middle", alpha: tickA,
        });
      }
    }

    // Rings, January innermost, each drawing clockwise
    ctx.lineCap = "butt";
    for (let m = 0; m < 12; m++) {
      const e = win(p, 0.05 * m, Math.min(0.75, 0.05 * m + 0.2));
      if (e <= 0) continue;
      const sweepEnd = -Math.PI / 2 + e * Math.PI * 2;
      const pig = data.months[m].pigment ?? 5;
      // faint guide ring
      ctx.strokeStyle = rgba(colors.muted, 0.08);
      ctx.lineWidth = 1 * u;
      const r0 = ringArc(m, 0, d.Ri, d.Ro).r;
      ctx.beginPath();
      ctx.arc(d.cx, d.cy, r0, -Math.PI / 2, sweepEnd);
      ctx.stroke();
      for (let h = 0; h < 24; h++) {
        const sec = j.matrix[m][h];
        if (sec <= 0) continue;
        const arc = ringArc(m, h, d.Ri, d.Ro);
        if (arc.a0 >= sweepEnd) continue;
        const style = ringCellStyle(sec, max, arc.maxThickness);
        const dim = focusHour !== null && focusHour !== h ? 0.25 : 1;
        ctx.save();
        ctx.globalAlpha = style.alpha * dim;
        ctx.strokeStyle = colors.pigSolid(pig);
        ctx.lineWidth = Math.max(0.8 * u, style.width);
        if (focusHour === h) {
          ctx.shadowColor = colors.pigSolid(pig);
          ctx.shadowBlur = 14 * u;
        }
        ctx.beginPath();
        ctx.arc(d.cx, d.cy, arc.r, arc.a0, Math.min(arc.a1, sweepEnd));
        ctx.stroke();
        ctx.restore();
      }
    }

    // Needle
    const ne = EASE.settle(win(p, 0.8, 0.95));
    if (ne > 0) {
      const target = hourAngleMid(focusHour ?? j.peak_hour);
      const a = -Math.PI / 2 + (target + Math.PI / 2) * ne;
      line(ctx, d.cx + Math.cos(a) * 0.6 * d.Ri, d.cy + Math.sin(a) * 0.6 * d.Ri, d.cx + Math.cos(a) * 1.04 * d.Ro, d.cy + Math.sin(a) * 1.04 * d.Ro, 2 * u, colors.ink);
      ctx.fillStyle = colors.ink;
      ctx.beginPath();
      ctx.arc(d.cx, d.cy, 4 * u, 0, Math.PI * 2);
      ctx.fill();
    }

    // Latest-night star + corner labels
    const se = win(p, 0.9, 1);
    if (se > 0) {
      if (j.latest_night) {
        const ln = j.latest_night;
        const month0 = Number(ln.date.slice(5, 7)) - 1;
        const r = ringArc(month0, 0, d.Ri, d.Ro).r;
        const a = minuteAngle(ln.minute_of_day);
        const sx = d.cx + Math.cos(a) * r;
        const sy = d.cy + Math.sin(a) * r;
        ctx.save();
        ctx.globalAlpha = se;
        const g = ctx.createRadialGradient(sx, sy, 0, sx, sy, 24 * u);
        g.addColorStop(0, rgba(colors.pigSolid(4), 0.65));
        g.addColorStop(1, rgba(colors.pigSolid(4), 0));
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(sx, sy, 24 * u, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = colors.pigSolid(4);
        star4(ctx, sx, sy, 14 * u);
        ctx.fill();
        ctx.restore();
        const latest = env.opts.abstrakt
          ? t("jahresuhr.latestShort", { time: fmtTimeOf(ln.at_local), date: fmtDate(ln.date, data.year).toUpperCase() })
          : t("jahresuhr.latest", { time: fmtTimeOf(ln.at_local), date: fmtDate(ln.date, data.year).toUpperCase(), title: data.tracks[ln.track].title.toUpperCase() });
        cornerNote(ctx, env, `✦ ${latest}`, "left", se);
      }
      if (j.earliest_morning) {
        const em = j.earliest_morning;
        cornerNote(ctx, env, t("jahresuhr.earliest", { time: fmtTimeOf(em.at_local), date: fmtDate(em.date, data.year).toUpperCase() }), "right", se);
      }
    }

    // Centre readout for the scrubbed hour
    if (focusHour !== null) {
      const sec = j.matrix.reduce((s, row) => s + row[focusHour], 0);
      mono(ctx, env, t("jahresuhr.focusHour", { h: focusHour }), d.cx, d.cy - 14 * u, { size: 26, color: colors.ink, align: "center" });
      if (env.opts.zahlen) mono(ctx, env, fmtDuration(sec).toUpperCase(), d.cx, d.cy + 20 * u, { size: 24, color: colors.muted, align: "center" });
    }
  },
  hit(env, x, y) {
    const d = dial(env);
    const r = Math.hypot(x - d.cx, y - d.cy);
    if (r < d.Ri * 0.5 || r > d.Ro * 1.15) return null;
    let a = Math.atan2(y - d.cy, x - d.cx) + Math.PI / 2;
    if (a < 0) a += Math.PI * 2;
    const hour = Math.floor((a / (Math.PI * 2)) * 24) % 24;
    const j = need(env.data.jahresuhr, "jahresuhr");
    const sec = j.matrix.reduce((s, row) => s + row[hour], 0);
    const top = j.hour_top_track[hour];
    const lines = [t("hit.hours", { from: String(hour).padStart(2, "0"), to: String((hour + 1) % 24).padStart(2, "0") })];
    if (env.opts.zahlen) lines.push(fmtDuration(sec));
    if (top !== null && !env.opts.abstrakt) lines.push(`${quote(env.data.tracks[top].title)} – ${env.data.tracks[top].artist}`);
    return { key: `hour-${hour}`, lines, x: d.cx + Math.cos(hourAngleMid(hour)) * d.Ro, y: d.cy + Math.sin(hourAngleMid(hour)) * d.Ro };
  },
};
