import { EASE, win } from "../timeline";
import { t, tn } from "../strings";
import { fmtDate, fmtDurationLong, fmtInt, quote } from "../format";
import { developMatrix, salonFrame, type Rect } from "../geometry";
import { drawCropped, drawImageSlot, goldGradient, matrixImage, measureMono, mono, setFont, textPx } from "../draw";
import { fontSpec, wrapUnits } from "../layout";
import { rgba } from "../color";
import type { PaintEnv } from "../scene";
import type { ExPortrait } from "../contract";
import type { Ctx } from "../draw";
import { altText, baseCopy, inRect, need, type Painter } from "./common";

/** Plaque sizes (u): Platz 1 and the rest; two lines at most. */
const PLAQUE_U = [28, 24] as const;
const PLAQUE_GAP_U = 34;
const plaqueSize = (i: number) => (i === 0 ? PLAQUE_U[0] : PLAQUE_U[1]);

/**
 * Art boxes wider than tall (Quadrat, Hochformat, A4) pack the frames too closely for plaques
 * under them: the frames carry a rank badge and the names stand in a ranked list to the right.
 * Tall boxes (story) keep the plaques under the frames.
 */
function isWide(env: PaintEnv): boolean {
  return env.A.w / env.A.h >= 1.2;
}

/** Share of the art box width the wall takes in the wide layout (the list takes the rest). */
const WIDE_WALL = 0.58;

/** The wall the frames hang on: the art box minus room for the plaques under the lowest frames. */
function wall(env: PaintEnv): Rect {
  const { A, u } = env;
  if (isWide(env)) return { x: A.x, y: A.y, w: WIDE_WALL * A.w, h: A.h };
  const room = (PLAQUE_GAP_U + 2 * (PLAQUE_U[1] + 8)) * u;
  return { x: A.x, y: A.y, w: A.w, h: A.h - room };
}

function frames(env: PaintEnv): Rect[] {
  const s = need(env.data.salon, "salon");
  const maxSec = s.artists[0].sec;
  const area = wall(env);
  return s.artists.map((a) => salonFrame(area, a.rank, a.sec, maxSec));
}

/** Short plaque duration: „97 STD.“ (whole hours), below one hour „43 MIN.“. */
function plaqueDuration(sec: number): string {
  return sec >= 3600 ? t("salon.plaqueHours", { h: fmtInt(Math.round(sec / 3600)) }) : t("salon.plaqueMinutes", { m: Math.max(1, Math.round(sec / 60)) });
}

/**
 * Width a plaque may take, centred under its frame: it stops short of neighbouring plaques
 * on the same height, of frames beside it and of the art box.
 */
function plaqueWidths(env: PaintEnv, rects: Rect[]): number[] {
  const { A, u } = env;
  const band = rects.map((r, i) => {
    const top = r.y + r.h + PLAQUE_GAP_U * u - plaqueSize(i) * u;
    return { top, bottom: top + 2 * (plaqueSize(i) + 8) * u, cx: r.x + r.w / 2 };
  });
  return rects.map((r, i) => {
    const b = band[i];
    let half = Math.min(b.cx - A.x, A.x + A.w - b.cx);
    rects.forEach((o, j) => {
      if (j === i) return;
      const ob = band[j];
      // A neighbouring plaque on the same height: each keeps to its side of the midpoint.
      if (ob.top < b.bottom && ob.bottom > b.top) half = Math.min(half, Math.abs(ob.cx - b.cx) / 2 - 8 * u);
      // A frame beside the plaque.
      if (o.y < b.bottom && o.y + o.h > b.top) {
        if (o.x >= b.cx) half = Math.min(half, o.x - b.cx - 12 * u);
        else if (o.x + o.w <= b.cx) half = Math.min(half, b.cx - (o.x + o.w) - 12 * u);
      }
    });
    return Math.max(2 * half, r.w);
  });
}

/** Plaque lines that fit under each frame before the next frame below it (or the art box's bottom). */
function plaqueLineCounts(env: PaintEnv, rects: Rect[], widths: number[]): number[] {
  const { A, u } = env;
  return rects.map((r, i) => {
    const size = plaqueSize(i);
    const top = r.y + r.h + PLAQUE_GAP_U * u - size * u;
    const x0 = r.x + r.w / 2 - widths[i] / 2;
    const x1 = x0 + widths[i];
    let limit = A.y + A.h;
    rects.forEach((o, j) => {
      if (j !== i && o.y >= r.y + r.h && o.x < x1 && o.x + o.w > x0) limit = Math.min(limit, o.y - 6 * u);
    });
    return Math.max(1, Math.min(3, Math.floor((limit - top) / ((size + 8) * u))));
  });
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
    drawImageSlot(ctx, env, opts.abstrakt ? null : a.picture, inner, "portrait", artist.pigment);
  }
  // inner bevel
  ctx.strokeStyle = rgba("#000000", 0.35);
  ctx.lineWidth = 2 * u;
  ctx.strokeRect(inner.x, inner.y, inner.w, inner.h);
}

