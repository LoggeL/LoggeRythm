"use client";

import { lyricsStrings } from "@/components/lyricsStrings";
import type { LyricsData } from "@/hooks/useLyrics";
import { useStrings } from "@/hooks/useStrings";

export default function LyricsVariantToggle({ lyrics }: { lyrics: LyricsData }) {
  const s = useStrings(lyricsStrings);
  if (!lyrics.canToggle) {
    if (!lyrics.isAiGenerated) return null;
    return (
      <span title={s.aiTranscription} className="rounded-full border border-accent/40 bg-backdrop/70 px-2 py-0.5 text-[11px] font-semibold text-accent-soft">
        {s.ai}
      </span>
    );
  }

  return (
    <div role="group" aria-label={s.source} className="inline-flex shrink-0 rounded-full border border-white/15 bg-backdrop/70 p-0.5">
      {(["normal", "ai"] as const).map((variant) => {
        const ai = variant === "ai";
        const selected = ai === lyrics.wantAi;
        const reason = ai && lyrics.autoAi ? lyrics.suspicion : null;
        return (
          <button
            key={variant}
            type="button"
            aria-pressed={selected}
            onClick={() => { if (!selected) lyrics.toggleVariant(); }}
            title={reason ? s.chosenAutomatically(reason) : ai ? s.fromVocals : s.showOriginal}
            className={`min-h-7 rounded-full px-2.5 text-[11px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-accent ${selected
              ? "bg-foreground text-backdrop"
              : "text-muted hover:text-foreground"
            }`}
          >
            {ai ? s.ai : s.original}
          </button>
        );
      })}
    </div>
  );
}
