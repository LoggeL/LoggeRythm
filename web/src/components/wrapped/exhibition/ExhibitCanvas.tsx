"use client";

/**
 * One exhibit on the story stage: the passe-partout chrome (static) and the painter's
 * art, redrawn with requestAnimationFrame at the clock's p. After the draw completes
 * the art layer breathes on the beat; the Tempo-Relief tilts into the room.
 */
import { useEffect, useRef } from "react";
import type { StageClock } from "@/lib/exhibition/clock";
import { exhibitionErrorStrings } from "@/lib/exhibition/exhibitionErrorStrings";
import { drawChrome, type Composition } from "@/lib/exhibition/poster";
import type { Focus } from "@/lib/exhibition/scene";
import { breathScale, EASE_CSS } from "@/lib/exhibition/timeline";

const MAX_DPR = 2;

export interface ExhibitCanvasProps {
  comp: Composition;
  clock: StageClock;
  cssW: number;
  cssH: number;
  reduced: boolean;
  beat: number;
  focus: Focus | null;
  /** The particle field draws the Signatur dots (painters skip them). */
  particleDots: boolean;
}

function sizeCanvas(canvas: HTMLCanvasElement, cssW: number, cssH: number): number {
  const dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);
  const w = Math.max(1, Math.round(cssW * dpr));
  const h = Math.max(1, Math.round(cssH * dpr));
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  return w;
}

function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error(exhibitionErrorStrings.canvas);
  return ctx;
}

export default function ExhibitCanvas({ comp, clock, cssW, cssH, reduced, beat, focus, particleDots }: ExhibitCanvasProps) {
  const chromeRef = useRef<HTMLCanvasElement>(null);
  const artRef = useRef<HTMLCanvasElement>(null);
  const breatheRef = useRef<HTMLDivElement>(null);
  const focusRef = useRef(focus);
  const dirtyRef = useRef(true);

  useEffect(() => {
    focusRef.current = focus;
    dirtyRef.current = true;
  }, [focus]);

  const { frame, painter, copy } = comp;
  const originX = ((frame.A.x + frame.A.w / 2) / frame.W) * 100;
  const originY = ((frame.A.y + frame.A.h / 2) / frame.H) * 100;

  // Static chrome.
  useEffect(() => {
    const canvas = chromeRef.current;
    if (!canvas) return;
    const w = sizeCanvas(canvas, cssW, cssH);
    const ctx = context2d(canvas);
    const k = w / comp.frame.W;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(k, 0, 0, k, 0, 0);
    drawChrome(ctx, comp);
  }, [comp, cssW, cssH]);

  // Art loop.
  useEffect(() => {
    const canvas = artRef.current;
    if (!canvas) return;
    const w = sizeCanvas(canvas, cssW, cssH);
    const ctx = context2d(canvas);
    const k = w / comp.frame.W;
    const breathes = !reduced && !copy.canvasText;
    let lastP = -1;
    let tilted = false;
    let raf = 0;
    dirtyRef.current = true;

    const paint = () => {
      raf = 0;
      const p = clock.progress();
      const ambientMs = clock.ambientMs();
      const ambientRedraw = painter.ambient && p >= 1 && !reduced && !clock.isPaused();
      if (p !== lastP || dirtyRef.current || ambientRedraw) {
        lastP = p;
        dirtyRef.current = false;
        const env = { ...comp.env, opts: { ...comp.env.opts, ambientMs, focus: focusRef.current, particleDots } };
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.setTransform(k, 0, 0, k, 0, 0);
        ctx.save();
        painter.paint(ctx, env, p);
        ctx.restore();
      }
      const wrapper = breatheRef.current;
      if (wrapper && breathes) {
        wrapper.style.transform = p >= 1 ? `scale(${breathScale(ambientMs, beat).toFixed(5)})` : "";
      }
      if (painter.tilt && p >= 1 && !tilted) {
        tilted = true;
        canvas.style.transition = reduced ? "none" : `transform 800ms ${EASE_CSS.settle}`;
        // Spec tilt, scaled down a touch so the near edge stays inside the passe-partout.
        canvas.style.transform = "perspective(1200px) rotateX(24deg) scale(0.92)";
      }
      if (!document.hidden) raf = requestAnimationFrame(paint);
    };
    const onVisibility = () => {
      if (!document.hidden && raf === 0) raf = requestAnimationFrame(paint);
    };
    document.addEventListener("visibilitychange", onVisibility);
    raf = requestAnimationFrame(paint);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [comp, clock, cssW, cssH, reduced, beat, painter, copy.canvasText, particleDots]);

  return (
    <>
      <canvas ref={chromeRef} aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full" />
      <div
        ref={breatheRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 will-change-transform"
        style={{ transformOrigin: `${originX}% ${originY}%` }}
      >
        <canvas
          ref={artRef}
          className="absolute inset-0 h-full w-full"
          style={{ transformOrigin: `${originX}% ${originY}%` }}
        />
      </div>
    </>
  );
}
