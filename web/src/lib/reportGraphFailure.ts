import type { AudioGraphFailure } from "@/lib/audioAnalyser";
import { usePlayerStore } from "@/store/player";
import { toast } from "@/store/toast";

export function reportGraphFailure({ message, cause, silent }: AudioGraphFailure): void {
  console.error("[player] audio graph failed", cause);
  if (silent) {
    const state = usePlayerStore.getState();
    // Several places start the graph for one press of play; the first failure
    // has already stopped it and told the listener.
    if (!state.isPlaying) return;
    // A song nobody hears must not look as if it played. Play tries again.
    state.pause();
    state._setError(message);
  }
  toast.error(message);
}
