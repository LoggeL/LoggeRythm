import { defineStrings } from "./i18n";

/** Streaming quality tiers, keyed by `AudioQuality`. */
export const audioQualityStrings = defineStrings({
  de: {
    lossless: {
      label: "Verlustfrei (FLAC)",
      badge: "FLAC",
      detail: "CD-Qualität ohne Kompression (höherer Datenverbrauch)",
    },
    high: {
      label: "Hoch (320 kbps)",
      badge: "320",
      detail: "Ausgewogene MP3-Qualität für Alltag & WLAN",
    },
    saver: {
      label: "Datensparmodus (128 kbps)",
      badge: "128",
      detail: "Sparsamer Stream für unterwegs",
    },
  },
  en: {
    lossless: {
      label: "Lossless (FLAC)",
      badge: "FLAC",
      detail: "CD quality without compression (uses more data)",
    },
    high: {
      label: "High (320 kbps)",
      badge: "320",
      detail: "Balanced MP3 quality for everyday use and Wi-Fi",
    },
    saver: {
      label: "Data saver (128 kbps)",
      badge: "128",
      detail: "Uses less data when you’re on the go",
    },
  },
});
