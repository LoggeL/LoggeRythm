import { defineStrings } from "@/lib/i18n";

const word = (count: number, one: string, many: string) => (count === 1 ? one : many);

/** "Diagnose" section: Android diagnostics per code and their recent events. */
export const diagnosticsStrings = defineStrings({
  de: {
    title: "Diagnose",
    description:
      "Fehlgeschlagene Übergänge und Mixer-Probleme aus der Android-App. Hier erscheinen nur Ereignisse, deren Übermittlung die Benutzer in ihren Privatsphäre-Einstellungen erlaubt haben; widerrufen sie die Erlaubnis, werden ihre Ereignisse gelöscht.",
    retention: (days: number) => ` Aufbewahrung: ${days} Tage.`,
    refresh: "Aktualisieren",
    period: "Zeitraum",
    days: (days: number) => (days === 1 ? "24 Stunden" : `${days} Tage`),
    loading: "Diagnosedaten werden geladen",
    data: "Die Diagnosedaten",
    events: "Ereignisse",
    codes: "Codes",
    fromMixer: "davon Mixer",
    empty: "Keine Diagnoseereignisse",
    emptyHint: "Im gewählten Zeitraum hat keine Android-App mit Einwilligung Ereignisse übermittelt.",

    table: {
      label: "Diagnose-Codes",
      code: "Code",
      count: "Anzahl",
      users: "Benutzer",
      devices: "Geräte",
      lastSeen: "Zuletzt",
      summary: (_users: number, usersShown: string, _devices: number, devicesShown: string, lastSeen: string) =>
        `${usersShown} Benutzer · ${devicesShown} Geräte · zuletzt ${lastSeen}`,
      seen: (first: string | undefined, last: string | undefined) => `Erstmals ${first}, zuletzt ${last}`,
    },
    recent: {
      loading: "Ereignisse werden geladen",
      list: "Die Ereignisse",
      empty: "Keine Ereignisse mehr im Aufbewahrungszeitraum.",
      unnamedUser: (id: string | number) => `Benutzer #${id}`,
      device: (model: string, sdk: number, version: string) => ` · ${model} · Android-SDK ${sdk} · App ${version}`,
      deviceTime: (time: string) => `Gerätezeit ${time}`,
      tracks: (from: string, to: string) => ` · Titel ${from} → ${to}`,
      noDetails: "Keine Details übermittelt.",
      loadingMore: "Wird geladen…",
      loadMore: "Ältere Ereignisse laden",
    },
  },
  en: {
    title: "Diagnostics",
    description:
      "Failed transitions and mixer problems from the Android app. Only events that users allowed in their privacy settings appear here; if they withdraw that permission, their events are deleted.",
    retention: (days) => ` Kept for ${days} ${word(days, "day", "days")}.`,
    refresh: "Refresh",
    period: "Period",
    days: (days) => (days === 1 ? "24 hours" : `${days} days`),
    loading: "Loading diagnostics data",
    data: "The diagnostics data",
    events: "Events",
    codes: "Codes",
    fromMixer: "from the mixer",
    empty: "No diagnostics events",
    emptyHint: "No Android app with permission sent any events in this period.",

    table: {
      label: "Diagnostics codes",
      code: "Code",
      count: "Count",
      users: "Users",
      devices: "Devices",
      lastSeen: "Last seen",
      summary: (users, usersShown, devices, devicesShown, lastSeen) =>
        `${usersShown} ${word(users, "user", "users")} · ${devicesShown} ${word(devices, "device", "devices")} · last seen ${lastSeen}`,
      seen: (first, last) => `First seen ${first}, last seen ${last}`,
    },
    recent: {
      loading: "Loading events",
      list: "The events",
      empty: "No events left in the retention period.",
      unnamedUser: (id) => `User #${id}`,
      device: (model, sdk, version) => ` · ${model} · Android SDK ${sdk} · app ${version}`,
      deviceTime: (time) => `Device time ${time}`,
      tracks: (from, to) => ` · Tracks ${from} → ${to}`,
      noDetails: "No details sent.",
      loadingMore: "Loading…",
      loadMore: "Load older events",
    },
  },
});
