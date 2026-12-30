import { defineStrings } from "@/lib/i18n";

/** Whether the lyrics follow word by word, and why not. */
export const wordTimingStrings = defineStrings({
  de: {
    aiMissing: "KI-Text fehlt",
    updateFailed: "Aktualisierung fehlgeschlagen",
    retryIn: (wait: string) => `Erneut in ${wait}`,
    retry: "Text erneut prüfen",
    lineByLine: "Zeile für Zeile",
    wordByWord: "Wort für Wort",
    partlyWordByWord: (aligned: number, total: number) => `Wort für Wort · ${aligned} von ${total} Zeilen`,
    noneAligned: "Die KI hat die Wörter dieses Textes nicht im Gesang wiedergefunden.",
    someUnaligned: "Die übrigen Zeilen hat die KI nicht sicher herausgehört.",
  },
  en: {
    aiMissing: "AI lyrics missing",
    updateFailed: "Update failed",
    retryIn: (wait) => `Try again in ${wait}`,
    retry: "Check lyrics again",
    lineByLine: "Line by line",
    wordByWord: "Word by word",
    partlyWordByWord: (aligned, total) => `Word by word · ${aligned} of ${total} ${total === 1 ? "line" : "lines"}`,
    noneAligned: "The AI couldn’t find the words of these lyrics in the vocals.",
    someUnaligned: "The AI couldn’t make out the other lines reliably.",
  },
});
