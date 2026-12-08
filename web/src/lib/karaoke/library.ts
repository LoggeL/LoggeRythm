import type {
  ArtistRef,
  KaraokeLibraryEntry,
  KaraokeLibraryResponse,
  KaraokePitchSummary,
  KaraokeWordAlignment,
  Track,
} from "@/types";
import { api } from "@/lib/api";

export const KARAOKE_LIBRARY_QUERY_KEY = ["karaoke-library"] as const;

type JsonObject = Record<string, unknown>;

function asObject(value: unknown, path: string): JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${path} muss ein Objekt sein`);
  }
  return value as JsonObject;
}

function asString(value: unknown, path: string): string {
  if (typeof value !== "string") {
    throw new Error(`${path} muss ein Text sein`);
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
    throw new Error(`${path} muss eine endliche Zahl sein`);
  }
  return value;
}

function decodeArtists(value: unknown, path: string): ArtistRef[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) {
    throw new Error(`${path} muss eine Liste sein`);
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
    throw new Error(`${path}.id muss eine nicht-leere Track-ID sein`);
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
    throw new Error(`${path} benötigt aligned_lines und text_lines`);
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
    throw new Error(`${path} enthält fehlende Pitch-Summary-Felder`);
  }
  return {
    note_count: noteCount,
    golden_count: goldenCount,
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
    throw new Error("KaraokeLibrary.tracks muss eine Liste sein");
  }
  const tracks: KaraokeLibraryEntry[] = root.tracks.map((item, idx) => {
    const path = `KaraokeLibrary.tracks[${idx}]`;
    const obj = asObject(item, path);
    const durationS = asOptionalNumber(obj.duration_s, `${path}.duration_s`);
    const storageBytes = asOptionalNumber(obj.storage_bytes, `${path}.storage_bytes`);
    if (storageBytes !== null && storageBytes < 0) {
      throw new Error(`${path}.storage_bytes darf nicht negativ sein`);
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

/** Format Karaoke artifact disk usage in German locale (e.g. `11,4 MB`, `820 KB`). */
export function formatKaraokeStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    throw new RangeError(`Ungültige Dateigröße: ${bytes}`);
  }
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toLocaleString("de-DE", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })} GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toLocaleString("de-DE", {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    })} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024).toLocaleString("de-DE")} KB`;
  }
  return `${Math.round(bytes)} B`;
}
