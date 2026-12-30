/**
 * Strict decoder & shareable summary formatter for `GET /api/me/stats/insights`
 * (Personal Wrapped Insights, S4.4). Fails loudly on contract violations.
 */

import type {
  ArtistRef,
  StatEntry,
  StatsInsightsRange,
  TimestampedPlay,
  UserStatsInsights,
} from "@/types";
import { formatNumber } from "./i18n";
import { statsInsightsStrings } from "./statsInsightsStrings";

export const INSIGHTS_RANGES: readonly StatsInsightsRange[] = ["7d", "30d", "90d", "year", "all"];

const VALID_RANGES = new Set<string>(INSIGHTS_RANGES);

function invalid(path: string, expectation: string): Error {
  return new Error(statsInsightsStrings.invalid(path, expectation));
}

function expectObject(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw invalid(path, statsInsightsStrings.expected.object);
  }
  return value as Record<string, unknown>;
}

function expectNonNegativeInt(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw invalid(path, statsInsightsStrings.expected.integer);
  }
  return value;
}

function expectNonNegativeNumber(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw invalid(path, statsInsightsStrings.expected.number);
  }
  return value;
}

function expectString(value: unknown, path: string): string {
  if (typeof value !== "string") {
    throw invalid(path, statsInsightsStrings.expected.text);
  }
  return value;
}

function decodeStatEntries(value: unknown, path: string): StatEntry[] {
  if (!Array.isArray(value)) {
    throw invalid(path, statsInsightsStrings.expected.list);
  }
  return value.map((raw, idx) => {
    const obj = expectObject(raw, `${path}[${idx}]`);
    return {
      key: expectString(obj.key, `${path}[${idx}].key`),
      label: expectString(obj.label, `${path}[${idx}].label`),
      sublabel: expectString(obj.sublabel ?? "", `${path}[${idx}].sublabel`),
      cover: expectString(obj.cover ?? "", `${path}[${idx}].cover`),
      count: expectNonNegativeInt(obj.count, `${path}[${idx}].count`),
    };
  });
}

function decodeArtistRefs(value: unknown, path: string): ArtistRef[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw invalid(path, statsInsightsStrings.expected.list);
  }
  return value.map((raw, idx) => {
    const obj = expectObject(raw, `${path}[${idx}]`);
    const id = obj.id;
    if (typeof id !== "string" && typeof id !== "number") {
      throw invalid(`${path}[${idx}].id`, statsInsightsStrings.expected.artistId);
    }
    return { id, name: expectString(obj.name, `${path}[${idx}].name`) };
  });
}

function decodeRecentPlays(value: unknown, path: string): TimestampedPlay[] {
  if (!Array.isArray(value)) {
    throw invalid(path, statsInsightsStrings.expected.list);
  }
  return value.map((raw, idx) => {
    const obj = expectObject(raw, `${path}[${idx}]`);
    return {
      id: expectString(obj.id, `${path}[${idx}].id`),
      title: expectString(obj.title, `${path}[${idx}].title`),
      artist: expectString(obj.artist, `${path}[${idx}].artist`),
      artist_id: expectString(obj.artist_id ?? "", `${path}[${idx}].artist_id`),
      artists: decodeArtistRefs(obj.artists, `${path}[${idx}].artists`),
      album: expectString(obj.album ?? "", `${path}[${idx}].album`),
      album_id: expectString(obj.album_id ?? "", `${path}[${idx}].album_id`),
      cover: expectString(obj.cover ?? "", `${path}[${idx}].cover`),
      duration_sec: expectNonNegativeNumber(obj.duration_sec ?? 0, `${path}[${idx}].duration_sec`),
      played_at: expectString(obj.played_at, `${path}[${idx}].played_at`),
    };
  });
}

function decodeIntHistogram(value: unknown, expectedLength: number, path: string): number[] {
  if (!Array.isArray(value) || value.length !== expectedLength) {
    throw invalid(path, statsInsightsStrings.expected.values(expectedLength));
  }
  return value.map((entry, idx) => expectNonNegativeInt(entry, `${path}[${idx}]`));
}

export function decodeUserStatsInsights(raw: unknown): UserStatsInsights {
  const obj = expectObject(raw, "root");
  const range = expectString(obj.range, "range");
  if (!VALID_RANGES.has(range)) {
    throw invalid("range", statsInsightsStrings.expected.range(JSON.stringify(range)));
  }
  return {
    range: range as StatsInsightsRange,
    listening_sec: expectNonNegativeNumber(obj.listening_sec, "listening_sec"),
    play_count: expectNonNegativeInt(obj.play_count, "play_count"),
    unique_tracks: expectNonNegativeInt(obj.unique_tracks, "unique_tracks"),
    unique_artists: expectNonNegativeInt(obj.unique_artists, "unique_artists"),
    top_tracks: decodeStatEntries(obj.top_tracks, "top_tracks"),
    top_artists: decodeStatEntries(obj.top_artists, "top_artists"),
    top_albums: decodeStatEntries(obj.top_albums, "top_albums"),
    current_streak_days: expectNonNegativeInt(obj.current_streak_days, "current_streak_days"),
    longest_streak_days: expectNonNegativeInt(obj.longest_streak_days, "longest_streak_days"),
    hourly_distribution: decodeIntHistogram(obj.hourly_distribution, 24, "hourly_distribution"),
    weekday_distribution: decodeIntHistogram(obj.weekday_distribution, 7, "weekday_distribution"),
    new_artists_count: expectNonNegativeInt(obj.new_artists_count, "new_artists_count"),
    recent_plays: decodeRecentPlays(obj.recent_plays, "recent_plays"),
  };
}

export function formatListeningHours(seconds: number): string {
  if (seconds < 60) return statsInsightsStrings.seconds(Math.round(seconds));
  if (seconds < 3600) return statsInsightsStrings.minutes(Math.round(seconds / 60));
  const hours = seconds / 3600;
  return statsInsightsStrings.hours(formatNumber(hours, { maximumFractionDigits: hours >= 100 ? 0 : 1 }));
}

export function formatInsightsSummaryText(
  insights: UserStatsInsights,
  displayName?: string | null,
): string {
  const text = statsInsightsStrings.summary;
  const rangeLabel = statsInsightsStrings.ranges[insights.range];
  const header = displayName ? text.titleFor(rangeLabel, displayName) : text.title(rangeLabel);
  const lines = [
    header,
    text.listened(formatListeningHours(insights.listening_sec), insights.play_count),
    text.variety(insights.unique_tracks, insights.unique_artists, insights.new_artists_count),
  ];
  if (insights.longest_streak_days > 0) {
    lines.push(text.streak(insights.current_streak_days, insights.longest_streak_days));
  }
  if (insights.top_artists.length > 0) {
    lines.push(
      text.topArtists(insights.top_artists.slice(0, 3).map((a) => a.label).join(", ")),
    );
  }
  if (insights.top_tracks.length > 0) {
    lines.push(
      text.topTracks(insights.top_tracks.slice(0, 3).map((t) => `${t.label}${t.sublabel ? ` (${t.sublabel})` : ""}`).join(" · ")),
    );
  }
  return lines.join("\n");
}
