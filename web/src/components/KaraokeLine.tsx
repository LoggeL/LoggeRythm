"use client";

import { wordKaraokeProgress } from "@/lib/audioIntelligence";
import { displayWords } from "@/lib/poster";
import type { LyricsLine } from "@/types";

/**
 * Renders a lyric line with smooth word-by-word karaoke fill whenever the line
 * carries word timestamps, or clean
 * static text otherwise.
 */
export default function KaraokeLine({
  line,
  isActive,
  isPast,
  currentTime,
}: {
  line: LyricsLine;
  isActive: boolean;
  isPast: boolean;
  currentTime: number;
}) {
  if (!isActive || !line.words?.length) {
    return <>{line.text || "♪"}</>;
  }
  const words = displayWords(line);

  return (
    <span className="inline">
      {words.map((word, idx) => {
        const progress = wordKaraokeProgress(word, currentTime);
        const pct = Math.round(progress * 100);
        const sep = idx < words.length - 1 ? " " : "";
        if (progress <= 0 && !isPast) {
          return (
            <span key={`${word.t}-${idx}`} className="text-foreground/55">
              {word.text}
              {sep}
            </span>
          );
        }
        if (progress >= 1) {
          return (
            <span key={`${word.t}-${idx}`} className="text-foreground">
              {word.text}
              {sep}
            </span>
          );
        }
        return (
          <span key={`${word.t}-${idx}`}>
            <span className="inline-block [filter:drop-shadow(0_2px_10px_rgb(0_0_0/0.85))]">
              <span
                className="bg-clip-text text-transparent [text-shadow:none]"
                style={{
                  backgroundImage: `linear-gradient(90deg, var(--foreground) 0%, var(--foreground) ${pct}%, rgb(244 240 230 / 0.54) ${pct}%, rgb(244 240 230 / 0.54) 100%)`,
                }}
              >
                {word.text}
              </span>
            </span>
            {sep}
          </span>
        );
      })}
    </span>
  );
}
