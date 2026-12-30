import type { AlbumSummary, CatalogState, GenreDetail } from "@/types";
import { catalogResponseStrings } from "./catalogResponseStrings";

type Chart = Pick<GenreDetail, "tracks" | "artists" | "albums">;
type Row = Record<string, unknown>;

function record(value: unknown): value is Row {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasName(row: unknown, key: "title" | "name"): boolean {
  return record(row) && (typeof row.id === "string" && !!row.id || Number.isSafeInteger(row.id))
    && typeof row[key] === "string";
}

export function decodeAlbumList(payload: unknown): AlbumSummary[] {
  if (!Array.isArray(payload) || !payload.every((item) => hasName(item, "title"))) {
    throw new Error(catalogResponseStrings.incompleteAlbums);
  }
  return payload;
}

/** Never cache a malformed 200 response as a chart with zero songs. */
export function decodeGenreChart(payload: unknown): Chart {
  if (!record(payload) || !Array.isArray(payload.artists) || !Array.isArray(payload.tracks)
    || !payload.tracks.every((item) => hasName(item, "title"))
    || !payload.artists.every((item) => hasName(item, "name"))) {
    throw new Error(catalogResponseStrings.incompleteGenreChart);
  }
  return { tracks: payload.tracks, artists: payload.artists, albums: decodeAlbumList(payload.albums) };
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** A refresh may carry the last usable list while its new results are pending. */
export function decodeSnapshot<T>(payload: unknown, decodeItems: (raw: unknown) => T[]): CatalogState<T> {
  if (!record(payload)
    || !(payload.state === "ready" || payload.state === "failed" || payload.state === "loading")
    || !count(payload.completed) || !count(payload.total)
    || !Array.isArray(payload.missing) || !payload.missing.every((entry) => typeof entry === "string")
    || !(payload.error === null || typeof payload.error === "string")
    || !(payload.updated_at === null || typeof payload.updated_at === "string")
    || (payload.state === "ready" && payload.items === null)) {
    throw new Error(catalogResponseStrings.incompleteSnapshot);
  }
  return {
    state: payload.state, completed: payload.completed, total: payload.total,
    missing: payload.missing, updated_at: payload.updated_at, error: payload.error,
    items: payload.items === null ? null : decodeItems(payload.items),
  };
}
