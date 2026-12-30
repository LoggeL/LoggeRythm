import { EASE, win } from "../timeline";
import { t } from "../strings";
import { formatNumber, getLocale } from "../../i18n";
import { monthName, quote, serverText } from "../format";
import { hashFract, squarify, type Rect } from "../geometry";
import { drawImageSlot, fitMono, mono, typed } from "../draw";
import { inkOn } from "../color";
import type { PaintEnv } from "../scene";
import { altText, baseCopy, imageFailureFootnote, inRect, need, type Painter } from "./common";

function tileRects(env: PaintEnv): Rect[] {
  const tiles = need(env.data.pigment, "pigment").tiles;
  return squarify(tiles.map((tile) => Math.max(1, tile.sec)), env.A);
}

function fieldRects(env: PaintEnv, rise: (i: number) => number): Rect[] {
  const { A } = env;
  let x = A.x;
  return env.data.palette.pigments.map((pig, i) => {
    const w = A.w * pig.share;
    const h = A.h * rise(i);
    const r = { x, y: A.y + A.h - h, w, h };
    x += w;
    return r;
  });
}

/** Full-height pigment field rects (particle targets, hit tests). */
export function pigmentFieldRects(env: PaintEnv): Rect[] {
  return fieldRects(env, () => 1);
}

function topTilesOf(env: PaintEnv, pigment: number): number[] {
  const tiles = need(env.data.pigment, "pigment").tiles;
  return tiles
    .map((tile, i) => ({ tile, i }))
    .filter(({ tile }) => tile.pigment === pigment)
    .sort((a, b) => b.tile.sec - a.tile.sec)
    .slice(0, 3)
    .map(({ tile }) => tile.track);
}

