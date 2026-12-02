import { win } from "../timeline";
import { t, tn, type StringKey } from "../strings";
import { fmtDate, fmtDuration, fmtInt, monthName, monthShort, quote } from "../format";
import { duotoneMatrix, friezeCell, type Rect } from "../geometry";
import { drawCropped, drawImageSlot, matrixImage, mono } from "../draw";
import { inkOn, mixHex, parseHex, rgba } from "../color";
import type { PaintEnv } from "../scene";
import { altText, baseCopy, imageFailureFootnote, need, type Painter } from "./common";

function gridRect(env: PaintEnv): Rect {
  const { A, u } = env;
  return { x: A.x, y: A.y + 44 * env.u, w: A.w, h: A.h - 88 * u };
}

function fitMono(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, text: string, maxW: number, size: number, env: PaintEnv): string {
  let s = text;
  ctx.save();
  ctx.font = `500 ${size * env.u}px ${env.scene.fonts.mono}`;
  while (s.length > 3 && ctx.measureText(s).width > maxW) s = s.slice(0, -2);
  ctx.restore();
  return s === text ? s : `${s.trimEnd()}…`;
}

export const fries: Painter = {
  copy(env) {
    const { data, opts } = env;
    const f = need(data.fries, "fries");
    const busiest = data.months[f.busiest_month - 1];
    const lead = opts.zahlen
      ? t("fries.lead", { month: monthName(f.busiest_month), dur: fmtDuration(busiest.sec) })
      : t("fries.leadPlain", { month: monthName(f.busiest_month) });
    const notes: string[] = [];
    if (!opts.abstrakt) {
      const lines = f.seasons
        .filter((s) => s.top_track !== null)
        .map((s) => t(`fries.season.${s.season}` as StringKey, { title: data.tracks[s.top_track as number].title }));
      for (let i = 0; i < lines.length; i += 2) notes.push(lines.slice(i, i + 2).join(" "));
    }
    if (f.discovery_month) notes.push(tn("fries.discovery", f.discovery_month.new_artists, { month: monthName(f.discovery_month.month), n: f.discovery_month.new_artists }));
    const elapsed = data.months.filter((m) => m.elapsed).length;
    const foot = imageFailureFootnote(env, data.months.filter((m) => m.top[0]).map((m) => {
      const tr = data.tracks[m.top[0].track];
      return { url: tr.cover, label: tr.title };
    }));
    return {
      ...baseCopy("fries"),
      lead,
      notes,
      material: t("fries.material"),
      masse: t("fries.masse", { elapsed }),
      footnotes: foot ? [foot] : [],
      windows: { lead: [0.8, 1], notes: [0.85, 1], werk: [0.85, 1] },
      alt: altText("fries", [lead, ...notes]),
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
        mono(ctx, env, t("fries.notYet"), cell.x + cell.w / 2, cell.y + (cell.h - 40 * u) / 2, { size: 16, color: colors.muted, align: "center", baseline: "middle", alpha: capA });
        mono(ctx, env, monthShort(m.month), caption.x, caption.y + 26 * u, { size: 16, color: colors.muted, alpha: capA });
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
        const parts = [monthShort(m.month)];
        if (top && !opts.abstrakt) parts.push(quote(data.tracks[top.track].title).toUpperCase());
        if (top && opts.zahlen) parts.push(fmtInt(top.plays));
        const text = fitMono(ctx as CanvasRenderingContext2D, parts.join(" · "), caption.w, 15, env);
        mono(ctx, env, text, caption.x, caption.y + 26 * u, { size: 15, color: colors.ink, alpha: capA });
        if (panel.h > 60 * u && opts.zahlen) {
          mono(ctx, env, fmtDuration(m.sec).toUpperCase(), panel.x + 10 * u, panel.y + 24 * u, { size: 14, color: inkOn(colors.pigSolid(pig)), alpha: capA * 0.85 });
        }
      }
    });

    // Foundation and keystone
    if (capA > 0) {
      const first = data.erster_ton.first;
      const last = data.erster_ton.last;
      const titleOf = (i: number) => (opts.abstrakt ? "—" : data.tracks[i].title.toUpperCase());
      const firstText = t("fries.firstStone", { date: fmtDate(first.date, data.year).toUpperCase(), title: titleOf(first.track) });
      const lastKey = data.edition === "vorpremiere" ? "fries.lastStoneSoFar" : "fries.lastStone";
      const lastText = t(lastKey, { date: fmtDate(last.date, data.year).toUpperCase(), title: titleOf(last.track) });
      mono(ctx, env, fitMono(ctx as CanvasRenderingContext2D, firstText, env.A.w, 17, env), env.A.x, env.A.y + 22 * u, { size: 17, color: colors.muted, alpha: capA });
      mono(ctx, env, fitMono(ctx as CanvasRenderingContext2D, lastText, env.A.w, 17, env), env.A.x + env.A.w, env.A.y + env.A.h - 12 * u, { size: 17, color: colors.muted, align: "right", alpha: capA });
    }
  },
};