/** Greedy word wrap into lines of at most `maxW` (a single over-long word stays on its own line). */
function wordLines(fits: (line: string) => boolean, words: string[]): string[] {
  const lines: string[] = [];
  for (const word of words) {
    const last = lines[lines.length - 1];
    if (last !== undefined && fits(`${last} ${word}`)) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines;
}

/**
 * Plaque lines under a frame, kept within `maxW` and `maxLines`: one line when it fits; else the
 * name (wrapped between words) above the figure („6 STD.“). The name wins over the figure: when
 * both do not fit, the figure goes (it stays in the tap zoom and the alt text); an ellipsis only
 * when the name alone needs more lines than there are.
 */
function plaqueLines(ctx: Ctx, env: PaintEnv, text: string, size: number, maxW: number, maxLines: number): string[] {
  const fits = (line: string) => measureMono(ctx, env, line, size) <= maxW;
  if (fits(text)) return [text];
  const parts = text.split(" · ");
  let figure = parts.length > 1 ? parts[parts.length - 1] : null;
  const name = figure ? parts.slice(0, -1).join(" · ") : text;
  const wrapped = wordLines(fits, wrapUnits(name));
  // A plaque always gets two lines (name above figure), more where `maxLines` allows.
  const room = Math.max(2, maxLines);
  if (figure && wrapped.length + 1 > room && wrapped.length <= room) figure = null;
  const nameRoom = Math.max(1, room - (figure ? 1 : 0));
  let nameLines = wrapped;
  if (nameLines.length > nameRoom) nameLines = [...nameLines.slice(0, nameRoom - 1), nameLines.slice(nameRoom - 1).join(" ")];
  const cut = (line: string) => {
    if (fits(line)) return line;
    let out = line;
    while (out.length > 3 && !fits(`${out}…`)) out = out.slice(0, -1);
    return `${out.trimEnd()}…`;
  };
  return [...nameLines.map(cut), ...(figure ? [cut(figure)] : [])];
}

function plaque(env: PaintEnv, a: ExPortrait): string {
  if (env.opts.abstrakt) return `${a.rank}.`;
  const name = env.data.artists[a.artist].name.toUpperCase();
  return env.opts.zahlen
    ? t("salon.plaque", { rank: a.rank, name, dur: plaqueDuration(a.sec) })
    : t("salon.plaqueRank", { name, rank: a.rank });
}

export const salon: Painter = {
  copy(env) {
    const { data, opts } = env;
    const s = need(data.salon, "salon");
    const first = s.artists[0];
    const name = data.artists[first.artist].name;
    const lead = opts.zahlen ? t("salon.lead", { dur: fmtDurationLong(first.sec) }) : t("salon.leadNoNumbers");
    const notes: string[] = [];
    if (opts.zahlen) {
      notes.push(t("salon.count", {
        plays: tn("count.times", first.plays, { n: fmtInt(first.plays) }),
        distinct: tn("salon.distinct", first.distinct_tracks, { n: fmtInt(first.distinct_tracks) }),
      }));
    }
    if (!opts.abstrakt) notes.push(t("salon.top", { title: data.tracks[first.top_track].title }));
    const failed = s.artists.filter((a) => pictureFailed(env, a));
    const footnotes = failed.length && !opts.abstrakt
      ? [tn("salon.footnote", failed.length, { n: failed.length, names: failed.map((a) => data.artists[a.artist].name.toUpperCase()).join(", ") })]
      : [];
    return {
      ...baseCopy("salon"),
      eyebrow: t("salon.eyebrow"),
      title: opts.abstrakt ? null : name,
      titleAnim: "cut",
      lead,
      notes,
      legend: t("salon.legend"),
      material: t("salon.material", { n: s.artists.length }),
      masse: t("salon.masse"),
      footnotes,
      windows: { eyebrow: [0.5, 0.7], title: [0.55, 0.55], lead: [0.8, 1], notes: [0.85, 1], werk: [0.85, 1] },
      alt: altText("salon", [t("salon.eyebrow") + ":", opts.abstrakt ? null : `${name}.`, lead, ...notes]),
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
    if (pa > 0 && isWide(env)) {
      // Rank badge in each frame's corner; names and hours as a list beside the wall.
      s.artists.forEach((a, i) => {
        const r = rects[i];
        const label = `${a.rank}`;
        const bw = measureMono(ctx, env, label, 24) + 12 * u;
        ctx.save();
        ctx.globalAlpha = pa;
        ctx.fillStyle = rgba(colors.bg, 0.85);
        ctx.fillRect(r.x, r.y + r.h - 32 * u, bw, 32 * u);
        ctx.restore();
        mono(ctx, env, label, r.x + 6 * u, r.y + r.h - 8 * u, { size: 24, color: colors.ink, alpha: pa });
      });
      const x = A.x + (WIDE_WALL + 0.04) * A.w;
      const right = A.x + A.w;
      const pitch = Math.min(48 * u, A.h / s.artists.length);
      const sans = (size: number, weight: number) => ({ ...fontSpec("note", u, textPx(env, size)), weight });
      const widthOf = (text: string, size: number, weight: number) => {
        setFont(ctx, env, sans(size, weight));
        return ctx.measureText(text).width;
      };
      ctx.save();
      ctx.globalAlpha = pa;
      s.artists.forEach((a, i) => {
        const size = i === 0 ? 28 : 26;
        const weight = i === 0 ? 600 : 400;
        const baseline = A.y + (A.h - pitch * s.artists.length) / 2 + i * pitch + size * 0.9 * u;
        const rankW = 34 * u;
        mono(ctx, env, `${a.rank}`, x, baseline, { size: 24, color: colors.muted });
        const dur = env.opts.zahlen ? plaqueDuration(a.sec) : "";
        const durW = dur ? measureMono(ctx, env, dur, 24) : 0;
        if (dur) mono(ctx, env, dur, right, baseline, { size: 24, color: colors.muted, align: "right" });
        if (env.opts.abstrakt) return;
        const room = right - x - rankW - (dur ? durW + 14 * u : 0);
        let name = env.data.artists[a.artist].name;
        if (widthOf(name, size, weight) > room) {
          while (name.length > 1 && widthOf(`${name}…`, size, weight) > room) name = name.slice(0, -1);
          name = `${name.trimEnd()}…`;
        }
        setFont(ctx, env, sans(size, weight));
        ctx.fillStyle = i === 0 ? colors.ink : rgba(colors.ink, 0.85);
        ctx.textAlign = "left";
        ctx.fillText(name, x + rankW, baseline);
      });
      ctx.restore();
    } else if (pa > 0) {
      const widths = plaqueWidths(env, rects);
      const counts = plaqueLineCounts(env, rects, widths);
      s.artists.forEach((a, i) => {
        const r = rects[i];
        const size = plaqueSize(i);
        const lines = plaqueLines(ctx, env, plaque(env, a), size, widths[i], counts[i]);
        lines.forEach((text, li) => {
          mono(ctx, env, text, r.x + r.w / 2, r.y + r.h + PLAQUE_GAP_U * u + li * (size + 8) * u, { size, color: i === 0 ? colors.ink : colors.muted, align: "center", alpha: pa });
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
      mono(ctx, env, plaque(env, a), zr.x + side / 2, zr.y + side + 38 * u, { size: 26, color: colors.ink, align: "center" });
    }
  },
  hit(env, x, y) {
    const s = need(env.data.salon, "salon");
    const rects = frames(env);
    const i = rects.findIndex((r) => inRect(x, y, r));
    if (i < 0) return null;
    const a = s.artists[i];
    const lines = [env.opts.abstrakt ? t("hit.rank", { rank: a.rank }) : env.data.artists[a.artist].name];
    lines.push(tn("hit.distinct", a.distinct_tracks, { n: a.distinct_tracks }));
    if (!env.opts.abstrakt) lines.push(t("hit.top", { title: quote(env.data.tracks[a.top_track].title) }));
    lines.push(t("hit.firstHeard", { date: fmtDate(a.first_local.slice(0, 10), env.data.year) }));
    if (a.picture_error) lines.push(t("hit.noImage", { cause: a.picture_error }));
    return { key: `frame-${i}`, lines, x: rects[i].x + rects[i].w / 2, y: rects[i].y };
  },
};
