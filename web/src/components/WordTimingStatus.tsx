import type { LyricsData } from "@/hooks/useLyrics";
import { useLyricsWait } from "@/components/LyricsRetry";
import { userMessage } from "@/lib/userMessage";

const PILL = "label-mono rounded-full border bg-[#0f0e11]/80 px-2.5 py-0.5 text-[10px]";

/**
 * Whether the text follows word by word, and a failed attempt to get there with
 * its reason. `quiet` shows only the work in progress and the failure.
 */
export default function WordTimingStatus({ lyrics, quiet = false }: { lyrics: LyricsData; quiet?: boolean }) {
  const { wordsError, wordsLoading, hasWordTimings, wordAlignment } = lyrics;
  const wait = useLyricsWait(wordsError);

  if (wordsError) {
    return (
      <button
        type="button"
        onClick={lyrics.retryWords}
        disabled={!!wait}
        title={userMessage(wordsError)}
        className="rounded-full bg-[#1a1114]/88 px-2.5 py-0.5 text-[11px] text-danger underline-offset-2 hover:underline"
      >
        {wait ? `Wortzeiten · Erneut in ${wait}` : "Wortzeiten fehlgeschlagen · Erneut versuchen"}
      </button>
    );
  }

  if (wordsLoading) {
    return (
      <span role="status" className={`${PILL} animate-pulse border-white/14 text-foreground/85 motion-reduce:animate-none`}>
        Wortzeiten werden berechnet…
      </span>
    );
  }

  if (quiet) return null;

  const partial = wordAlignment && wordAlignment.aligned_lines < wordAlignment.text_lines;
  const label = !hasWordTimings
    ? "Zeile für Zeile"
    : partial
      ? `Wort für Wort · ${wordAlignment.aligned_lines} von ${wordAlignment.text_lines} Zeilen`
      : "Wort für Wort";
  const title = wordAlignment && !hasWordTimings
    ? "Die KI hat die Wörter dieses Textes nicht im Gesang wiedergefunden."
    : partial
      ? "Die übrigen Zeilen hat die KI nicht sicher herausgehört."
      : undefined;
  return (
    <span title={title} className={`${PILL} ${hasWordTimings ? "border-accent/45 text-accent-soft" : "border-white/14 text-foreground/85"}`}>
      {label}
    </span>
  );
}
