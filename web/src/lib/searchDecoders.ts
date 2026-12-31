import type { ArtistSummary, PlaylistSearchResult, Track, UserSearchResult } from "@/types";
import { catalogResponseStrings as s } from "./catalogResponseStrings";

type SearchRecord = Record<string, unknown>;

function invalid(path: string, expected: keyof typeof s.expected): never {
  throw new Error(s.invalidSearch(path, s.expected[expected]));
}

function record(value: unknown, path: string): SearchRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    invalid(path, "object");
  }
  return value as SearchRecord;
}

function identifier(value: unknown, path: string, stringOnly = false): void {
  const validString = typeof value === "string" && /^[0-9]+$/.test(value) && /[1-9]/.test(value);
  const validNumber = !stringOnly && typeof value === "number" && Number.isSafeInteger(value) && value > 0;
  if (!validString && !validNumber) invalid(path, "id");
}

function text(value: unknown, path: string, required = false): void {
  if (value === undefined && !required) return;
  if (typeof value !== "string" || (required && !value.trim())) {
    invalid(path, required ? "requiredText" : "text");
  }
}

function number(value: unknown, path: string, integer = false, nullable = false): void {
  if (value === undefined || (nullable && value === null)) return;
  if (typeof value !== "number" || !Number.isFinite(value) || (integer && (!Number.isSafeInteger(value) || value < 0))) {
    invalid(path, integer ? "integer" : "number");
  }
}

function rows(value: unknown, validate: (row: SearchRecord, path: string) => void): SearchRecord[] {
  if (!Array.isArray(value)) invalid("results", "list");
  value.forEach((item, index) => {
    const path = `results[${index}]`;
    validate(record(item, path), path);
  });
  return value as SearchRecord[];
}

export function decodeSearchTracks(value: unknown): Track[] {
  return rows(value, (row, path) => {
    identifier(row.id, `${path}.id`, true);
    text(row.title, `${path}.title`, true);
    for (const field of ["artist", "album", "cover", "release_date", "isrc"]) {
      text(row[field], `${path}.${field}`);
    }
    for (const field of ["artist_id", "album_id"]) {
      if (row[field] !== undefined && row[field] !== "") identifier(row[field], `${path}.${field}`);
    }
    if (row.artists !== undefined) {
      if (!Array.isArray(row.artists)) invalid(`${path}.artists`, "list");
      row.artists.forEach((artist, index) => {
        const artistPath = `${path}.artists[${index}]`;
        const credit = record(artist, artistPath);
        if (credit.id !== undefined && credit.id !== "") identifier(credit.id, `${artistPath}.id`);
        text(credit.name, `${artistPath}.name`, true);
      });
    }
    number(row.duration_sec, `${path}.duration_sec`, true);
    number(row.rank, `${path}.rank`, true);
    if (row.preview_url !== null) text(row.preview_url, `${path}.preview_url`);
    for (const field of ["loudness_gain_db", "loudness_lufs", "loudness_peak"]) {
      number(row[field], `${path}.${field}`, false, true);
    }
  }) as unknown as Track[];
}

export type LyricHit = {
  track: Track;
  excerpt: string;
  highlights: number[];
  approximate: boolean;
  times: number[];
};

export function decodeLyricHits(value: unknown): LyricHit[] {
  return rows(value, (row, path) => {
    decodeSearchTracks([row.track]);
    text(row.excerpt, `${path}.excerpt`, true);
    if (typeof row.approximate !== "boolean") invalid(`${path}.approximate`, "boolean");
    const count = (row.excerpt as string).split(" ").length;
    if (!Array.isArray(row.highlights) || !row.highlights.length) invalid(`${path}.highlights`, "list");
    for (const i of row.highlights) {
      if (!Number.isSafeInteger(i) || i < 0 || i >= count) invalid(`${path}.highlights`, "integer");
    }
    if (!Array.isArray(row.times)) invalid(`${path}.times`, "list");
    let last = -1;
    for (const t of row.times) {
      if (!Number.isFinite(t) || t < 0 || t <= last) invalid(`${path}.times`, "number");
      last = t;
    }
  }) as unknown as LyricHit[];
}

export function decodeSearchArtists(value: unknown): ArtistSummary[] {
  return rows(value, (row, path) => {
    identifier(row.id, `${path}.id`);
    text(row.name, `${path}.name`, true);
    text(row.picture, `${path}.picture`);
  }) as unknown as ArtistSummary[];
}

export function decodeSearchUsers(value: unknown): UserSearchResult[] {
  return rows(value, (row, path) => {
    identifier(row.id, `${path}.id`);
    text(row.display_name, `${path}.display_name`, true);
    if (row.avatar_url !== null) text(row.avatar_url, `${path}.avatar_url`);
    for (const field of ["following", "follows_you"]) {
      if (typeof row[field] !== "boolean") invalid(`${path}.${field}`, "boolean");
    }
  }) as unknown as UserSearchResult[];
}

export function decodeSearchPlaylists(value: unknown): PlaylistSearchResult[] {
  return rows(value, (row, path) => {
    identifier(row.id, `${path}.id`);
    text(row.title, `${path}.title`, true);
    text(row.cover, `${path}.cover`);
    if (row.track_count === undefined) invalid(`${path}.track_count`, "integer");
    number(row.track_count, `${path}.track_count`, true);
  }) as unknown as PlaylistSearchResult[];
}
