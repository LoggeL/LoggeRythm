"use client";

import { useMe } from "@/hooks/useAuth";
import { accountStorageKey } from "@/lib/accountStorage";
import { useLocalJson } from "@/hooks/useLocalJson";
import type { Track } from "@/types";
import { recentStrings } from "./recentStrings";

const RECENT_TRACKS_KEY = "sf_recent_tracks";
const EMPTY_TRACKS: Track[] = [];

/**
 * The listening history the player keeps on this device, newest first.
 * A stored value that is not a list is a corrupted history and fails loudly.
 */
export function useRecentTracks(): Track[] {
  const { data: me } = useMe();
  const key = me ? accountStorageKey(RECENT_TRACKS_KEY, me.id) : null;
  const [recent] = useLocalJson<Track[]>(key, EMPTY_TRACKS);
  if (!Array.isArray(recent)) {
    throw new Error(recentStrings.invalidTracks(RECENT_TRACKS_KEY));
  }
  return recent;
}
