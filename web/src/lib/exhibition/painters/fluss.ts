import { EASE, win } from "../timeline";
import { exhibitionErrorStrings } from "../exhibitionErrorStrings";
import { t } from "../strings";
import { fmtDate, fmtDurationLong, fmtInt, monthName, monthShort, quote } from "../format";
import { catmullRom, riverX, riverY, type Point, type Rect } from "../geometry";
import { displayText, line, mono, wrapMono, type Ctx } from "../draw";
import { inkOn, rgba } from "../color";
import type { PaintEnv } from "../scene";
import type { ExLayer } from "../contract";
import { altText, baseCopy, need, type Painter } from "./common";

const NOTE_U = 24;
const NOTE_LINE_U = 30;
/** Height of the month axis under the stream. */
const AXIS_U = 44;
/** Horizontal inset so the centred JAN and DEZ labels stay inside the art box. */
const INSET_U = 30;

type Corner = "tl" | "tr" | "bl";

interface NoteText { text: string; artist: number; month: number; corner: Corner }

/** A placed note: its lines from the first baseline down, and where its leader line starts. */
interface Note { lines: string[]; artist: number; month: number; x: number; align: CanvasTextAlign; firstY: number; fromX: number; fromY: number }

interface RiverLayout {
  /** Box the stream is mapped into (riverX/riverY); its middle 80 % is the free band. */
  box: Rect;
  notes: Note[];
  axisY: number;
}

function noteTexts(env: PaintEnv): NoteText[] {
  const { data, opts } = env;
  const fl = need(data.fluss, "fluss");
  if (opts.abstrakt) return [];
  const notes: NoteText[] = [];
  if (fl.fader) {
    const text = t("fluss.fader", { artist: data.artists[fl.fader.artist].name.toUpperCase(), h1: fl.fader.h1_share_pct, h2: fl.fader.h2_share_pct });
    notes.push({ text, artist: fl.fader.artist, month: 1, corner: "tl" });
  }
  if (fl.strohfeuer) {
    const sf = fl.strohfeuer;
    const text = t("fluss.strohfeuer", { artist: data.artists[sf.artist].name.toUpperCase(), share: sf.share_pct, start: fmtDate(sf.start, data.year).toUpperCase(), end: fmtDate(sf.end, data.year).toUpperCase() });
    notes.push({ text, artist: sf.artist, month: Number(sf.start.slice(5, 7)) - 1, corner: "bl" });
  }
  if (fl.riser) {
    const text = t("fluss.riser", { artist: data.artists[fl.riser.artist].name.toUpperCase(), h1: fl.riser.h1_share_pct, h2: fl.riser.h2_share_pct });
    notes.push({ text, artist: fl.riser.artist, month: 10, corner: "tr" });
  }
  return notes;
}

/** riverY maps into the middle 80 % of its box: widen the box so that band is [top, bottom]. */
function streamBox(env: PaintEnv, top: number, bottom: number): Rect {
  const { A, u } = env;
  const h = bottom - top;
  if (h < 0.3 * A.h) throw new Error(`Exhibition: fluss has too little room (${Math.round(h / u)}u) next to its notes.`);
  return { x: A.x + INSET_U * u, y: top - h / 8, w: A.w - 2 * INSET_U * u, h: h * 1.25 };
}

/** Month axis directly under the stream, ending at `bottom`. */
function axisAbove(bottom: number, u: number): { axisTop: number; axisY: number } {
  return { axisTop: bottom - AXIS_U * u, axisY: bottom - 6 * u };
}

/**
 * The month axis sits directly under the bands. Tall and square art boxes: the riser/fader
 * notes in the top corners, the strohfeuer note under the axis. Wide boxes (Quadrat): all
 * notes side by side in one band under the axis.
 */
