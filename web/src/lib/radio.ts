import type { Track } from "@/types";
import { usePlayerStore } from "@/store/player";

/** Only an explicit play action commits the already visible programme. */
export function startTrackListRadio(tracks: Track[], context: string, index: number, station: string): void {
  if (!tracks[index]) throw new Error("Im Radio fehlt der ausgewählte Titel.");
  usePlayerStore.getState().playQueue(tracks, index, context, { station });
}
