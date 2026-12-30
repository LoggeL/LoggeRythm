"use client";

import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from "react";
import type { KaraokePitchData } from "@/types";
import { useStrings } from "@/hooks/useStrings";
import { PitchCoach } from "@/lib/karaoke/pitchCoach";
import {
  createOctaveDisplayState,
  midiToNoteName,
  resolveDisplayOctaveMidi,
  resolveNoteRapFlags,
  type KaraokeScorer,
  type OctaveDisplayState,
  type PitchComparison,
} from "@/lib/karaoke/scoring";
import { pitchHighwayStrings } from "./pitchHighwayStrings";
import styles from "./karaoke.module.css";
import coachStyles from "./PitchHighway.module.css";

/** `--accent` for the canvas, which cannot read CSS variables without a style lookup per frame. */
const SIGNAL = "#d6ff4b";
const SIGNAL_RGB = "214, 255, 75";

export interface PitchHighwayFrame {
  timeSec: number;
  compensatedTimeSec: number;
  playing: boolean;
  micActive: boolean;
  sungMidi: number | null;
  activeNoteIndex: number;
  comparison: PitchComparison | null;
  hitNow: boolean;
  goldenNow: boolean;
  rapNow: boolean;
  octaveTolerant: boolean;
  combo: number;
  multiplier: number;
  notesHit: number;
  goldenHits: number;
}

export interface PitchHighwayHandle {
  renderFrame: (frame: PitchHighwayFrame, scorer: KaraokeScorer) => void;
  resetVisualHistory: () => void;
}

interface RibbonPoint {
  t: number;
  midi: number | null;
  hit: boolean;
  golden: boolean;
  rap: boolean;
}

interface HitParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  gold: boolean;
  rap: boolean;
}

interface FloatingCallout {
  text: string;
  x: number;
  y: number;
  vy: number;
  life: number;
  maxLife: number;
  color: string;
  gold: boolean;
  scale: number;
}

const LOOKBEHIND_SEC = 1.6;
const LOOKAHEAD_SEC = 4.6;
const TOTAL_WINDOW_SEC = LOOKBEHIND_SEC + LOOKAHEAD_SEC;
const PLAYHEAD_RATIO = LOOKBEHIND_SEC / TOTAL_WINDOW_SEC; // ~25.8%
const MAX_RIBBON_POINTS = 220;
const PARTICLE_POOL_SIZE = 96;
const CALLOUT_POOL_SIZE = 10;
const COUNTDOWN_MIN_GAP_SEC = 2.5;
const COUNTDOWN_WINDOW_SEC = 3.0;

