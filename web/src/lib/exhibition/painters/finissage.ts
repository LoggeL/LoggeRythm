import { EASE, win } from "../timeline";
import { CATALOG_LABELS, t, tn } from "../strings";
import { editionLabel, fmtDate, fmtDecimal, fmtHoursNumber, fmtInt, fmtTimeOf, monthName } from "../format";
import { displayText, measureMono, mono, typed, type Ctx } from "../draw";
import { rgba } from "../color";
import type { Rect } from "../geometry";
import type { PaintEnv } from "../scene";
import type { ExhibitId } from "../contract";
import { altText, baseCopy, type Painter } from "./common";
import { drawSignaturPoints, signaturPoints } from "./signatur";

type CatalogId = keyof typeof CATALOG_LABELS;

/** „{n} TAGE“ / „1 TAG“ … for a count part. */
function countCaps(key: "count.playsCaps" | "count.daysCaps" | "count.coversCaps" | "count.portraitsCaps" | "count.albumsCaps", n: number): string {
  return tn(key, n, { n: fmtInt(n) });
}

function catalogValue(env: PaintEnv, id: CatalogId): string {
  const { data, opts } = env;
  const q = (s: string) => `„${s.toUpperCase()}“`;
  switch (id) {
    case "vernissage":
      return opts.zahlen ? countCaps("count.playsCaps", data.totals.play_count) : countCaps("count.daysCaps", data.totals.active_days);
    case "erster_ton":
      return opts.abstrakt ? fmtTimeOf(data.erster_ton.first.at_local) : q(data.tracks[data.erster_ton.first.track].title);
    case "pigment":
      return data.palette.pigments[0].name_de.toUpperCase();
    case "bohrkern":
      return opts.zahlen ? `${fmtHoursNumber(data.totals.listening_sec)} H` : countCaps("count.daysCaps", data.totals.active_days);
    case "jahresuhr":
      return `${(data.jahresuhr as NonNullable<typeof data.jahresuhr>).peak_hour} UHR`;
    case "webteppich": {
      const longest = data.streaks.longest;
      if (!longest) throw new Error("Hörjahr: Webteppich ist ausgestellt, hat aber keine längste Serie.");
      return countCaps("count.daysCaps", longest.days);
    }
    case "fries":
      return monthName((data.fries as NonNullable<typeof data.fries>).busiest_month).toUpperCase();
    case "fluss": {
      const f = data.fluss as NonNullable<typeof data.fluss>;
      return opts.abstrakt ? `${f.loyal.months} MONATE` : data.artists[f.loyal.artist].name.toUpperCase();
    }
    case "sternbild": {
      const s = data.sternbild as NonNullable<typeof data.sternbild>;
      return opts.zahlen ? `${fmtInt(s.unique_artists)} KÜNSTLER` : `KLANGVIELFALT ${s.klangvielfalt}/100`;
    }
    case "plattenregal": {
      const r = data.plattenregal as NonNullable<typeof data.plattenregal>;
      return opts.abstrakt ? `${r.albums.length} RÜCKEN` : q(r.albums[0].title);
    }
    case "salon": {
      const s = data.salon as NonNullable<typeof data.salon>;
      return opts.abstrakt ? `${s.artists.length} PORTRÄTS` : data.artists[s.artists[0].artist].name.toUpperCase();
    }
    case "relief":
      return `${(data.relief as NonNullable<typeof data.relief>).median_bpm} BPM`;
    case "die_fuenf":
      return `${(data.die_fuenf as NonNullable<typeof data.die_fuenf>).entries.length} TITEL`;
    case "ohrwurm": {
      const o = data.ohrwurm as NonNullable<typeof data.ohrwurm>;
      return opts.abstrakt ? `${o.share_pct} %` : q(data.tracks[o.track].title);
    }
    case "selbstportraet":
      return (data.selbstportraet as NonNullable<typeof data.selbstportraet>).archetype.name_de.toUpperCase();
  }
}

export function catalogLines(env: PaintEnv): { no: string; label: string; value: string; available: boolean }[] {
  return env.data.exhibits
    .filter((s) => s.id !== "finissage")
    .map((s) => {
      const id = s.id as CatalogId;
      return {
        no: String(s.number).padStart(2, "0"),
        label: CATALOG_LABELS[id],
        value: s.available ? catalogValue(env, id) : t("finissage.restoration", { detail: (s.detail_de as string).toUpperCase() }),
        available: s.available,
      };
    });
}

