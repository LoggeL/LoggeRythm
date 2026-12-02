"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import {
  newRecommendationSeed,
  smartShuffleRecommendationTarget,
  smartShuffleSuggestions,
  SmartShuffleUnavailableError,
} from "@/lib/smartShuffle";
import { usePlayerStore } from "@/store/player";
import { toast } from "@/store/toast";
import type { Track } from "@/types";
import { useShufflePlay, type SmartShuffleControl } from "./CollectionActions";
import { isSmartShuffleQueue } from "./collectionPlayback";

/**
 * Smart Shuffle for a saved playlist: fetch fitting suggestions, then play the
 * playlist shuffled with one suggestion after every third song. Any failure
 * (no suggestions, network, Connect remote) starts the ordinary shuffle and
 * says so in an error toast — never silently, as on Android.
 */
export function useSmartShuffle(playlistId: string, tracks: Track[], context: string): SmartShuffleControl {
  const [pending, setPending] = useState(false);
  const playSmartShuffle = usePlayerStore((state) => state.playSmartShuffle);
  const remoteControlled = usePlayerStore((state) => state.remoteBridge !== null && state.partyBridge === null);
  const shufflePlay = useShufflePlay(tracks, context);
  const active = usePlayerStore((state) =>
    isSmartShuffleQueue(
      { index: state.index, queue: state.queue, origins: state.origins, queueContext: state.queueContext },
      context,
      tracks,
    ),
  );

  async function start() {
    if (pending || tracks.length === 0) return;
    setPending(true);
    try {
      if (remoteControlled) throw new SmartShuffleUnavailableError("remote-device");
      const fetched = await api.playlistRecommendations(
        playlistId,
        newRecommendationSeed(),
        smartShuffleRecommendationTarget(tracks.length),
      );
      playSmartShuffle(tracks, smartShuffleSuggestions(fetched, tracks), context);
    } catch (cause) {
      console.error("[LoggeRythm] Smart Shuffle fehlgeschlagen, normale Zufallswiedergabe startet:", cause);
      const detail = cause instanceof Error ? cause.message : String(cause);
      toast.error(`Smart Shuffle fehlgeschlagen, normale Zufallswiedergabe läuft: ${detail}`);
      shufflePlay();
    } finally {
      setPending(false);
    }
  }

  return { start: () => void start(), pending, active };
}
