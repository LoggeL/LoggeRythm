"use client";

import { useQuery } from "@tanstack/react-query";
import { useMe } from "@/hooks/useAuth";
import { api } from "@/lib/api";
import { radioHref } from "@/lib/radioStation";
import { radioStationStrings } from "@/lib/radioStationStrings";
import { usePlayerStore } from "@/store/player";
import type { Track } from "@/types";

/** Both search entry points use the same short-lived, account-scoped result. */
export function useLyricSearch(query: string, active: boolean) {
  const account = useMe().data?.id;
  const terms = query.replace(/['’‘]/g, "").match(/[\p{L}\p{N}]+/gu) ?? [];
  const tooLong = terms.length > 24 || query.length > 160;
  const enough = terms.length >= 2 || (terms[0]?.length ?? 0) >= 4;
  const wantLyrics = active && account != null && enough && !tooLong;
  const lyricQ = useQuery({
    queryKey: ["search", "lyrics", wantLyrics ? query : "", account],
    queryFn: ({ signal }) => api.searchLyrics(query, signal),
    enabled: wantLyrics, staleTime: 0, gcTime: 0, retry: false,
  });
  return { wantLyrics, tooLong, singleWord: terms.length === 1, lyricQ, lines: wantLyrics ? lyricQ.data ?? [] : [] };
}

export function playLine(track: Track, at?: number) {
  const before = usePlayerStore.getState();
  if (at !== undefined && (before.remoteBridge || before.partyBridge || before.karaokeAudioOwned)) return;
  if (before.queue[before.index]?.id !== track.id) {
    before.playQueue([track], 0, radioStationStrings.from(track.title), { station: radioHref("song", track.id) });
  } else if (at === undefined) {
    before.toggle();
  }
  if (at === undefined) return;
  const player = usePlayerStore.getState();
  if (player.queue[player.index]?.id !== track.id) throw new Error("Lyric seek lost the selected song");
  player.seek(at);
  if (!player.isPlaying) player.toggle();
}