export function honestyNote(env: PaintEnv): string {
  const { data } = env;
  const d = data.diagnostics;
  const cutoff = `${fmtDate(d.cutoff_local.slice(0, 10), data.year).toUpperCase()} ${fmtTimeOf(d.cutoff_local)}`;
  const parts = [t("finissage.noteStand", { cutoff, tz: d.tz })];
  if (d.signatur_sampled) parts.push(t("finissage.noteSampling", { ppp: fmtDecimal(d.plays_per_point, 1) }));
  parts.push(t("finissage.noteTempo", { bpm_coverage: d.bpm_coverage_pct }));
  if (data.tempo_clock.source === "default") parts.push(t("finissage.noteDefaultBeat"));
  const clientFails = env.scene.images.failures;
  const portraitUrls = new Set((data.salon?.artists ?? []).map((a) => a.picture).filter((u): u is string => Boolean(u)));
  const coverFails = d.covers_failed.length + clientFails.filter((f) => !portraitUrls.has(f.url)).length;
  const portraitFails = d.artist_pictures_failed.length + clientFails.filter((f) => portraitUrls.has(f.url)).length;
  const albumFails = d.album_meta_failed.length;
  const failed = [
    coverFails > 0 ? countCaps("count.coversCaps", coverFails) : null,
    portraitFails > 0 ? countCaps("count.portraitsCaps", portraitFails) : null,
    albumFails > 0 ? countCaps("count.albumsCaps", albumFails) : null,
  ].filter((part): part is string => part !== null);
  if (failed.length > 0) parts.push(t("finissage.noteFailures", { parts: failed.join(", ") }));
  parts.push(t("finissage.noteDuration"));
  return parts.join(" ");
}

function postCredit(env: PaintEnv): string {
  const { data, opts } = env;
  const last = data.finissage.last;
  const vars = {
    date: fmtDate(last.date, data.year).toUpperCase(),
    time: fmtTimeOf(last.at_local),
    title: opts.abstrakt ? "—" : data.tracks[last.track].title.toUpperCase(),
  };
  return data.edition === "vorpremiere" ? t("finissage.last", vars) : t("finissage.lastPast", vars);
}

function wrapMono(ctx: Ctx, env: PaintEnv, text: string, maxW: number, size: number): string[] {
  const words = text.split(" ");
  const lines: string[] = [];
  let lineText = "";
  for (const w of words) {
    const cand = lineText ? `${lineText} ${w}` : w;
    if (lineText && measureMono(ctx, env, cand, size) > maxW) {
      lines.push(lineText);
      lineText = w;
    } else lineText = cand;
  }
  if (lineText) lines.push(lineText);
  return lines;
}

interface FinLayout {
  head: Rect;
  sig: Rect;
  legendY: number;
  cat: Rect;
  catSize: number;
  catLine: number;
  footSize: number;
}

/** Height (u) of the action band the story stage reserves above the chips. */
const STORY_ACTIONS_U = 150;

/** Story only: the band for „Druckstudio öffnen“ & Co. (DOM buttons), above the pigment chips. */
export function finissageActionsRect(env: PaintEnv): Rect {
  const { frame, u } = env;
  if (env.opts.mode !== "story") throw new Error("Hörjahr: Finissage-Aktionen gibt es nur auf der Bühne.");
  const h = (STORY_ACTIONS_U - 16) * u;
  return { x: frame.B.x, y: frame.chips.y - 16 * u - h, w: frame.B.w, h };
}

function layout(ctx: Ctx, env: PaintEnv): FinLayout {
  const { frame, u } = env;
  const { B } = frame;
  const reserve = env.opts.mode === "story" && !frame.werkschild ? STORY_ACTIONS_U * u : 0;
  const bottom = (frame.werkschild ? frame.foot.y - 28 * u : frame.chips.y - 28 * u) - reserve;
  const top = B.y + 64 * u;
  const stacked = B.h / B.w >= 1.35;
  const headH = 190 * u;
  if (stacked) {
    for (const [catSize, catLine, footSize] of [[22, 33, 18], [20, 29, 17], [18, 25, 15]] as const) {
      const catH = 15 * catLine * u;
      const footLines = wrapMono(ctx, env, `${postCredit(env)} ${honestyNote(env)}`, B.w, footSize).length + 1;
      const footH = footLines * (footSize + 8) * u;
      const legendH = 50 * u;
      const sigSide = Math.min(B.w, bottom - top - headH - catH - footH - legendH - 40 * u);
      if (sigSide >= 0.5 * B.w || catSize === 18) {
        const side = Math.max(0.3 * B.w, sigSide);
        const sig = { x: B.x + (B.w - side) / 2, y: top + headH, w: side, h: side };
        const legendY = sig.y + side + 34 * u;
        const cat = { x: B.x, y: legendY + 40 * u, w: B.w, h: bottom - legendY - 40 * u };
        return { head: { x: B.x, y: top, w: B.w, h: headH }, sig, legendY, cat, catSize, catLine, footSize };
      }
    }
  }
  const colW = B.w * 0.46;
  const side = Math.min(colW, bottom - top - headH - 60 * u);
  const sig = { x: B.x, y: top + headH, w: side, h: side };
  const cat = { x: B.x + B.w * 0.52, y: top, w: B.w * 0.48, h: bottom - top };
  const catLine = Math.min(30, (cat.h / u - 140) / 15);
  return { head: { x: B.x, y: top, w: colW, h: headH }, sig, legendY: sig.y + side + 34 * u, cat, catSize: Math.max(13, catLine * 0.66), catLine, footSize: Math.max(12, catLine * 0.55) };
}

/** Rect of the Finissage Signatur (particle spiral target). */
export function finissageSigRect(env: PaintEnv): Rect {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Hörjahr: Canvas 2D ist nicht verfügbar.");
  return layout(ctx, env).sig;
}

