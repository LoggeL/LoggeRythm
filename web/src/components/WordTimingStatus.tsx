"use client";

import type { LyricsData } from "@/hooks/useLyrics";
import { useLyricsWait } from "@/components/LyricsRetry";
import { useStrings } from "@/hooks/useStrings";
import { userMessage } from "@/lib/userMessage";
import { wordTimingStrings } from "@/components/wordTimingStrings";

const PILL = "label-mono rounded-full border bg-[#0f0e11]/80 px-2.5 py-0.5 text-[10px]";

/**
 * Whether the text follows word by word, and a failed attempt to get there with
 * its reason. `quiet` shows only the work in progress and the failure.
 */
export default function WordTimingStatus({ lyrics, quiet = false }: { lyrics: LyricsData; quiet?: boolean }) {
  const s = useStrings(wordTimingStrings);
  const { updateError, progress, hasWordTimings, wordAlignment } = lyrics;
  const wait = useLyricsWait(updateError);

  if (updateError) {
    const reason = userMessage(updateError);
    return (
      <span role="status" className="inline-flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-foreground/80">
        <span title={reason}>{lyrics.wantAi && !lyrics.isAiGenerated ? s.aiMissing : s.updateFailed}</span>
        <button
          type="button"
          onClick={lyrics.retry}
          disabled={!!wait}
          title={reason}
          className="min-h-8 rounded-full border border-white/15 bg-backdrop/70 px-2.5 py-1 text-foreground underline-offset-2 hover:underline"
        >
          <span className="sr-only">{reason} </span>
          {wait ? s.retryIn(wait) : s.retry}
        </button>
      </span>
    );
  }

  if (progress && lyrics.lines.length) {
    return (
      <span role="status" className="inline-flex min-w-0 items-center gap-1.5 text-[11px] font-medium text-foreground/80">
        <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent motion-safe:animate-pulse" />
        {progress}
      </span>
    );
  }

  if (quiet || !lyrics.hasTimedLines) return null;

  const partial = wordAlignment && wordAlignment.aligned_lines < wordAlignment.text_lines;
  const label = !hasWordTimings
    ? s.lineByLine
    : partial
      ? s.partlyWordByWord(wordAlignment.aligned_lines, wordAlignment.text_lines)
      : s.wordByWord;
  const title = wordAlignment && !hasWordTimings
    ? s.noneAligned
    : partial
      ? s.someUnaligned
      : undefined;
  return (
    <span title={title} className={`${PILL} ${hasWordTimings ? "border-accent/45 text-accent-soft" : "border-white/14 text-foreground/85"}`}>
      {label}
    </span>
  );
}
