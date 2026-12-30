import { defineStrings } from "@/lib/i18n";

export const appShellStrings = defineStrings({
  de: {
    loading: "LoggeRythm wird geladen",
    skipToContent: "Zum Inhalt",
    sessionFailed: "Sitzung konnte nicht geladen werden",
    sessionFailedOffline:
      "Der Server ist gerade nicht erreichbar. Du kannst deine lokal gespeicherten Downloads trotzdem im schreibgeschützten Offline-Modus abspielen.",
    sessionFailedLocked: "Die Anmeldung ließ sich nicht prüfen. Die App bleibt gesperrt, bis das klappt.",
    sessionWaiting: "Die Anmeldung wartet auf eine Internetverbindung.",
    errorMessage: "Fehlermeldung",
    offlineIndexFailed: (cause: string) => `Offline-Index konnte nicht gelesen werden: ${cause}`,
    openDownloads: "Offline-Downloads öffnen",
    retry: "Erneut versuchen",
    retrying: "Lädt…",
    offline: "Offline",
    offlineSuffix: "-Modus",
    reconnect: "Erneut verbinden",
    reconnecting: "Verbindet…",
  },
  en: {
    loading: "Loading LoggeRythm",
    skipToContent: "Skip to content",
    sessionFailed: "Couldn’t load your session",
    sessionFailedOffline:
      "The server can’t be reached right now. You can still play the downloads stored on this device in read-only offline mode.",
    sessionFailedLocked: "Your sign-in couldn’t be checked. The app stays locked until that works.",
    sessionWaiting: "Sign-in is waiting for an internet connection.",
    errorMessage: "Error message",
    offlineIndexFailed: (cause) => `Couldn’t read the offline index: ${cause}`,
    openDownloads: "Open offline downloads",
    retry: "Try again",
    retrying: "Loading…",
    offline: "Offline",
    offlineSuffix: " mode",
    reconnect: "Reconnect",
    reconnecting: "Connecting…",
  },
});
