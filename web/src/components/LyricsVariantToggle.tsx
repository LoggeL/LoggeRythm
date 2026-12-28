"use client";

import type { LyricsData } from "@/hooks/useLyrics";

export default function LyricsVariantToggle({ lyrics }: { lyrics: LyricsData }) {
  if (!lyrics.canToggle) {
    if (!lyrics.isAiGenerated) return null;
    return (
      <span title="KI-Transkription" className="rounded-full border border-accent/40 bg-backdrop/70 px-2 py-0.5 text-[11px] font-semibold text-accent-soft">
        KI
      </span>
    );
  }

  return (
    <div role="group" aria-label="Textquelle" className="inline-flex shrink-0 rounded-full border border-white/15 bg-backdrop/70 p-0.5">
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
            title={reason ? `Automatisch gewählt. ${reason}` : ai ? "Text aus der Gesangsspur" : "Originaltext anzeigen"}
            className={`min-h-7 rounded-full px-2.5 text-[11px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-accent ${selected
              ? "bg-foreground text-backdrop"
              : "text-muted hover:text-foreground"
            }`}
          >
            {ai ? "KI" : "Original"}
          </button>
        );
      })}
    </div>
  );
}
