import { defineStrings } from "./i18n";

/** Search and catalog answers the app refuses to show. */
export const catalogResponseStrings = defineStrings({
  de: {
    invalidSearch: (path: string, expected: string) => `Ungültige Suchantwort: ${path} muss ${expected} sein.`,
    expected: {
      object: "ein Objekt",
      id: "eine positive numerische ID",
      requiredText: "nichtleerer Text",
      text: "Text",
      integer: "eine nichtnegative ganze Zahl",
      number: "eine endliche Zahl",
      list: "eine Liste",
      boolean: "ein Wahrheitswert",
    },
    incompleteAlbums: "Die Albenliste ist unvollständig.",
    incompleteGenreChart: "Die Genre-Charts sind unvollständig.",
    incompleteSnapshot: "Der Server hat einen unvollständigen Katalogstatus gesendet.",
  },
  en: {
    invalidSearch: (path, expected) => `Invalid search response: ${path} must be ${expected}.`,
    expected: {
      object: "an object",
      id: "a positive numeric ID",
      requiredText: "non-empty text",
      text: "text",
      integer: "a non-negative integer",
      number: "a finite number",
      list: "a list",
      boolean: "true or false",
    },
    incompleteAlbums: "The album list is incomplete.",
    incompleteGenreChart: "The genre charts are incomplete.",
    incompleteSnapshot: "The server sent an incomplete catalog status.",
  },
});
