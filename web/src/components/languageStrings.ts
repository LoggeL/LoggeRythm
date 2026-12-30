import { defineStrings } from "@/lib/i18n";

export const languageStrings = defineStrings({
  de: {
    title: "Sprache",
    description: "Nur auf diesem Gerät. Songtitel, Künstler und Inhalte vom Server bleiben unverändert.",
    changeFailed: (cause: string) => `Die Sprache konnte nicht gespeichert werden: ${cause}`,
  },
  en: {
    title: "Language",
    description: "Only on this device. Song titles, artists and content from the server stay as they are.",
    changeFailed: (cause) => `Couldn’t save the language: ${cause}`,
  },
});
