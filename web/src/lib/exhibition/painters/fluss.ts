import { EASE, win } from "../timeline";
import { t } from "../strings";
import { fmtDate, fmtInt, monthName, monthShort, quote } from "../format";
import { catmullRom, riverX, riverY, type Point } from "../geometry";
import { displayText, line, mono } from "../draw";
import { inkOn, rgba } from "../color";
import type { PaintEnv } from "../scene";
import type { ExLayer } from "../contract";
import { altText, baseCopy, need, type Painter } from "./common";

function edges(env: PaintEnv, layer: ExLayer, f0: number, f1: number): { lower: Point[]; upper: Point[] } {
  const fl = need(env.data.fluss, "fluss");
  const lower: Point[] = [];
  const upper: Point[] = [];
  for (let m = 0; m < 12; m++) {
    const x = riverX(env.A, m);
    lower.push({ x, y: riverY(env.A, layer.y0[m] + layer.values[m] * f0, fl.y_min, fl.y_max) });
    upper.push({ x, y: riverY(env.A, layer.y0[m] + layer.values[m] * f1, fl.y_min, fl.y_max) });
  }
  return { lower, upper };
}

function tracePath(path: Path2D, pts: Point[], moveFirst: boolean): void {
  const segs = catmullRom(pts);
  if (moveFirst) path.moveTo(pts[0].x, pts[0].y);
  else path.lineTo(pts[0].x, pts[0].y);
  for (const s of segs) path.bezierCurveTo(s.cp1.x, s.cp1.y, s.cp2.x, s.cp2.y, s.p1.x, s.p1.y);
}

function layerPath(env: PaintEnv, layer: ExLayer): Path2D {
  const { lower, upper } = edges(env, layer, 0, 1);
  const path = new Path2D();
  tracePath(path, upper, true);
  tracePath(path, [...lower].reverse(), false);
  path.closePath();
  return path;
}

function layerAt(env: PaintEnv, layer: ExLayer, x: number): { lo: number; hi: number } {
  const fl = need(env.data.fluss, "fluss");
  const pos = Math.max(0, Math.min(11, ((x - env.A.x) / env.A.w) * 11));
  const m0 = Math.floor(pos);
  const m1 = Math.min(11, m0 + 1);
  const f = pos - m0;
  const y0 = layer.y0[m0] + (layer.y0[m1] - layer.y0[m0]) * f;
  const v = layer.values[m0] + (layer.values[m1] - layer.values[m0]) * f;
  return { lo: riverY(env.A, y0, fl.y_min, fl.y_max), hi: riverY(env.A, y0 + v, fl.y_min, fl.y_max) };
}

