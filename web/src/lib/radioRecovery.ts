import { ApiError } from "./api";
import type { Track } from "@/types";

/** Retry one interrupted read. Publication into the live queue is deliberately outside this loop. */
export async function readRadioBatch(
  fetchBatch: () => Promise<Track[]>,
  current: () => boolean,
  onRetry: () => void,
  delay: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<Track[] | null> {
  if (!current()) return null;
  try {
    const tracks = await fetchBatch();
    return current() ? tracks : null;
  } catch (error) {
    if (!current()) return null;
    if (!(error instanceof ApiError) || ![0, 408, 500, 502, 503, 504].includes(error.status)) throw error;
    const cooldown = error.retryAfterSec ?? 0;
    if (!Number.isFinite(cooldown) || cooldown > 3) throw error;
    onRetry();
    await delay(Math.max(800, cooldown * 1_000));
    if (!current()) return null;
    const tracks = await fetchBatch();
    return current() ? tracks : null;
  }
}
