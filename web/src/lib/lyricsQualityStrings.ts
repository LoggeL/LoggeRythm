import { defineStrings } from "./i18n";

/** Why synced lyrics look wrong: a short reason, not a full sentence. */
export const lyricsQualityStrings = defineStrings({
  de: {
    gap: (seconds: number) => `${seconds}s Sprung zwischen zwei Zeilen`,
    beyondEnd: "Zeitstempel hinter dem Songende",
    sameTimestamp: "mehrere Zeilen mit identischem Zeitstempel",
    lowCoverage: "Songtext deckt nur einen kleinen Teil des Songs ab",
  },
  en: {
    gap: (seconds) => `${seconds}s gap between two lines`,
    beyondEnd: "Timestamps after the end of the song",
    sameTimestamp: "Several lines with the same timestamp",
    lowCoverage: "The lyrics cover only a small part of the song",
  },
});
