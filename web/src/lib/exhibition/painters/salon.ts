import { EASE, win } from "../timeline";
import { t, tn } from "../strings";
import { fmtDate, fmtDuration, fmtInt, quote } from "../format";
import { developMatrix, salonFrame, type Rect } from "../geometry";
import { drawCropped, drawImageSlot, goldGradient, matrixImage, measureMono, mono } from "../draw";
import { rgba } from "../color";
import type { PaintEnv } from "../scene";
import type { ExPortrait } from "../contract";
import type { Ctx } from "../draw";
import { altText, baseCopy, inRect, need, type Painter } from "./common";

function frames(env: PaintEnv): Rect[] {
  const s = need(env.data.salon, "salon");
  const maxSec = s.artists[0].sec;
  return s.artists.map((a) => salonFrame(env.A, a.rank, a.sec, maxSec));
}

function pictureFailed(env: PaintEnv, a: ExPortrait): boolean {
  return a.picture === null || env.scene.images.failure(a.picture) !== null;
}

function drawFrame(ctx: Ctx, env: PaintEnv, a: ExPortrait, rect: Rect, develop: number | null): void {
  const { u, colors, data, opts } = env;
  const border = 0.06 * rect.w;
  // shadow
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.45)";
  ctx.shadowBlur = 24 * u;
  ctx.shadowOffsetY = 12 * u;
  ctx.fillStyle = "#121110";
  ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
  ctx.restore();
  switch (a.frame) {
    case "gold":
      ctx.fillStyle = goldGradient(ctx, rect, colors.gold);
      break;
    case "lack":
      ctx.fillStyle = "#121110";
      break;
    case "eiche": {
      const g = ctx.createLinearGradient(rect.x, rect.y, rect.x + rect.w, rect.y + rect.h);
      g.addColorStop(0, "#8B6A43");
      g.addColorStop(1, "#6E5333");
      ctx.fillStyle = g;
      break;
    }
    case "zinn": {
      const g = ctx.createLinearGradient(rect.x, rect.y, rect.x + rect.w, rect.y + rect.h);
      g.addColorStop(0, "#9A9B97");
      g.addColorStop(1, "#6E6F6B");
      ctx.fillStyle = g;
      break;
    }
  }
  ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
  if (a.frame === "lack") {
    ctx.strokeStyle = "#3A3733";
    ctx.lineWidth = 1 * u;
    ctx.strokeRect(rect.x + 0.5 * u, rect.y + 0.5 * u, rect.w - 1 * u, rect.h - 1 * u);
  }
  const inner = { x: rect.x + border, y: rect.y + border, w: rect.w - 2 * border, h: rect.h - 2 * border };
  const artist = data.artists[a.artist];
  const img = !opts.abstrakt && a.picture ? env.scene.images.get(a.picture) : null;
  if (img && develop !== null && develop < 1) {
    const q = Math.round(develop * 30) / 30;
    drawCropped(ctx, matrixImage(img, a.picture as string, 360, developMatrix(q)), inner);
  } else {
    drawImageSlot(ctx, env, opts.abstrakt ? null : a.picture, inner, "portrait", artist.pigment, { label: !pictureFailed(env, a) || opts.abstrakt });
    if (!opts.abstrakt && pictureFailed(env, a) && inner.w > 60 * u) {
      mono(ctx, env, artist.name.toUpperCase().slice(0, 18), inner.x + inner.w / 2, inner.y + inner.h / 2, {
        size: Math.min(20, inner.w / u / 9), color: "#F1ECE3", align: "center", baseline: "middle",
      });
    }
  }
  // inner bevel
  ctx.strokeStyle = rgba("#000000", 0.35);
  ctx.lineWidth = 2 * u;
  ctx.strokeRect(inner.x, inner.y, inner.w, inner.h);
}

/**
 * Plaque lines under a frame, kept within `maxW`: one line when it fits, else name and
 * figure on two lines, each shortened with an ellipsis as a last resort.
 */
function plaqueLines(ctx: Ctx, env: PaintEnv, text: string, size: number, maxW: number): string[] {
  if (measureMono(ctx, env, text, size) <= maxW) return [text];
  const parts = text.split(" · ");
  const lines = parts.length > 1 ? [parts.slice(0, -1).join(" · "), parts[parts.length - 1]] : [text];
  return lines.map((line) => {
    let out = line;
    while (out.length > 3 && measureMono(ctx, env, out, size) > maxW) out = out.slice(0, -1);
    return out === line ? line : `${out.slice(0, -1).trimEnd()}…`;
  });
}

function plaque(env: PaintEnv, a: ExPortrait): string {
  if (!env.opts.abstrakt && pictureFailed(env, a)) return t("salon.missing");
  const name = env.opts.abstrakt ? `RANG ${a.rank}` : env.data.artists[a.artist].name.toUpperCase();
  if (env.opts.abstrakt) return name;
  return env.opts.zahlen ? t("salon.plaque", { rank: a.rank, name, dur: fmtDuration(a.sec) }) : t("salon.plaqueRank", { name, rank: a.rank });
}

