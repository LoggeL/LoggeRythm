import { EASE, win } from "../timeline";
import { t, tn, type StringKey } from "../strings";
import { fmtDate, fmtInt, yearPhrase } from "../format";
import { line, mono } from "../draw";
import { rgba } from "../color";
import type { PaintEnv } from "../scene";
import { altText, baseCopy, dist, need, type Painter } from "./common";

function band(v: number): StringKey {
  if (v >= 75) return "sternbild.band.milchstrasse";
  if (v >= 50) return "sternbild.band.mehrere";
  if (v >= 25) return "sternbild.band.wenige";
  return "sternbild.band.fixstern";
}

function nodePos(env: PaintEnv, i: number) {
  const n = need(env.data.sternbild, "sternbild").nodes[i];
  return { x: env.A.x + n.x * env.A.w, y: env.A.y + n.y * env.A.h };
}

/** Appear time of each node (old: 0–0.15, new: ignite in discovery order across 0.15–0.5). */
function appearTimes(env: PaintEnv): number[] {
  const s = need(env.data.sternbild, "sternbild");
  const newOnes = s.nodes
    .map((n, i) => ({ n, i }))
    .filter(({ n }) => n.is_new)
    .sort((a, b) => (a.n.discovery_month ?? 13) - (b.n.discovery_month ?? 13) || a.i - b.i);
  const times = s.nodes.map((n, i) => (n.is_new ? 0 : (0.15 * i) / Math.max(1, s.nodes.length)));
  newOnes.forEach(({ i }, k) => {
    times[i] = 0.15 + (0.33 * k) / Math.max(1, newOnes.length);
  });
  return times;
}

