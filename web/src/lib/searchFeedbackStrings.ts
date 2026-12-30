import { defineStrings } from "./i18n";

/** Why a search is incomplete. `scope` lists the affected sections. */
export const searchFeedbackStrings = defineStrings({
  de: {
    reasons: {
      rateLimited: "Zu viele Suchanfragen auf einmal",
      deezerSlow: "Deezer antwortet zu langsam",
      slow: "Die Suche dauert zu lange",
      noConnection: "Keine Verbindung zum Server",
      sessionExpired: "Deine Sitzung ist abgelaufen",
      forbidden: "Du hast keinen Zugriff auf diese Ergebnisse",
      invalid: "Die Suchantwort ist ungültig",
      deezerUnreachable: "Deezer ist gerade nicht erreichbar",
      unavailable: "Die Suche ist gerade nicht verfügbar",
      http: (status: number) => `Der Server meldet einen Fehler (HTTP ${status})`,
    },
    offline: "Du bist offline",
    offlineBody: "Die Suche geht weiter, sobald du wieder online bist.",
    incomplete: "Die Suche ist unvollständig",
    loadFailed: (scope: string) => `${scope} konnten nicht geladen werden.`,
    refreshFailed: (scope: string) => `${scope} konnten nicht aktualisiert werden.`,
    cached: (scope: string) => `Du siehst die letzten Treffer für ${scope}.`,
    retryableIn: (scope: string, seconds: number) => `${scope} können in ${seconds} s erneut geladen werden.`,
  },
  en: {
    reasons: {
      rateLimited: "Too many searches at once",
      deezerSlow: "Deezer is responding too slowly",
      slow: "The search is taking too long",
      noConnection: "No connection to the server",
      sessionExpired: "Your session has expired",
      forbidden: "You don’t have access to these results",
      invalid: "The search response is invalid",
      deezerUnreachable: "Deezer can’t be reached right now",
      unavailable: "Search is unavailable right now",
      http: (status) => `The server reported an error (HTTP ${status})`,
    },
    offline: "You’re offline",
    offlineBody: "The search continues as soon as you’re back online.",
    incomplete: "The search is incomplete",
    loadFailed: (scope) => `Couldn’t load: ${scope}.`,
    refreshFailed: (scope) => `Couldn’t refresh: ${scope}.`,
    cached: (scope) => `You’re seeing the last results for ${scope}.`,
    retryableIn: (scope, seconds) => `You can load these again in ${seconds} s: ${scope}.`,
  },
});
