import { EASE, win } from "../timeline";
import { exhibitionErrorStrings } from "../exhibitionErrorStrings";
import { t, tn } from "../strings";
import { fmtDate, fmtInt } from "../format";
import { rillenNotchLength, rillenPoint, type Rect } from "../geometry";
import { blurredImage, displayText, drawCropped, drawImageSlot, mono } from "../draw";
import { rgba } from "../color";
import type { PaintEnv } from "../scene";
import type { ExFiveEntry } from "../contract";
import { altText, baseCopy, need, type Painter } from "./common";

/**
 * Die Fünf opens with the guess, before anything is revealed: when the Ohrwurm (which reveals #1
 * with the result) is on show, step 0 is the guess board and steps 1..n−1 count down #n … #2.
 * Without it nothing could answer the guess, so steps 0..n−1 simply count down #n … #1.
 * The Android painter applies the same rule.
 */
export function fuenfHasGuess(data: PaintEnv["data"]): boolean {
  return data.ohrwurm !== null;
}

/** Position in the countdown (0 = #n) of a step; throws on the guess board or out of range. */
export function fuenfCountdownIndex(data: PaintEnv["data"], step: number): number {
  const f = need(data.die_fuenf, "die_fuenf");
  const first = fuenfHasGuess(data) ? 1 : 0;
  if (!Number.isInteger(step) || step < first || step > f.entries.length - 1) {
    throw new Error(exhibitionErrorStrings.noCountdownStep(step));
  }
  return step - first;
}

/** Step that shows `rank` in the countdown (#1 is a step only without the guess). */
export function fuenfStepOfRank(data: PaintEnv["data"], rank: number): number {
  const f = need(data.die_fuenf, "die_fuenf");
  const withGuess = fuenfHasGuess(data);
  const lowest = withGuess ? 2 : 1;
  if (!Number.isInteger(rank) || rank < lowest || rank > f.entries.length) {
    throw new Error(exhibitionErrorStrings.rankNotInCountdown(rank));
  }
  return f.entries.length - rank + (withGuess ? 1 : 0);
}

/**
 * Step every Die Fünf poster prints (Druckstudio, thumbnails, Katalog): #2, the last countdown
 * step before the Ohrwurm, never the guess board. #2 is a countdown step with and without the
 * guess. The Android Druckstudio (`posterRequestFor` in PosterStudioSheet.tsx) prints the same.
 */
export function fuenfPosterStep(data: PaintEnv["data"]): number {
  return fuenfStepOfRank(data, 2);
}

export function fuenfEntryForStep(env: PaintEnv): ExFiveEntry {
  const f = need(env.data.die_fuenf, "die_fuenf");
  return f.entries[f.entries.length - 1 - fuenfCountdownIndex(env.data, env.opts.step)];
}

export function isGuessBoard(env: PaintEnv): boolean {
  need(env.data.die_fuenf, "die_fuenf");
  return fuenfHasGuess(env.data) && env.opts.step === 0;
}

/** Candidate rects of the guess board, in `guess_ranks` order (shared with the GuessBoard overlay). */
export function guessRects(env: PaintEnv): Rect[] {
  const { A, u } = env;
  const side = 0.28 * A.w;
  const column = env.frame.format === "story" && A.w / u < 900;
  if (column) {
    const gap = (A.h - 3 * side) / 4;
    return [0, 1, 2].map((i) => ({ x: A.x + (A.w - side) / 2, y: A.y + gap + i * (side + gap), w: side, h: side }));
  }
  const gap = (A.w - 3 * side) / 4;
  return [0, 1, 2].map((i) => ({ x: A.x + gap + i * (side + gap), y: A.y + (A.h - side) / 2, w: side, h: side }));
}

export const GUESS_LABELS = ["A", "B", "C"] as const;

