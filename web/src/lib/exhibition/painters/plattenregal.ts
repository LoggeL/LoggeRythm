import { EASE, win } from "../timeline";
import { t, tn } from "../strings";
import { fmtInt } from "../format";
import { spineHeightFactor, type Rect } from "../geometry";
import { displayText, drawImageSlot, measureMono, mono, setFont } from "../draw";
import { inkOn, rgba } from "../color";
import { fontSpec } from "../layout";
import type { PaintEnv } from "../scene";
import { altText, baseCopy, imageFailureFootnote, need, type Painter } from "./common";

function spines(env: PaintEnv): Rect[] {
  const { A, u } = env;
  const albums = need(env.data.plattenregal, "plattenregal").albums;
  const gap = 4 * u;
  const avail = 0.92 * A.w - gap * (albums.length - 1);
  const total = albums.reduce((s, a) => s + a.plays, 0);
  const minW = 28 * u;
  let widths = albums.map((a) => Math.max(minW, (a.plays / Math.max(1, total)) * avail));
  const sum = widths.reduce((s, w) => s + w, 0);
  if (sum > avail) {
    const fixed = widths.filter((w) => w <= minW).length * minW;
    const flexSum = sum - fixed;
    const scale = (avail - fixed) / flexSum;
    widths = widths.map((w) => (w <= minW ? w : w * scale));
  }
  const plankTop = A.y + A.h - 18 * u;
  let x = A.x + 0.04 * A.w;
  return albums.map((album, i) => {
    const h = A.h * spineHeightFactor(album.album_id);
    const r = { x, y: plankTop - h, w: widths[i], h };
    x += widths[i] + gap;
    return r;
  });
}

function coverRect(env: PaintEnv): Rect {
  // Low art boxes (Quadrat): the cover stays well inside the box height.
  const side = Math.min(0.42 * env.A.w, 0.62 * env.A.h);
  return { x: env.A.x + 0.04 * env.A.w, y: env.A.y + 0.02 * env.A.h, w: side, h: side };
}

