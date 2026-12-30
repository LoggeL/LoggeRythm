import { defineStrings } from "@/lib/i18n";

/** How far the AI is with a song's lyrics, and what can go wrong behind them. */
export const lyricsJobStrings = defineStrings({
  de: {
    queued: (position: number) => `Warteschlange · Platz ${position}`,
    preparing: "Aufnahme wird vorbereitet…",
    separating: "Gesang wird isoliert…",
    separatingPercent: (percent: number) => `Gesang wird isoliert · ${percent} %`,
    transcribing: "Gesang wird erkannt…",
    aiLoading: "KI-Text wird geladen…",
    notStoredOffline: "Der neue Songtext konnte nicht offline gespeichert werden.",
    translationMismatch: (trackId: string) => `Übersetzung für Titel ${trackId} passt nicht zum angezeigten Songtext.`,
  },
  en: {
    queued: (position) => `Queue · position ${position}`,
    preparing: "Preparing the recording…",
    separating: "Isolating vocals…",
    separatingPercent: (percent) => `Isolating vocals · ${percent}%`,
    transcribing: "Recognizing vocals…",
    aiLoading: "Loading AI lyrics…",
    notStoredOffline: "Couldn’t save the new lyrics for offline use.",
    translationMismatch: (trackId) => `The translation for track ${trackId} doesn’t match the lyrics shown.`,
  },
});
