/**
 * 14 Finissage — the year at a glance: a summary card that needs no thinking. Head with
 * a small Signatur emblem, the artist of the year as hero, six labelled numbers, the most
 * played artists and songs, the colours of the year (and the typical tempo) as accent.
 * The small print only says what the card itself cannot show: the cutoff of a running year
 * and pictures on this card that did not load. How things are counted stays on the picture
 * it belongs to (Bohrkern, Tempo …).
 */
import { EASE, win } from "../timeline";
import { exhibitionErrorStrings } from "../exhibitionErrorStrings";
import { t, tn } from "../strings";
import { dateOfLocal, fmtDateMono, fmtDuration, fmtDurationLong, fmtInt, fmtListening, fmtTimeOf, listeningAmount, quote } from "../format";
import { drawCropped, drawImageSlot, goldGradient, matrixImage, setFont, type Ctx } from "../draw";
import { rgba } from "../color";
import { developMatrix, type Rect } from "../geometry";
import { wrapUnits, type FontSpec } from "../layout";
import { finissageLayout, type FinissageLayout } from "../finissageLayout";
import type { PaintEnv } from "../scene";
import { altText, baseCopy, type Painter } from "./common";
import { drawSignaturPoints, signaturPoints } from "./signatur";

/** Height (u) of the action band the story stage reserves above the chips. */
const STORY_ACTIONS_U = 150;

type CapsCount = "count.coversCaps" | "count.portraitsCaps";

function countCaps(key: CapsCount, n: number): string {
  return tn(key, n, { n: fmtInt(n) });
}

function summaryOf(env: PaintEnv) {
  return env.data.finissage.summary;
}

function longestStreak(env: PaintEnv) {
  const longest = env.data.streaks.longest;
  if (!longest) throw new Error("Exhibition: finissage without a longest streak.");
  return longest;
}

/** Image URLs the Finissage may draw (preloaded by collectImageUrls). */
export function finissageImageUrls(data: PaintEnv["data"]): string[] {
  const s = data.finissage.summary;
  const urls: string[] = [];
  for (const a of s.top_artists) if (a.picture) urls.push(a.picture);
  for (const tr of s.top_tracks) {
    const cover = data.tracks[tr.track].cover;
    if (cover) urls.push(cover);
  }
  return urls;
}

// ------------------------------------------------------------------ content --

interface Tile {
  number: string;
  label: string;
  /** Shorter label for narrow tiles (Quadrat). */
  short: string | null;
  sub: string | null;
  accent: boolean;
}

export function finissageTiles(env: PaintEnv): Tile[] {
  const { data, opts } = env;
  const s = summaryOf(env);
  const tot = data.totals;
  const tiles: Tile[] = [];
  if (opts.zahlen) {
    const amount = listeningAmount(tot.listening_sec);
    tiles.push(amount.unit === "hours"
      ? {
        number: fmtInt(amount.n),
        label: tn("fin.statHours", amount.n),
        short: null,
        sub: tn("fin.statMinutes", s.listening_min, { minutes: fmtInt(s.listening_min) }),
        accent: true,
      }
      : { number: fmtInt(amount.n), label: tn("fin.statMinutesMusic", amount.n), short: null, sub: null, accent: true });
    tiles.push({ number: fmtInt(tot.play_count), label: tn("fin.statPlays", tot.play_count), short: null, sub: null, accent: false });
  }
  const streak = longestStreak(env);
  tiles.push({ number: fmtInt(streak.days), label: tn("fin.statStreak", streak.days), short: null, sub: null, accent: !opts.zahlen });
  tiles.push({ number: t("fin.peakHour", { h: s.peak_hour }), label: t("fin.statHour"), short: null, sub: null, accent: false });
  tiles.push({ number: fmtInt(tot.new_artists), label: tn("fin.statNew", tot.new_artists), short: tn("fin.statNewShort", tot.new_artists), sub: null, accent: false });
  tiles.push({ number: fmtInt(tot.active_days), label: tn("fin.statDays", tot.active_days), short: null, sub: t("fin.statDaysOf", { total_days: fmtInt(tot.total_days) }), accent: false });
  return tiles;
}