function riverLayout(ctx: Ctx, env: PaintEnv): RiverLayout {
  const { A, u } = env;
  const texts = noteTexts(env);
  const LINE = NOTE_LINE_U * u;
  const wrap = (text: string, w: number) => wrapMono(ctx, env, text, w, NOTE_U);
  const notes: Note[] = [];

  if (A.w / A.h > 2 && texts.length > 0) {
    const gap = 28 * u;
    const colW = (A.w - (texts.length - 1) * gap) / texts.length;
    const placed = texts.map((n) => ({ n, lines: wrap(n.text, colW) }));
    const bandLines = Math.max(...placed.map((p) => p.lines.length));
    const bandTop = A.y + A.h - bandLines * LINE;
    const { axisTop, axisY } = axisAbove(bandTop - 12 * u, u);
    placed.forEach(({ n, lines }, i) => {
      const x = A.x + i * (colW + gap);
      const firstY = bandTop + NOTE_U * 0.9 * u;
      notes.push({ lines, artist: n.artist, month: n.month, x, align: "left", firstY, fromX: x + 40 * u, fromY: firstY - NOTE_U * u - 4 * u });
    });
    return { box: streamBox(env, A.y, axisTop), notes, axisY };
  }

  const tops = texts.filter((n) => n.corner !== "bl").map((n) => ({ n, lines: wrap(n.text, 0.46 * A.w) }));
  const bottoms = texts.filter((n) => n.corner === "bl").map((n) => ({ n, lines: wrap(n.text, A.w) }));
  const topLines = Math.max(0, ...tops.map((p) => p.lines.length));
  const bottomLines = Math.max(0, ...bottoms.map((p) => p.lines.length));
  const top = A.y + (topLines ? topLines * LINE + 20 * u : 0);
  const bottomNoteY = A.y + A.h - bottomLines * LINE;
  const { axisTop, axisY } = axisAbove(bottomLines ? bottomNoteY - 12 * u : A.y + A.h, u);
  for (const { n, lines } of tops) {
    const right = n.corner === "tr";
    const x = right ? A.x + A.w : A.x;
    const firstY = A.y + NOTE_U * 0.9 * u;
    notes.push({ lines, artist: n.artist, month: n.month, x, align: right ? "right" : "left", firstY, fromX: right ? x - 40 * u : x + 40 * u, fromY: firstY + (lines.length - 1) * LINE + 10 * u });
  }
  for (const { n, lines } of bottoms) {
    const firstY = bottomNoteY + NOTE_U * 0.9 * u;
    notes.push({ lines, artist: n.artist, month: n.month, x: A.x, align: "left", firstY, fromX: A.x + 40 * u, fromY: firstY - NOTE_U * u - 4 * u });
  }
  return { box: streamBox(env, top, axisTop), notes, axisY };
}

function measureCtx(): Ctx {
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) throw new Error(exhibitionErrorStrings.canvas);
  return ctx;
}

function edges(env: PaintEnv, box: Rect, layer: ExLayer, f0: number, f1: number): { lower: Point[]; upper: Point[] } {
  const fl = need(env.data.fluss, "fluss");
  const lower: Point[] = [];
  const upper: Point[] = [];
  for (let m = 0; m < 12; m++) {
    const x = riverX(box, m);
    lower.push({ x, y: riverY(box, layer.y0[m] + layer.values[m] * f0, fl.y_min, fl.y_max) });
    upper.push({ x, y: riverY(box, layer.y0[m] + layer.values[m] * f1, fl.y_min, fl.y_max) });
  }
  return { lower, upper };
}

function tracePath(path: Path2D, pts: Point[], moveFirst: boolean): void {
  const segs = catmullRom(pts);
  if (moveFirst) path.moveTo(pts[0].x, pts[0].y);
  else path.lineTo(pts[0].x, pts[0].y);
  for (const s of segs) path.bezierCurveTo(s.cp1.x, s.cp1.y, s.cp2.x, s.cp2.y, s.p1.x, s.p1.y);
}

function layerPath(env: PaintEnv, box: Rect, layer: ExLayer): Path2D {
  const { lower, upper } = edges(env, box, layer, 0, 1);
  const path = new Path2D();
  tracePath(path, upper, true);
  tracePath(path, [...lower].reverse(), false);
  path.closePath();
  return path;
}

