import { defineStrings } from "@/lib/i18n";

/** Listening and search history kept on this device. */
export const recentStrings = defineStrings({
  de: {
    /** Heading of the history, and label of the queue that plays it. */
    tracks: "Zuletzt gehört",
    invalidTracks: (key: string) => `Der gespeicherte Hörverlauf in localStorage "${key}" enthält keine gültige Titelliste.`,
    invalidSearches: (key: string) => `Suchverlauf "${key}" enthält ungültige Suchbegriffe.`,
  },
  en: {
    tracks: "Recently played",
    invalidTracks: (key) => `The listening history stored in localStorage "${key}" isn’t a valid track list.`,
    invalidSearches: (key) => `The search history "${key}" contains invalid search terms.`,
  },
});
