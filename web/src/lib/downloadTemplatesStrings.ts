import { defineStrings } from "./i18n";

export const downloadTemplatesStrings = defineStrings({
  de: {
    /** Name of the server's built-in template in the download menu. */
    builtIn: "Standard",
    severalDefaults: (names: string) => `Mehr als eine Standard-Download-Vorlage: ${names}.`,
  },
  en: {
    builtIn: "Default",
    severalDefaults: (names) => `More than one default download template: ${names}.`,
  },
});
