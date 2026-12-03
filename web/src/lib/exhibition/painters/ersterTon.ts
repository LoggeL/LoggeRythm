import { EASE, win } from "../timeline";
import { t, tn } from "../strings";
import { fmtDate, fmtTimeOf, fmtInt } from "../format";
import { drawImageSlot } from "../draw";
import { rgba } from "../color";
import { altText, baseCopy, imageFailureFootnote, type Painter } from "./common";

export const ersterTon: Painter = {
  copy(env) {
    const { data, opts } = env;
    const et = data.erster_ton;
    const track = data.tracks[et.first.track];
    const time = fmtTimeOf(et.first.at_local);
    const title = opts.abstrakt ? null : t("ersterTon.title", { title: track.title });
    const lead = opts.abstrakt ? t("ersterTon.leadAbstract", { time }) : t("ersterTon.lead", { artist: track.artist });
    const notes: string[] = [];
    if (opts.zahlen && !opts.abstrakt) {
      const n = et.first_track_plays_in_year - 1;
      notes.push(n > 0 ? tn("ersterTon.repeat", n, { n: fmtInt(n) }) : t("ersterTon.never"));
    }
    if (et.first_like && !opts.abstrakt) {
      notes.push(t("ersterTon.like", { title: et.first_like.title, date: fmtDate(et.first_like.date, data.year) }));
    }
    if (et.first_is_last) notes.push(t("ersterTon.alsoLast"));
    const foot = imageFailureFootnote(env, [{ url: track.cover, label: track.title }]);
    const eyebrow = t("ersterTon.eyebrow", { date: fmtDate(et.first.date, data.year).toUpperCase(), time });
    return {
      ...baseCopy("erster_ton"),
      eyebrow,
      title,
      lead,
      notes: notes.slice(0, 2),
      material: t("ersterTon.material", { time }),
      masse: t("ersterTon.masse"),
      footnotes: foot ? [foot] : [],
      windows: { eyebrow: [0.3, 0.6], title: [0.35, 0.65], lead: [0.45, 0.8], notes: [0.7, 1], werk: [0.7, 1] },
      alt: altText("erster_ton", [eyebrow + ".", title, lead, ...notes]),
    };
  },
  paint(ctx, env, p) {
    const { A, u, data, colors } = env;
    const et = data.erster_ton;
    const track = data.tracks[et.first.track];
    const side = 0.86 * Math.min(A.w, A.h);
    const rect = { x: A.x + (A.w - side) / 2, y: A.y + (A.h - side) / 2 + 20 * u, w: side, h: side };
    const e = EASE.settle(win(p, 0, 0.6));

    // Shadow plate
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.45)";
    ctx.shadowBlur = 40 * u;
    ctx.shadowOffsetY = 18 * u;
    ctx.fillStyle = colors.bg;
    ctx.globalAlpha = Math.min(1, e * 3);
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    ctx.restore();

    ctx.save();
    ctx.globalAlpha = Math.min(1, e * 3);
    drawImageSlot(ctx, env, track.cover, rect, "cover", track.pigment);
    ctx.restore();
    // Developing: white veil with alpha (1 − e)^1.6
    const veil = Math.pow(1 - e, 1.6);
    if (veil > 0.001) {
      ctx.fillStyle = rgba("#FFFFFF", veil);
      ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    }
    // Hairline frame in P1
    ctx.strokeStyle = colors.pig(0);
    ctx.lineWidth = 3 * u;
    ctx.globalAlpha = Math.min(1, e * 2);
    ctx.strokeRect(rect.x - 9 * u, rect.y - 9 * u, rect.w + 18 * u, rect.h + 18 * u);
    ctx.globalAlpha = 1;
  },
};