export const salon: Painter = {
  copy(env) {
    const { data, opts } = env;
    const s = need(data.salon, "salon");
    const first = s.artists[0];
    const name = data.artists[first.artist].name;
    const distinct = tn("salon.distinct", first.distinct_tracks, { n: first.distinct_tracks });
    const lead = opts.zahlen
      ? t("salon.lead", { plays: tn("count.plays", first.plays, { n: fmtInt(first.plays) }), dur: fmtDuration(first.sec), distinct })
      : t("salon.leadNoNumbers", { distinct, share: first.share_pct });
    const notes: string[] = [];
    if (!opts.abstrakt) notes.push(t("salon.top", { title: data.tracks[first.top_track].title }));
    notes.push(t("salon.first", { date: fmtDate(first.first_local.slice(0, 10), data.year) }));
    if (s.deepest !== 0 && !opts.abstrakt) {
      const deep = s.artists[s.deepest];
      notes.push(t("salon.deepest", { distinct: deep.distinct_tracks, artist: data.artists[deep.artist].name }));
    }
    const failed = s.artists.filter((a) => pictureFailed(env, a));
    const footnotes = failed.length && !opts.abstrakt
      ? [tn("salon.footnote", failed.length, { n: failed.length, names: failed.map((a) => data.artists[a.artist].name.toUpperCase()).join(", ") })]
      : [];
    return {
      ...baseCopy("salon"),
      eyebrow: t("salon.eyebrow"),
      title: opts.abstrakt ? "Salonhängung" : name,
      titleAnim: "cut",
      lead,
      notes,
      material: t("salon.material", { n: s.artists.length }),
      masse: t("salon.masse"),
      footnotes,
      windows: { eyebrow: [0.5, 0.7], title: [0.55, 0.55], lead: [0.8, 1], notes: [0.85, 1], werk: [0.85, 1] },
      alt: altText("salon", [opts.abstrakt ? null : `${name}.`, lead, ...notes]),
    };
  },
  paint(ctx, env, p) {
    const { u, colors, A, opts } = env;
    const s = need(env.data.salon, "salon");
    const rects = frames(env);
    const one = rects[0];
    const cx = one.x + one.w / 2;
    const cy = one.y + one.h / 2;

    // Spotlight on the wall behind #1
    const spot = ctx.createRadialGradient(cx, cy, one.w * 0.2, cx, cy, one.w * 1.4);
    spot.addColorStop(0, rgba(colors.ink, 0.07 * win(p, 0, 0.3)));
    spot.addColorStop(1, rgba(colors.ink, 0));
    ctx.fillStyle = spot;
    ctx.fillRect(A.x, A.y, A.w, A.h);

    const cam = EASE.settle(win(p, 0, 0.5));
    const scale = 2.4 + (1 - 2.4) * cam;
    ctx.save();
    ctx.beginPath();
    ctx.rect(A.x - 30 * u, A.y - 30 * u, A.w + 60 * u, A.h + 60 * u);
    ctx.clip();
    ctx.translate(cx, cy);
    ctx.scale(scale, scale);
    ctx.translate(-cx, -cy);

    s.artists.forEach((a, i) => {
      if (i === 0) return;
      const t0 = 0.5 + 0.04 * i;
      const e = EASE.settle(win(p, t0, t0 + 0.12));
      if (e <= 0) return;
      const r = rects[i];
      ctx.save();
      ctx.globalAlpha = e;
      ctx.translate(0, -12 * u * (1 - e));
      drawFrame(ctx, env, a, r, null);
      ctx.restore();
    });
    const dev = EASE.settle(win(p, 0, 0.45));
    drawFrame(ctx, env, s.artists[0], one, dev);
    ctx.restore();

    // Plaques
    const pa = win(p, 0.8, 1);
    if (pa > 0) {
      s.artists.forEach((a, i) => {
        const r = rects[i];
        const size = i === 0 ? 22 : 16;
        const lines = plaqueLines(ctx, env, plaque(env, a), size, Math.max(r.w + 16 * u, 120 * u));
        lines.forEach((text, li) => {
          mono(ctx, env, text, r.x + r.w / 2, r.y + r.h + 30 * u + li * (size + 6) * u, { size, color: colors.muted, align: "center", alpha: pa });
        });
      });
    }

    // Tap zoom
    const focus = opts.focus;
    if (focus && focus.key.startsWith("frame-") && p >= 1) {
      const i = Number(focus.key.slice(6));
      const a = s.artists[i];
      ctx.fillStyle = rgba(colors.bg, 0.82);
      ctx.fillRect(A.x - 20 * u, A.y - 20 * u, A.w + 40 * u, A.h + 40 * u);
      const side = Math.min(A.w, A.h) * 0.62;
      const zr = { x: A.x + (A.w - side) / 2, y: A.y + (A.h - side) / 2 - 30 * u, w: side, h: side };
      drawFrame(ctx, env, a, zr, null);
      mono(ctx, env, plaque(env, a), zr.x + side / 2, zr.y + side + 34 * u, { size: 20, color: colors.ink, align: "center" });
    }
  },
  hit(env, x, y) {
    const s = need(env.data.salon, "salon");
    const rects = frames(env);
    const i = rects.findIndex((r) => inRect(x, y, r));
    if (i < 0) return null;
    const a = s.artists[i];
    const lines = [env.opts.abstrakt ? `Rang ${a.rank}` : env.data.artists[a.artist].name];
    lines.push(`${a.distinct_tracks} verschiedene Songs`);
    if (!env.opts.abstrakt) lines.push(`Top: ${quote(env.data.tracks[a.top_track].title)}`);
    lines.push(`Erster Play: ${fmtDate(a.first_local.slice(0, 10), env.data.year)}`);
    if (a.picture_error) lines.push(`Porträt: ${a.picture_error}`);
    return { key: `frame-${i}`, lines, x: rects[i].x + rects[i].w / 2, y: rects[i].y };
  },
};
