import { defineStrings } from "@/lib/i18n";

/** Reading and writing settings kept in this browser. */
export const localJsonStrings = defineStrings({
  de: {
    readFailed: (key: string, cause: string) => `Lokale Daten "${key}" konnten nicht gelesen werden: ${cause}`,
    parseFailed: (key: string, cause: string) => `Lokale Daten "${key}" konnten nicht als JSON gelesen werden: ${cause}`,
    removeFailed: (key: string, cause: string) => `Lokale Daten "${key}" konnten nicht entfernt werden: ${cause}`,
    saveFailed: (key: string, cause: string) => `Lokale Daten "${key}" konnten nicht gespeichert werden: ${cause}`,
    updateFailed: (key: string, cause: string) => `Lokale Daten "${key}" konnten nicht aktualisiert werden: ${cause}`,
    notSerializable: "Der Wert ist nicht als JSON speicherbar.",
  },
  en: {
    readFailed: (key, cause) => `Couldn’t read the local data "${key}": ${cause}`,
    parseFailed: (key, cause) => `Couldn’t read the local data "${key}" as JSON: ${cause}`,
    removeFailed: (key, cause) => `Couldn’t remove the local data "${key}": ${cause}`,
    saveFailed: (key, cause) => `Couldn’t save the local data "${key}": ${cause}`,
    updateFailed: (key, cause) => `Couldn’t update the local data "${key}": ${cause}`,
    notSerializable: "The value can’t be stored as JSON.",
  },
});
