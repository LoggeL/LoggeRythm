import { defineStrings } from "@/lib/i18n";

/** Names of catalog sections, for notices about the ones that failed. */
export const catalogStrings = defineStrings({
  de: {
    tracks: "Titel",
    artists: "Künstler",
    albums: "Alben",
    playlists: "Playlists",
    overview: "Übersicht",
    topHits: "Top Hits",
    refreshFailed: "Die Aktualisierung ist fehlgeschlagen.",
  },
  en: {
    tracks: "Tracks",
    artists: "Artists",
    albums: "Albums",
    playlists: "Playlists",
    overview: "Overview",
    topHits: "Top hits",
    refreshFailed: "The refresh failed.",
  },
});