/**
 * Pictures on this card that could not be drawn: artist pictures the server could not fetch
 * (`picture_error`) or the browser could not load, and song covers the server could not fetch
 * (`covers_failed`) or the browser could not load. Abstract mode draws no pictures.
 */
export function finissageImageFailures(env: PaintEnv): { covers: number; portraits: number } {
  const { data, opts } = env;
  if (opts.abstrakt) return { covers: 0, portraits: 0 };
  const s = data.finissage.summary;
  const clientFailed = new Set(env.scene.images.failures.map((f) => f.url));
  const serverCoverFailed = new Set(data.diagnostics.covers_failed.map((f) => f.track).filter((tr): tr is number => tr !== null));
  const portraits = s.top_artists.filter((a) => a.picture_error !== null || (a.picture !== null && clientFailed.has(a.picture))).length;
  const covers = s.top_tracks.filter((tr) => {
    const cover = data.tracks[tr.track].cover;
    return serverCoverFailed.has(tr.track) || (cover !== null && clientFailed.has(cover));
  }).length;
  return { covers, portraits };
}

/** Small print parts, in order: Stand (running year only), pictures on this card that failed. */
export function smallPrint(env: PaintEnv): string {
  const { data } = env;
  const d = data.diagnostics;
  const parts: string[] = [];
  if (data.edition === "vorpremiere") {
    parts.push(t("fin.noteStand", { date: fmtDateMono(dateOfLocal(d.cutoff_local), data.year), time: fmtTimeOf(d.cutoff_local) }));
  }
  const fails = finissageImageFailures(env);
  const failed = [
    fails.covers > 0 ? countCaps("count.coversCaps", fails.covers) : null,
    fails.portraits > 0 ? countCaps("count.portraitsCaps", fails.portraits) : null,
  ].filter((part): part is string => part !== null);
  if (failed.length > 0) parts.push(t("fin.noteFailures", { parts: failed.join(", ") }));
  return parts.join(" · ");
}

// ------------------------------------------------------------------- fonts --

function font(env: PaintEnv, family: FontSpec["family"], size: number, weight: number, o: { condensed?: boolean; tracking?: number } = {}): FontSpec {
  const px = Math.max(size, env.opts.minTextPx);
  return { family, weight, size: px, condensed: o.condensed ?? false, tracking: o.tracking ?? 0, tabular: family !== "sans", lineHeight: px * 1.2 };
}

const MONO = (env: PaintEnv, size: number) => font(env, "mono", size, 500, { tracking: 0.08 });

function measure(ctx: Ctx, env: PaintEnv, text: string, f: FontSpec): number {
  ctx.save();
  setFont(ctx, env, f);
  const w = ctx.measureText(text).width;
  ctx.restore();
  return w;
}

/** Cut `text` visibly with „…“ until it fits. */
function ellipsize(ctx: Ctx, env: PaintEnv, text: string, maxW: number, f: FontSpec): string {
  if (measure(ctx, env, text, f) <= maxW) return text;
  let chars = Array.from(text);
  while (chars.length > 1 && measure(ctx, env, `${chars.join("").trimEnd()}…`, f) > maxW) chars = chars.slice(0, -1);
  return `${chars.join("").trimEnd()}…`;
}

/** Largest size ≤ `f.size` (not below `minPx`) at which `text` fits `maxW`. */
function fitSize(ctx: Ctx, env: PaintEnv, text: string, maxW: number, f: FontSpec, minPx: number): FontSpec {
  let out = f;
  while (out.size > minPx && measure(ctx, env, text, out) > maxW) {
    const size = Math.max(minPx, out.size * 0.95);
    out = { ...out, size, lineHeight: size * 1.2 };
  }
  return out;
}

