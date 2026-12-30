import { defineStrings, formatNumber } from "../i18n";

const tenths = (count: number) => formatNumber(count, { maximumFractionDigits: 1, useGrouping: false });

/** Pitch guidance, scoring, practice sections and the tips after a song. */
export const singingStrings = defineStrings({
  de: {
    semitones: (count: number) => (count === 1 ? "1 Halbton" : `${tenths(count)} Halbtöne`),
    invalidNoteIndex: (index: number) => `Ungültiger Notenindex für die Karaoke-Auswertung: ${index}`,

    tips: {
      notesMismatch: "Die Noten der Karaoke-Auswertung passen nicht zum Song.",
      speakWords: (words: string) => `Sprich „${words}“ im Takt.`,
      speakSyllables: "Sprich die Silben im Takt.",
      hold: (note: string) => `Halte den Ton ${note}.`,
      holdAt: (note: string, words: string) => `Halte ${note} bei „${words}“.`,
      hit: (note: string) => `Triff den Ton ${note}.`,
      hitAt: (note: string, words: string) => `Triff ${note} bei „${words}“.`,
    },
    practice: {
      noDuration: "Für die Übung fehlt eine gültige Songdauer.",
      invalidLineTime: (line: number) => `Ungültige Zeitangabe in Songtextzeile ${line}.`,
      linesGone: "Die gewählten Zeilen sind nicht mehr verfügbar.",
      invalidPosition: "Ungültige Übungsposition.",
      linesOutside: "Die ausgewählten Zeilen liegen außerhalb der Tonspur.",
      invalidAccuracy: "Ungültige Treffergenauigkeit in der Übung.",
      startFailed: (cause: string) => `Die Übung konnte nicht starten. ${cause}`,
    },
  },
  en: {
    semitones: (count) => `${tenths(count)} ${count === 1 ? "semitone" : "semitones"}`,
    invalidNoteIndex: (index) => `Invalid note index for the karaoke score: ${index}`,

    tips: {
      notesMismatch: "The notes of the karaoke score don’t match the song.",
      speakWords: (words) => `Speak “${words}” in time.`,
      speakSyllables: "Speak the syllables in time.",
      hold: (note) => `Hold the note ${note}.`,
      holdAt: (note, words) => `Hold ${note} on “${words}”.`,
      hit: (note) => `Hit the note ${note}.`,
      hitAt: (note, words) => `Hit ${note} on “${words}”.`,
    },
    practice: {
      noDuration: "Practice needs a valid song length.",
      invalidLineTime: (line) => `Invalid timing in lyrics line ${line}.`,
      linesGone: "The chosen lines are no longer available.",
      invalidPosition: "Invalid practice position.",
      linesOutside: "The selected lines are outside the audio track.",
      invalidAccuracy: "Invalid practice accuracy.",
      startFailed: (cause) => `Couldn’t start practice. ${cause}`,
    },
  },
});
