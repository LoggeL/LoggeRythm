import { defineStrings } from "./i18n";

/** The page cache in the browser storage. */
export const queryPersistenceStrings = defineStrings({
  de: {
    invalidFormat: (key: string) => `Ungültiges Format in localStorage["${key}"].`,
    saveFailed: (cause: string) => `UI-Cache konnte nicht gespeichert werden: ${cause}`,
    restoreFailed: (cause: string) => `UI-Cache konnte nicht wiederhergestellt werden: ${cause}`,
    removeFailed: (cause: string) => `UI-Cache konnte nicht entfernt werden: ${cause}`,
  },
  en: {
    invalidFormat: (key) => `Invalid format in localStorage["${key}"].`,
    saveFailed: (cause) => `Couldn’t save the UI cache: ${cause}`,
    restoreFailed: (cause) => `Couldn’t restore the UI cache: ${cause}`,
    removeFailed: (cause) => `Couldn’t remove the UI cache: ${cause}`,
  },
});
