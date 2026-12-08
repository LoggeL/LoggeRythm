"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { SEARCH_MIN_LENGTH, searchTracksOptions } from "@/lib/catalogQueries";
import { isRateLimitError } from "@/lib/rateLimit";
import { trackArtistLabel } from "@/lib/trackArtists";
import { formatTime } from "@/lib/format";
import { useSearchInput } from "@/hooks/useSearchInput";
import { useAddToPlaylist } from "@/hooks/useLibrary";
import { toast } from "@/store/toast";
import Avatar from "@/components/Avatar";
import SearchField from "@/components/SearchField";
import SearchRateLimitAlert from "@/components/SearchRateLimitAlert";
import Cover from "@/components/ui/Cover";
import QueryError from "@/components/ui/QueryError";
import { CheckIcon, ChevronLeftIcon, PlusIcon, SpinnerIcon } from "@/components/icons";
import type { ArtistSummary, Track } from "@/types";

/**
 * Inline Quick-Add search shown on editable playlists so listeners can search
 * songs AND artists (expanding an artist's top songs inline) and drop tracks
 * directly into the playlist without leaving the page.
 */
export default function PlaylistQuickAdd({
  playlistId,
  existingTrackIds,
}: {
  playlistId: string;
  existingTrackIds: ReadonlySet<string>;
}) {
  const search = useSearchInput("", playlistId);
  const addToPlaylist = useAddToPlaylist();
  const [addingId, setAddingId] = useState<string | null>(null);
  const [selectedArtist, setSelectedArtist] = useState<ArtistSummary | null>(null);

  const enabled = !search.preparing && search.query.length >= SEARCH_MIN_LENGTH;
  const tracksQuery = useQuery({
    ...searchTracksOptions(enabled ? search.query : ""),
    enabled: enabled && selectedArtist === null,
  });
  const artistsQuery = useQuery({
    queryKey: ["search-artists-quick-add", enabled ? search.query : ""],
    queryFn: ({ signal }) => api.searchArtists(search.query, signal),
    enabled: enabled && selectedArtist === null,
    staleTime: 60_000,
  });
  const artistTopQuery = useQuery({
    queryKey: ["artist-top-quick-add", selectedArtist ? String(selectedArtist.id) : ""],
    queryFn: ({ signal }) => api.artistTop(String(selectedArtist!.id), signal),
    enabled: selectedArtist !== null,
    staleTime: 60_000,
  });

  const artists =
    enabled && selectedArtist === null && !artistsQuery.isError
      ? (artistsQuery.data ?? []).slice(0, 6)
      : [];
  const tracks =
    selectedArtist !== null
      ? !artistTopQuery.isError
        ? (artistTopQuery.data ?? []).slice(0, 10)
        : []
      : enabled && !tracksQuery.isError
        ? (tracksQuery.data ?? []).slice(0, 8)
        : [];

  function handleAdd(track: Track) {
    const id = String(track.id);
    if (addingId !== null) return;
    setAddingId(id);
    addToPlaylist.mutate(
      { id: playlistId, track },
      {
        onSuccess: () => {
          toast.success(`„${track.title}“ hinzugefügt.`);
        },
        onSettled: () => setAddingId(null),
      },
    );
  }

  const activeErrorQuery =
    selectedArtist !== null
      ? artistTopQuery.isError
        ? artistTopQuery
        : null
      : enabled && tracksQuery.isError
        ? tracksQuery
        : null;

  const isLoadingList =
    selectedArtist !== null
      ? artistTopQuery.isLoading
      : search.input.trim().length >= SEARCH_MIN_LENGTH &&
        (search.preparing || tracksQuery.isLoading);

  return (
    <section aria-label="Titel zur Playlist hinzufügen" className="mt-8 border-t border-hairline pt-6">
      <h2 className="font-display text-lg font-bold tracking-tight">Titel schnell hinzufügen</h2>
      <SearchField
        value={search.input}
        onValueChange={(value) => {
          search.setInput(value);
          if (selectedArtist !== null) setSelectedArtist(null);
        }}
        onSubmit={() => {
          setSelectedArtist(null);
          search.submit();
        }}
        onClear={() => {
          setSelectedArtist(null);
          search.clear();
        }}
        label="Songs oder Interpreten zum Hinzufügen suchen"
        placeholder="Titel oder Interpret suchen…"
        className="mt-3 max-w-xl"
        inputProps={{
          onCompositionStart: () => search.setComposing(true),
          onCompositionEnd: () => search.setComposing(false),
        }}
      />

      {selectedArtist && (
        <div className="mt-3 flex max-w-2xl flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => setSelectedArtist(null)}
            className="action-secondary min-h-8 gap-1 px-2.5 text-xs"
          >
            <ChevronLeftIcon width={14} height={14} />
            Alle Ergebnisse
          </button>
          <div className="flex min-w-0 items-center gap-2">
            <Avatar src={selectedArtist.picture} name={selectedArtist.name} size={24} />
            <span className="truncate text-sm font-semibold">{selectedArtist.name}</span>
            <span className="label-mono text-subtle">Top-Songs</span>
          </div>
        </div>
      )}

      {selectedArtist === null && artists.length > 0 && (
        <div className="mt-3 max-w-2xl">
          <p className="label-mono mb-1.5 text-[10.5px] text-subtle">Interpreten</p>
          <div className="flex flex-wrap gap-1.5">
            {artists.map((artist) => (
              <button
                key={String(artist.id)}
                type="button"
                onClick={() => setSelectedArtist(artist)}
                className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-panel/70 py-1 pl-1 pr-3 text-xs font-semibold text-foreground transition-colors hover:border-accent/45 hover:bg-accent/10 hover:text-accent"
              >
                <Avatar src={artist.picture} name={artist.name} size={22} />
                <span className="max-w-[10rem] truncate">{artist.name}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {activeErrorQuery && (
        isRateLimitError(activeErrorQuery.error) ? (
          <SearchRateLimitAlert
            className="mt-3 max-w-xl"
            labels={["Suchergebnisse"]}
            error={activeErrorQuery.error}
            isFetching={activeErrorQuery.isFetching}
            onRetry={() => activeErrorQuery.refetch()}
          />
        ) : (
          <QueryError label="Suchergebnisse" query={activeErrorQuery} className="mt-3 max-w-xl" />
        )
      )}

      {isLoadingList && (
        <div role="status" aria-label="Suche läuft" className="mt-3 flex max-w-2xl flex-col gap-1">
          {[0, 1, 2, 3].map((row) => (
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

      {tracks.length > 0 && (
        <ul className="mt-3 flex max-w-2xl flex-col divide-y divide-hairline">
          {tracks.map((track) => {
            const id = String(track.id);
            const already = existingTrackIds.has(id);
            const busy = addingId === id;
            return (
              <li key={id} className="flex items-center gap-3 py-2">
                <Cover src={track.cover} className="h-10 w-10 shrink-0 rounded-md" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{track.title}</p>
                  <p className="truncate text-xs text-muted">
                    {trackArtistLabel(track)}
                    {track.album ? ` · ${track.album}` : ""}
                  </p>
                </div>
                <span className="hidden font-mono text-xs tabular-nums text-subtle sm:inline">
                  {formatTime(track.duration_sec)}
                </span>
                <button
                  type="button"
                  disabled={addingId !== null}
                  onClick={() => handleAdd(track)}
                  aria-label={`${track.title} zur Playlist hinzufügen`}
                  className={`min-h-9 shrink-0 px-3 text-xs ${already ? "action-secondary text-success" : "action-secondary"}`}
                >
                  {busy ? (
                    <SpinnerIcon width={14} height={14} className="animate-spin" />
                  ) : already ? (
                    <CheckIcon width={14} height={14} />
                  ) : (
                    <PlusIcon width={14} height={14} />
                  )}
                  {already ? "Nochmal" : "Hinzufügen"}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {selectedArtist !== null && artistTopQuery.isSuccess && tracks.length === 0 && (
        <p role="status" className="mt-3 text-sm text-muted">
          Keine Top-Songs für {selectedArtist.name} gefunden.
        </p>
      )}

      {selectedArtist === null && enabled && tracksQuery.isSuccess && tracks.length === 0 && artists.length === 0 && (
        <p role="status" className="mt-3 text-sm text-muted">
          Keine Titel oder Interpreten für „{search.query}“ gefunden.
        </p>
      )}
    </section>
  );
}
