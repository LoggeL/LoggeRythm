import { defineStrings } from "@/lib/i18n";

/** Karaoke status, live progress and the messages about songs that finish in the background. */
export const karaokeStrings = defineStrings({
  de: {
    eventSourceUnsupported: "Server-Sent Events (EventSource) werden von diesem Browser nicht unterstützt.",
    invalidStatusFormat: "Karaoke-Status-Event hat ein unerwartetes Format.",

    // One song on the stage
    statusFailed: "Karaoke-Status konnte nicht abgefragt werden.",
    invalidProgress: "Ungültige Fortschrittsnachricht vom Karaoke-Server erhalten.",
    progressInterrupted: "Live-Verbindung zum Karaoke-Fortschritt unterbrochen. Bitte neu laden.",
    progressLost: "Verbindung zum Karaoke-Fortschrittsstream verloren.",
    dataFailed: "Karaoke-Daten konnten nicht geladen werden.",
    prepareFailed: "Karaoke-Vorbereitung konnte nicht gestartet werden.",
    cancelFailed: "Karaoke-Vorbereitung konnte nicht abgebrochen werden.",

    // The whole queue
    studioUnavailable: "Navigation zum Karaoke-Studio ist derzeit nicht verfügbar.",
    invalidSnapshot: "Ungültiger Karaoke-Snapshot vom Server erhalten.",
    invalidSnapshotFormat: "Karaoke-Snapshot hat ein unerwartetes Format.",
    invalidStatus: "Ungültiges Karaoke-Status-Event vom Server erhalten.",
    ready: (title: string) => `Karaoke bereit: „${title}“`,
    preparationFailed: (title: string, cause: string | null) =>
      `Karaoke-Vorbereitung fehlgeschlagen: „${title}“.${cause ? ` ${cause}` : ""}`,
    queueInterrupted: "Live-Verbindung zur Karaoke-Warteschlange unterbrochen. Bitte neu laden.",
    queueLost: "Verbindung zum Karaoke-Eventstream verloren.",
  },
  en: {
    eventSourceUnsupported: "This browser doesn’t support server-sent events (EventSource).",
    invalidStatusFormat: "A karaoke status event has an unexpected format.",

    statusFailed: "Couldn’t check the karaoke status.",
    invalidProgress: "Received an invalid progress message from the karaoke server.",
    progressInterrupted: "The live connection to the karaoke progress was interrupted. Please reload.",
    progressLost: "Lost the connection to the karaoke progress stream.",
    dataFailed: "Couldn’t load the karaoke data.",
    prepareFailed: "Couldn’t start preparing the song for karaoke.",
    cancelFailed: "Couldn’t cancel the karaoke preparation.",

    studioUnavailable: "Can’t open the karaoke studio right now.",
    invalidSnapshot: "Received an invalid karaoke snapshot from the server.",
    invalidSnapshotFormat: "The karaoke snapshot has an unexpected format.",
    invalidStatus: "Received an invalid karaoke status event from the server.",
    ready: (title) => `Ready for karaoke: “${title}”`,
    preparationFailed: (title, cause) => `Couldn’t prepare “${title}” for karaoke.${cause ? ` ${cause}` : ""}`,
    queueInterrupted: "The live connection to the karaoke queue was interrupted. Please reload.",
    queueLost: "Lost the connection to the karaoke event stream.",
  },
});
