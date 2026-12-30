import type {
  ArtistRef,
  KaraokeLibraryEntry,
  KaraokeLibraryResponse,
  KaraokePitchSummary,
  KaraokeWordAlignment,
  Track,
} from "@/types";
import { api } from "@/lib/api";
import { matchesTrackFilter } from "@/app/library/_tabs/filter";
import { formatNumber, localeTag } from "@/lib/i18n";
import { libraryStrings } from "./libraryStrings";

export const KARAOKE_LIBRARY_QUERY_KEY = ["karaoke-library"] as const;

type JsonObject = Record<string, unknown>;

function asObject(value: unknown, path: string): JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(libraryStrings.notObject(path));
  }
  return value as JsonObject;
}

function asString(value: unknown, path: string): string {
  if (typeof value !== "string") {
    throw new Error(libraryStrings.notText(path));
  }
  return value;
}

function asOptionalString(value: unknown, path: string): string | null {
  if (value === undefined || value === null) return null;
  return asString(value, path);
}

function asOptionalNumber(value: unknown, path: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(libraryStrings.notNumber(path));
  }
  return value;
}

function decodeArtists(value: unknown, path: string): ArtistRef[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) {
    throw new Error(libraryStrings.notList(path));
  }
  return value.map((item, idx) => {
    const obj = asObject(item, `${path}[${idx}]`);
    const rawId = obj.id;
    const id =
      typeof rawId === "string" || typeof rawId === "number"
        ? rawId
        : "";
    return {
      id,
      name: asString(obj.name, `${path}[${idx}].name`),
    };
  });
}

function decodeLibraryTrack(
  value: unknown,
  path: string,
  fallbackDurationS: number | null,
): Track {
  const obj = asObject(value, path);
  const rawId = obj.id;
  if (
    (typeof rawId !== "string" && typeof rawId !== "number") ||
    String(rawId).trim().length === 0
  ) {
    throw new Error(libraryStrings.noTrackId(`${path}.id`));
  }
  const title = asString(obj.title, `${path}.title`);
  const artist = asString(obj.artist, `${path}.artist`);
  const album =
    obj.album === undefined || obj.album === null
      ? ""
      : asString(obj.album, `${path}.album`);
  const cover =
    obj.cover === undefined || obj.cover === null
      ? ""
      : asString(obj.cover, `${path}.cover`);

  const durationSecRaw =
    typeof obj.duration_sec === "number" && Number.isFinite(obj.duration_sec)
      ? obj.duration_sec
      : typeof obj.duration === "number" && Number.isFinite(obj.duration)
        ? obj.duration
        : fallbackDurationS ?? 0;

  const artists = decodeArtists(obj.artists, `${path}.artists`);

  const track: Track = {
    id: String(rawId),
    title,
    artist,
    album,
    cover,
    duration_sec: Math.max(0, Math.round(durationSecRaw)),
  };

  if (typeof obj.artist_id === "string" || typeof obj.artist_id === "number") {
    track.artist_id = obj.artist_id;
  }
  if (typeof obj.album_id === "string" || typeof obj.album_id === "number") {
    track.album_id = obj.album_id;
  }
  if (artists && artists.length > 0) {
    track.artists = artists;
  }
  if (typeof obj.preview_url === "string") {
    track.preview_url = obj.preview_url;
  }
  return track;
}

function decodeWordAlignment(
  value: unknown,
  path: string,
): KaraokeWordAlignment | null {
  if (value === undefined || value === null) return null;
  const obj = asObject(value, path);
  const aligned = asOptionalNumber(obj.aligned_lines, `${path}.aligned_lines`);
  const total = asOptionalNumber(obj.text_lines, `${path}.text_lines`);
  if (aligned === null || total === null) {
    throw new Error(libraryStrings.noLineCounts(path));
  }
  return { aligned_lines: aligned, text_lines: total };
}

function decodePitchSummary(
  value: unknown,
  path: string,
): KaraokePitchSummary | null {
  if (value === undefined || value === null) return null;
  const obj = asObject(value, path);
  const noteCount = asOptionalNumber(obj.note_count, `${path}.note_count`);
  const goldenCount = asOptionalNumber(obj.golden_count, `${path}.golden_count`);
  const minMidi = asOptionalNumber(obj.min_midi, `${path}.min_midi`);
  const maxMidi = asOptionalNumber(obj.max_midi, `${path}.max_midi`);
  const medianMidi = asOptionalNumber(obj.median_midi, `${path}.median_midi`);
  if (
    noteCount === null ||
    goldenCount === null ||
    minMidi === null ||
    maxMidi === null ||
    medianMidi === null
  ) {
    throw new Error(libraryStrings.noPitchSummary(path));
  }
  if (!Number.isInteger(minMidi) || !Number.isInteger(maxMidi) || minMidi < 0 || maxMidi > 127 || minMidi > maxMidi) {
    throw new Error(libraryStrings.invalidRange(path, minMidi, maxMidi));
  }
  const rapCount = asOptionalNumber(obj.rap_count, `${path}.rap_count`);
  return {
    note_count: noteCount,
    golden_count: goldenCount,
    ...(rapCount === null ? {} : { rap_count: rapCount }),
    min_midi: minMidi,
    max_midi: maxMidi,
    median_midi: medianMidi,
  };
}

