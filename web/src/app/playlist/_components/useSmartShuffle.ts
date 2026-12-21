"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import {
  newRecommendationSeed,
  smartShuffleRecommendationTarget,
  smartShuffleSuggestions,
  SmartShuffleUnavailableError,
} from "@/lib/smartShuffle";
import { userMessage } from "@/lib/userMessage";
import { usePlayerStore } from "@/store/player";
import { toast } from "@/store/toast";
import type { Track } from "@/types";
import type { SmartShuffleControl } from "./CollectionActions";
import { isSmartShuffleQueue } from "./collectionPlayback";

/**
 * Smart Shuffle for a saved playlist: fetch fitting suggestions, then play the
 * playlist shuffled with one suggestion after every third song. Keep the
 * current queue in place if recommendations fail or playback has moved on.
 */
export function useSmartShuffle(playlistId: string, tracks: Track[], context: string): SmartShuffleControl {
  const [pending, setPending] = useState(false);
  const playSmartShuffle = usePlayerStore((state) => state.playSmartShuffle);
  const remoteControlled = usePlayerStore((state) => state.remoteBridge !== null && state.partyBridge === null);
  const active = usePlayerStore((state) =>
    isSmartShuffleQueue(
      { index: state.index, queue: state.queue, origins: state.origins, queueContext: state.queueContext },
      context,
      tracks,
    ),
  );

  async function start() {
    if (pending || tracks.length === 0) return;
    const { accountId, queue, partyBridge } = usePlayerStore.getState();
    setPending(true);
    try {
      if (remoteControlled) throw new SmartShuffleUnavailableError("remote-device");
      const fetched = await api.playlistRecommendations(
        playlistId,
        newRecommendationSeed(),
        smartShuffleRecommendationTarget(tracks.length),
      );
      const current = usePlayerStore.getState();
      if (current.accountId !== accountId || current.queue !== queue || current.partyBridge !== partyBridge) {
        throw new Error("Konto oder Warteschlange hat sich inzwischen geändert. Starte Smart Shuffle erneut.");
      }
      playSmartShuffle(tracks, smartShuffleSuggestions(fetched, tracks), context);
    } catch (cause) {
      console.error("[LoggeRythm] Smart Shuffle fehlgeschlagen:", cause);
      const detail = userMessage(cause);
      toast.error(`Smart Shuffle konnte nicht starten. ${detail}`);
    } finally {
      setPending(false);
    }
  }

  return { start: () => void start(), pending, active };
}
