import { defineStrings } from "@/lib/i18n";

/** The queue and similar tracks as a programme. What the docked queue says too is in queueStrings. */
export const programmeStrings = defineStrings({
  de: {
    tracksFollow: (count: number) => (count === 1 ? "1 Titel folgt" : `${count} Titel folgen`),
    undoClear: "Leeren rückgängig",
    autoRadioLike: (title: string) => `Auto-Radio · ähnlich zu ${title}`,
    autoRadioSuggestion: (title: string) => `Auto-Radio-Vorschlag · ähnlich zu „${title}“`,
    autoRadioLoading: "Auto-Radio lädt ähnliche Titel",
    silenceHint: "Füge Titel über das Titelmenü hinzu oder starte ein Album oder eine Playlist.",

    similar: "Ähnliche Titel",
    similarLoading: "Ähnliche Titel werden geladen",
    nothingSimilar: "Nichts Ähnliches gefunden",
    playAll: "Alle abspielen",
    addToQueue: "Zur Warteschlange hinzufügen",
    addTrackToQueue: (title: string) => `${title} zur Warteschlange hinzufügen`,
  },
  en: {
    tracksFollow: (count) => `${count} ${count === 1 ? "track" : "tracks"} up next`,
    undoClear: "Undo clear",
    autoRadioLike: (title) => `Auto radio · similar to ${title}`,
    autoRadioSuggestion: (title) => `Auto radio suggestion · similar to “${title}”`,
    autoRadioLoading: "Auto radio is loading similar tracks",
    silenceHint: "Add tracks from the track menu, or start an album or a playlist.",

    similar: "Similar tracks",
    similarLoading: "Loading similar tracks",
    nothingSimilar: "Nothing similar found",
    playAll: "Play all",
    addToQueue: "Add to queue",
    addTrackToQueue: (title) => `Add ${title} to the queue`,
  },
});