export const pigment: Painter = {
  copy(env) {
    const { data } = env;
    const p1 = data.palette.pigments[0];
    const diag = data.diagnostics;
    const footnotes: string[] = [];
    if (diag.covers_failed.length > 0) {
      // Name the songs whose cover failed; never print URL fragments.
      const titles = [...new Set(diag.covers_failed.filter((f) => f.track !== null).map((f) => data.tracks[f.track as number].title.toUpperCase()))];
      const vars = { failed: diag.covers_failed.length, attempted: diag.covers_considered };
      footnotes.push(
        titles.length > 0
          ? t("pigment.failures", { ...vars, titles: titles.slice(0, 2).join(", ") + (titles.length > 2 ? " …" : "") })
          : t("pigment.failuresUntitled", vars),
      );
    }
    const tiles = need(data.pigment, "pigment").tiles;
    const clientFoot = imageFailureFootnote(env, tiles.map((tile) => ({ url: data.tracks[tile.track].cover, label: data.tracks[tile.track].title })));
    if (clientFoot) footnotes.push(clientFoot);
    const plain = serverText(p1, "plain");
    const title = t("pigment.title", { plain });
    const lead = t("pigment.lead", { share_pct: p1.share_pct, plain: getLocale() === "en" ? plain.toLowerCase() : plain });
    const howto = t("pigment.howto");
    return {
      ...baseCopy("pigment"),
      eyebrow: t("pigment.eyebrow"),
      title,
      titleAnim: "letters",
      displayColor: env.colors.pigText(0),
      lead,
      notes: [howto],
      material: t("pigment.material", { covers: data.palette.covers_sampled, pixels: formatNumber(data.palette.covers_sampled * 144) }),
      masse: t("pigment.masse"),
      footnotes,
      windows: { eyebrow: [0.55, 0.75], title: [0.6, 0.85], lead: [0.8, 1], notes: [0.85, 1], werk: [0.85, 1] },
      alt: altText("pigment", [`${title}.`, lead, howto, ...data.palette.pigments.map((p) => t("pigment.altField", { plain: serverText(p, "plain"), share_pct: p.share_pct }))]),
    };
  },
  paint(ctx, env, p) {
    const { data, u, A, colors } = env;
    const tiles = need(data.pigment, "pigment").tiles;
    const rects = tileRects(env);
    const n = tiles.length;
    const melt = win(p, 0.25, 0.6);
    const fieldsFull = win(p, 0.6, 0.85) >= 1;

    if (!fieldsFull) {
      rects.forEach((r, i) => {
        const a = win(p, (0.18 * i) / n, (0.18 * i) / n + 0.07);
        if (a <= 0) return;
        const inner = { x: r.x + 1 * u, y: r.y + 1 * u, w: Math.max(0, r.w - 2 * u), h: Math.max(0, r.h - 2 * u) };
        const track = data.tracks[tiles[i].track];
        ctx.save();
        ctx.globalAlpha = a;
        drawImageSlot(ctx, env, track.cover, inner, "cover", tiles[i].pigment, { label: false });
        if (melt > 0) {
          const block = 8 * u;
          const cols = Math.ceil(inner.w / block);
          const rows = Math.ceil(inner.h / block);
          const path = new Path2D();
          for (let by = 0; by < rows; by++) {
            for (let bx = 0; bx < cols; bx++) {
              const blockIdx = by * cols + bx;
              const threshold = hashFract((i * 131 + blockIdx) * 12.9898 + data.seed);
              if (threshold < melt) {
                path.rect(inner.x + bx * block, inner.y + by * block, Math.min(block, inner.w - bx * block), Math.min(block, inner.h - by * block));
              }
            }
          }
          ctx.fillStyle = colors.pigSolid(tiles[i].pigment);
          ctx.fill(path);
        }
        ctx.restore();
      });
    }

    const fields = fieldRects(env, (i) => EASE.settle(win(p, 0.6 + 0.025 * i, 0.85)));
    fields.forEach((f, i) => {
      if (f.h <= 0) return;
      ctx.fillStyle = colors.pigSolid(i);
      ctx.fillRect(f.x, f.y, f.w + 0.5, f.h);
    });

    // Prints of each field's top cover
    const printAlpha = win(p, 0.75, 0.9);
    if (printAlpha > 0) {
      fields.forEach((f, i) => {
        if (f.w < 90 * u) return;
        const pig = data.palette.pigments[i];
        if (pig.top_cover_track === null) return;
        const side = Math.min(0.7 * f.w, 0.16 * A.h);
        const rect = { x: f.x + (f.w - side) / 2, y: A.y + 0.08 * A.h, w: side, h: side };
        ctx.save();
        ctx.globalAlpha = printAlpha;
        ctx.shadowColor = "rgba(0,0,0,0.35)";
        ctx.shadowBlur = 18 * u;
        ctx.shadowOffsetY = 8 * u;
        ctx.fillStyle = inkOn(colors.pigSolid(i));
        ctx.fillRect(rect.x - 2 * u, rect.y - 2 * u, rect.w + 4 * u, rect.h + 4 * u);
        ctx.shadowColor = "transparent";
        const track = data.tracks[pig.top_cover_track];
        drawImageSlot(ctx, env, track.cover, rect, "cover", i, { label: true });
        ctx.restore();
      });
    }

    // Vertical labels typed on
    const le = win(p, 0.8, 1);
    if (le > 0) {
      fields.forEach((f, i) => {
        const pig = data.palette.pigments[i];
        const ink = inkOn(colors.pigSolid(i));
        const line1 = t("pigment.field", { plain: serverText(pig, "plain").toUpperCase(), share_pct: pig.share_pct });
        const size = f.w < 80 * u ? 24 : 26;
        ctx.save();
        ctx.translate(f.x + Math.min(f.w * 0.5, 30 * u), A.y + A.h - 26 * u);
        ctx.rotate(-Math.PI / 2);
        mono(ctx, env, typed(line1, le), 0, 0, { size, color: ink, baseline: "middle" });
        if (pig.dominant_month !== null && f.w >= 96 * u) {
          const line2 = t("pigment.fieldMonth", { month: monthName(pig.dominant_month).toUpperCase() });
          mono(ctx, env, typed(line2, le), 0, 34 * u, { size: 24, color: ink, baseline: "middle", alpha: 0.85 });
        }
        ctx.restore();
      });
    }

    // Interaction: the three strongest covers of a clicked field
    const focus = env.opts.focus;
    if (focus && focus.key.startsWith("field-") && p >= 1) {
      const i = Number(focus.key.slice(6));
      const f = fields[i];
      const tracks = topTilesOf(env, i);
      const side = Math.min(150 * u, (A.w - 40 * u) / 3.4);
      const total = tracks.length * side + (tracks.length - 1) * 14 * u;
      const x0 = Math.max(A.x + 10 * u, Math.min(A.x + A.w - total - 10 * u, f.x + f.w / 2 - total / 2));
      const y0 = A.y + A.h * 0.42;
      ctx.save();
      ctx.fillStyle = colors.bg;
      ctx.globalAlpha = 0.92;
      ctx.fillRect(x0 - 16 * u, y0 - 16 * u, total + 32 * u, side + 64 * u);
      ctx.globalAlpha = 1;
      tracks.forEach((ti, k) => {
        const track = data.tracks[ti];
        const r = { x: x0 + k * (side + 14 * u), y: y0, w: side, h: side };
        drawImageSlot(ctx, env, track.cover, r, "cover", i);
        if (!env.opts.abstrakt) mono(ctx, env, fitMono(ctx, env, track.title.toUpperCase(), side, 24), r.x, r.y + side + 34 * u, { size: 24, color: colors.ink });
      });
      ctx.restore();
    }
  },
  hit(env, x, y) {
    if (!inRect(x, y, env.A)) return null;
    const fields = fieldRects(env, () => 1);
    const i = fields.findIndex((f) => x >= f.x && x <= f.x + f.w);
    if (i < 0) return null;
    const pig = env.data.palette.pigments[i];
    const tracks = topTilesOf(env, i);
    return {
      key: `field-${i}`,
      lines: [
        t("pigment.field", { plain: serverText(pig, "plain"), share_pct: pig.share_pct }),
        ...(env.opts.abstrakt ? [] : tracks.map((ti) => `${quote(env.data.tracks[ti].title)} – ${env.data.tracks[ti].artist}`)),
      ],
      x: fields[i].x + fields[i].w / 2,
      y: env.A.y + env.A.h * 0.4,
    };
  },
};