function layerAt(env: PaintEnv, box: Rect, layer: ExLayer, x: number): { lo: number; hi: number } {
  const fl = need(env.data.fluss, "fluss");
  const pos = Math.max(0, Math.min(11, ((x - box.x) / box.w) * 11));
  const m0 = Math.floor(pos);
  const m1 = Math.min(11, m0 + 1);
  const f = pos - m0;
  const y0 = layer.y0[m0] + (layer.y0[m1] - layer.y0[m0]) * f;
  const v = layer.values[m0] + (layer.values[m1] - layer.values[m0]) * f;
  return { lo: riverY(box, y0, fl.y_min, fl.y_max), hi: riverY(box, y0 + v, fl.y_min, fl.y_max) };
}

export const fluss: Painter = {
  ambient: true,
  copy(env) {
    const { data, opts } = env;
    const fl = need(data.fluss, "fluss");
    const loyal = data.artists[fl.loyal.artist];
    // The statement is the big element: who stayed with you through the year.
    const title = opts.abstrakt
      ? t("fluss.titleAbstract")
      : fl.loyal.months === fl.months_elapsed
        ? t("fluss.leadAll", { artist: loyal.name, months: fl.loyal.months })
        : t("fluss.lead", { artist: loyal.name, months: fl.loyal.months, months_elapsed: fl.months_elapsed });
    const notes = fl.halves_comparable ? [] : [t("fluss.halvesNote")];
    const minutes = fl.layers.reduce((s, l) => s + l.values.reduce((a, b) => a + b, 0), 0);
    // The number under the statement: how long the loyal artist ran (only when it is one of the bands).
    const loyalLayer = fl.layers.find((l) => l.artist === fl.loyal.artist);
    const lead = !opts.abstrakt && opts.zahlen && loyalLayer
      ? t("fluss.time", { dur: fmtDurationLong(60 * loyalLayer.values.reduce((a, b) => a + b, 0)), artist: loyal.name })
      : null;
    return {
      ...baseCopy("fluss"),
      eyebrow: t("fluss.eyebrow"),
      title,
      titleAnim: "rise",
      lead,
      notes,
      legend: t("fluss.legend"),
      material: t("fluss.material", { k: fl.layers.length, minutes: fmtInt(minutes) }),
      masse: t("fluss.masse"),
      windows: { eyebrow: [0.55, 0.75], title: [0.6, 0.9], lead: [0.75, 1], notes: [0.85, 1], werk: [0.85, 1] },
      alt: altText("fluss", [title, lead, ...notes, ...(opts.abstrakt ? [] : fl.layers.map((l) => data.artists[l.artist].name))]),
    };
  },
  paint(ctx, env, p) {
    const { data, u, A, colors, opts } = env;
    const fl = need(data.fluss, "fluss");
    const reveal = win(p, 0, 0.8);
    const focusLayer = opts.focus?.key.startsWith("layer-") && p >= 1 ? Number(opts.focus.key.slice(6)) : null;
    const L = riverLayout(ctx, env);
    const box = L.box;
    const bandTop = box.y + 0.1 * box.h;
    const bandBottom = box.y + 0.9 * box.h;

    // Month guides and axis
    for (let m = 0; m < 12; m++) {
      const x = riverX(box, m);
      line(ctx, x, bandTop, x, bandBottom, 0.8 * u, rgba(colors.muted, 0.1));
      mono(ctx, env, monthShort(m + 1), x, L.axisY, { size: 26, color: colors.muted, align: "center", alpha: win(p, 0, 0.2) });
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(box.x - 2 * u, A.y, box.w * reveal + 4 * u, A.h);
    ctx.clip();
    fl.layers.forEach((layer, i) => {
      const pig = data.artists[layer.artist].pigment;
      ctx.save();
      ctx.globalAlpha = focusLayer !== null && focusLayer !== i ? 0.15 : 1;
      ctx.fillStyle = colors.pigSolid(pig);
      ctx.fill(layerPath(env, box, layer));
      // flow lines
      ctx.strokeStyle = rgba(inkOn(colors.pigSolid(pig)), 0.18);
      ctx.lineWidth = 1.2 * u;
      ctx.setLineDash([2 * u, 10 * u]);
      ctx.lineDashOffset = -(opts.ambientMs / 1000) * 12 * u;
      for (const f of [0.25, 0.5, 0.75]) {
        const { upper } = edges(env, box, layer, 0, f);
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
          const { lo, hi } = layerAt(env, box, layer, riverX(box, m));
          if (lo - hi > bestT) {
            bestT = lo - hi;
            best = m;
          }
        }
        const size = Math.min(56 * u, bestT * 0.5);
        if (size < 26 * u) return;
        const { lo, hi } = layerAt(env, box, layer, riverX(box, best));
        const name = data.artists[layer.artist].name;
        const pig = data.artists[layer.artist].pigment;
        ctx.save();
        ctx.globalAlpha = la * (focusLayer !== null && focusLayer !== i ? 0.2 : 1);
        const x = Math.max(box.x + 8 * u, Math.min(box.x + box.w - 8 * u, riverX(box, best)));
        const align: CanvasTextAlign = best === 0 ? "left" : best === 11 ? "right" : "center";
        displayText(ctx, env, name, x, (lo + hi) / 2 + size * 0.34, { size: size / u, weight: 700, color: inkOn(colors.pigSolid(pig)), align });
        ctx.restore();
      });
    }

    // Annotations: corner notes above the stream, the strohfeuer note between stream and axis.
    const an = EASE.settle(win(p, 0.85, 1));
    if (an > 0) {
      const LINE = NOTE_LINE_U * u;
      L.notes.forEach((n) => {
        n.lines.forEach((text, li) => {
          mono(ctx, env, text, n.x, n.firstY + li * LINE, { size: NOTE_U, color: li === 0 ? colors.ink : rgba(colors.ink, 0.85), align: n.align, alpha: an });
        });
        // The noted artist may be outside the eight bands (the server picks from the top 30): no leader then.
        const layer = fl.layers.find((l) => l.artist === n.artist);
        if (!layer) return;
        const x = riverX(box, n.month);
        const { lo, hi } = layerAt(env, box, layer, x);
        const ty = (lo + hi) / 2;
        ctx.save();
        ctx.globalAlpha = an;
        line(ctx, n.fromX, n.fromY, x, ty, 1 * u, rgba(colors.ink, 0.7));
        ctx.fillStyle = colors.ink;
        ctx.beginPath();
        ctx.arc(x, ty, 3 * u, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      });
    }
  },
  hit(env, x, y) {
    const fl = need(env.data.fluss, "fluss");
    const { box } = riverLayout(measureCtx(), env);
    if (x < box.x || x > box.x + box.w) return null;
    const i = fl.layers.findIndex((layer) => {
      const { lo, hi } = layerAt(env, box, layer, x);
      return y <= lo && y >= hi;
    });
    if (i < 0) return null;
    const layer = fl.layers[i];
    const artist = env.data.artists[layer.artist];
    const peak = layer.values.indexOf(Math.max(...layer.values));
    const lines = [env.opts.abstrakt ? t("hit.artist") : artist.name];
    if (env.opts.zahlen) {
      lines.push(layer.values.map((v, m) => `${monthShort(m + 1)} ${v}`).slice(0, 6).join(" · "));
      lines.push(t("hit.minutes", { months: layer.values.map((v, m) => `${monthShort(m + 1)} ${v}`).slice(6).join(" · ") }));
    } else lines.push(t("hit.peakMonth", { month: monthName(peak + 1) }));
    const portrait = env.data.salon?.artists.find((a) => a.artist === layer.artist);
    if (portrait && !env.opts.abstrakt) lines.push(t("hit.top", { title: quote(env.data.tracks[portrait.top_track].title) }));
    return { key: `layer-${i}`, lines, x, y };
  },
};
