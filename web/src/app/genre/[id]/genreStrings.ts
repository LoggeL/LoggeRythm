import { defineStrings } from "@/lib/i18n";

/** The page of one genre. */
export const genreStrings = defineStrings({
  de: {
    genre: "Genre",
    notFound: "Genre nicht gefunden",
    details: "Genredaten",
    charts: "Genre-Charts",
    theDetails: "Die Genredaten",
    theCharts: "Die Genre-Charts",
    topTracks: "Top-Titel",
    artists: "Künstler",
    albums: "Alben",
    topTrackCount: (count: number) => `${count} Top-Titel`,
    artistCount: (count: number) => `${count} Künstler`,
    albumCount: (count: number) => `${count} Alben`,
    emptyTitle: "Für dieses Genre gibt es gerade nichts zu hören",
    emptyBody: "Es sind weder Titel noch Alben oder Künstler hinterlegt.",
    allGenres: "Alle Genres",
  },
  en: {
    genre: "Genre",
    notFound: "Genre not found",
    details: "Genre details",
    charts: "Genre charts",
    theDetails: "Genre details",
    theCharts: "Genre charts",
    topTracks: "Top tracks",
    artists: "Artists",
    albums: "Albums",
    topTrackCount: (count) => `${count} top ${count === 1 ? "track" : "tracks"}`,
    artistCount: (count) => `${count} ${count === 1 ? "artist" : "artists"}`,
    albumCount: (count) => `${count} ${count === 1 ? "album" : "albums"}`,
    emptyTitle: "There’s nothing to listen to for this genre right now",
    emptyBody: "It has no tracks, albums or artists yet.",
    allGenres: "All genres",
  },
});
