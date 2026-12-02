import { win } from "../timeline";
import { t, type StringKey } from "../strings";
import { fmtDuration, fmtDurationLong, fmtInt, monthName, monthShort } from "../format";
import { duotoneMatrix, friezeCell, type Rect } from "../geometry";
import { drawCropped, drawImageSlot, fitMono, matrixImage, mono } from "../draw";
import { inkOn, mixHex, parseHex, rgba } from "../color";
import type { PaintEnv } from "../scene";
import { altText, baseCopy, imageFailureFootnote, need, type Painter } from "./common";

function gridRect(env: PaintEnv): Rect {
  return env.A;
}

/** Hours on a panel: „12 STD.“, below one hour „47 MIN.“. */
function panelHours(sec: number): string {
  return sec >= 3600 ? t("fries.hours", { h: fmtInt(Math.round(sec / 3600)) }) : fmtDuration(sec).toUpperCase();
}

export const fries: Painter = {
  copy(env) {
    const { data, opts } = env;
    const f = need(data.fries, "fries");
    const busiest = data.months[f.busiest_month - 1];
    const month = monthName(f.busiest_month);
    const lead = opts.zahlen ? t("fries.lead", { month, dur: fmtDurationLong(busiest.sec) }) : t("fries.leadPlain", { month });
    const notes: string[] = [];
    if (!opts.abstrakt) {
      const seasons = f.seasons.filter((s) => s.top_track !== null);
      const titles = new Set(seasons.map((s) => data.tracks[s.top_track as number].title));
      if (seasons.length > 1 && titles.size === 1) {
        notes.push(t("fries.seasonsSame", { title: [...titles][0] }));
      } else if (seasons.length > 0) {
        notes.push(seasons.map((s) => t(`fries.season.${s.season}` as StringKey, { title: data.tracks[s.top_track as number].title })).join(" · "));
      }
    }
    if (f.discovery_month) notes.push(t("fries.discovery", { month: monthName(f.discovery_month.month), n: f.discovery_month.new_artists }));
    const elapsed = data.months.filter((m) => m.elapsed).length;
    const foot = imageFailureFootnote(env, data.months.filter((m) => m.top[0]).map((m) => {
      const tr = data.tracks[m.top[0].track];
      return { url: tr.cover, label: tr.title };
    }));
    const display = t("fries.display", { month });
    return {
      ...baseCopy("fries"),
      eyebrow: t("fries.eyebrow"),
      display,
      lead,
      notes: notes.slice(0, 2),
      legend: t("fries.legend"),
      material: t("fries.material"),
      masse: t("fries.masse", { elapsed }),
      footnotes: foot ? [foot] : [],
      windows: { eyebrow: [0.7, 0.85], display: [0.75, 0.92], lead: [0.8, 1], notes: [0.85, 1], werk: [0.85, 1] },
      alt: altText("fries", [display + ".", lead, ...notes]),
    };
  },
  paint(ctx, env, p) {
    const { data, u, colors, frame, opts } = env;
    const gr = gridRect(env);
    const maxSec = Math.max(1, ...data.months.map((m) => m.sec));
    const capA = win(p, 0.8, 1);
    data.months.forEach((m, i) => {
      const { cell, panel, caption } = friezeCell(gr, frame.format, i, m.sec, maxSec, u);
      if (!m.elapsed) {
        ctx.save();
        ctx.setLineDash([6 * u, 6 * u]);
        ctx.strokeStyle = rgba(colors.muted, 0.5 * win(p, (i / 12) * 0.7, (i / 12) * 0.7 + 0.1));
        ctx.lineWidth = 1.2 * u;
        ctx.strokeRect(cell.x + 0.6 * u, cell.y + 0.6 * u, cell.w - 1.2 * u, cell.h - 40 * u - 1.2 * u);
        ctx.restore();
        mono(ctx, env, fitMono(ctx, env, t("fries.notYet"), cell.w - 8 * u, 24), cell.x + cell.w / 2, cell.y + (cell.h - 40 * u) / 2, { size: 24, color: colors.muted, align: "center", baseline: "middle", alpha: capA });
        mono(ctx, env, monthShort(m.month), caption.x, caption.y + 28 * u, { size: 24, color: colors.muted, alpha: capA });
        return;
      }
      const a0 = (i / 12) * 0.7;
      const dev = win(p, a0, a0 + 0.1);
      if (dev <= 0) return;
      const pig = m.pigment ?? 5;
      const wash = Math.min(1, dev * 2.2);
      ctx.save();
      ctx.globalAlpha = wash;
      ctx.fillStyle = colors.pigSolid(pig);
      ctx.fillRect(panel.x, panel.y + panel.h * (1 - wash), panel.w, panel.h * wash);
      ctx.restore();
      const top = m.top[0];
      if (top && dev > 0.45) {
        const track = data.tracks[top.track];
        const duoA = Math.min(1, (dev - 0.45) / 0.55);
        ctx.save();
        ctx.globalAlpha = duoA;
        const img = !opts.abstrakt && track.cover ? env.scene.images.get(track.cover) : null;
        if (img && pig < 5) {
          const pigment = data.palette.pigments[pig];
          const dark = mixHex(pigment.hex, colors.bg, 0.7);
          const light = pigment.on_wall[opts.wall];
          const duo = matrixImage(img, track.cover as string, 320, duotoneMatrix(parseHex(dark), parseHex(light)));
          drawCropped(ctx, duo, panel);
        } else if (img) {
          drawCropped(ctx, img, panel);
          ctx.fillStyle = rgba(colors.grisaille, 0.6);
          ctx.fillRect(panel.x, panel.y, panel.w, panel.h);
        } else {
          drawImageSlot(ctx, env, track.cover, panel, "cover", pig);
        }
        ctx.restore();
      }
      if (capA > 0) {
        const text = top && !opts.abstrakt
          ? t("fries.caption", { mon: monthShort(m.month), title: data.tracks[top.track].title.toUpperCase() })
          : monthShort(m.month);
        mono(ctx, env, fitMono(ctx, env, text, caption.w, 24), caption.x, caption.y + 28 * u, { size: 24, color: colors.ink, alpha: capA });
        if (panel.h > 60 * u && opts.zahlen) {
          mono(ctx, env, panelHours(m.sec), panel.x + 10 * u, panel.y + 30 * u, { size: 24, color: inkOn(colors.pigSolid(pig)), alpha: capA * 0.9 });
        }
      }
    });
  },
};
