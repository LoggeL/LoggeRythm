"use client";

/**
 * The exhibit's text as DOM, positioned on the same grid runs the poster draws on
 * canvas (so story and print read identically). Reveals run on the Web Animations API
 * and are slaved to the stage clock: pause, hold and ×4 develop act on them too.
 * Reveal starts are quantised up to the beat.
 */
import { useEffect, useRef, type CSSProperties } from "react";
import type { StageClock } from "@/lib/exhibition/clock";
import type { TextRun } from "@/lib/exhibition/layout";
import { EASE_CSS, MOTION, revealStartMs } from "@/lib/exhibition/timeline";
import Odometer from "./Odometer";

const FAMILY: Record<TextRun["font"]["family"], string> = {
  display: "var(--font-display-face), sans-serif",
  sans: "var(--font-geist-sans), sans-serif",
  mono: "var(--font-geist-mono), monospace",
};

export interface TextLayerProps {
  runs: TextRun[];
  clock: StageClock;
  beat: number;
  /** Exhibit draw time (ms) that the run windows are fractions of. */
  drawMs: number;
  instant: boolean;
}

function runStyle(run: TextRun): CSSProperties {
  const lh = run.ascent + run.descent;
  const shift = run.align === "right" ? "translateX(-100%)" : run.align === "center" ? "translateX(-50%)" : undefined;
  return {
    position: "absolute",
    left: run.x,
    top: run.y - run.ascent,
    height: lh,
    lineHeight: `${lh}px`,
    transform: shift,
    whiteSpace: "pre",
    fontFamily: FAMILY[run.font.family],
    fontWeight: run.font.weight,
    fontSize: run.font.size,
    letterSpacing: `${run.font.tracking}em`,
    fontStretch: run.font.condensed ? "condensed" : "normal",
    fontVariantNumeric: run.font.tabular ? "tabular-nums" : undefined,
    color: run.color,
  };
}

/** Hebrew, Arabic, Syriac, Thaana, N'Ko, … and their presentation forms. */
const RTL_SCRIPT = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;
// i18n-ignore: where a letter ends does not depend on the app language
const GRAPHEMES = new Intl.Segmenter("de", { granularity: "grapheme" });

function RunContent({ run }: { run: TextRun }) {
  const lh = run.ascent + run.descent;
  if (run.anim === "odometer") return <Odometer text={run.text} lineHeight={lh} />;
  // Per-letter reveal wraps each grapheme in its own inline-block. That is only
  // correct for left-to-right text: inline-blocks are bidi-neutral, so RTL text
  // would show reversed and lose Arabic joining — it reveals as one piece.
  if ((run.anim === "letters" || run.anim === "type") && !RTL_SCRIPT.test(run.text)) {
    // Graphemes, not code points: ZWJ emoji, flags and combining marks stay whole.
    return (
      <>
        {Array.from(GRAPHEMES.segment(run.text), (g) => g.segment).map((ch, i) => (
          <span key={i} data-anim={run.anim} data-i={i} className="inline-block align-top" style={{ height: lh }}>
            {ch}
          </span>
        ))}
      </>
    );
  }
  return (
    <span data-anim={run.anim} className="inline-block align-top" style={{ height: lh }}>
      {run.text}
    </span>
  );
}

function buildAnimations(root: HTMLElement, runs: TextRun[], clock: StageClock, beat: number, drawMs: number): Animation[] {
  const base = clock.spec.startDelayMs + clock.spec.leadMs;
  const animations: Animation[] = [];
  const runEls = root.querySelectorAll<HTMLElement>("[data-run]");
  runEls.forEach((runEl) => {
    const run = runs[Number(runEl.dataset.run)];
    const start = base + revealStartMs(run.reveal[0], drawMs, beat);
    const span = Math.max(0, (run.reveal[1] - run.reveal[0]) * drawMs);
    const lh = run.ascent + run.descent;
    runEl.querySelectorAll<HTMLElement>("[data-anim]").forEach((el) => {
      const kind = el.dataset.anim;
      const i = Number(el.dataset.i ?? 0);
      let anim: Animation;
      switch (kind) {
        case "letters":
          anim = el.animate(
            [
              { opacity: 0, transform: "translateY(0.28em)", filter: "blur(6px)" },
              { opacity: 1, transform: "none", filter: "blur(0)" },
            ],
            { delay: start + i * MOTION.letterStaggerMs, duration: 620, easing: EASE_CSS.settle, fill: "both" },
          );
          break;
        case "type":
          anim = el.animate([{ opacity: 0 }, { opacity: 1 }], {
            delay: start + i * Math.min(34, Math.max(12, span / Math.max(1, run.text.length))),
            duration: 1,
            fill: "both",
          });
          break;
        case "odo": {
          const digit = Number(el.dataset.digit);
          const fromRight = Number(el.dataset.fromRight);
          anim = el.animate(
            [{ transform: "translateY(0)" }, { transform: `translateY(${-(10 + digit) * lh}px)` }],
            { delay: start + fromRight * MOTION.odometerDigitStaggerMs, duration: MOTION.odometerMs, easing: EASE_CSS.settle, fill: "both" },
          );
          break;
        }
        case "odo-static":
          anim = el.animate([{ opacity: 0 }, { opacity: 1 }], { delay: start + 200, duration: 600, easing: EASE_CSS.settle, fill: "both" });
          break;
        case "cut":
          anim = el.animate([{ opacity: 0 }, { opacity: 1 }], { delay: start, duration: 1, fill: "both" });
          break;
        case "rise":
          anim = el.animate(
            [
              { opacity: 0, transform: "translateY(0.4em)" },
              { opacity: 1, transform: "none" },
            ],
            { delay: start, duration: MOTION.settleMs, easing: EASE_CSS.settle, fill: "both" },
          );
          break;
        case "fade":
          anim = el.animate([{ opacity: 0 }, { opacity: 1 }], {
            delay: start,
            duration: Math.min(MOTION.settleMs, Math.max(420, span)),
            easing: EASE_CSS.settle,
            fill: "both",
          });
          break;
        default:
          throw new Error(`Exhibition: unknown text animation "${kind ?? ""}".`);
      }
      animations.push(anim);
    });
  });
  return animations;
}

export default function TextLayer({ runs, clock, beat, drawMs, instant }: TextLayerProps) {
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = rootRef.current;
    if (!root || instant) return;
    const animations = buildAnimations(root, runs, clock, beat, drawMs);
    const sync = () => {
      const t = clock.elapsed();
      for (const anim of animations) {
        anim.currentTime = t;
        anim.playbackRate = clock.playbackRate();
        if (clock.isPaused()) anim.pause();
        else anim.play();
      }
    };
    sync();
    const unsubscribe = clock.subscribe(sync);
    return () => {
      unsubscribe();
      for (const anim of animations) anim.cancel();
    };
  }, [runs, clock, beat, drawMs, instant]);

  return (
    <div ref={rootRef} aria-hidden="true" className="pointer-events-none absolute inset-0 select-none">
      {runs.map((run, i) => (
        <div key={run.key} data-run={i} style={runStyle(run)}>
          <RunContent run={run} />
        </div>
      ))}
    </div>
  );
}
