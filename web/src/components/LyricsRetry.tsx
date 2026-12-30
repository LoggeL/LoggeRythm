"use client";

import { useCallback, useSyncExternalStore } from "react";
import { lyricsStrings } from "@/components/lyricsStrings";
import { useStrings } from "@/hooks/useStrings";
import { formatTime } from "@/lib/format";
import { retryAfterSeconds, subscribeCountdown, type RateLimitErrorLike } from "@/lib/rateLimit";
import { userMessage } from "@/lib/userMessage";
import type { LyricsData } from "@/hooks/useLyrics";

/** Use the original deadline, including after switching between lyrics views. */
export function useLyricsWait(error: Error | null): string | null {
  const deadline = (error as RateLimitErrorLike | null)?.retryAfterAt;
  const subscribe = useCallback(
    (tick: () => void) => subscribeCountdown(typeof deadline === "number" ? deadline : null, tick),
    [deadline],
  );
  const remaining = useSyncExternalStore(subscribe, () => retryAfterSeconds(error), () => null);
  return remaining && remaining > 0 ? formatTime(remaining) : null;
}

export default function LyricsRetry({
  lyrics,
  buttonClassName,
}: {
  lyrics: Pick<LyricsData, "error" | "retry" | "isFetching">;
  buttonClassName?: string;
}) {
  const s = useStrings(lyricsStrings);
  const wait = useLyricsWait(lyrics.error);
  if (!lyrics.error) throw new Error("The lyrics request failed, but its cause is missing.");

  return (
    <>
      <span role="alert" className="min-w-0 break-words">{userMessage(lyrics.error)}</span>
      <button
        type="button"
        className={`tabular-nums disabled:opacity-80 ${buttonClassName ?? ""}`}
        onClick={lyrics.retry}
        disabled={lyrics.isFetching || !!wait}
      >
        {lyrics.isFetching ? s.busy : wait ? s.retryIn(wait) : s.retry}
      </button>
    </>
  );
}
