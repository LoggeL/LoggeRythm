import { defineStrings } from "../lib/i18n";

/** Messages of the personal karaoke queue and of its per-account copy. */
export const karaokeQueueStrings = defineStrings({
  de: {
    readyFailed: "Karaoke-Verfügbarkeit konnte nicht geladen werden.",
    full: (max: number) => `Karaoke-Warteschlange ist voll (maximal ${max} Songs).`,
    enqueueFailed: (title: string) => `„${title}“ konnte nicht für Karaoke eingereiht werden.`,
    deleted: (title: string | undefined) =>
      title ? `Karaoke-Daten für „${title}“ wurden gelöscht.` : "Karaoke-Daten wurden gelöscht.",
    deleteFailed: (title: string | undefined) =>
      title ? `Karaoke-Daten für „${title}“ konnten nicht gelöscht werden.` : "Karaoke-Daten konnten nicht gelöscht werden.",
    recomputing: (title: string) => `„${title}“ wird für Karaoke neu berechnet…`,
    recomputeFailed: (title: string) => `„${title}“ konnte nicht neu berechnet werden.`,
    cancelFailed: (trackId: string) => `Vorbereitung für Track ${trackId} konnte nicht abgebrochen werden.`,
    orderSyncFailed: "Reihenfolge der Karaoke-Warteschlange konnte nicht synchronisiert werden.",
    orderSaveFailed: "Reihenfolge der Karaoke-Warteschlange konnte nicht gespeichert werden.",
    cancelOneFailed: "Abbruch fehlgeschlagen",
    cancelSomeFailed: (causes: string) => `Einige Karaoke-Jobs konnten nicht abgebrochen werden: ${causes}`,
    statusFailed: "Karaoke-Warteschlangenstatus konnte nicht aktualisiert werden.",

    stored: {
      invalid: (key: string) => `Lokale Daten "${key}": Ungültige Karaoke-Warteschlange.`,
      expected: "Eine Karaoke-Warteschlange",
      tooManyOrDuplicate: (key: string) => `Lokale Daten "${key}": Zu viele oder doppelte Titel in der Karaoke-Warteschlange.`,
      accountChanged: "Das aktive Konto hat sich geändert. Bitte öffne Karaoke erneut.",
      noDeviceQueue: "Auf diesem Gerät ist keine ältere Warteschlange mehr vorhanden.",
      noRoom: (missing: number) => `In deiner Warteschlange fehlen ${missing} freie Plätze. Deine frühere Liste bleibt gespeichert.`,
    },
  },
  en: {
    readyFailed: "Couldn’t load which songs are ready for karaoke.",
    full: (max) => `The karaoke queue is full (${max} songs at most).`,
    enqueueFailed: (title) => `Couldn’t add “${title}” to the karaoke queue.`,
    deleted: (title) => (title ? `Deleted the karaoke data for “${title}”.` : "Deleted the karaoke data."),
    deleteFailed: (title) =>
      title ? `Couldn’t delete the karaoke data for “${title}”.` : "Couldn’t delete the karaoke data.",
    recomputing: (title) => `Processing “${title}” for karaoke again…`,
    recomputeFailed: (title) => `Couldn’t process “${title}” again.`,
    cancelFailed: (trackId) => `Couldn’t cancel preparing track ${trackId}.`,
    orderSyncFailed: "Couldn’t sync the order of the karaoke queue.",
    orderSaveFailed: "Couldn’t save the order of the karaoke queue.",
    cancelOneFailed: "Couldn’t cancel",
    cancelSomeFailed: (causes) => `Couldn’t cancel some karaoke jobs: ${causes}`,
    statusFailed: "Couldn’t update the status of the karaoke queue.",

    stored: {
      invalid: (key) => `Local data "${key}": Invalid karaoke queue.`,
      expected: "A karaoke queue",
      tooManyOrDuplicate: (key) => `Local data "${key}": Too many or duplicate tracks in the karaoke queue.`,
      accountChanged: "The active account has changed. Please open karaoke again.",
      noDeviceQueue: "There is no older queue left on this device.",
      noRoom: (missing) =>
        `Your queue is ${missing} ${missing === 1 ? "place" : "places"} short. Your earlier list stays saved.`,
    },
  },
});
