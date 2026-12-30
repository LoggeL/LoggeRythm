import { beatMs, EASE, win } from "../timeline";
import { exhibitionErrorStrings } from "../exhibitionErrorStrings";
import { t, tn } from "../strings";
import { fmtDate, fmtInt, fmtTimeOf } from "../format";
import { drawCropped, drawImageSlot, line, measureMono, mono, setFont, type Ctx } from "../draw";
import { fontSpec } from "../layout";
import { rgba } from "../color";
import type { PaintEnv } from "../scene";
import { altText, baseCopy, imageFailureFootnote, need, type Painter } from "./common";

function dayOf(year: number, date: string): number {
  return Math.round((Date.parse(`${date.slice(0, 10)}T00:00:00Z`) - Date.UTC(year, 0, 1)) / 86400000);
}

function knockout(ctx: Ctx, env: PaintEnv, text: string, x: number, baseline: number, maxW: number, maxSize: number, img: CanvasImageSource | null, fallback: string): void {
  const { u } = env;
  let font = fontSpec("display", u, Math.min(240 * u, maxSize));
  setFont(ctx, env, font);
  const w0 = ctx.measureText(text).width;
  if (w0 > maxW) font = fontSpec("display", u, (font.size * maxW) / w0);
  const w = Math.ceil(Math.min(maxW, w0) + 8 * u);
  const h = Math.ceil(font.size * 1.05);
  // A document canvas (not OffscreenCanvas): it shares the page's loaded web fonts.
  const off = Object.assign(document.createElement("canvas"), { width: w, height: h });
  const o = off.getContext("2d") as Ctx | null;
  if (!o) throw new Error(exhibitionErrorStrings.canvas);
  setFont(o, env, font);
  o.fillStyle = "#FFFFFF";
  o.fillText(text, 0, font.size * 0.86);
  o.globalCompositeOperation = "source-in";
  if (img) {
    drawCropped(o, img, { x: 0, y: 0, w, h });
    // Darken on top of the cover pixels (source-in would replace them with the overlay).
    o.globalCompositeOperation = "source-atop";
    o.fillStyle = "rgba(0,0,0,0.08)";
    o.fillRect(0, 0, w, h);
  } else {
    o.fillStyle = fallback;
    o.fillRect(0, 0, w, h);
  }
  ctx.drawImage(off, x, baseline - font.size * 0.86);
}

