import type { QueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { activePartyItemId } from "@/lib/partySync";
import { usePartyStore } from "@/store/party";
import { usePlayerStore } from "@/store/player";

export type PartyExitMode = "leave" | "end";

/**
 * In control-only mode isPlaying describes the host. Clear that intent
 * atomically with the audio lock, without calling the host's pause command.
 * A detached local queue has no Jam entry IDs and keeps its playback.
 */
export function releaseLocalPartyOwnership(): void {
  const player = usePlayerStore.getState();
  if (player.remoteBridge) {
    if (player.partyBridge) player.setPartyBridge(null);
    return;
  }
  if (!player.partyBridge && !player.suppressLocalAudio) return;
  const mirrored = player.suppressLocalAudio && activePartyItemId(player) !== null;
  usePlayerStore.setState({
    partyBridge: null,
    suppressLocalAudio: false,
    ...(mirrored ? { isPlaying: false, seekTo: player.currentTime } : {}),
  });
}

/**
 * Leave or end a Jam atomically on the server before clearing local state.
 *
 * Marks `exitingCode` while the request is in flight so SSE echoes from our own
 * leave/end do not raise false "kicked" / duplicate "ended" toasts and safety
 * polls / React Query refetches cannot re-add the user via GET /party/{code}.
 * On failure, restores the pre-exit flag and rethrows loudly.
 */
export async function exitPartySession(
  code: string,
  mode: PartyExitMode,
  options?: { queryClient?: QueryClient },
): Promise<void> {
  const normalized = code.toUpperCase();
  usePartyStore.getState().beginExit(normalized);
  if (options?.queryClient) {
    await options.queryClient.cancelQueries({ queryKey: ["party", normalized] });
  }
  try {
    if (mode === "end") await api.endParty(normalized);
    else await api.leaveParty(normalized);
  } catch (error) {
    usePartyStore.getState().cancelExit(normalized);
    throw error;
  }
  options?.queryClient?.removeQueries({ queryKey: ["party", normalized] });
  // A slow leave response must not clear a subsequently joined Jam.
  if (usePartyStore.getState().exitingCode !== normalized) return;
  releaseLocalPartyOwnership();
  usePartyStore.getState().completeExit(normalized);
}