export const plattenregal: Painter = {
  copy(env) {
    const { data, opts } = env;
    const r = need(data.plattenregal, "plattenregal");
    const top = r.albums[0];
    let display: string | null = null;
    let title: string | null = null;
    let lead: string | null = null;
    if (!opts.abstrakt) {
      title = t("regal.title", { album: top.title });
      lead = opts.zahlen
        ? tn("regal.lead", top.plays, { artist: top.artist, plays: fmtInt(top.plays) })
        : t("regal.leadPlain", { artist: top.artist });
    } else if (opts.zahlen) {
      display = fmtInt(r.albums_count);
      lead = t("regal.leadAbstract");
    } else {
      title = t("regal.titleAbstract");
    }
    const notes: string[] = [];
    if (opts.zahlen) {
      notes.push(
        r.complete_count > 0
          ? t("regal.count", { albums_count: fmtInt(r.albums_count), complete: fmtInt(r.complete_count) })
          : t("regal.countPlain", { albums_count: fmtInt(r.albums_count) }),
      );
    }
    if (r.durchgehoert && !opts.abstrakt) notes.push(tn("regal.run", r.durchgehoert.runs, { album: r.albums[r.durchgehoert.album].title, runs: r.durchgehoert.runs }));
    const foot = imageFailureFootnote(env, [{ url: top.cover, label: top.title }]);
    const metaFails = data.diagnostics.album_meta_failed;
    const footnotes = foot ? [foot] : [];
    if (metaFails.length > 0) {
      footnotes.push(
        opts.abstrakt
          ? tn("regal.footMetaCount", metaFails.length, { n: metaFails.length })
          : t("regal.footMeta", { titles: metaFails.map((f) => f.title.toUpperCase()).join(", ") }),
      );
    }
    return {
      ...baseCopy("plattenregal"),
      eyebrow: t("regal.eyebrow"),
      display,
      displayAnim: "odometer",
      title,
      lead,
      notes,
      legend: t("regal.legend"),
      material: t("regal.material", { albums_count: fmtInt(r.albums_count) }),
      masse: t("regal.masse", { n: r.albums.length }),
      footnotes,
      windows: { eyebrow: [0.6, 0.8], display: [0.6, 0.85], title: [0.6, 0.85], lead: [0.8, 1], notes: [0.85, 1], werk: [0.85, 1] },
      alt: altText("plattenregal", [t("regal.eyebrow") + ":", display ? `${display}.` : title, lead, ...notes]),
    };
  },
  paint(ctx, env, p) {
    const { data, u, A, colors, opts } = env;
    const r = need(data.plattenregal, "plattenregal");
    const rects = spines(env);
    const n = rects.length;
    const right = A.x + A.w;

    // Plank
    ctx.fillStyle = colors.muted;
    ctx.globalAlpha = win(p, 0, 0.1);
    ctx.fillRect(A.x, A.y + A.h - 18 * u, A.w, 18 * u);
    ctx.fillStyle = rgba("#000000", 0.25);
    ctx.fillRect(A.x, A.y + A.h - 4 * u, A.w, 4 * u);
    ctx.globalAlpha = 1;

    const labelA = win(p, 0.8, 1);
    r.albums.forEach((album, i) => {
      const rect = rects[i];
      const e = EASE.settle(win(p, (i / n) * 0.5, (i / n) * 0.5 + 0.1));
      if (e <= 0) return;
      const dx = (1 - e) * (right - rect.x + 40 * u);
      const x = rect.x + dx;
      const fill = colors.pigSolid(album.pigment);
      const ink = inkOn(fill);
      ctx.fillStyle = fill;
      ctx.fillRect(x, rect.y, rect.w, rect.h);
      // spine bevel
      const bevel = ctx.createLinearGradient(x, 0, x + rect.w, 0);
      bevel.addColorStop(0, "rgba(255,255,255,0.10)");
      bevel.addColorStop(0.15, "rgba(255,255,255,0)");
      bevel.addColorStop(0.85, "rgba(0,0,0,0)");
      bevel.addColorStop(1, "rgba(0,0,0,0.28)");
      ctx.fillStyle = bevel;
      ctx.fillRect(x, rect.y, rect.w, rect.h);
      // depth bar
      const barLen = rect.h - 24 * u;
      if (album.track_count !== null && album.track_count > 0) {
        const len = Math.min(1, album.distinct_played / album.track_count) * barLen;
        ctx.fillStyle = rgba(ink, 0.55);
        ctx.fillRect(x + 4 * u, rect.y + rect.h - 12 * u - len, 6 * u, len);
      } else {
        ctx.save();
        ctx.beginPath();
        ctx.rect(x + 4 * u, rect.y + 12 * u, 6 * u, barLen);
        ctx.clip();
        ctx.strokeStyle = rgba(ink, 0.5);
        ctx.lineWidth = 1 * u;
        for (let yy = rect.y; yy < rect.y + rect.h + 10 * u; yy += 6 * u) {
          ctx.beginPath();
          ctx.moveTo(x, yy);
          ctx.lineTo(x + 14 * u, yy - 8 * u);
          ctx.stroke();
        }
        ctx.restore();
      }
      if (labelA > 0) {
        // Depth „6/11“ runs up from the foot of the spine, the title above it.
        const depth = `${album.distinct_played}/${album.track_count ?? "?"}`;
        const depthSize = Math.max(20, Math.min(24, (0.8 * rect.w) / u));
        const depthW = measureMono(ctx, env, depth, depthSize);
        ctx.save();
        ctx.translate(x + rect.w / 2 + depthSize * 0.36 * u, rect.y + rect.h - 10 * u);
        ctx.rotate(-Math.PI / 2);
        mono(ctx, env, depth, 0, 0, { size: depthSize, color: ink, alpha: labelA * 0.9 });
        ctx.restore();
        if (!opts.abstrakt) {
          const size = Math.min(44 * u, 0.7 * rect.w * 0.82);
          const start = rect.y + rect.h - 10 * u - depthW - 18 * u;
          const maxLen = start - rect.y - (album.complete ? 40 * u : 14 * u);
          if (size >= 18 * u && maxLen > 40 * u) {
            ctx.save();
            ctx.globalAlpha = labelA;
            ctx.translate(x + rect.w / 2 + size * 0.32, start);
            ctx.rotate(-Math.PI / 2);
            setFont(ctx, env, fontSpec("title", u, size));
            let title = album.title;
            while (title.length > 2 && ctx.measureText(`${title}…`).width > maxLen) title = title.slice(0, -1);
            if (title !== album.title) title = `${title.trimEnd()}…`;
            ctx.fillStyle = ink;
            ctx.fillText(title, 0, 0);
            ctx.restore();
          }
        }
        if (album.complete) {
          const sx = x + rect.w / 2;
          const sy = rect.y + 20 * u;
          ctx.save();
          ctx.globalAlpha = labelA;
          ctx.strokeStyle = ink;
          ctx.lineWidth = 1.6 * u;
          ctx.beginPath();
          ctx.arc(sx, sy, 9 * u, 0, Math.PI * 2);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(sx - 4 * u, sy);
          ctx.lineTo(sx - 1 * u, sy + 3.5 * u);
          ctx.lineTo(sx + 4.5 * u, sy - 3.5 * u);
          ctx.stroke();
          ctx.restore();
        }
      }
    });

    // Top album cover leaning in front
    const ce = EASE.settle(win(p, 0.6, 0.85));
    if (ce > 0) {
      const cr = coverRect(env);
      const top = r.albums[0];
      ctx.save();
      ctx.globalAlpha = Math.min(1, ce * 1.5);
      ctx.translate(cr.x + cr.w / 2, cr.y + cr.h / 2 + (1 - ce) * 80 * u);
      ctx.rotate(((-6 * Math.PI) / 180) * ce);
      ctx.shadowColor = "rgba(0,0,0,0.5)";
      ctx.shadowBlur = 20 * u;
      ctx.shadowOffsetY = 10 * u;
      ctx.fillStyle = colors.bg;
      ctx.fillRect(-cr.w / 2, -cr.h / 2, cr.w, cr.h);
      ctx.shadowColor = "transparent";
      drawImageSlot(ctx, env, top.cover, { x: -cr.w / 2, y: -cr.h / 2, w: cr.w, h: cr.h }, "cover", top.pigment);
      ctx.restore();
      if (labelA > 0 && !opts.abstrakt) {
        displayText(ctx, env, "Nº 1", cr.x + cr.w + 24 * u, cr.y + 40 * u, { size: 34, weight: 700, color: colors.muted });
      }
    }
  }
};
