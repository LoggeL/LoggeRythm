import { defineStrings } from "@/lib/i18n";

/** Dialogs, notices, and parts of the app that load on demand. */
export const frameStrings = defineStrings({
  de: {
    close: "Schließen",
    cancel: "Abbrechen",
    pleaseWait: "Bitte warten…",
    retry: "Erneut versuchen",

    partLoading: (part: string) => `${part} wird geladen`,
    partFailed: (part: string) => `${part} konnte nicht geladen werden`,
    partFailedHint: (cause: string) =>
      `${cause} Falls es weiter fehlschlägt, lade die Seite neu: Nach einem Update fehlen alte Dateien.`,
    fileUnreachable: "Die Programmdatei ist nicht erreichbar.",
    reloadPage: "Seite neu laden",

    notifications: "Benachrichtigungen",
    closeNotification: "Benachrichtigung schließen",

    offline: "Offline",
    youAreOffline: "Du bist offline.",
    onlyDownloads: "Nur heruntergeladene Titel sind verfügbar.",
    installApp: "App installieren",
    installLoggeRythm: "LoggeRythm installieren",
    install: "Installieren",
    dontShowAgain: "Nicht mehr anzeigen",

    staleWorkerFailed: (cause: string) => `Alter Service Worker konnte nicht entfernt werden: ${cause}`,
    offlineModeFailed: (cause: string) => `Offline-Modus konnte nicht aktiviert werden: ${cause}`,
    coverCleanupFailed: (cause: string) => `Alte Cover konnten nicht aufgeräumt werden: ${cause}`,
  },
  en: {
    close: "Close",
    cancel: "Cancel",
    pleaseWait: "Please wait…",
    retry: "Try again",

    partLoading: (part) => `Loading: ${part}`,
    partFailed: (part) => `Couldn’t load: ${part}`,
    partFailedHint: (cause) =>
      `${cause} If it keeps failing, reload the page: old files are gone after an update.`,
    fileUnreachable: "The app file can’t be reached.",
    reloadPage: "Reload page",

    notifications: "Notifications",
    closeNotification: "Close notification",

    offline: "Offline",
    youAreOffline: "You’re offline.",
    onlyDownloads: "Only downloaded tracks are available.",
    installApp: "Install app",
    installLoggeRythm: "Install LoggeRythm",
    install: "Install",
    dontShowAgain: "Don’t show again",

    staleWorkerFailed: (cause) => `Couldn’t remove the old service worker: ${cause}`,
    offlineModeFailed: (cause) => `Couldn’t turn on offline mode: ${cause}`,
    coverCleanupFailed: (cause) => `Couldn’t clean up old covers: ${cause}`,
  },
});
