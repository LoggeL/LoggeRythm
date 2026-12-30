import { playlistStrings } from "@/lib/playlistStrings";
import type { Track } from "@/types";
import { collectionStrings } from "./collectionStrings";

/** "12 Titel" or "12 tracks". */
export function trackCountLabel(count: number): string {
  return playlistStrings.tracks(count);
}

/** Total playing time as "43 Min." or "1 hr 12 min"; "" when unknown. */
export function totalDurationLabel(tracks: readonly Track[]): string {
  const seconds = tracks.reduce((sum, track) => sum + (track.duration_sec || 0), 0);
  if (seconds <= 0) return "";
  const minutes = Math.max(1, Math.round(seconds / 60));
  return collectionStrings.duration(Math.floor(minutes / 60), minutes % 60);
}

/** "12 Titel · 43 Min." for a hero's metadata line. */
export function tracksSummary(tracks: readonly Track[]): string {
  return [trackCountLabel(tracks.length), totalDurationLabel(tracks)].filter(Boolean).join(" · ");
}
