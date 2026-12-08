import type { Track } from "@/types";

/** Case-insensitive "contains" over the given fields; an empty term matches all. */
export function matchesFilter(term: string, ...fields: (string | null | undefined)[]): boolean {
  const needle = term.trim().toLocaleLowerCase("de");
  if (!needle) return true;
  return fields.some((field) => !!field && field.toLocaleLowerCase("de").includes(needle));
}

/**
 * Case-insensitive multi-token track matcher across title, primary artist,
 * all credited artists in `track.artists`, album, and optional extra fields
 * (e.g. contributor name). Every whitespace-separated token must match, so
 * queries like "Peter Fox Haus" or "Henning May" match cleanly.
 */
export function matchesTrackFilter(
  term: string,
  track: Pick<Track, "title" | "artist" | "artists" | "album">,
  ...extraFields: (string | null | undefined)[]
): boolean {
  const tokens = term
    .trim()
    .toLocaleLowerCase("de")
    .split(/\s+/u)
    .filter(Boolean);
  if (tokens.length === 0) return true;

  const haystackParts: string[] = [];
  if (track.title) haystackParts.push(track.title);
  if (track.artist) haystackParts.push(track.artist);
  if (track.artists) {
    for (const credit of track.artists) {
      if (credit?.name) haystackParts.push(credit.name);
    }
  }
  if (track.album) haystackParts.push(track.album);
  for (const field of extraFields) {
    if (field) haystackParts.push(field);
  }
  const haystack = haystackParts.join(" ").toLocaleLowerCase("de");
  return tokens.every((token) => haystack.includes(token));
}

/** Lists shorter than this are scanned faster than they are filtered. */
export const FILTER_THRESHOLD = 10;