export const dieFuenf: Painter = {
  copy(env) {
    const { data, opts } = env;
    const f = need(data.die_fuenf, "die_fuenf");
    const sumPlays = f.entries.reduce((s, e) => s + e.plays, 0);
    const base = {
      ...baseCopy("die_fuenf"),
      material: t("fuenf.material", { n: f.entries.length, plays: fmtInt(sumPlays) }),
      masse: t("fuenf.masse", { n: f.entries.length }),
    };
    if (isGuessBoard(env)) {
      return {
        ...base,
        title: t("fuenf.guessTitle"),
        lead: t("fuenf.guessSub"),
        windows: { title: [0.2, 0.5], lead: [0.4, 0.7], werk: [0.5, 1] },
        alt: altText("die_fuenf", [t("fuenf.guessTitle"), t("fuenf.guessSub")]),
      };
    }
    const e = fuenfEntryForStep(env);
    const track = data.tracks[e.track];
    const since = fmtDate(e.first_local.slice(0, 10), data.year);
    const notes = [
      opts.zahlen ? tn("fuenf.stats", e.plays, { plays: fmtInt(e.plays), date: since }) : t("fuenf.statsNoNumbers", { date: since }),
    ];
    if (opts.zahlen) {
      const date = fmtDate(e.binge.date, data.year);
      notes.push(e.binge.plays === 1 ? t("fuenf.bingeOnce", { date }) : t("fuenf.binge", { n: e.binge.plays, date }));
    }
    const eyebrow = t("fuenf.eyebrow", { rank: e.rank });
    const title = opts.abstrakt ? `#${e.rank}` : track.title;
    const lead = opts.abstrakt ? null : track.artist;
    return {
      ...base,
      eyebrow,
      title,
      lead,
      notes,
      legend: t("fuenf.legend"),
      windows: { eyebrow: [0.7, 0.85], title: [0.75, 0.9], lead: [0.8, 1], notes: [0.85, 1], werk: [0.75, 1] },
      alt: altText("die_fuenf", [eyebrow + ":", opts.abstrakt ? null : t("fuenf.altSong", { title: track.title, artist: track.artist }), ...notes]),
    };
  },
  paint(ctx, env, p) {
    const { data, u, A, colors, opts } = env;
    const f = need(data.die_fuenf, "die_fuenf");
    if (isGuessBoard(env)) {
      const rects = guessRects(env);
      f.guess_ranks.forEach((rank, i) => {
        const entry = f.entries.find((e) => e.rank === rank);
        if (!entry) throw new Error(`Exhibition: guess rank ${rank} is missing in die_fuenf.`);
        const track = data.tracks[entry.track];
        const r = rects[i];
        const a = EASE.settle(win(p, 0.1 * i, 0.1 * i + 0.4));
        ctx.save();
        ctx.globalAlpha = a;
        ctx.translate(0, (1 - a) * 30 * u);
        ctx.shadowColor = "rgba(0,0,0,0.45)";
        ctx.shadowBlur = 26 * u;
        ctx.shadowOffsetY = 12 * u;
        ctx.fillStyle = colors.bg;
        ctx.fillRect(r.x, r.y, r.w, r.h);
        ctx.shadowColor = "transparent";
        const img = !opts.abstrakt && track.cover ? env.scene.images.get(track.cover) : null;
        if (img) {
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = "high";
          drawCropped(ctx, blurredImage(img, track.cover as string), r);
        } else {
          drawImageSlot(ctx, env, opts.abstrakt ? null : track.cover, r, "cover", track.pigment, { label: false });
        }
        ctx.fillStyle = rgba("#000000", 0.18);
        ctx.fillRect(r.x, r.y, r.w, r.h);
        displayText(ctx, env, "?", r.x + r.w / 2, r.y + r.h / 2 + 34 * u, { size: 110, weight: 300, condensed: true, color: "#F1ECE3", align: "center" });
        mono(ctx, env, GUESS_LABELS[i], r.x + 16 * u, r.y + 36 * u, { size: 26, color: "#F1ECE3" });
        ctx.restore();
      });
      return;
    }

    const entry = fuenfEntryForStep(env);
    const track = data.tracks[entry.track];
    const Rd = 0.4 * Math.min(A.w, A.h);
    const cx = A.x + A.w - Rd - 6 * u;
    const cy = A.y + A.h / 2 + 30 * u;
    const days = data.totals.days_in_year;

    // Disc
    const discA = win(p, 0, 0.15);
    ctx.fillStyle = rgba(colors.ink, 0.06 * discA);
    ctx.beginPath();
    ctx.arc(cx, cy, Rd, 0, Math.PI * 2);
    ctx.fill();

    // Groove: Archimedean spiral drawn along the year
    const ge = win(p, 0, 0.5);
    const upto = Math.floor(days * ge);
    ctx.strokeStyle = rgba(colors.muted, 0.4);
    ctx.lineWidth = 1 * u;
    ctx.beginPath();
    for (let d = 0; d <= upto; d += 0.25) {
      const pt = rillenPoint(d, days, Rd);
      const x = cx + Math.cos(pt.theta) * pt.r;
      const y = cy + Math.sin(pt.theta) * pt.r;
      if (d === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    // Notches
    ctx.strokeStyle = colors.pigSolid(track.pigment);
    ctx.lineWidth = 2 * u;
    ctx.lineCap = "round";
    ctx.beginPath();
    for (let k = 0; k < entry.daily.length; k += 2) {
      const d = entry.daily[k];
      if (d > upto) break;
      const pt = rillenPoint(d, days, Rd);
      const len = rillenNotchLength(entry.daily[k + 1], Rd);
      ctx.moveTo(cx + Math.cos(pt.theta) * pt.r, cy + Math.sin(pt.theta) * pt.r);
      ctx.lineTo(cx + Math.cos(pt.theta) * (pt.r + len), cy + Math.sin(pt.theta) * (pt.r + len));
    }
    ctx.stroke();

    // Cover develops from white
    const ce = EASE.settle(win(p, 0.3, 0.7));
    if (ce > 0) {
      const side = Rd;
      const r = { x: cx - side / 2, y: cy - side / 2, w: side, h: side };
      ctx.save();
      ctx.globalAlpha = Math.min(1, ce * 2);
      drawImageSlot(ctx, env, track.cover, r, "cover", track.pigment);
      ctx.fillStyle = rgba("#FFFFFF", Math.pow(1 - ce, 1.6));
      ctx.fillRect(r.x, r.y, r.w, r.h);
      ctx.restore();
    }

    // Rank numeral lands at 0.7
    const ne = win(p, 0.7, 0.807);
    if (ne > 0) {
      const s = 1.15 - 0.15 * EASE.settle(ne);
      const nx = A.x;
      const ny = A.y + 230 * u;
      ctx.save();
      ctx.globalAlpha = Math.min(1, ne * 3);
      ctx.translate(nx, ny);
      ctx.scale(s, s);
      displayText(ctx, env, `#${entry.rank}`, 0, 0, { size: 240, weight: 300, condensed: true, color: colors.pigText(track.pigment), tracking: -0.04 });
      ctx.restore();
    }
    // Step dots (countdown steps only; the guess board before them has none)
    const countdownSteps = fuenfHasGuess(env.data) ? f.entries.length - 1 : f.entries.length;
    const current = fuenfCountdownIndex(env.data, opts.step);
    for (let i = 0; i < countdownSteps; i++) {
      ctx.fillStyle = i === current ? colors.ink : rgba(colors.muted, 0.4);
      ctx.beginPath();
      ctx.arc(A.x + 8 * u + i * 22 * u, A.y + 290 * u, 5 * u, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