function wrap(ctx: Ctx, env: PaintEnv, text: string, maxW: number, f: FontSpec): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of wrapUnits(text)) {
    const candidate = line ? `${line} ${word}` : word;
    if (line && measure(ctx, env, candidate, f) > maxW) {
      lines.push(line);
      line = word;
    } else line = candidate;
  }
  if (line) lines.push(line);
  return lines;
}

function draw(ctx: Ctx, env: PaintEnv, text: string, x: number, y: number, f: FontSpec, color: string, alpha = 1, align: CanvasTextAlign = "left"): void {
  if (alpha <= 0) return;
  ctx.save();
  setFont(ctx, env, f);
  ctx.globalAlpha *= alpha;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = "alphabetic";
  ctx.fillText(text, x, y);
  ctx.restore();
}

// ------------------------------------------------------------------ layout --

/** Small print wrapped into lines (never cut): mono 24u. */
function smallPrintLines(ctx: Ctx, env: PaintEnv, width: number): string[] {
  const f = MONO(env, 24 * env.u);
  const lines: string[] = [];
  const text = smallPrint(env);
  if (text === "") return lines;
  for (const part of text.split(" · ")) {
    const last = lines[lines.length - 1];
    if (last !== undefined && measure(ctx, env, `${last} · ${part}`, f) <= width) lines[lines.length - 1] = `${last} · ${part}`;
    else lines.push(...wrap(ctx, env, part, width, f));
  }
  return lines;
}

function layoutOf(ctx: Ctx, env: PaintEnv): { L: FinissageLayout; small: string[] } {
  const { frame, u, data } = env;
  const s = summaryOf(env);
  const story = env.opts.mode === "story";
  const smallW = frame.format === "quadrat" ? 0.5 * frame.B.w - 16 * u : frame.B.w;
  const small = smallPrintLines(ctx, env, smallW);
  const L = finissageLayout({
    format: frame.format,
    B: frame.B,
    u,
    chipsY: frame.chips.y,
    reserveActionsU: story ? STORY_ACTIONS_U - 12 : 0,
    tileCount: finissageTiles(env).length,
    artistRows: s.top_artists.length,
    trackRows: s.top_tracks.length,
    smallPrintLines: small.length,
    showEmblem: frame.format !== "quadrat",
    showTempo: data.relief !== null,
  });
  return { L, small };
}

/** Story only: the band for „Druckstudio öffnen“ & Co. (DOM buttons), above the pigment chips. */
export function finissageActionsRect(env: PaintEnv): Rect {
  const { frame, u } = env;
  if (env.opts.mode !== "story") throw new Error("Exhibition: finissage actions exist on the stage only.");
  const h = (STORY_ACTIONS_U - 16) * u;
  return { x: frame.B.x, y: frame.chips.y - 16 * u - h, w: frame.B.w, h };
}

/** Rect of the Signatur emblem (particle spiral target on the story stage). */
export function finissageSigRect(env: PaintEnv): Rect {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error(exhibitionErrorStrings.canvas);
  const { L } = layoutOf(ctx, env);
  if (!L.emblem) throw new Error(`Exhibition: the finissage in format ${env.frame.format} has no emblem.`);
  return L.emblem;
}

// ------------------------------------------------------------------- paint --

function drawPortrait(ctx: Ctx, env: PaintEnv, rect: Rect, develop: number): void {
  const { u, colors, data, opts } = env;
  const top = summaryOf(env).top_artists[0];
  const artist = data.artists[top.artist];
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.4)";
  ctx.shadowBlur = 20 * u;
  ctx.shadowOffsetY = 10 * u;
  ctx.fillStyle = goldGradient(ctx, rect, colors.gold);
  const b = 6 * u;
  ctx.fillRect(rect.x - b, rect.y - b, rect.w + 2 * b, rect.h + 2 * b);
  ctx.restore();
  const img = !opts.abstrakt && top.picture ? env.scene.images.get(top.picture) : null;
  if (img && develop < 1) {
    const q = Math.round(develop * 30) / 30;
    drawCropped(ctx, matrixImage(img, top.picture as string, 360, developMatrix(q)), rect);
  } else {
    drawImageSlot(ctx, env, opts.abstrakt ? null : top.picture, rect, "portrait", artist.pigment);
  }
}