export const ohrwurm: Painter = {
  goldFrame: true,
  ambient: true,
  copy(env) {
    const { data, opts } = env;
    const o = need(data.ohrwurm, "ohrwurm");
    const track = data.tracks[o.track];
    const notes: string[] = [];
    // The guess from Die Fünf is answered first.
    if (opts.guessResult === "correct") notes.push(t("ohrwurm.guessCorrect"));
    else if (opts.guessResult === "wrong") {
      if (opts.guessedTrack === null) throw new Error(exhibitionErrorStrings.guessWithoutTrack);
      const guessedTrack = opts.guessedTrack;
      const fuenf = need(data.die_fuenf, "die_fuenf");
      const guessed = fuenf.entries.find((e) => e.track === guessedTrack);
      if (!guessed) throw new Error(`Exhibition: guessed track ${guessedTrack} is not in die_fuenf.`);
      if (!opts.abstrakt) notes.push(t("ohrwurm.guessWrong", { guessed: data.tracks[guessedTrack].title, rank: guessed.rank }));
    }
    notes.push(tn("ohrwurm.factOpener", o.session_opener_days, { n: o.session_opener_days }));
    notes.push(t("ohrwurm.factHour", { h: o.top_hour }));
    const title = opts.abstrakt ? null : t("ohrwurm.title", { title: track.title });
    const lead = opts.abstrakt ? null : opts.zahlen ? t("ohrwurm.lead", { artist: track.artist, plays: fmtInt(o.plays) }) : t("ohrwurm.leadNoNumbers", { artist: track.artist });
    const foot = imageFailureFootnote(env, [{ url: track.cover, label: track.title }]);
    const eyebrow = t("ohrwurm.eyebrow");
    const shown = notes.slice(0, 2);
    return {
      ...baseCopy("ohrwurm"),
      eyebrow,
      title,
      titleAnim: "letters",
      lead,
      notes: shown,
      legend: t("ohrwurm.legend"),
      material: tn("ohrwurm.material", o.days_played, { plays: fmtInt(o.plays), days: o.days_played }),
      masse: t("ohrwurm.masse", { days_in_year: data.totals.days_in_year }),
      footnotes: foot ? [foot] : [],
      windows: { eyebrow: [0, 0.3], title: [0.2, 0.45], lead: [0.3, 0.55], notes: [0.85, 1], werk: [0.85, 1] },
      alt: altText("ohrwurm", [eyebrow + ":", title, lead, ...shown]),
    };
  },
  paint(ctx, env, p) {
    const { data, u, A, colors, opts } = env;
    const o = need(data.ohrwurm, "ohrwurm");
    const track = data.tracks[o.track];
    const side = 0.36 * Math.min(A.w, A.h);
    const cover = { x: A.x, y: A.y, w: side, h: side };
    const ce = EASE.settle(win(p, 0, 0.35));

    ctx.save();
    ctx.globalAlpha = Math.min(1, ce * 1.6);
    ctx.shadowColor = "rgba(0,0,0,0.45)";
    ctx.shadowBlur = 22 * u;
    ctx.shadowOffsetY = 10 * u;
    ctx.fillStyle = colors.bg;
    ctx.fillRect(cover.x, cover.y, cover.w, cover.h);
    ctx.shadowColor = "transparent";
    drawImageSlot(ctx, env, track.cover, cover, "cover", track.pigment);
    ctx.restore();

    // Knockout numeral (counts up with the settle easing)
    if (ce > 0) {
      const img = !opts.abstrakt && track.cover ? env.scene.images.get(track.cover) : null;
      const text = opts.zahlen ? fmtInt(Math.round(o.plays * ce)) : t("ohrwurm.word");
      ctx.save();
      ctx.globalAlpha = Math.min(1, ce * 2);
      // The numeral's top stays at the cover's top edge (baseline at 0.8·side, ascent ≈ 0.86·size).
      knockout(ctx, env, text, cover.x + side + 28 * u, cover.y + side * 0.8, A.w - side - 28 * u, (side * 0.8) / 0.86, img, colors.pigSolid(track.pigment));
      ctx.restore();
      if (opts.zahlen) mono(ctx, env, t("ohrwurm.displayUnit"), cover.x + side + 34 * u, cover.y + side - 2 * u, { size: 24, color: colors.muted, alpha: ce });
    }

    // Lebenslinie (raised in low boxes so the annotation rows under it stay inside the art box)
    const days = data.totals.days_in_year;
    const dx = A.w / days;
    const xOf = (d: number) => A.x + (A.w * (d + 0.5)) / days;
    // Annotations hang below the baseline, up to 4 stacked rows
    const notes: { day: number; text: string }[] = [];
    const firstEverDate = o.first_ever_local.slice(0, 10);
    const metDay = Number(firstEverDate.slice(0, 4)) === data.year ? dayOf(data.year, firstEverDate) : 0;
    notes.push({ day: metDay, text: t("ohrwurm.met", { date: fmtDate(firstEverDate, data.year).toUpperCase(), time: fmtTimeOf(o.first_ever_local) }) });
    notes.push({ day: dayOf(data.year, o.peak_week.start), text: opts.zahlen
        ? t("ohrwurm.peak", { date: fmtDate(o.peak_week.start, data.year).toUpperCase(), plays: fmtInt(o.peak_week.plays) })
        : t("ohrwurm.peakPlain", { date: fmtDate(o.peak_week.start, data.year).toUpperCase() }) });
    if (o.longest_pause) notes.push({ day: dayOf(data.year, o.longest_pause.start), text: tn("ohrwurm.pause", o.longest_pause.days, { days: o.longest_pause.days }) });
    notes.push({ day: dayOf(data.year, o.last_in_year_local), text: t("ohrwurm.last", { date: fmtDate(o.last_in_year_local.slice(0, 10), data.year).toUpperCase() }) });
    notes.sort((a, b) => a.day - b.day);
    const rowEnd = [-Infinity, -Infinity, -Infinity, -Infinity];
    const placed = notes.map((n) => {
      const x = xOf(n.day);
      const w = measureMono(ctx, env, n.text, 24);
      const lx = Math.min(x, A.x + A.w - w);
      let row = rowEnd.findIndex((end) => lx > end + 12 * u);
      if (row < 0) row = 3;
      rowEnd[row] = lx + w;
      return { ...n, x, lx, row };
    });
    const rows = Math.max(...placed.map((n) => n.row)) + 1;
    const y0 = Math.min(A.y + 0.72 * A.h, A.y + A.h - (50 + (rows - 1) * 36 + 8) * u);
    let maxPlays = 1;
    for (let k = 1; k < o.daily.length; k += 2) maxPlays = Math.max(maxPlays, o.daily[k]);
    const pen = win(p, 0.3, 0.85);
    const penX = A.x + pen * A.w;
    const pulse = p >= 1 && opts.ambientMs > 0 ? 1 + 0.04 * Math.sin(Math.PI * Math.min(1, opts.ambientMs / beatMs(data.tempo_clock.bpm))) : 1;
    if (pen > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(A.x - 4 * u, A.y, pen * A.w + 8 * u, A.h);
      ctx.clip();
      ctx.translate(0, y0);
      ctx.scale(1, pulse);
      ctx.translate(0, -y0);
      ctx.strokeStyle = colors.pigText(track.pigment);
      ctx.lineWidth = 3 * u;
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(A.x, y0);
      for (let k = 0; k < o.daily.length; k += 2) {
        const x = xOf(o.daily[k]);
        const amp = (o.daily[k + 1] / maxPlays) * 0.22 * A.h;
        ctx.lineTo(x - 0.4 * dx, y0);
        ctx.lineTo(x, y0 - amp);
        ctx.lineTo(x + 0.4 * dx, y0);
      }
      ctx.lineTo(A.x + A.w, y0);
      ctx.stroke();
      ctx.restore();
      if (pen < 1) {
        ctx.fillStyle = colors.ink;
        ctx.beginPath();
        ctx.arc(penX, y0, 4 * u, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    placed.forEach(({ x, lx, row, text }) => {
      const passed = penX >= x || pen >= 1;
      if (!passed) return;
      const drop = EASE.settle(Math.min(1, (penX - x) / (A.w * 0.08) + (pen >= 1 ? 1 : 0)));
      const ly = y0 + 50 * u + row * 36 * u;
      ctx.save();
      ctx.globalAlpha = drop;
      line(ctx, x, y0 + 6 * u, x, ly - 22 * u - (1 - drop) * 10 * u, 1 * u, rgba(colors.ink, 0.5));
      ctx.restore();
      mono(ctx, env, text, lx, ly - (1 - drop) * 10 * u, { size: 24, color: colors.ink, alpha: drop });
    });
  },
};
