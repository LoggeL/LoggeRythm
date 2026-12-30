"use client";

/**
 * Die Fünf — the guess that opens the chapter, before any rank is revealed. Three transparent
 * buttons over the blurred candidate covers (rects from the shared geometry). The pick is local
 * state only; 600 ms later the countdown #n…#2 starts, and the Ohrwurm reveals #1 with the
 * result. „Überspringen“ starts the countdown without a guess. Nothing here touches the player.
 */
import { useEffect, useRef, useState } from "react";
import type { Composition } from "@/lib/exhibition/poster";
import { guessRects, GUESS_LABELS } from "@/lib/exhibition/painters/dieFuenf";
import { t } from "@/lib/exhibition/strings";
import { quote } from "@/lib/exhibition/format";
import { rgba } from "@/lib/exhibition/color";
import { useStrings } from "@/hooks/useStrings";
import { wrappedStrings } from "./wrappedStrings";

export type GuessResult = "correct" | "wrong" | "none";

export interface GuessBoardProps {
  comp: Composition;
  onGuess: (result: GuessResult, guessedTrack: number | null) => void;
}

const PICK_DELAY_MS = 600;

export default function GuessBoard({ comp, onGuess }: GuessBoardProps) {
  const s = useStrings(wrappedStrings);
  const { env } = comp;
  const fuenf = env.data.die_fuenf;
  if (!fuenf) throw new Error("Exhibition: guess board without die_fuenf data.");
  const rects = guessRects(env);
  const [picked, setPicked] = useState<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const firstRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    firstRef.current?.focus({ preventScroll: true });
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const pick = (i: number) => {
    if (picked !== null) return;
    const rank = fuenf.guess_ranks[i];
    const entry = fuenf.entries.find((e) => e.rank === rank);
    if (!entry) throw new Error(`Exhibition: guess rank ${rank} is missing in die_fuenf.`);
    setPicked(i);
    timerRef.current = window.setTimeout(() => {
      onGuess(rank === 1 ? "correct" : "wrong", entry.track);
    }, PICK_DELAY_MS);
  };

  const { colors, u } = env;
  const skipTop = Math.max(...rects.map((r) => r.y + r.h)) + 40 * u;

  return (
    <div role="group" aria-label={t("fuenf.guessTitle")} className="absolute inset-0" onPointerDown={(e) => e.stopPropagation()}>
      {rects.map((r, i) => {
        const rank = fuenf.guess_ranks[i];
        const entry = fuenf.entries.find((e) => e.rank === rank);
        if (!entry) throw new Error(`Exhibition: guess rank ${rank} is missing in die_fuenf.`);
        const track = env.data.tracks[entry.track];
        const label = env.opts.abstrakt
          ? s.candidate(GUESS_LABELS[i])
          : s.candidateTrack(GUESS_LABELS[i], quote(track.title));
        const isPicked = picked === i;
        return (
          <button
            key={i}
            ref={i === 0 ? firstRef : undefined}
            type="button"
            aria-label={label}
            aria-pressed={isPicked}
            disabled={picked !== null}
            onClick={(e) => {
              e.stopPropagation();
              pick(i);
            }}
            className="absolute cursor-pointer outline-none transition-[box-shadow,transform] duration-300 focus-visible:ring-4 disabled:cursor-default"
            style={{
              left: r.x,
              top: r.y,
              width: r.w,
              height: r.h,
              boxShadow: isPicked
                ? `0 0 0 ${6 * u}px ${colors.ink}, 0 0 ${60 * u}px ${rgba(colors.ink, 0.35)}`
                : picked !== null
                  ? "none"
                  : `0 0 0 ${2 * u}px ${rgba(colors.ink, 0.0)}`,
              transform: isPicked ? "scale(1.04)" : picked !== null ? "scale(0.97)" : undefined,
              opacity: picked !== null && !isPicked ? 0.45 : 1,
              transitionTimingFunction: "cubic-bezier(.16,1,.3,1)",
              ["--tw-ring-color" as string]: colors.ink,
            }}
          />
        );
      })}
      <button
        type="button"
        disabled={picked !== null}
        onClick={(e) => {
          e.stopPropagation();
          onGuess("none", null);
        }}
        className="absolute left-1/2 -translate-x-1/2 rounded-full border px-[1.2em] py-[0.5em] font-mono uppercase tracking-[0.12em] outline-none transition-opacity focus-visible:ring-4 disabled:opacity-30"
        style={{
          top: skipTop,
          fontSize: 26 * u,
          color: colors.ink,
          borderColor: rgba(colors.muted, 0.6),
          ["--tw-ring-color" as string]: colors.ink,
        }}
      >
        {t("fuenf.skip")}
      </button>
    </div>
  );
}