export const finissage: Painter = {
  copy(env) {
    const { data } = env;
    const lines = catalogLines(env);
    const available = data.exhibits.filter((s) => s.available).length;
    return {
      ...baseCopy("finissage"),
      material: t("finissage.material", { exhibits: available, play_count: fmtInt(data.totals.play_count) }),
      masse: t("finissage.masse"),
      canvasText: true,
      alt: altText("finissage" as ExhibitId, [
        t("finissage.title", { year: data.year }) + ".",
        ...lines.map((l) => `${l.no} ${l.label}: ${l.value}.`),
        postCredit(env),
        honestyNote(env),
      ]),
    };
  },
  paint(ctx, env, p) {
    const { data, u, colors } = env;
    const L = layout(ctx, env);
    const headA = EASE.settle(win(p, 0, 0.3));
    mono(ctx, env, t("finissage.eyebrow"), L.head.x, L.head.y + 26 * u, { size: 24, color: colors.pigText(0), alpha: headA, tracking: 0.16 });
    displayText(ctx, env, t("finissage.title", { year: data.year }), L.head.x, L.head.y + 120 * u, { size: Math.min(104, L.head.w / u / 6.2), weight: 700, color: colors.ink });
    mono(ctx, env, editionLabel(data.edition, data.cutoff_local, data.year), L.head.x, L.head.y + 162 * u, { size: 19, color: colors.muted, alpha: headA });

    // Signatur: every point visible, alpha 0 → 0.85
    const pts = signaturPoints(data, L.sig, u * (L.sig.w / env.A.w) ** 0.5);
    if (!env.opts.particleDots) drawSignaturPoints(ctx, env, pts, pts.n, 0.85 * win(p, 0, 0.4), false);

    // Pigment legend
    const lg = win(p, 0.2, 0.45);
    const itemW = Math.min(L.cat.w, env.frame.B.w) / 5;
    const legendX = L.sig.w < env.frame.B.w * 0.6 && L.cat.x > L.sig.x + L.sig.w ? L.sig.x : env.frame.B.x;
    const legendW = legendX === L.sig.x ? L.sig.w / 5 : itemW;
    data.palette.pigments.forEach((pig, i) => {
      const x = legendX + i * legendW;
      ctx.globalAlpha = lg;
      ctx.fillStyle = colors.pigSolid(i);
      ctx.fillRect(x, L.legendY - 14 * u, 16 * u, 16 * u);
      ctx.globalAlpha = 1;
      const name = pig.name_de.toUpperCase();
      mono(ctx, env, name.length > 13 ? `${name.slice(0, 12)}…` : name, x + 22 * u, L.legendY, { size: 13, color: colors.muted, alpha: lg });
    });

    // Catalog with dot leaders, typed line by line
    const lines = catalogLines(env);
    lines.forEach((l, i) => {
      const t0 = 0.35 + 0.035 * i;
      const e = win(p, t0, t0 + 0.06);
      if (e <= 0) return;
      const y = L.cat.y + (i + 1) * L.catLine * u;
      const color = l.available ? colors.ink : colors.muted;
      const labelText = `${l.no}  ${l.label}`;
      const lw = measureMono(ctx, env, labelText, L.catSize);
      let value = l.value;
      const maxValW = L.cat.w - lw - 30 * u;
      while (value.length > 4 && measureMono(ctx, env, value, L.catSize) > maxValW) value = value.slice(0, -2);
      if (value !== l.value) value = `${value.trimEnd()}…`;
      const vw = measureMono(ctx, env, value, L.catSize);
      mono(ctx, env, typed(labelText, e * 1.4), L.cat.x, y, { size: L.catSize, color });
      if (e > 0.5) {
        const dotsW = L.cat.w - lw - vw - 16 * u;
        const dotW = measureMono(ctx, env, ".", L.catSize);
        const dots = ".".repeat(Math.max(0, Math.floor(dotsW / dotW)));
        mono(ctx, env, dots, L.cat.x + lw + 8 * u, y, { size: L.catSize, color: rgba(colors.muted, 0.6) });
        mono(ctx, env, typed(value, (e - 0.5) * 2), L.cat.x + L.cat.w, y, { size: L.catSize, color: l.available ? colors.pigText(0) : colors.muted, align: "right" });
      }
    });

    // Post-credit and honesty note
    const na = win(p, 0.85, 1);
    if (na > 0) {
      let y = L.cat.y + 15 * L.catLine * u + 30 * u;
      for (const lineText of wrapMono(ctx, env, postCredit(env), L.cat.w, L.footSize + 1)) {
        mono(ctx, env, lineText, L.cat.x, y, { size: L.footSize + 1, color: colors.ink, alpha: na });
        y += (L.footSize + 9) * u;
      }
      y += 6 * u;
      for (const lineText of wrapMono(ctx, env, honestyNote(env), L.cat.w, L.footSize)) {
        mono(ctx, env, lineText, L.cat.x, y, { size: L.footSize, color: colors.muted, alpha: na });
        y += (L.footSize + 8) * u;
      }
    }
  },
};
