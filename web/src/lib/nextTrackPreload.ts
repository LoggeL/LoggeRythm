import { queryOptions } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api";
import { retryAfterSeconds } from "@/lib/rateLimit";
import type { AudioQuality } from "@/types";
import { audioStrings } from "./audioStrings";

type Target = { userId: string | number; trackId: string; quality?: AudioQuality };

/** Speculative work has its own lifecycle. A new queue or an unrelated
 * download must not trigger another POST for the same file. Do not consume
 * the abort signal: the server finishes materializing a started file anyway.
 * Removing the last observer still cancels any pending retry. */
export function nextTrackPreloadOptions(target: Target | null) {
  return queryOptions({
    queryKey: ["next-track-preload", target] as const,
    enabled: ({ state }) => {
      if (!target || retryAfterSeconds(state.error)) return false;
      // Re-rendering the queue or pausing and resuming cannot grow a failed
      // preload into an unbounded series of POSTs.
      return !state.error || Date.now() - state.errorUpdatedAt >= 30_000;
    },
    queryFn: async () => {
      if (!target) throw new Error(audioStrings.preload.noTrack);
      await api.preloadTrack(target.trackId, target.quality);
      return target.trackId; // the POST itself answers 204
    },
    staleTime: 5 * 60_000,
    gcTime: 5 * 60_000,
    retry: (count, error) => count === 0 && error instanceof ApiError &&
      (error.status === 0 || error.status >= 500) && !error.retryAfterSec,
    retryDelay: 3_000,
    refetchOnWindowFocus: false,
  });
}

export function preloadReason(error: Error): string {
  if (error instanceof ApiError) {
    if (error.status === 0) return audioStrings.preload.noConnection;
    if (error.status === 429) return audioStrings.preload.limitReached;
    if (error.status === 404) return audioStrings.preload.unavailable;
    return audioStrings.preload.serverError(error.status);
  }
  return error.message;
}