/**
 * Strict wire decoder for `GET /api/karaoke/library`.
 * Throws loudly with the exact offending field path on contract drift.
 */
export function decodeKaraokeLibrary(value: unknown): KaraokeLibraryResponse {
  const root = asObject(value, "KaraokeLibrary");
  if (!Array.isArray(root.tracks)) {
    throw new Error(libraryStrings.notList("KaraokeLibrary.tracks"));
  }
  const tracks: KaraokeLibraryEntry[] = root.tracks.map((item, idx) => {
    const path = `KaraokeLibrary.tracks[${idx}]`;
    const obj = asObject(item, path);
    const durationS = asOptionalNumber(obj.duration_s, `${path}.duration_s`);
    const storageBytes = asOptionalNumber(obj.storage_bytes, `${path}.storage_bytes`);
    if (storageBytes !== null && storageBytes < 0) {
      throw new Error(libraryStrings.negative(`${path}.storage_bytes`));
    }
    return {
      track: decodeLibraryTrack(obj.track, `${path}.track`, durationS),
      prepared_at: asOptionalString(obj.prepared_at, `${path}.prepared_at`),
      duration_s: durationS,
      lyrics_source: asOptionalString(obj.lyrics_source, `${path}.lyrics_source`),
      word_alignment: decodeWordAlignment(
        obj.word_alignment,
        `${path}.word_alignment`,
      ),
      pitch_summary: decodePitchSummary(
        obj.pitch_summary,
        `${path}.pitch_summary`,
      ),
      storage_bytes: storageBytes,
    };
  });
  return { tracks };
}

export async function fetchKaraokeLibrary(
  signal?: AbortSignal,
): Promise<KaraokeLibraryResponse> {
  const raw = await api.getKaraokeLibrary(signal);
  return decodeKaraokeLibrary(raw);
}

/** Format Karaoke artifact disk usage in the app language (e.g. `11,4 MB` or `11.4 MB`, `820 KB`). */
export function formatKaraokeStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    throw new RangeError(`Invalid file size: ${bytes}`);
  }
  if (bytes >= 1024 * 1024 * 1024) {
    return `${formatNumber(bytes / (1024 * 1024 * 1024), {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })} GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${formatNumber(bytes / (1024 * 1024), {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    })} MB`;
  }
  if (bytes >= 1024) {
    return `${formatNumber(Math.round(bytes / 1024))} KB`;
  }
  return `${Math.round(bytes)} B`;
}

export type KaraokeSongOrder = "newest" | "title" | "artist" | "duration" | "range" | "queue";

export interface KaraokeSongFilter {
  term: string;
  order: KaraokeSongOrder;
  queuedOnly: boolean;
  lowest: number | null;
  highest: number | null;
}

/** A zero-note analysis has synthetic pitch extrema. It cannot establish a vocal range. */
export function vocalRange(entry: KaraokeLibraryEntry): KaraokePitchSummary | null {
  const pitch = entry.pitch_summary;
  return pitch && pitch.note_count > 0 && pitch.rap_count !== pitch.note_count ? pitch : null;
}

function span(entry: KaraokeLibraryEntry): number {
  const range = vocalRange(entry);
  return range ? range.max_midi - range.min_midi : Infinity;
}

/** Preserve server order for ties. Never sort React Query's shared response in place. */
export function selectKaraokeSongs(
  entries: readonly KaraokeLibraryEntry[],
  queuePositions: ReadonlyMap<string, number>,
  { term, order, queuedOnly, lowest, highest }: KaraokeSongFilter,
): KaraokeLibraryEntry[] {
  const matches = entries.filter((entry) => {
    if (queuedOnly && !queuePositions.has(String(entry.track.id))) return false;
    if (lowest !== null || highest !== null) {
      const pitch = vocalRange(entry);
      if (!pitch || (lowest !== null && pitch.min_midi < lowest) || (highest !== null && pitch.max_midi > highest)) {
        return false;
      }
    }
    return !term.trim() || matchesTrackFilter(term, entry.track);
  });
  if (order === "newest") return matches;
  const byName = new Intl.Collator(localeTag(), { numeric: true, sensitivity: "base" });
  return matches.sort((a, b) => {
    switch (order) {
      case "title":
      case "artist":
        return byName.compare(a.track[order], b.track[order]);
      case "duration":
        return (a.track.duration_sec || Infinity) - (b.track.duration_sec || Infinity);
      case "range":
        return span(a) - span(b);
      case "queue":
        return (queuePositions.get(String(a.track.id)) ?? Infinity) - (queuePositions.get(String(b.track.id)) ?? Infinity);
    }
  });
}

/** Starting the first song consumes its queue slot. Existing entries keep their positions relative to one another. */
export function planKaraokeSet(
  matches: readonly KaraokeLibraryEntry[],
  queuePositions: ReadonlyMap<string, number>,
  capacity: number,
) {
  if (!matches.length) return null;
  const first = matches[0].track;
  const append: Track[] = [];
  let free = capacity - queuePositions.size + Number(queuePositions.has(String(first.id)));
  let count = 1;
  for (; count < matches.length; count++) {
    const track = matches[count].track;
    if (queuePositions.has(String(track.id))) continue;
    if (free <= 0) break;
    append.push(track);
    free--;
  }
  return { first, append, count };
}
