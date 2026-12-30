import type { AdminUsageRange, TrackRequestSource } from "@/types";
import type { UsageSortKey } from "./adminUsage";
import { defineStrings } from "./i18n";

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** Names, durations and errors of the admin usage data. */
export const adminUsageStrings = defineStrings({
  de: {
    ranges: {
      "7d": "7 Tage",
      "30d": "30 Tage",
      all: "Gesamt",
    } as Record<AdminUsageRange, string>,
    sources: {
      stream: "Stream",
      preload: "Vorladen",
      playlist_export: "Playlist-Export",
      party_preload: "Jam-Preload",
      radar_preload: "Release-Radar",
      lyrics_ai: "KI-Songtext",
      karaoke: "Karaoke",
    } as Record<TrackRequestSource, string>,
    sorts: {
      plays: "Wiedergaben",
      listening_sec: "Hörzeit",
      tracks_requested: "Angeforderte Titel",
      exclusive_bytes: "Speicher (exklusiv)",
      accessed_bytes: "Speicher (genutzt)",
      last_active_at: "Zuletzt aktiv",
    } as Record<UsageSortKey, string>,
    invalid: (path: string, expectation: string) => `Ungültige Nutzungsdaten (${path}): ${expectation}.`,
    fields: {
      bytes: "Speicherwert",
      listeningTime: "Hörzeit",
      timestamp: "Zeitstempel",
    },
    duration: {
      zero: "0 Min.",
      underOneMinute: "< 1 Min.",
      minutes: (minutes: number) => `${minutes} Min.`,
      hours: (hours: number) => `${hours} Std.`,
      hoursMinutes: (hours: number, minutes: number) => `${hours} Std. ${minutes} Min.`,
      days: (days: number) => `${days} T.`,
      daysHours: (days: number, hours: number) => `${days} T. ${hours} Std.`,
    },
    ago: {
      never: "Nie",
      now: "gerade eben",
      minutes: (minutes: number) => `vor ${minutes} Min.`,
      hours: (hours: number) => `vor ${hours} Std.`,
      yesterday: "gestern",
      days: (days: number) => `vor ${days} Tagen`,
      weeks: (weeks: number) => (weeks === 1 ? "vor 1 Woche" : `vor ${weeks} Wochen`),
    },
  },
  en: {
    ranges: {
      "7d": "7 days",
      "30d": "30 days",
      all: "All time",
    },
    sources: {
      stream: "Stream",
      preload: "Preload",
      playlist_export: "Playlist export",
      party_preload: "Jam preload",
      radar_preload: "Release Radar",
      lyrics_ai: "AI lyrics",
      karaoke: "Karaoke",
    },
    sorts: {
      plays: "Plays",
      listening_sec: "Listening time",
      tracks_requested: "Requested tracks",
      exclusive_bytes: "Storage (exclusive)",
      accessed_bytes: "Storage (used)",
      last_active_at: "Last active",
    },
    invalid: (path, expectation) => `Invalid usage data (${path}): ${expectation}.`,
    fields: {
      bytes: "storage value",
      listeningTime: "listening time",
      timestamp: "timestamp",
    },
    duration: {
      zero: "0 min",
      underOneMinute: "< 1 min",
      minutes: (minutes) => `${minutes} min`,
      hours: (hours) => `${hours} h`,
      hoursMinutes: (hours, minutes) => `${hours} h ${minutes} min`,
      days: (days) => `${days} d`,
      daysHours: (days, hours) => `${days} d ${hours} h`,
    },
    ago: {
      never: "Never",
      now: "just now",
      minutes: (minutes) => `${minutes} min ago`,
      hours: (hours) => `${hours} h ago`,
      yesterday: "yesterday",
      days: (days) => `${plural(days, "day", "days")} ago`,
      weeks: (weeks) => `${plural(weeks, "week", "weeks")} ago`,
    },
  },
});
