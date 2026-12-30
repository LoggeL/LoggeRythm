import { defineStrings } from "./i18n";

/** Answers from the server that the app cannot use. */
export const apiStrings = defineStrings({
  de: {
    playlistRevision: "Die Playlist-Version fehlt oder ist ungültig. Bitte neu laden.",
    invalidErrorBody: (status: number) => `HTTP ${status} mit ungültiger JSON-Fehlerantwort`,
    notJson: (contentType: string | null) => `JSON erwartet, aber ${contentType || "kein Content-Type"} erhalten.`,
    invalidJson: "ungültige oder leere JSON-Antwort.",
    invalidSearch: "Ungültige Suchantwort.",
    signInOptions: "Der Server hat die Anmeldeoptionen nicht eindeutig angegeben.",
    lyricsEmpty: "Die Songtext-Antwort ist leer oder ungültig.",
    lyricsJob: "Der Status der Gesangserkennung ist ungültig.",
    lyricsLines: "Der Server hat keine gültigen Songtextzeilen geliefert.",
    unexpectedSaveAnswer: "Unerwartete Antwort beim Speichern.",
  },
  en: {
    playlistRevision: "The playlist version is missing or invalid. Please reload.",
    invalidErrorBody: (status) => `HTTP ${status} with an invalid JSON error response`,
    notJson: (contentType) => `Expected JSON but received ${contentType || "no Content-Type"}.`,
    invalidJson: "invalid or empty JSON response.",
    invalidSearch: "Invalid search response.",
    signInOptions: "The server didn’t clearly state the sign-in options.",
    lyricsEmpty: "The lyrics response is empty or invalid.",
    lyricsJob: "The status of the vocal recognition is invalid.",
    lyricsLines: "The server sent no valid lyrics lines.",
    unexpectedSaveAnswer: "Unexpected response while saving.",
  },
});
