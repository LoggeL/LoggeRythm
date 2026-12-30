import { defineStrings } from "@/lib/i18n";

/** The frame around every page: storage failures and a page that crashed. */
export const appStrings = defineStrings({
  de: {
    storageFull:
      "Der Browser-Speicher ist voll. Zwischengespeicherte Seiten wurden entfernt und laden beim nächsten Start neu.",
    storageBlockedTitle: "Der Browser blockiert den Speicher",
    storageBlockedBody: "Erlaube den lokalen Speicher für LoggeRythm und lade die Seite neu.",
    cacheBrokenTitle: "Gespeicherte Seiten lassen sich nicht laden",
    cacheBrokenBody:
      "Lade die Seite neu, um den Seitencache aufzubauen. Deine Downloads und die Warteschlange bleiben erhalten.",
    reload: "Seite neu laden",
    pageFailedTitle: "Diese Seite konnte nicht angezeigt werden",
    pageFailedBody: "Du kannst sie erneut laden. Deine Warteschlange bleibt erhalten.",
    pageLoading: "Seite wird geladen…",
    retry: "Erneut versuchen",
    home: "Zur Startseite",
  },
  en: {
    storageFull: "The browser storage is full. Cached pages were removed and will load again the next time you start.",
    storageBlockedTitle: "The browser is blocking storage",
    storageBlockedBody: "Allow local storage for LoggeRythm and reload the page.",
    cacheBrokenTitle: "Saved pages can’t be loaded",
    cacheBrokenBody: "Reload the page to rebuild the page cache. Your downloads and queue are kept.",
    reload: "Reload page",
    pageFailedTitle: "This page couldn’t be displayed",
    pageFailedBody: "You can load it again. Your queue is kept.",
    pageLoading: "Loading page…",
    retry: "Try again",
    home: "Go to home",
  },
});