function updateLabel(node: HTMLSpanElement | null, label: string) {
  if (node && node.textContent !== label) node.textContent = label;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

/**
 * 60fps SingStar-style Canvas Pitch Highway driven imperatively via `ref.renderFrame`.
 * Never triggers React re-renders during playback.
 */
const PitchHighway = forwardRef<PitchHighwayHandle, { pitch: KaraokePitchData }>(
  function PitchHighway({ pitch }, ref) {
    const s = useStrings(pitchHighwayStrings);
    const containerRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const pitchRef = useRef(pitch);
    const coachRef = useRef(new PitchCoach());
    const targetRef = useRef<HTMLSpanElement>(null);
    const cueRef = useRef<HTMLSpanElement>(null);
    const detailRef = useRef<HTMLSpanElement>(null);
    const reduceMotionRef = useRef(false);

    const rapFlags = useMemo(() => resolveNoteRapFlags(pitch.notes), [pitch.notes]);
    const hasRapNotes = useMemo(() => rapFlags.some(Boolean), [rapFlags]);
    const rapPhraseStarts = useMemo(() => {
      const notes = pitch.notes;
      const flags = new Uint8Array(notes.length);
      for (let i = 0; i < notes.length; i += 1) {
        if (!rapFlags[i]) continue;
        if (i === 0 || !rapFlags[i - 1] || notes[i].start - notes[i - 1].end > 1.5) {
          flags[i] = 1;
        }
      }
      return flags;
    }, [pitch.notes, rapFlags]);
    const rapFlagsRef = useRef(rapFlags);
    const rapPhraseStartsRef = useRef(rapPhraseStarts);

    const sizeRef = useRef({ width: 800, height: 220, dpr: 1 });
    const viewRangeRef = useRef({
      minMidi: Math.min(pitch.min_midi - 2, pitch.median_midi - 7),
      maxMidi: Math.max(pitch.max_midi + 2, pitch.median_midi + 7),
    });
    const lastDrawMsRef = useRef(0);
    const ribbonRef = useRef<RibbonPoint[]>([]);
    const displayOctaveShiftRef = useRef<OctaveDisplayState>(createOctaveDisplayState());
    const particlesRef = useRef<HitParticle[]>(
      Array.from({ length: PARTICLE_POOL_SIZE }, () => ({
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        life: 0,
        maxLife: 1,
        size: 2,
        gold: false,
        rap: false,
      })),
    );
    const particleCursorRef = useRef(0);
    const calloutsRef = useRef<FloatingCallout[]>(
      Array.from({ length: CALLOUT_POOL_SIZE }, () => ({
        text: "",
        x: 0,
        y: 0,
        vy: 0,
        life: 0,
        maxLife: 1,
        color: SIGNAL,
        gold: false,
        scale: 1,
      })),
    );
    const calloutCursorRef = useRef(0);
    const lastProgressRef = useRef({
      notesHit: 0,
      goldenHits: 0,
      multiplier: 1,
      lastActiveNoteIndex: -1,
    });

    useEffect(() => {
      pitchRef.current = pitch;
      rapFlagsRef.current = rapFlags;
      rapPhraseStartsRef.current = rapPhraseStarts;
      viewRangeRef.current = {
        minMidi: Math.min(pitch.min_midi - 2, pitch.median_midi - 7),
        maxMidi: Math.max(pitch.max_midi + 2, pitch.median_midi + 7),
      };
      coachRef.current.reset();
      ribbonRef.current = [];
      displayOctaveShiftRef.current = createOctaveDisplayState();
      for (const p of particlesRef.current) p.life = 0;
      for (const c of calloutsRef.current) c.life = 0;
      lastProgressRef.current = {
        notesHit: 0,
        goldenHits: 0,
        multiplier: 1,
        lastActiveNoteIndex: -1,
      };
    }, [pitch, rapFlags, rapPhraseStarts]);

    useEffect(() => {
      const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
      const sync = () => {
        reduceMotionRef.current = preference.matches;
        if (preference.matches) {
          for (const p of particlesRef.current) p.life = 0;
          for (const c of calloutsRef.current) c.life = 0;
        }
      };
      sync();
      preference.addEventListener("change", sync);
      return () => preference.removeEventListener("change", sync);
    }, []);

    // Track canvas size cleanly with DPR scaling via ResizeObserver.
    useEffect(() => {
      const container = containerRef.current;
      const canvas = canvasRef.current;
      if (!container || !canvas) return;

      const updateSize = () => {
        const rect = container.getBoundingClientRect();
        const width = Math.max(1, Math.floor(rect.width));
        const height = Math.max(1, Math.floor(rect.height));
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        sizeRef.current = { width, height, dpr };
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
      };

      updateSize();
      const observer = new ResizeObserver(updateSize);
      observer.observe(container);
      return () => observer.disconnect();
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        resetVisualHistory() {
          coachRef.current.reset();
          ribbonRef.current = [];
          displayOctaveShiftRef.current = createOctaveDisplayState();
          for (const p of particlesRef.current) p.life = 0;
          for (const c of calloutsRef.current) c.life = 0;
          lastProgressRef.current = {
            notesHit: 0,
            goldenHits: 0,
            multiplier: 1,
            lastActiveNoteIndex: -1,
          };
        },
        renderFrame(frame: PitchHighwayFrame, scorer: KaraokeScorer) {
          const canvas = canvasRef.current;
          if (!canvas) return;
          const ctx = canvas.getContext("2d");
          if (!ctx) return;

          const { width, height, dpr } = sizeRef.current;
          const nowMs = performance.now();
          const dt =
            lastDrawMsRef.current > 0
              ? Math.min(0.05, Math.max(0.001, (nowMs - lastDrawMsRef.current) / 1000))
              : 1 / 60;
          lastDrawMsRef.current = nowMs;

          const data = pitchRef.current;
          const notes = data.notes;
          const reduceMotion = reduceMotionRef.current;
          const t = frame.timeSec;
          // On phones, show a shorter stretch of music so quick notes stay
          // legible. The playhead stays at the same relative position.
          const windowScale = Math.max(0.6, Math.min(1, width / 575));
          const windowStart = t - LOOKBEHIND_SEC * windowScale;
          const windowEnd = t + LOOKAHEAD_SEC * windowScale;
          const playheadX = width * PLAYHEAD_RATIO;

          const spawnParticleBurst = (
            cx: number,
            cy: number,
            count: number,
            gold: boolean,
            rap = false,
          ) => {
            const pool = particlesRef.current;
            for (let k = 0; k < count; k += 1) {
              const p = pool[particleCursorRef.current];
              particleCursorRef.current = (particleCursorRef.current + 1) % PARTICLE_POOL_SIZE;
              const angle = (Math.random() - 0.5) * Math.PI * 1.6;
              const speed = 42 + Math.random() * 115;
              p.x = cx + (Math.random() - 0.5) * 6;
              p.y = cy + (Math.random() - 0.5) * 8;
              p.vx = Math.cos(angle) * speed * (Math.random() < 0.7 ? -1 : 0.6);
              p.vy = Math.sin(angle) * speed * 0.85 - 18;
              p.maxLife = 0.34 + Math.random() * 0.38;
              p.life = p.maxLife;
              p.size = gold ? 2.8 + Math.random() * 2.1 : 2.1 + Math.random() * 1.6;
              p.gold = gold;
              p.rap = rap;
            }
          };

          const spawnCallout = (
            text: string,
            cx: number,
            cy: number,
            color: string,
            gold: boolean,
            scale = 1,
          ) => {
            const pool = calloutsRef.current;
            const c = pool[calloutCursorRef.current];
            calloutCursorRef.current = (calloutCursorRef.current + 1) % CALLOUT_POOL_SIZE;
            c.text = text;
            c.x = cx;
            c.y = cy;
            c.vy = -34;
            c.maxLife = gold ? 1.15 : 0.92;
            c.life = c.maxLife;
            c.color = color;
            c.gold = gold;
            c.scale = scale;
          };

          // 1. Dynamically smooth visible MIDI pitch range around upcoming notes.
          let localMin = Infinity;
          let localMax = -Infinity;
          let nearestAnchorMidi = data.median_midi || 60;
          let nearestDist = Infinity;
          let nextIdx = -1;
          const scoringTime = frame.playing && frame.micActive ? frame.compensatedTimeSec : t;

          for (let i = 0; i < notes.length; i += 1) {
            const note = notes[i];
            if (note.end < t - 1.5) continue;
            if (nextIdx < 0 && note.start > scoringTime) nextIdx = i;
            if (note.start > t + 6.5) break;
            if (note.midi < localMin) localMin = note.midi;
            if (note.midi > localMax) localMax = note.midi;

            const dist =
              t >= note.start && t <= note.end
                ? 0
                : Math.min(Math.abs(t - note.start), Math.abs(t - note.end));
            if (dist < nearestDist) {
              nearestDist = dist;
              nearestAnchorMidi = note.midi;
            }
          }

          // Keep the vocal target readable even during a long instrumental intro.
          const coach = coachRef.current;
          coach.update(frame, nowMs);
          const preview = frame.activeNoteIndex < 0;
          const targetIndex = preview ? nextIdx : frame.activeNoteIndex;
          const target = notes[targetIndex];
          const waiting = preview && target && target.start - t > 0.6;
          let targetLabel: string;
          if (target) {
            const noteName = rapFlagsRef.current[targetIndex] ? "Rap" : midiToNoteName(target.midi);
            targetLabel = waiting ? pitchHighwayStrings.upcoming(noteName) : pitchHighwayStrings.target(noteName);
          } else if (targetIndex === -1) {
            targetLabel = notes.length ? pitchHighwayStrings.noMoreNotes : pitchHighwayStrings.noNotes;
          } else {
            throw new RangeError(`Karaoke target note ${targetIndex} is missing from the pitch data.`);
          }
          updateLabel(targetRef.current, targetLabel);
          updateLabel(cueRef.current, pitchHighwayStrings.cues[coach.cue]);
          updateLabel(detailRef.current, waiting ? pitchHighwayStrings.startsIn(Math.ceil(target.start - t)) : coach.distance);
          if (cueRef.current && cueRef.current.dataset.cue !== coach.cue) {
            cueRef.current.dataset.cue = coach.cue;
          }

          let targetMin = Number.isFinite(localMin) ? localMin - 3 : data.min_midi - 2;
          let targetMax = Number.isFinite(localMax) ? localMax + 3 : data.max_midi + 2;
          const minSpan = 14;
          if (targetMax - targetMin < minSpan) {
            const mid = 0.5 * (targetMin + targetMax);
            targetMin = mid - minSpan * 0.5;
            targetMax = mid + minSpan * 0.5;
          }

          const smooth = 1 - Math.exp(-dt * 4.5);
          viewRangeRef.current.minMidi += (targetMin - viewRangeRef.current.minMidi) * smooth;
          viewRangeRef.current.maxMidi += (targetMax - viewRangeRef.current.maxMidi) * smooth;

          const minMidi = viewRangeRef.current.minMidi;
          const maxMidi = viewRangeRef.current.maxMidi;
          const padTop = Math.min(22, height * 0.17);
          const padBottom = Math.min(26, height * 0.2);
          const usableH = height - padTop - padBottom;
          const spanMidi = Math.max(8, maxMidi - minMidi);

          const midiToY = (midi: number) =>
            padTop + (1 - (midi - minMidi) / spanMidi) * usableH;
          const timeToX = (sec: number) =>
            playheadX + ((sec - t) / (TOTAL_WINDOW_SEC * windowScale)) * width;

          // Detect newly completed notes / Golden Notes / combo tier-ups for floating callouts.
          const progress = lastProgressRef.current;
          if (!reduceMotion && frame.playing && frame.micActive) {
            const noteIndexForY =
              progress.lastActiveNoteIndex >= 0 && progress.lastActiveNoteIndex < notes.length
                ? progress.lastActiveNoteIndex
                : frame.activeNoteIndex;
            const calloutY =
              noteIndexForY >= 0 && noteIndexForY < notes.length
                ? Math.max(padTop + 20, Math.min(height - padBottom - 16, midiToY(notes[noteIndexForY].midi) - 18))
                : height * 0.38;

            if (frame.goldenHits > progress.goldenHits) {
              spawnCallout(pitchHighwayStrings.goldenHit, playheadX + 10, calloutY, "#ffd166", true, 1.15);
              spawnParticleBurst(playheadX, calloutY + 14, 14, true);
            } else if (frame.multiplier > progress.multiplier && frame.multiplier >= 2) {
              spawnCallout(
                pitchHighwayStrings.combo(frame.multiplier),
                playheadX + 10,
                calloutY,
                SIGNAL,
                false,
                1.12,
              );
              spawnParticleBurst(playheadX, calloutY + 14, 10, false);
            } else if (frame.notesHit > progress.notesHit) {
              const completedIdx = progress.lastActiveNoteIndex;
              const completedCov =
                completedIdx >= 0 ? scorer.getNoteCoverage(completedIdx) : 0.7;
              const completedRap = completedIdx >= 0 && rapFlagsRef.current[completedIdx] === true;
              if (completedRap) {
                if (completedCov >= 0.85) {
                  spawnCallout(pitchHighwayStrings.rapGreat, playheadX + 8, calloutY, "#7dd3fc", false, 0.98);
                } else {
                  spawnCallout(pitchHighwayStrings.rapGood, playheadX + 8, calloutY, "#6fe0a8", false, 0.92);
                }
              } else if (completedCov >= 0.85) {
                spawnCallout(pitchHighwayStrings.great, playheadX + 8, calloutY, SIGNAL, false, 1.0);
              } else {
                spawnCallout(pitchHighwayStrings.good, playheadX + 8, calloutY, "#6fe0a8", false, 0.94);
              }
            }
          }
          progress.notesHit = frame.notesHit;
          progress.goldenHits = frame.goldenHits;
          progress.multiplier = frame.multiplier;
          if (frame.activeNoteIndex >= 0) {
            progress.lastActiveNoteIndex = frame.activeNoteIndex;
          }

          ctx.save();
          ctx.scale(dpr, dpr);
          ctx.clearRect(0, 0, width, height);

          // 2. Musical staff grid + note labels on left margin.
          const firstMidi = Math.ceil(minMidi);
          const lastMidi = Math.floor(maxMidi);
          ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.textBaseline = "middle";
          ctx.textAlign = "left";

          for (let m = firstMidi; m <= lastMidi; m += 1) {
            const pc = ((m % 12) + 12) % 12;
            const isC = pc === 0;
            const isGuide = pc === 0 || pc === 4 || pc === 7; // C, E, G triad grid
            if (!isGuide) continue;
            const y = midiToY(m);
            ctx.strokeStyle = isC ? "rgba(244, 240, 230, 0.11)" : "rgba(244, 240, 230, 0.045)";
            ctx.lineWidth = isC ? 1.2 : 1;
            ctx.beginPath();
            ctx.moveTo(34, y);
            ctx.lineTo(width, y);
            ctx.stroke();

            if (isC || pc === 7) {
              ctx.fillStyle = isC ? "rgba(244, 240, 230, 0.45)" : "rgba(244, 240, 230, 0.24)";
              ctx.fillText(midiToNoteName(m), 6, y);
            }
          }

          // Leave the pitch scale readable as notes scroll past it.
          ctx.beginPath();
          ctx.rect(25, 0, Math.max(0, width - 25), height);
          ctx.clip();

          // 3. Subtle reference vocal pitch contour trace behind bars.
          const hopSec = Math.max(0.01, (data.hop_ms || 40) / 1000);
          const contour = data.contour_midi;
          if (contour.length > 0) {
            const startIdx = Math.max(0, Math.floor(windowStart / hopSec));
            const endIdx = Math.min(contour.length - 1, Math.ceil(windowEnd / hopSec));
            ctx.strokeStyle = "rgba(244, 240, 230, 0.14)";
            ctx.lineWidth = 1.6;
            ctx.lineCap = "round";
            ctx.lineJoin = "round";
            ctx.beginPath();
            let inSegment = false;
            for (let i = startIdx; i <= endIdx; i += 1) {
              const val = contour[i];
              if (val === null || !Number.isFinite(val)) {
                inSegment = false;
                continue;
              }
              const x = timeToX(i * hopSec);
              const y = midiToY(val);
              if (!inSegment) {
                ctx.moveTo(x, y);
                inSegment = true;
              } else {
                ctx.lineTo(x, y);
              }
            }
            ctx.stroke();
          }

          // 4. SingStar Note Bars + Golden Shimmer + Progressive Lime Hit Fill.
          const barHeight = Math.max(10, Math.min(19, (usableH / spanMidi) * 0.96));
          const halfBar = barHeight * 0.5;
          let lastLabelRight = -Infinity;
          ctx.font = '600 11px system-ui, -apple-system, sans-serif';
          ctx.textBaseline = "top";
          ctx.textAlign = "left";

          for (let i = 0; i < notes.length; i += 1) {
            const note = notes[i];
            if (note.end < windowStart) continue;
            if (note.start > windowEnd) break;

            const x1 = timeToX(note.start);
            const x2 = timeToX(note.end);
            const barW = Math.max(6, x2 - x1);
            const y = midiToY(note.midi) - halfBar;
            const isActive = i === frame.activeNoteIndex;
            const isRap = rapFlagsRef.current[i] === true;
            const isGolden = !isRap && note.golden;
            const coverage = scorer.getNoteCoverage(i);

            // Base pill body with rich studio contrast (Melodic, Golden, or SingStar Rap rhythm rail)
            drawRoundedRect(ctx, x1, y, barW, barHeight, isRap ? Math.min(4, halfBar) : halfBar);
            if (isRap) {
              ctx.save();
              if (isActive) {
                ctx.shadowColor = "rgba(125, 211, 252, 0.45)";
                ctx.shadowBlur = 10;
              }
              ctx.fillStyle = isActive
                ? "rgba(125, 211, 252, 0.24)"
                : "rgba(125, 211, 252, 0.12)";
              ctx.fill();

              // Diagonal rhythmic hatch stripes inside rap bars so verses read instantly at a glance
              ctx.save();
              drawRoundedRect(ctx, x1, y, barW, barHeight, Math.min(4, halfBar));
              ctx.clip();
              ctx.strokeStyle = isActive
                ? "rgba(186, 230, 253, 0.34)"
                : "rgba(125, 211, 252, 0.2)";
              ctx.lineWidth = 1.1;
              ctx.beginPath();
              for (let sx = x1 - barHeight; sx < x1 + barW + barHeight; sx += 7) {
                ctx.moveTo(sx, y + barHeight);
                ctx.lineTo(sx + barHeight * 0.75, y);
              }
              ctx.stroke();
              ctx.restore();

              ctx.setLineDash([4, 2.5]);
              ctx.strokeStyle = isActive ? "#bae6fd" : "rgba(125, 211, 252, 0.56)";
              ctx.lineWidth = isActive ? 1.65 : 1.1;
              ctx.stroke();
              ctx.setLineDash([]);
              ctx.restore();

              // Phrase-start "RAP" micro-badge above the first bar of a rap passage
              if (rapPhraseStartsRef.current[i] === 1 && x1 > 34 && x1 < width - 28) {
                const badgeY = Math.max(4, y - 16);
                ctx.save();
                drawRoundedRect(ctx, x1, badgeY, 27, 13, 3.5);
                ctx.fillStyle = "rgba(15, 14, 17, 0.9)";
                ctx.fill();
                ctx.strokeStyle = "rgba(125, 211, 252, 0.65)";
                ctx.lineWidth = 1;
                ctx.stroke();
                ctx.font = '800 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
                ctx.fillStyle = "#7dd3fc";
                ctx.textBaseline = "middle";
                ctx.textAlign = "center";
                ctx.fillText("RAP", x1 + 13.5, badgeY + 6.8);
                ctx.restore();
                ctx.font = '600 11px system-ui, -apple-system, sans-serif';
                ctx.textBaseline = "top";
                ctx.textAlign = "left";
              }
            } else if (isGolden) {
              ctx.save();
              if (isActive) {
                ctx.shadowColor = "rgba(255, 209, 102, 0.5)";
                ctx.shadowBlur = 12;
              }
              ctx.fillStyle = isActive
                ? "rgba(255, 209, 102, 0.30)"
                : "rgba(255, 209, 102, 0.22)";
              ctx.fill();
              ctx.strokeStyle = isActive ? "#ffe38e" : "rgba(255, 209, 102, 0.78)";
              ctx.lineWidth = isActive ? 2 : 1.35;
              ctx.stroke();
              ctx.restore();

              if (!reduceMotion && frame.playing) {
                const shimmerPhase = ((nowMs * 0.0014 + i * 0.37) % 1.4) - 0.2;
                const sx = x1 + shimmerPhase * barW;
                ctx.save();
                drawRoundedRect(ctx, x1, y, barW, barHeight, halfBar);
                ctx.clip();
                const grad = ctx.createLinearGradient(sx - 20, y, sx + 20, y + barHeight);
                grad.addColorStop(0, "rgba(255, 243, 176, 0)");
                grad.addColorStop(0.5, "rgba(255, 248, 204, 0.52)");
                grad.addColorStop(1, "rgba(255, 243, 176, 0)");
                ctx.fillStyle = grad;
                ctx.fillRect(x1, y, barW, barHeight);
                ctx.restore();
              }
            } else {
              ctx.save();
              if (isActive) {
                ctx.shadowColor = "rgba(244, 240, 230, 0.25)";
                ctx.shadowBlur = 10;
              }
              ctx.fillStyle = isActive
                ? "rgba(244, 240, 230, 0.24)"
                : "rgba(244, 240, 230, 0.10)";
              ctx.fill();
              ctx.strokeStyle = isActive
                ? "rgba(244, 240, 230, 0.78)"
                : "rgba(244, 240, 230, 0.28)";
              ctx.lineWidth = isActive ? 1.6 : 1;
              ctx.stroke();
              ctx.restore();
            }

            // Progressive lime / gold / cyan-flow hit fill
            if (coverage > 0.01) {
              const playedFrac = Math.max(
                0,
                Math.min(1, (t - note.start) / Math.max(0.01, note.end - note.start)),
              );
              const fillRatio = Math.min(
                1,
                Math.max(coverage, isActive && frame.hitNow ? playedFrac * coverage : coverage),
              );
              const fillW = Math.max(barHeight * 0.5, barW * fillRatio);
              ctx.save();
              drawRoundedRect(ctx, x1, y, barW, barHeight, isRap ? Math.min(4, halfBar) : halfBar);
              ctx.clip();
              const fillGrad = ctx.createLinearGradient(x1, y, x1 + fillW, y);
              if (isRap) {
                fillGrad.addColorStop(0, "#38bdf8");
                fillGrad.addColorStop(1, "#6fe0a8");
              } else if (isGolden) {
                fillGrad.addColorStop(0, "#ffd166");
                fillGrad.addColorStop(1, "#fff3b8");
              } else {
                fillGrad.addColorStop(0, "#6fe0a8");
                fillGrad.addColorStop(1, SIGNAL);
              }
              ctx.fillStyle = fillGrad;
              ctx.fillRect(x1, y, fillW, barHeight);
              // Crisp specular top sheen inside filled bar
              ctx.fillStyle = "rgba(255, 255, 255, 0.22)";
              ctx.fillRect(x1, y + 1, fillW, Math.max(2, barHeight * 0.22));
              ctx.restore();

              if (isActive && frame.hitNow) {
                ctx.save();
                ctx.shadowColor = isRap
                  ? "rgba(125, 211, 252, 0.88)"
                  : isGolden
                    ? "rgba(255, 209, 102, 0.9)"
                    : `rgba(${SIGNAL_RGB}, 0.88)`;
                ctx.shadowBlur = 16;
                drawRoundedRect(ctx, x1, y, barW, barHeight, isRap ? Math.min(4, halfBar) : halfBar);
                ctx.strokeStyle = isRap ? "#bae6fd" : isGolden ? "#fff1a8" : "#e3ff7d";
                ctx.lineWidth = 1.7;
                ctx.stroke();
                ctx.restore();
              }
            }

            // Subtle syllable/word text under bar
            if (note.text && x1 + 4 > lastLabelRight && x1 > 30 && x1 < width - 20) {
              const label = isGolden ? `★ ${note.text}` : note.text;
              const textW = ctx.measureText(label).width;
              // The full line is shown in the lyrics panel. Skip a secondary
              // label when it would run into another bar or the right edge.
              const nextX = i + 1 < notes.length ? timeToX(notes[i + 1].start) : width;
              if (x1 + textW + 4 > Math.min(nextX, width)) continue;
              ctx.fillStyle = isRap
                ? isActive
                  ? "rgba(186, 230, 253, 0.96)"
                  : "rgba(125, 211, 252, 0.65)"
                : isGolden
                  ? "rgba(255, 209, 102, 0.88)"
                  : isActive
                    ? "rgba(244, 240, 230, 0.96)"
                    : "rgba(244, 240, 230, 0.48)";
              ctx.fillText(label, x1 + 2, y + barHeight + 3);
              lastLabelRight = x1 + textW + 10;
            }
          }

          // 5. Playhead glowing beam + pulsing Combo Streak Aura (when combo >= 3)
          const streakHot = frame.playing && frame.combo >= 3;
          const streakPulse = streakHot && !reduceMotion ? 0.5 + 0.5 * Math.sin(nowMs * 0.008) : 0;
          const beamHalfW = streakHot ? 36 + frame.multiplier * 4 : 28;
          const beamGrad = ctx.createLinearGradient(
            playheadX - beamHalfW,
            0,
            playheadX + beamHalfW,
            0,
          );
          const auraRgb =
            frame.hitNow && frame.rapNow
              ? "125, 211, 252"
              : frame.hitNow && frame.goldenNow
                ? "255, 209, 102"
                : SIGNAL_RGB;
          const centerAlpha = streakHot
            ? (frame.hitNow ? 0.24 : 0.14) + streakPulse * 0.08
            : frame.hitNow
              ? 0.18
              : 0.08;
          beamGrad.addColorStop(0, `rgba(${auraRgb}, 0)`);
          beamGrad.addColorStop(0.5, `rgba(${auraRgb}, ${centerAlpha.toFixed(3)})`);
          beamGrad.addColorStop(1, `rgba(${auraRgb}, 0)`);
          ctx.fillStyle = beamGrad;
          ctx.fillRect(playheadX - beamHalfW, 0, beamHalfW * 2, height);

          const playheadColor =
            frame.hitNow && frame.rapNow
              ? "#7dd3fc"
              : frame.hitNow && frame.goldenNow
                ? "#ffd166"
                : SIGNAL;
          ctx.strokeStyle = playheadColor;
          ctx.lineWidth = streakHot ? 2.4 : 2;
          ctx.beginPath();
          ctx.moveTo(playheadX, 0);
          ctx.lineTo(playheadX, height);
          ctx.stroke();

          // Top playhead diamond marker
          ctx.fillStyle = playheadColor;
          ctx.beginPath();
          ctx.moveTo(playheadX, 2);
          ctx.lineTo(playheadX + 5, 8);
          ctx.lineTo(playheadX, 14);
          ctx.lineTo(playheadX - 5, 8);
          ctx.closePath();
          ctx.fill();

          // 5b. Phrase Lead-in Countdown (`3 · 2 · 1`) before a vocal phrase after >= 2.5s gap
          if (frame.playing && notes.length > 0 && frame.activeNoteIndex < 0) {
            if (nextIdx >= 0) {
              const nextNote = notes[nextIdx];
              const prevEnd = nextIdx > 0 ? notes[nextIdx - 1].end : 0;
              const gap = nextNote.start - prevEnd;
              const remaining = nextNote.start - t;
              if (
                gap >= COUNTDOWN_MIN_GAP_SEC &&
                remaining > 0.02 &&
                remaining <= COUNTDOWN_WINDOW_SEC
              ) {
                const beatNum = Math.max(1, Math.min(3, Math.ceil(remaining)));
                const beatProgress = 1 - (remaining - Math.floor(remaining)); // 0 -> 1 each second
                const cx = Math.min(width - 42, playheadX + 36);
                const cy = Math.max(
                  padTop + 28,
                  Math.min(height - padBottom - 28, midiToY(nextNote.midi)),
                );

                // Expanding lime pulse ring synced to the beat
                ctx.save();
                if (!reduceMotion) {
                  const ringR = 17 + beatProgress * 18;
                  const ringAlpha = Math.max(0, 0.72 * (1 - beatProgress));
                  ctx.strokeStyle = `rgba(${SIGNAL_RGB}, ${ringAlpha.toFixed(3)})`;
                  ctx.lineWidth = 2.2;
                  ctx.beginPath();
                  ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
                  ctx.stroke();
                }

                // Dark studio disc with lime halo
                ctx.shadowColor = `rgba(${SIGNAL_RGB}, 0.55)`;
                ctx.shadowBlur = 14;
                ctx.fillStyle = "rgba(15, 14, 17, 0.92)";
                ctx.beginPath();
                ctx.arc(cx, cy, 17, 0, Math.PI * 2);
                ctx.fill();
                ctx.strokeStyle = SIGNAL;
                ctx.lineWidth = 1.8;
                ctx.stroke();

                // Crisp countdown digit
                ctx.shadowBlur = 0;
                ctx.fillStyle = SIGNAL;
                ctx.font = '800 17px ui-monospace, SFMono-Regular, Menlo, monospace';
                ctx.textAlign = "center";
                ctx.textBaseline = "middle";
                ctx.fillText(String(beatNum), cx, cy + 0.5);

                // Subtle label underneath
                ctx.fillStyle = "rgba(244, 240, 230, 0.72)";
                ctx.font = '700 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
                ctx.fillText(pitchHighwayStrings.countIn, cx, cy + 25);
                ctx.restore();
              }
            }
          }

          // 6. Live Sung Pitch Ribbon (persistent hysteresis octave shift when octaveTolerant is ON)
          const ribbon = ribbonRef.current;
          const activeTargetMidi =
            frame.activeNoteIndex >= 0 ? notes[frame.activeNoteIndex].midi : nearestAnchorMidi;

          const displaySungMidi = resolveDisplayOctaveMidi(
            displayOctaveShiftRef.current,
            frame.micActive ? frame.sungMidi : null,
            activeTargetMidi,
            data.median_midi || nearestAnchorMidi,
            nowMs / 1000,
            frame.octaveTolerant,
          );

          if (frame.playing) {
            ribbon.push({
              t,
              midi: displaySungMidi,
              hit: frame.hitNow,
              golden: frame.goldenNow,
              rap: frame.rapNow,
            });
            while (
              ribbon.length > MAX_RIBBON_POINTS ||
              (ribbon.length > 0 && ribbon[0].t < windowStart - 0.2)
            ) {
              ribbon.shift();
            }
          }

          if (ribbon.length > 1) {
            ctx.lineCap = "round";
            ctx.lineJoin = "round";
            for (let i = 1; i < ribbon.length; i += 1) {
              const prev = ribbon[i - 1];
              const cur = ribbon[i];
              if (prev.midi === null || cur.midi === null) continue;
              if (cur.t - prev.t > 0.14 || Math.abs(cur.midi - prev.midi) > 7) continue;
              const x0 = timeToX(prev.t);
              const x1 = timeToX(cur.t);
              const y0 = midiToY(prev.midi);
              const y1 = midiToY(cur.midi);
              const age = Math.max(0, Math.min(1, (cur.t - windowStart) / (LOOKBEHIND_SEC * windowScale)));

              ctx.strokeStyle = cur.hit
                ? cur.rap
                  ? `rgba(125, 211, 252, ${0.28 + age * 0.72})`
                  : cur.golden
                    ? `rgba(255, 209, 102, ${0.28 + age * 0.72})`
                    : `rgba(${SIGNAL_RGB}, ${0.28 + age * 0.72})`
                : `rgba(244, 240, 230, ${0.18 + age * 0.55})`;
              ctx.lineWidth = cur.hit ? 4.2 : 2.8;
              ctx.beginPath();
              ctx.moveTo(x0, y0);
              ctx.lineTo(x1, y1);
              ctx.stroke();
            }
          }

          // 7. Live singer cursor dot + sharp/flat directional cue
          if (displaySungMidi !== null) {
            const cursorY = Math.max(
              padTop,
              Math.min(height - padBottom, midiToY(displaySungMidi)),
            );
            const dotColor = frame.hitNow
              ? frame.rapNow
                ? "#7dd3fc"
                : frame.goldenNow
                  ? "#ffd166"
                  : SIGNAL
              : !frame.rapNow && frame.comparison && frame.comparison.quality === "miss"
                ? "#ff7a6b"
                : "#f4f0e6";

            ctx.save();
            ctx.shadowColor = dotColor;
            ctx.shadowBlur = frame.hitNow ? 18 : 10;
            ctx.fillStyle = dotColor;
            ctx.beginPath();
            ctx.arc(playheadX, cursorY, frame.hitNow ? 6.5 : 5, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = "#0f0e11";
            ctx.lineWidth = 1.8;
            ctx.stroke();
            ctx.restore();

            // Subtle directional arrow when slightly off-pitch on a melodic note (never on Rap notes)
            if (coach.cue === "lower" || coach.cue === "higher") {
              ctx.font = '700 11px ui-monospace, SFMono-Regular, Menlo, monospace';
              ctx.fillStyle = "#ffd166";
              ctx.textAlign = "left";
              ctx.textBaseline = "middle";
              ctx.fillText(coach.cue === "lower" ? "▼" : "▲", playheadX + 12, cursorY);
            }

            // Spawn crisp hit particles from playhead contact point
            if (!reduceMotion && frame.playing && frame.hitNow && Math.random() < 0.6) {
              const pool = particlesRef.current;
              const p = pool[particleCursorRef.current];
              particleCursorRef.current = (particleCursorRef.current + 1) % PARTICLE_POOL_SIZE;
              const angle = (Math.random() - 0.5) * Math.PI * 1.1;
              const speed = 35 + Math.random() * 85;
              p.x = playheadX;
              p.y = cursorY + (Math.random() - 0.5) * 6;
              p.vx = -Math.abs(Math.cos(angle) * speed) * 0.85;
              p.vy = Math.sin(angle) * speed * 0.7;
              p.maxLife = 0.28 + Math.random() * 0.34;
              p.life = p.maxLife;
              p.size = frame.goldenNow
                ? 2.8 + Math.random() * 1.8
                : 2 + Math.random() * 1.5;
              p.gold = frame.goldenNow;
              p.rap = frame.rapNow;
            }
          }

          // 8. Update & draw hit spark particles
          const particles = particlesRef.current;
          for (let i = 0; i < particles.length; i += 1) {
            const p = particles[i];
            if (p.life <= 0) continue;
            p.life -= dt;
            if (p.life <= 0) continue;
            p.x += p.vx * dt;
            p.y += p.vy * dt;
            p.vy += 40 * dt;
            const alpha = Math.max(0, p.life / p.maxLife);
            ctx.fillStyle = p.rap
              ? `rgba(125, 211, 252, ${alpha})`
              : p.gold
                ? `rgba(255, 209, 102, ${alpha})`
                : `rgba(${SIGNAL_RGB}, ${alpha})`;
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.size * alpha, 0, Math.PI * 2);
            ctx.fill();
          }

          // 9. Update & draw floating hit / Golden-Note / Combo callouts
          const callouts = calloutsRef.current;
          for (let i = 0; i < callouts.length; i += 1) {
            const c = callouts[i];
            if (c.life <= 0) continue;
            c.life -= dt;
            if (c.life <= 0) continue;
            c.y += c.vy * dt;
            c.vy *= Math.exp(-dt * 2.2);
            const norm = c.life / c.maxLife; // 1 -> 0
            const alpha = norm > 0.75 ? (1 - norm) / 0.25 : Math.min(1, norm / 0.45);
            const popScale = c.scale * (norm > 0.85 ? 0.85 + ((1 - norm) / 0.15) * 0.22 : 1);
            ctx.save();
            ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
            ctx.translate(c.x, c.y);
            ctx.scale(popScale, popScale);
            ctx.font = c.gold
              ? '800 13px ui-monospace, SFMono-Regular, Menlo, monospace'
              : '800 11.5px ui-monospace, SFMono-Regular, Menlo, monospace';
            ctx.textAlign = "left";
            ctx.textBaseline = "middle";
            ctx.shadowColor = c.gold ? "rgba(255, 209, 102, 0.7)" : `rgba(${SIGNAL_RGB}, 0.55)`;
            ctx.shadowBlur = 10;
            ctx.fillStyle = c.color;
            ctx.fillText(c.text, 0, 0);
            ctx.restore();
          }

          ctx.restore();
        },
      }),
      [],
    );

    return (
      <div className={`${styles.highwayCard} ${coachStyles.card}`} role="group" aria-label={s.label}>
        <div className={coachStyles.header}>
          <div className={coachStyles.readout} role="group" aria-label={s.guidance}>
            <span className={coachStyles.target} ref={targetRef} />
            <span className={coachStyles.cue} ref={cueRef} />
            <span className={coachStyles.detail} ref={detailRef} />
          </div>
          <div className={`${styles.highwayLegend} ${coachStyles.legend}`} aria-hidden="true">
            <span>
              <span className={styles.legendDot} style={{ background: SIGNAL }} />
              {s.legendHit}
            </span>
            {hasRapNotes && (
              <span>
                <span className={styles.legendDot} style={{ background: "#7dd3fc" }} />
                {s.legendRap}
              </span>
            )}
            <span>
              <span className={styles.legendDot} style={{ background: "#ffd166" }} />
              {s.legendGolden}
            </span>
          </div>
        </div>
        <div ref={containerRef} className={coachStyles.chart}>
          <canvas ref={canvasRef} className={styles.highwayCanvas} />
        </div>
      </div>
    );
  },
);

export default PitchHighway;
