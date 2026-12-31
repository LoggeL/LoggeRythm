import { defineStrings } from "@/lib/i18n";

/** Shelves, tiles and the states every data view shares. `label` names the data, singular or plural. */
export const browseStrings = defineStrings({
  de: {
    lastLoadedStays: "Der zuletzt geladene Stand bleibt sichtbar.",
    loading: (label: string) => `${label} werden geladen`,
    play: (title: string, artist: string) => `${title} von ${artist} abspielen`,
    resume: (title: string, artist: string, at: string) => `${title} von ${artist} bei ${at} fortsetzen`,
    pause: (title: string, artist: string) => `${title} von ${artist} pausieren`,
    from: (at: string) => `Ab ${at}`,
    playing: "Läuft",
    previous: (label: string) => `${label}: zurück blättern`,
    next: (label: string) => `${label}: weiter blättern`,
  },
  en: {
    lastLoadedStays: "What was loaded last stays visible.",
    loading: (label) => `Loading: ${label}`,
    play: (title, artist) => `Play ${title} by ${artist}`,
    resume: (title, artist, at) => `Resume ${title} by ${artist} at ${at}`,
    pause: (title, artist) => `Pause ${title} by ${artist}`,
    from: (at) => `At ${at}`,
    playing: "Playing",
    previous: (label) => `${label}: scroll back`,
    next: (label) => `${label}: scroll forward`,
  },
});
