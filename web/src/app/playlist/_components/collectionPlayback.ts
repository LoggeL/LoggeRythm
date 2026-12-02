import type { Track } from "@/types";
import type { QueueOrigin } from "@/store/player";

interface QueueSlice {
  index: number;
  queue: readonly Track[];
  origins: readonly QueueOrigin[];
  queueContext: string | null;
}

/**
 * Whether the player's queue was started from this collection. The queue label
 * is only a display name — an album, its artist and a playlist can share one —
 * so the queue's own tracks (manually queued extras aside) must also all
 * belong to the collection. Smart Shuffle suggestions marked for this
 * collection belong to it as well.
 */
export function isCollectionQueue(player: QueueSlice, context: string, tracks: readonly Track[]): boolean {
  if (player.index < 0 || player.queueContext !== context) return false;
  const members = new Set(tracks.map((track) => String(track.id)));
  const fromContext = player.queue.filter(
    (track, position) =>
      player.origins[position] === "context" && track.recommended_for !== context,
  );
  return fromContext.length > 0 && fromContext.every((track) => members.has(String(track.id)));
}

/** Whether the collection is playing as a Smart Shuffle (its queue carries its suggestions). */
export function isSmartShuffleQueue(player: QueueSlice, context: string, tracks: readonly Track[]): boolean {
  return (
    isCollectionQueue(player, context, tracks) &&
    player.queue.some((track, position) => player.origins[position] === "context" && track.recommended_for === context)
  );
}
