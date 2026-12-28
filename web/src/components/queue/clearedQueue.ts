import { usePlayerStore } from "@/store/player";
import { isAutoRadioTrack } from "@/lib/autoRadio";

type PlayerSnapshot = ReturnType<typeof usePlayerStore.getState>;

/** Everything `clearQueue()` changes, as it was just before the queue was cleared. */
export interface ClearedQueue {
  trackId: string;
  index: number;
  state: Pick<PlayerSnapshot, "queue" | "origins" | "originalQueue" | "originalOrigins" | "queueContext" | "radioStation" | "shuffle">;
  radioActive: boolean;
}

/**
 * Clears the upcoming queue and returns what was removed, or null when there
 * was nothing after the playing track to bring back.
 */
export function clearQueueForUndo(): ClearedQueue | null {
  const before = usePlayerStore.getState();
  const playing = before.queue[before.index];
  before.clearQueue();
  if (!playing || before.queue.length <= before.index + 1) return null;
  return {
    trackId: String(playing.id),
    index: before.index,
    state: {
      queue: before.queue,
      origins: before.origins,
      originalQueue: before.originalQueue,
      originalOrigins: before.originalOrigins,
      queueContext: before.queueContext,
      radioStation: before.radioStation,
      shuffle: before.shuffle,
    },
    radioActive: before.radioActive,
  };
}

/**
 * True while the cleared queue can be put back without clobbering newer
 * user-initiated changes. Trailing Auto-Radio suggestions appended after the
 * clear do not block Undo.
 */
export function isClearedQueueRestorable(cleared: ClearedQueue, state: Pick<PlayerSnapshot, "queue" | "index">): boolean {
  if (state.index !== cleared.index || String(state.queue[state.index]?.id) !== cleared.trackId) {
    return false;
  }
  for (let i = state.index + 1; i < state.queue.length; i += 1) {
    if (!isAutoRadioTrack(state.queue[i])) return false;
  }
  return true;
}

/**
 * Puts a cleared queue back, including the shuffle mode its order belongs to
 * and a running radio station, which gets a fresh session so it keeps filling
 * the queue.
 */
export function restoreClearedQueue(cleared: ClearedQueue): void {
  const current = usePlayerStore.getState();
  if (!isClearedQueueRestorable(cleared, current)) {
    throw new Error("Die geleerte Warteschlange passt nicht mehr zur laufenden Wiedergabe und kann nicht wiederhergestellt werden.");
  }
  usePlayerStore.setState((s) => ({
    ...cleared.state,
    radioActive: cleared.radioActive,
    awaitingAutoRadio: false,
    autoRadioError: null,
    // Supersede any in-flight Auto-Radio fetch that started while the queue was cleared.
    radioSession: s.radioSession + 1,
  }));
}