export const fluss: Painter = {
  ambient: true,
  copy(env) {
    const { data, opts } = env;
    const fl = need(data.fluss, "fluss");
    const loyal = data.artists[fl.loyal.artist];
    const lead = opts.abstrakt ? null : t("fluss.lead", { artist: loyal.name, months: fl.loyal.months, months_elapsed: fl.months_elapsed });
    const notes = fl.halves_comparable ? [] : [t("fluss.halvesNote")];
    const minutes = fl.layers.reduce((s, l) => s + l.values.reduce((a, b) => a + b, 0), 0);
    return {
      ...baseCopy("fluss"),
      title: opts.abstrakt ? "Der Fluss" : null,
      lead,
      notes,
      material: t("fluss.material", { k: fl.layers.length, minutes: fmtInt(minutes) }),
      masse: t("fluss.masse"),
      windows: { title: [0.6, 0.9], lead: [0.75, 1], notes: [0.85, 1], werk: [0.85, 1] },
      alt: altText("fluss", [lead, ...fl.layers.map((l) => data.artists[l.artist].name)]),
    };
  },
  paint(ctx, env, p) {
    const { data, u, A, colors, opts } = env;
    const fl = need(data.fluss, "fluss");
    const reveal = win(p, 0, 0.8);
    const focusLayer = opts.focus?.key.startsWith("layer-") && p >= 1 ? Number(opts.focus.key.slice(6)) : null;

    // Month guides
    for (let m = 0; m < 12; m++) {
      const x = riverX(A, m);
      line(ctx, x, A.y + 0.06 * A.h, x, A.y + A.h - 30 * u, 0.8 * u, rgba(colors.muted, 0.1));
      mono(ctx, env, monthShort(m + 1), x, A.y + A.h - 6 * u, { size: 15, color: colors.muted, align: m === 0 ? "left" : m === 11 ? "right" : "center", alpha: win(p, 0, 0.2) });
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(A.x - 2 * u, A.y, A.w * reveal + 4 * u, A.h - 30 * u);
    ctx.clip();
    fl.layers.forEach((layer, i) => {
      const pig = data.artists[layer.artist].pigment;
      ctx.save();
      ctx.globalAlpha = focusLayer !== null && focusLayer !== i ? 0.15 : 1;
      ctx.fillStyle = colors.pigSolid(pig);
      ctx.fill(layerPath(env, layer));
      // flow lines
      ctx.strokeStyle = rgba(inkOn(colors.pigSolid(pig)), 0.18);
      ctx.lineWidth = 1.2 * u;
      ctx.setLineDash([2 * u, 10 * u]);
      ctx.lineDashOffset = -(opts.ambientMs / 1000) * 12 * u;
      for (const f of [0.25, 0.5, 0.75]) {
        const { upper } = edges(env, layer, 0, f);
        const path = new Path2D();
        tracePath(path, upper, true);
        ctx.stroke(path);
      }
      ctx.restore();
    });
    ctx.restore();

    // Names at each layer's widest month
    const la = win(p, 0.6, 0.9);
    if (la > 0 && !opts.abstrakt) {
      fl.layers.forEach((layer, i) => {
        let best = 0;
        let bestT = -1;
        for (let m = 0; m < 12; m++) {
          const { lo, hi } = layerAt(env, layer, riverX(A, m));
          if (lo - hi > bestT) {
            bestT = lo - hi;
            best = m;
          }
        }
        const size = Math.min(56 * u, bestT * 0.5);
        if (size < 18 * u) return;
        const { lo, hi } = layerAt(env, layer, riverX(A, best));
        const name = data.artists[layer.artist].name;
        const pig = data.artists[layer.artist].pigment;
        ctx.save();
        ctx.globalAlpha = la * (focusLayer !== null && focusLayer !== i ? 0.2 : 1);
        const x = Math.max(A.x + 8 * u, Math.min(A.x + A.w - 8 * u, riverX(A, best)));
        const align: CanvasTextAlign = best === 0 ? "left" : best === 11 ? "right" : "center";
        displayText(ctx, env, name, x, (lo + hi) / 2 + size * 0.34, { size: size / u, weight: 700, color: inkOn(colors.pigSolid(pig)), align });
        ctx.restore();
      });
    }

    // Annotations
    const an = EASE.settle(win(p, 0.85, 1));
    if (an > 0 && !opts.abstrakt) {
      const notes: { text: string; artist: number; month: number; corner: "tl" | "tr" | "bl" }[] = [];
      if (fl.riser) notes.push({ text: t("fluss.riser", { artist: data.artists[fl.riser.artist].name.toUpperCase(), h1: fl.riser.h1_share_pct, h2: fl.riser.h2_share_pct }), artist: fl.riser.artist, month: 10, corner: "tr" });
      if (fl.fader) notes.push({ text: t("fluss.fader", { artist: data.artists[fl.fader.artist].name.toUpperCase(), h1: fl.fader.h1_share_pct, h2: fl.fader.h2_share_pct }), artist: fl.fader.artist, month: 1, corner: "tl" });
      if (fl.strohfeuer) {
        const sf = fl.strohfeuer;
        notes.push({
          text: t("fluss.strohfeuer", { artist: data.artists[sf.artist].name.toUpperCase(), share: sf.share_pct, start: fmtDate(sf.start, data.year).toUpperCase(), end: fmtDate(sf.end, data.year).toUpperCase() }),
          artist: sf.artist, month: Number(sf.start.slice(5, 7)) - 1, corner: "bl",
        });
      }
      notes.forEach((n) => {
        const lx = n.corner === "tr" ? A.x + A.w : A.x;
        const ly = n.corner === "bl" ? A.y + A.h - 44 * u : A.y + 20 * u;
        const align: CanvasTextAlign = n.corner === "tr" ? "right" : "left";
        mono(ctx, env, n.text, lx, ly, { size: 17, color: colors.ink, align, alpha: an });
        const layer = fl.layers.find((l) => l.artist === n.artist);
        if (layer) {
          const x = riverX(A, n.month);
          const { lo, hi } = layerAt(env, layer, x);
          const ty = (lo + hi) / 2;
          const from = n.corner === "bl" ? ly - 22 * u : ly + 10 * u;
          const ex = n.corner === "tr" ? lx - 40 * u : lx + 40 * u;
          ctx.save();
          ctx.globalAlpha = an;
          line(ctx, ex, from, x, ty, 1 * u, rgba(colors.ink, 0.7));
          ctx.fillStyle = colors.ink;
          ctx.beginPath();
          ctx.arc(x, ty, 3 * u, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      });
    }
  },
  hit(env, x, y) {
    const fl = need(env.data.fluss, "fluss");
    if (x < env.A.x || x > env.A.x + env.A.w) return null;
    const i = fl.layers.findIndex((layer) => {
      const { lo, hi } = layerAt(env, layer, x);
      return y <= lo && y >= hi;
    });
    if (i < 0) return null;
    const layer = fl.layers[i];
    const artist = env.data.artists[layer.artist];
    const peak = layer.values.indexOf(Math.max(...layer.values));
    const lines = [env.opts.abstrakt ? "Künstler" : artist.name];
    if (env.opts.zahlen) {
      lines.push(layer.values.map((v, m) => `${monthShort(m + 1)} ${v}`).slice(0, 6).join(" · "));
      lines.push(layer.values.map((v, m) => `${monthShort(m + 1)} ${v}`).slice(6).join(" · ") + " min");
    } else lines.push(`Am stärksten im ${monthName(peak + 1)}`);
    const portrait = env.data.salon?.artists.find((a) => a.artist === layer.artist);
    if (portrait && !env.opts.abstrakt) lines.push(`Top: ${quote(env.data.tracks[portrait.top_track].title)}`);
    return { key: `layer-${i}`, lines, x, y };
  },
};
