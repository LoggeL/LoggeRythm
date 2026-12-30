import { defineStrings } from "@/lib/i18n";

/**
 * Shared notices and switches. `label` and `page` come from callers all over the
 * app and may be singular or plural, so the English sentences fit both.
 */
export const uiStrings = defineStrings({
  de: {
    retry: "Erneut versuchen",
    retryIn: (seconds: number) => `Erneut versuchen (${seconds} s)`,
    loading: "Wird geladen",
    loadingBusy: "Wird geladen…",
    loadFailed: (label: string, cause: string) => `${label} konnten nicht geladen werden: ${cause}`,
    unavailable: (page: string) => `${page} gerade nicht verfügbar`,
    missing: (labels: string) => `${labels} fehlen.`,
    rateLimited: "Zu viele Anfragen in kurzer Zeit.",
    noConnection: "Keine Verbindung",
    accountData: "Deine Kontodaten",
    signIn: "Anmelden",
    on: "An",
    off: "Aus",
    tabMissing: (key: string, strip: string | null) => `Der aktive Bereich „${key}“ fehlt in der Leiste „${strip}“.`,
  },
  en: {
    retry: "Try again",
    retryIn: (seconds) => `Try again (${seconds} s)`,
    loading: "Loading",
    loadingBusy: "Loading…",
    loadFailed: (label, cause) => `Couldn’t load: ${label}. ${cause}`,
    unavailable: (page) => `${page} unavailable right now`,
    missing: (labels) => `Missing: ${labels}.`,
    rateLimited: "Too many requests in a short time.",
    noConnection: "No connection",
    accountData: "Your account details",
    signIn: "Sign in",
    on: "On",
    off: "Off",
    tabMissing: (key, strip) => `The active section “${key}” is missing from the bar “${strip}”.`,
  },
});
