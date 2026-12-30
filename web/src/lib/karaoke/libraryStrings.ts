import { defineStrings } from "../i18n";

/** What is wrong with a malformed answer from the karaoke library; `path` names the field. */
export const libraryStrings = defineStrings({
  de: {
    notObject: (path: string) => `${path} muss ein Objekt sein`,
    notText: (path: string) => `${path} muss ein Text sein`,
    notNumber: (path: string) => `${path} muss eine endliche Zahl sein`,
    notList: (path: string) => `${path} muss eine Liste sein`,
    noTrackId: (path: string) => `${path} muss eine nicht-leere Track-ID sein`,
    noLineCounts: (path: string) => `${path} benötigt aligned_lines und text_lines`,
    noPitchSummary: (path: string) => `${path} enthält fehlende Pitch-Summary-Felder`,
    invalidRange: (path: string, min: number, max: number) => `${path} enthält einen ungültigen Tonumfang (${min} bis ${max})`,
    negative: (path: string) => `${path} darf nicht negativ sein`,
  },
  en: {
    notObject: (path) => `${path} must be an object`,
    notText: (path) => `${path} must be text`,
    notNumber: (path) => `${path} must be a finite number`,
    notList: (path) => `${path} must be a list`,
    noTrackId: (path) => `${path} must be a non-empty track ID`,
    noLineCounts: (path) => `${path} needs aligned_lines and text_lines`,
    noPitchSummary: (path) => `${path} is missing pitch summary fields`,
    invalidRange: (path, min, max) => `${path} contains an invalid vocal range (${min} to ${max})`,
    negative: (path) => `${path} must not be negative`,
  },
});
