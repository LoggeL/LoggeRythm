import { defineStrings } from "@/lib/i18n";

/** Broken contract of /admin/status: `invalid(field, expectation)`. */
export const statusModelStrings = defineStrings({
  de: {
    invalid: (field: string, expectation: string) =>
      `Ungültige Antwort von /admin/status: „${field}“ muss ${expectation} sein.`,
    root: "Antwort",
    bytes: "Speicherwert",
    object: "ein Objekt",
    boolean: "ein Wahrheitswert",
    text: "nicht-leerer Text",
    positiveInteger: "eine positive ganze Zahl",
    nonNegativeInteger: "eine nicht-negative ganze Zahl",
    timestamp: "ein ISO-Zeitstempel",
    setTogetherWith: (field: string) => `zusammen mit „${field}“ gesetzt oder null`,
    atMost: (field: string) => `kleiner oder gleich „${field}“`,
    belowPetabyte: "kleiner als 1 PB",
  },
  en: {
    invalid: (field, expectation) => `Invalid response from /admin/status: “${field}” must be ${expectation}.`,
    root: "response",
    bytes: "storage value",
    object: "an object",
    boolean: "true or false",
    text: "non-empty text",
    positiveInteger: "a positive whole number",
    nonNegativeInteger: "a non-negative whole number",
    timestamp: "an ISO timestamp",
    setTogetherWith: (field) => `set together with “${field}” or null`,
    atMost: (field) => `less than or equal to “${field}”`,
    belowPetabyte: "less than 1 PB",
  },
});