function drawThumb(ctx: Ctx, env: PaintEnv, url: string | null, rect: Rect, kind: "cover" | "portrait", pigment: number): void {
  drawImageSlot(ctx, env, url, rect, kind, pigment, { label: false });
  ctx.strokeStyle = rgba(env.colors.ink, 0.12);
  ctx.lineWidth = 1 * env.u;
  ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
}

export const finissage: Painter = {
  copy(env) {
    const { data, opts } = env;
    const s = summaryOf(env);
    const streak = longestStreak(env);
    const artist = opts.abstrakt ? t("fin.altHiddenArtist") : data.artists[s.top_artists[0].artist].name;
    const songs = opts.abstrakt ? t("fin.altHiddenSongs", { n: s.top_tracks.length }) : s.top_tracks.map((tr) => quote(data.tracks[tr.track].title)).join(", ");
    const common = {
      year: data.year,
      streak: `${fmtInt(streak.days)} ${tn("fin.statStreak", streak.days)}`,
      hour: s.peak_hour,
      new: fmtInt(data.totals.new_artists),
      artist,
      songs,
    };
    const alt = opts.zahlen
      ? t("fin.alt", { ...common, amount: fmtListening(data.totals.listening_sec), plays: fmtInt(data.totals.play_count) })
      : t("fin.altNoNumbers", common);
    return {
      ...baseCopy("finissage"),
      material: t("finissage.material", { exhibits: data.exhibits.filter((st) => st.available).length, play_count: fmtInt(data.totals.play_count) }),
      masse: t("finissage.masse"),
      canvasText: true,
      alt: altText("finissage", [alt, smallPrint(env)].filter((part) => part !== "")),
    };
  },
  paint(ctx, env, p) {
    const { data, u, colors, opts } = env;
    const s = summaryOf(env);
    const { L, small } = layoutOf(ctx, env);
    const Z = L.sizes;

    // HEAD: eyebrow, title, Signatur emblem
    const headA = EASE.settle(win(p, 0, 0.3));
    const eyebrowF = MONO(env, Z.eyebrow);
    draw(ctx, env, t("fin.eyebrow"), L.head.x, L.head.y + Z.eyebrow * 0.9, eyebrowF, colors.pigText(0), headA);
    const titleText = t("fin.title", { year: data.year });
    const titleW = L.head.w - (L.emblem ? L.emblem.w + 24 * u : 0);
    const titleF = fitSize(ctx, env, titleText, titleW, font(env, "display", Z.title, 700, { tracking: -0.02 }), 56 * u);
    draw(ctx, env, titleText, L.head.x, L.head.y + L.head.h - 0.12 * titleF.size, titleF, colors.ink, headA);
    if (L.emblem && !opts.particleDots) {
      const pts = signaturPoints(data, L.emblem, u * Math.sqrt(L.emblem.w / env.A.w));
      drawSignaturPoints(ctx, env, pts, pts.n, 0.85 * win(p, 0, 0.3), false);
    }

    // HERO: artist of the year
    const heroA = EASE.settle(win(p, 0.15, 0.45));
    if (heroA > 0) {
      ctx.save();
      ctx.globalAlpha *= heroA;
      drawPortrait(ctx, env, L.portrait, EASE.settle(win(p, 0.15, 0.45)));
      ctx.restore();
      const tx = L.heroText.x;
      const heroEyebrowF = MONO(env, Z.heroEyebrow);
      let y: number;
      if (L.heroEyebrowAbove) {
        draw(ctx, env, t("fin.heroEyebrow"), L.hero.x, L.hero.y + Z.heroEyebrow * 0.9, heroEyebrowF, colors.pigText(0), heroA);
        y = L.heroText.y;
      } else {
        y = L.heroText.y + 4 * u;
        draw(ctx, env, t("fin.heroEyebrow"), tx, y + Z.heroEyebrow * 0.85, heroEyebrowF, colors.pigText(0), heroA);
        y += Z.heroEyebrow * 1.5;
      }
      const subText = opts.zahlen
        ? tn("fin.heroSub", s.top_artists[0].plays, { dur: fmtDurationLong(s.top_artists[0].sec), plays: fmtInt(s.top_artists[0].plays) })
        : t("fin.heroSubPlain");
      const subF = font(env, "sans", Z.heroSub, 500);
      const songF = font(env, "sans", Z.heroSong, 400);
      const songText = L.heroSong && !opts.abstrakt ? t("fin.heroSong", { title: data.tracks[s.top_tracks[0].track].title }) : null;
      // The sub line breaks before its figure („· 1.633 Wiedergaben“) when the column is narrow.
      const subLines = measure(ctx, env, subText, subF) <= L.heroText.w ? [subText] : subText.split(" · ");
      const below = subLines.length * subF.lineHeight + (songText ? songF.lineHeight + 4 * u : 0);
      if (!opts.abstrakt) {
        const name = data.artists[s.top_artists[0].artist].name;
        const room = L.heroText.y + L.heroText.h - below - y;
        let nameF = font(env, "display", Z.heroName, 700, { tracking: -0.02 });
        let lines = wrap(ctx, env, name, L.heroText.w, nameF);
        while ((lines.length > 2 || lines.length * nameF.lineHeight * 0.92 > room || lines.some((l) => measure(ctx, env, l, nameF) > L.heroText.w)) && nameF.size > 44 * u * (L.columns === 2 ? 0.8 : 1)) {
          const size = nameF.size * 0.95;
          nameF = { ...nameF, size, lineHeight: size * 1.2 };
          lines = wrap(ctx, env, name, L.heroText.w, nameF);
        }
        if (lines.length > 2) lines = [lines[0], ellipsize(ctx, env, lines.slice(1).join(" "), L.heroText.w, nameF)];
        lines = lines.map((l) => ellipsize(ctx, env, l, L.heroText.w, nameF));
        lines.forEach((line) => {
          y += nameF.size * 0.92;
          draw(ctx, env, line, tx, y, nameF, colors.ink, heroA);
          y += nameF.size * 0.12;
        });
      }
      y += 10 * u;
      subLines.forEach((line, li) => {
        y += li === 0 ? subF.size : subF.lineHeight;
        draw(ctx, env, ellipsize(ctx, env, line, L.heroText.w, subF), tx, y, subF, colors.ink, heroA);
      });
      if (songText) {
        y += 6 * u + songF.size * 1.1;
        draw(ctx, env, ellipsize(ctx, env, songText, L.heroText.w, songF), tx, y, songF, colors.muted, heroA);
      }
    }

    // STATS: labelled numbers
    const tiles = finissageTiles(env);
    tiles.forEach((tile, i) => {
      const r = L.tiles[i];
      const a = EASE.settle(win(p, 0.35 + 0.05 * i, 0.55 + 0.05 * i));
      if (a <= 0) return;
      const dy = (1 - a) * 14 * u;
      ctx.save();
      ctx.globalAlpha *= a * 0.4;
      ctx.fillStyle = colors.muted;
      ctx.fillRect(r.x, r.y + dy, r.w, 2 * u);
      ctx.restore();
      const labelF = font(env, "sans", Z.statLabel, 400);
      const labelLines = L.statSubLabel && tile.sub ? 2 : 1;
      const numberRoom = r.h - 10 * u - labelLines * labelF.lineHeight;
      const numberF = fitSize(ctx, env, tile.number, r.w - 8 * u, font(env, "display", Math.min(Z.statNumber, numberRoom / 0.86), 300, { condensed: true, tracking: -0.03 }), 56 * u);
      const numberY = r.y + dy + 8 * u + numberF.size * 0.84;
      draw(ctx, env, tile.number, r.x, numberY, numberF, tile.accent ? colors.pigText(0) : colors.ink, a);
      let ly = numberY + 6 * u + labelF.size;
      const label = tile.short && measure(ctx, env, tile.label, labelF) > r.w ? tile.short : tile.label;
      draw(ctx, env, ellipsize(ctx, env, label, r.w, labelF), r.x, ly, labelF, colors.muted, a);
      if (L.statSubLabel && tile.sub) {
        ly += labelF.lineHeight;
        draw(ctx, env, ellipsize(ctx, env, tile.sub, r.w, labelF), r.x, ly, labelF, rgba(colors.muted, 0.8), a);
      }
    });

    // LISTS: most played artists and songs
    const headerF = MONO(env, Z.listHeader);
    const rankF = MONO(env, Z.rank);
    const nameF = font(env, "sans", Z.name, 500);
    const subF = font(env, "sans", Z.sub, 400);
    const listA = win(p, 0.5, 0.6);
    type Row = { rank: number; name: string; sub: string; subShort: string; url: string | null; kind: "cover" | "portrait"; pigment: number };
    const lists: { rect: Rect; header: string; rows: Row[] }[] = [
      {
        rect: L.artists,
        header: t("fin.listArtists"),
        rows: s.top_artists.map((a) => ({
          rank: a.rank,
          name: data.artists[a.artist].name,
          sub: opts.zahlen ? fmtDuration(a.sec).toUpperCase() : "",
          subShort: opts.zahlen ? fmtDuration(a.sec).toUpperCase() : "",
          url: a.picture,
          kind: "portrait" as const,
          pigment: data.artists[a.artist].pigment,
        })),
      },
      {
        rect: L.songs,
        header: t("fin.listSongs"),
        rows: s.top_tracks.map((tr) => {
          const track = data.tracks[tr.track];
          const sub = opts.abstrakt
            ? opts.zahlen ? tn("count.times", tr.plays, { n: fmtInt(tr.plays) }) : ""
            : opts.zahlen ? t("fin.songSub", { plays: fmtInt(tr.plays), artist: track.artist }) : track.artist;
          // Narrow columns keep the count and drop the artist rather than cutting both.
          const subShort = opts.zahlen ? tn("count.times", tr.plays, { n: fmtInt(tr.plays) }) : sub;
          return { rank: tr.rank, name: track.title, sub, subShort, url: track.cover, kind: "cover" as const, pigment: track.pigment };
        }),
      },
    ];
    lists.forEach((list) => {
      draw(ctx, env, list.header, list.rect.x, list.rect.y + Z.listHeader * 0.9, headerF, colors.pigText(0), listA);
      list.rows.forEach((row, i) => {
        const a = EASE.settle(win(p, 0.55 + 0.03 * i, 0.7 + 0.03 * i));
        if (a <= 0) return;
        const top = list.rect.y + L.listHeaderH + i * L.rowH;
        const mid = top + L.rowH / 2;
        const rankW = Math.max(32 * u, Z.rank * 1.2);
        draw(ctx, env, String(row.rank), list.rect.x, mid + Z.rank * 0.35, rankF, colors.muted, a);
        const thumb: Rect = { x: list.rect.x + rankW + 6 * u, y: mid - L.thumb / 2, w: L.thumb, h: L.thumb };
        ctx.save();
        ctx.globalAlpha *= a;
        drawThumb(ctx, env, opts.abstrakt ? null : row.url, thumb, row.kind, row.pigment);
        ctx.restore();
        const tx = thumb.x + thumb.w + 14 * u;
        const avail = list.rect.x + list.rect.w - tx;
        const name = opts.abstrakt ? "" : row.name;
        if (L.subInline) {
          const subText = row.sub && measure(ctx, env, row.sub, subF) > 0.45 * avail ? row.subShort : row.sub;
          const subW = subText ? Math.min(0.45 * avail, measure(ctx, env, subText, subF)) : 0;
          const sub = subText ? ellipsize(ctx, env, subText, subW, subF) : "";
          const nameText = name ? ellipsize(ctx, env, name, avail - subW - (sub ? 12 * u : 0), nameF) : "";
          if (nameText) draw(ctx, env, nameText, tx, mid + nameF.size * 0.35, nameF, colors.ink, a);
          if (sub) draw(ctx, env, sub, name ? list.rect.x + list.rect.w : tx, mid + subF.size * 0.35, subF, colors.muted, a, name ? "right" : "left");
        } else if (name) {
          const both = row.sub ? nameF.size * 0.95 + 4 * u + subF.size : nameF.size;
          const y0 = mid - both / 2 + nameF.size * 0.8;
          draw(ctx, env, ellipsize(ctx, env, name, avail, nameF), tx, y0, nameF, colors.ink, a);
          const subText = row.sub && measure(ctx, env, row.sub, subF) > avail ? row.subShort : row.sub;
          if (subText) draw(ctx, env, ellipsize(ctx, env, subText, avail, subF), tx, y0 + 4 * u + subF.size * 1.05, subF, colors.muted, a);
        } else if (row.sub) {
          draw(ctx, env, ellipsize(ctx, env, row.sub, avail, subF), tx, mid + subF.size * 0.35, subF, colors.muted, a);
        }
      });
    });

    // ACCENT: colours of the year (+ typical tempo)
    const accA = EASE.settle(win(p, 0.85, 1));
    if (accA > 0) {
      const labelF = MONO(env, Z.accentLabel);
      // Narrow rows (Quadrat): short labels, so the colour and tempo labels never touch.
      const colorsLabel = measure(ctx, env, t("fin.colors"), labelF) > L.bar.w ? t("fin.colorsShort") : t("fin.colors");
      draw(ctx, env, colorsLabel, L.bar.x, L.bar.y - 12 * u, labelF, colors.muted, accA);
      let x = L.bar.x;
      const total = data.palette.pigments.reduce((sum, pig) => sum + pig.share_pct, 0);
      ctx.save();
      ctx.globalAlpha *= accA;
      data.palette.pigments.forEach((pig, i) => {
        const w = (L.bar.w * pig.share_pct) / Math.max(1, total);
        ctx.fillStyle = colors.pigSolid(i);
        ctx.fillRect(x, L.bar.y, w + 0.5, L.bar.h);
        x += w;
      });
      ctx.restore();
      if (L.tempo && data.relief) {
        const tempoF = font(env, "display", Z.tempo, 300, { condensed: true, tracking: -0.02 });
        const valueY = L.tempo.y + L.tempo.h;
        draw(ctx, env, t("fin.tempoValue", { bpm: data.relief.median_bpm }), L.tempo.x + L.tempo.w, valueY, tempoF, colors.ink, accA, "right");
        const tempoLabel = measure(ctx, env, t("fin.tempo"), labelF) > L.tempo.w ? t("fin.tempoShort") : t("fin.tempo");
        draw(ctx, env, tempoLabel, L.tempo.x + L.tempo.w, valueY - tempoF.size * 0.86 - 8 * u, labelF, colors.muted, accA, "right");
      }
      // SMALL PRINT (never cut)
      const smallF = MONO(env, Z.small);
      small.forEach((line, i) => {
        draw(ctx, env, line, L.small.x, L.small.y + i * L.smallLineH + Z.small * 0.95, smallF, colors.muted, accA);
      });
    }
  },
};
