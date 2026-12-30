"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { newRecommendationSeed } from "@/lib/smartShuffle";
import { trackArtistLabel } from "@/lib/trackArtists";
import { formatTime } from "@/lib/format";
import { useAddToPlaylist } from "@/hooks/useLibrary";
import { useStrings } from "@/hooks/useStrings";
import { usePlayerStore } from "@/store/player";
import { toast } from "@/store/toast";
import Cover from "@/components/ui/Cover";
import QueryError from "@/components/ui/QueryError";
import { PlusIcon, RefreshIcon, SpinnerIcon } from "@/components/icons";
import type { Track } from "@/types";
import { playlistToolsStrings } from "./playlistToolsStrings";

/**
 * "Passende Titel" under an editable playlist: Deezer songs that fit it and
 * are not in it yet. "+" adds a song (its row leaves the list), "Neu laden"
 * draws a new batch, a click on the row plays the suggestions.
 */
export default function PlaylistRecommendations({
  playlistId,
  existingTrackIds,
}: {
  playlistId: string;
  existingTrackIds: ReadonlySet<string>;
}) {
  const s = useStrings(playlistToolsStrings);
  const title = s.recommendations.title;
  const [seed, setSeed] = useState(() => newRecommendationSeed());
  const [addingId, setAddingId] = useState<string | null>(null);
  const addToPlaylist = useAddToPlaylist();
  const playQueue = usePlayerStore((state) => state.playQueue);
  const query = useQuery({
    queryKey: ["playlist-recommendations", playlistId, seed],
    queryFn: () => api.playlistRecommendations(playlistId, seed),
    staleTime: Infinity,
    retry: false,
  });
  const seen = new Set<string>();
  const tracks = (query.data ?? []).filter((track) => {
    const id = String(track.id);
    if (existingTrackIds.has(id) || seen.has(id)) return false;
    seen.add(id);
    return true;
  });

  function handleAdd(track: Track) {
    if (addingId !== null) return;
    setAddingId(String(track.id));
    addToPlaylist.mutate(
      { id: playlistId, track },
      {
        onSuccess: () => toast.success(playlistToolsStrings.trackAdded(track.title)),
        onSettled: () => setAddingId(null),
      },
    );
  }

  return (
    <section aria-label={title} className="mt-8 border-t border-hairline pt-6">
      <div className="flex items-end justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold tracking-tight">{title}</h2>
          <p className="text-sm text-muted">{s.recommendations.subtitle}</p>
        </div>
        <button
          type="button"
          className="action-secondary min-h-9 shrink-0 px-3 text-xs"
          disabled={query.isFetching}
          onClick={() => setSeed(newRecommendationSeed())}
        >
          <RefreshIcon width={14} height={14} />
          {s.recommendations.reload}
        </button>
      </div>

      <QueryError label={title} query={query} className="mt-3" />

      {query.isPending && !query.isError && (
        <div role="status" aria-label={s.recommendations.loading} className="mt-3 flex flex-col gap-1">
          {[0, 1, 2].map((row) => (
            <div key={row} className="flex items-center gap-3 py-2">
              <span className="skeleton h-10 w-10 shrink-0 rounded-md" />
              <span className="flex min-w-0 flex-1 flex-col gap-1.5">
                <span className="skeleton h-3.5 w-1/2 rounded" />
                <span className="skeleton h-3 w-1/3 rounded" />
              </span>
            </div>
          ))}
        </div>
      )}

      {query.isSuccess && tracks.length === 0 && (
        <p role="status" className="mt-3 text-sm text-muted">
          {s.recommendations.empty}
        </p>
      )}

      {tracks.length > 0 && (
        <ul className="mt-3 flex flex-col divide-y divide-hairline">
          {tracks.map((track, index) => {
            const id = String(track.id);
            return (
              <li key={id} className="flex items-center gap-3 py-2">
                <button
                  type="button"
                  onClick={() => playQueue(tracks, index, title)}
                  aria-label={s.recommendations.play(track.title)}
                  className="flex min-w-0 flex-1 items-center gap-3 text-left"
                >
                  <Cover src={track.cover} className="h-10 w-10 shrink-0 rounded-md" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{track.title}</span>
                    <span className="block truncate text-xs text-muted">
                      {trackArtistLabel(track)}
                      {track.album ? ` · ${track.album}` : ""}
                    </span>
                  </span>
                </button>
                <span className="hidden font-mono text-xs tabular-nums text-subtle sm:inline">
                  {formatTime(track.duration_sec)}
                </span>
                <button
                  type="button"
                  disabled={addingId !== null}
                  onClick={() => handleAdd(track)}
                  aria-label={s.addTrack(track.title)}
                  className="action-secondary min-h-9 shrink-0 px-3 text-xs"
                >
                  {addingId === id ? (
                    <SpinnerIcon width={14} height={14} className="animate-spin" />
                  ) : (
                    <PlusIcon width={14} height={14} />
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
