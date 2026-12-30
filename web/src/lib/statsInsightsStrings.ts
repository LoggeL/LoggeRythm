import type { StatsInsightsRange } from "@/types";
import { defineStrings } from "./i18n";

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** Periods, durations, share text and errors of the listening insights. */
export const statsInsightsStrings = defineStrings({
  de: {
    ranges: {
      "7d": "7 Tage",
      "30d": "30 Tage",
      "90d": "90 Tage",
      year: "Jahr",
      all: "Gesamt",
    } as Record<StatsInsightsRange, string>,
    invalid: (path: string, expectation: string) => `Hörprofil-Einblicke (${path}): ${expectation}`,
    expected: {
      object: "Ein Objekt wurde erwartet.",
      integer: "Eine nicht-negative Ganzzahl wurde erwartet.",
      number: "Eine nicht-negative Zahl wurde erwartet.",
      text: "Eine Zeichenkette wurde erwartet.",
      list: "Ein Array wurde erwartet.",
      artistId: "Ungültige Künstler-ID.",
      values: (count: number) => `Genau ${count} Werte wurden erwartet.`,
      range: (range: string) => `Unbekannter Zeitraum ${range}.`,
    },
    seconds: (seconds: number) => `${seconds} Sek.`,
    minutes: (minutes: number) => `${minutes} Min.`,
    hours: (hours: string) => `${hours} Std.`,
    summary: {
      title: (range: string) => `LoggeRythm Rückblick (${range})`,
      titleFor: (range: string, name: string) => `LoggeRythm Rückblick (${range}) – ${name}`,
      listened: (duration: string, plays: number) => `• ${duration} gehört · ${plays} Wiedergaben`,
      variety: (tracks: number, artists: number, newArtists: number) =>
        `• ${tracks} Titel · ${artists} Künstler (${newArtists} neu entdeckt)`,
      streak: (current: number, longest: number) => `• Serie: ${current} Tage aktuell · ${longest} Tage Rekord`,
      topArtists: (artists: string) => `• Top-Künstler: ${artists}`,
      topTracks: (tracks: string) => `• Top-Titel: ${tracks}`,
    },
  },
  en: {
    ranges: {
      "7d": "7 days",
      "30d": "30 days",
      "90d": "90 days",
      year: "Year",
      all: "All time",
    },
    invalid: (path, expectation) => `Listening insights (${path}): ${expectation}`,
    expected: {
      object: "Expected an object.",
      integer: "Expected a non-negative whole number.",
      number: "Expected a non-negative number.",
      text: "Expected text.",
      list: "Expected a list.",
      artistId: "Invalid artist ID.",
      values: (count) => `Expected exactly ${count} values.`,
      range: (range) => `Unknown period ${range}.`,
    },
    seconds: (seconds) => `${seconds} s`,
    minutes: (minutes) => `${minutes} min`,
    hours: (hours) => `${hours} h`,
    summary: {
      title: (range) => `LoggeRythm recap (${range})`,
      titleFor: (range, name) => `LoggeRythm recap (${range}) – ${name}`,
      listened: (duration, plays) => `• ${duration} listened · ${plural(plays, "play", "plays")}`,
      variety: (tracks, artists, newArtists) =>
        `• ${plural(tracks, "track", "tracks")} · ${plural(artists, "artist", "artists")} (${newArtists} newly discovered)`,
      streak: (current, longest) => `• Streak: ${plural(current, "day", "days")} now · ${plural(longest, "day", "days")} at best`,
      topArtists: (artists) => `• Top artists: ${artists}`,
      topTracks: (tracks) => `• Top tracks: ${tracks}`,
    },
  },
});
