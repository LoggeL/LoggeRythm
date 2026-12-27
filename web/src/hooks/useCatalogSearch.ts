"use client";

import { useQuery } from "@tanstack/react-query";
import {
  canSearch, searchAlbumsOptions, searchArtistsOptions, searchPlaylistsOptions, searchTracksOptions,
} from "@/lib/catalogQueries";
import type { SearchTab } from "@/app/search/results";

/**
 * One observer per section, shared by the search page, playlist and palette.
 * Detaching an unused key cancels the request only if no other surface needs it.
 * Check the cooldown on key changes too (a tab switch isn't always a remount).
 */
export function useCatalogSearch(term: string, tab: SearchTab | "quick-add" = "all") {
  const active = (kind: SearchTab) =>
    tab === "all" || tab === kind || (tab === "quick-add" && (kind === "track" || kind === "artist")) ? term : "";
  const track = active("track");
  const artist = active("artist");
  const album = active("album");
  const playlist = active("playlist");
  const tracks = useQuery({ ...searchTracksOptions(track), enabled: !!track && canSearch });
  const artists = useQuery({ ...searchArtistsOptions(artist), enabled: !!artist && canSearch });
  const albums = useQuery({ ...searchAlbumsOptions(album, tab === "all"), enabled: !!album && canSearch });
  const playlists = useQuery({ ...searchPlaylistsOptions(playlist, tab === "all"), enabled: !!playlist && canSearch });
  const sources = [
    ...(track ? [{ label: "Titel", result: tracks }] : []),
    ...(artist ? [{ label: "Künstler", result: artists }] : []),
    ...(album ? [{ label: "Alben", result: albums }] : []),
    ...(playlist ? [{ label: "Playlists", result: playlists }] : []),
  ];
  return { tracks, artists, albums, playlists, sources };
}