export const sternbild: Painter = {
  copy(env) {
    const { data, opts } = env;
    const s = need(data.sternbild, "sternbild");
    const lead = t("sternbild.lead", { new_artists: fmtInt(s.new_artists), year_phrase: yearPhrase(data.edition, data.year) });
    const notes: string[] = [];
    if (s.breakout && !opts.abstrakt) {
      const artist = data.artists[s.breakout.artist].name;
      notes.push(tn("sternbild.breakout", s.breakout.days_to_top10, {
        date: fmtDate(s.breakout.first_local.slice(0, 10), data.year),
        first_track: data.tracks[s.breakout.first_track].title,
        artist,
        days: s.breakout.days_to_top10,
      }));
    }
    notes.push(t("sternbild.vielfalt", { v: s.klangvielfalt, band: t(band(s.klangvielfalt)) }));
    notes.push(t("sternbild.top10", { pct: s.top10_share_pct }));
    if (s.collaborator && !opts.abstrakt && opts.zahlen) {
      notes.push(tn("sternbild.guest", s.collaborator.plays, { name: s.collaborator.name, plays: fmtInt(s.collaborator.plays) }));
    }
    return {
      ...baseCopy("sternbild"),
      eyebrow: t("sternbild.eyebrow"),
      display: opts.zahlen ? fmtInt(s.unique_artists) : null,
      displayAnim: "odometer",
      title: opts.zahlen ? null : t("sternbild.title"),
      lead,
      notes,
      material: t("sternbild.material", { nodes: s.nodes.length, edges: s.edges.length }),
      masse: tn("sternbild.masse", s.constellations.length, { constellations: s.constellations.length }),
      windows: { eyebrow: [0.5, 0.7], display: [0.5, 0.85], title: [0.6, 0.85], lead: [0.8, 1], notes: [0.85, 1], werk: [0.85, 1] },
      alt: altText("sternbild", [t("sternbild.altCount", { n: fmtInt(s.unique_artists) }), lead, ...notes]),
    };
  },
  paint(ctx, env, p) {
    const { data, u, A, colors, opts } = env;
    const s = need(data.sternbild, "sternbild");
    const cx = A.x + A.w / 2;
    const cy = A.y + A.h / 2;
    const ringR = 0.48 * Math.min(A.w, A.h);
    const maxPlays = Math.max(1, ...s.nodes.map((n) => n.plays));
    const maxW = Math.max(1, ...s.edges.map((e) => e.w));
    const times = appearTimes(env);
    const focusNode = opts.focus?.key.startsWith("star-") && p >= 1 ? Number(opts.focus.key.slice(5)) : null;

    // Faint month ring
    const ringA = win(p, 0, 0.15);
    if (ringA > 0) {
      ctx.save();
      ctx.strokeStyle = rgba(colors.muted, 0.12 * ringA);
      ctx.lineWidth = 1 * u;
      ctx.setLineDash([1 * u, 6 * u]);
      ctx.beginPath();
      ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      for (let m = 0; m < 12; m++) {
        const a = (m / 12) * Math.PI * 2 - Math.PI / 2;
        ctx.fillStyle = rgba(colors.muted, 0.3 * ringA);
        ctx.beginPath();
        ctx.arc(cx + Math.cos(a) * ringR, cy + Math.sin(a) * ringR, 1.6 * u, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Edges
    s.edges.forEach((e, i) => {
      const t0 = 0.5 + (0.35 * i) / Math.max(1, s.edges.length);
      const g = win(p, t0, t0 + 0.06);
      if (g <= 0) return;
      const a = nodePos(env, e.a);
      const b = nodePos(env, e.b);
      const dim = focusNode !== null && e.a !== focusNode && e.b !== focusNode ? 0.25 : 1;
      line(ctx, a.x, a.y, a.x + (b.x - a.x) * g, a.y + (b.y - a.y) * g, (0.6 + (1.6 * e.w) / maxW) * u, rgba(colors.muted, 0.45 * dim));
    });

    // Stars
    s.nodes.forEach((n, i) => {
      const t0 = times[i];
      const a = win(p, t0, t0 + (n.is_new ? 0.04 : 0.1));
      if (a <= 0) return;
      const pos = nodePos(env, i);
      const r = (2 + 10 * Math.sqrt(n.plays / maxPlays)) * u;
      const pig = data.artists[n.artist].pigment;
      const color = colors.pigSolid(pig);
      const alpha = (0.35 + 0.65 * n.recency) * a * (focusNode !== null && focusNode !== i ? 0.4 : 1);
      // Comet tail toward the discovery month
      if (n.is_new && n.discovery_month !== null) {
        const ang = ((n.discovery_month - 1) / 12) * Math.PI * 2 - Math.PI / 2;
        const tx = cx + Math.cos(ang) * ringR;
        const ty = cy + Math.sin(ang) * ringR;
        const d = Math.max(1, Math.hypot(tx - pos.x, ty - pos.y));
        const ex = pos.x + ((tx - pos.x) / d) * 40 * u;
        const ey = pos.y + ((ty - pos.y) / d) * 40 * u;
        const grad = ctx.createLinearGradient(pos.x, pos.y, ex, ey);
        grad.addColorStop(0, rgba(color, 0.6 * alpha));
        grad.addColorStop(1, rgba(color, 0));
        ctx.strokeStyle = grad;
        ctx.lineWidth = Math.max(1 * u, r * 0.6);
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(pos.x, pos.y);
        ctx.lineTo(ex, ey);
        ctx.stroke();
      }
      // Ignition flash for new stars
      const flash = n.is_new ? Math.max(0, 1 - win(p, t0, t0 + 0.08)) * a : 0;
      const glowR = r * (2.4 + flash * 3);
      const glow = ctx.createRadialGradient(pos.x, pos.y, 0, pos.x, pos.y, glowR);
      glow.addColorStop(0, rgba(color, 0.35 * alpha + flash * 0.4));
      glow.addColorStop(1, rgba(color, 0));
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, glowR, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = rgba(color, alpha);
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, r, 0, Math.PI * 2);
      ctx.fill();
      if (s.breakout && s.breakout.artist === n.artist) {
        ctx.strokeStyle = rgba(colors.ink, 0.8 * a);
        ctx.lineWidth = 1.2 * u;
        for (const rr of [r + 6 * u, r + 11 * u]) {
          ctx.beginPath();
          ctx.arc(pos.x, pos.y, rr, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      if (focusNode === i) {
        ctx.strokeStyle = colors.ink;
        ctx.lineWidth = 2 * u;
        ctx.beginPath();
        ctx.arc(pos.x, pos.y, r + 8 * u, 0, Math.PI * 2);
        ctx.stroke();
      }
    });

    // Constellation labels
    const la = EASE.settle(win(p, 0.85, 1));
    if (la > 0 && !opts.abstrakt) {
      s.constellations.forEach((c) => {
        const pts = c.members.map((m) => nodePos(env, m));
        const mx = pts.reduce((a, b) => a + b.x, 0) / pts.length;
        const my = Math.min(...pts.map((pt) => pt.y)) - 24 * u;
        const name = data.artists[c.name_artist].name.toUpperCase();
        mono(ctx, env, t("sternbild.constellation", { name }), Math.max(A.x, Math.min(A.x + A.w, mx)), Math.max(A.y + 16 * u, my), {
          size: 17, color: colors.ink, align: "center", alpha: la,
        });
      });
      if (s.breakout) {
        const i = s.nodes.findIndex((n) => n.artist === s.breakout?.artist);
        if (i >= 0) {
          const pos = nodePos(env, i);
          mono(ctx, env, data.artists[s.breakout.artist].name.toUpperCase(), pos.x + 18 * u, pos.y + 5 * u, { size: 16, color: colors.muted, alpha: la });
        }
      }
    }
  },
  hit(env, x, y) {
    const s = need(env.data.sternbild, "sternbild");
    let best = -1;
    let bestD = 26 * env.u;
    s.nodes.forEach((_, i) => {
      const pos = nodePos(env, i);
      const d = dist(x, y, pos.x, pos.y);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    if (best < 0) return null;
    const n = s.nodes[best];
    const strongest = s.edges.filter((e) => e.a === best || e.b === best).sort((a, b) => b.w - a.w)[0];
    const lines = [env.opts.abstrakt ? t("hit.artist") : env.data.artists[n.artist].name];
    if (env.opts.zahlen) lines.push(t("hit.plays", { n: fmtInt(n.plays) }));
    lines.push(t("sternbild.tapFirst", { date: fmtDate(n.first_ever, env.data.year) }));
    if (strongest && !env.opts.abstrakt) {
      const other = strongest.a === best ? strongest.b : strongest.a;
      lines.push(t("sternbild.tapNeighbour", { name: env.data.artists[s.nodes[other].artist].name }));
    }
    const pos = nodePos(env, best);
    return { key: `star-${best}`, lines, x: pos.x, y: pos.y };
  },
};
