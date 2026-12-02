import { createRuntimeCatalog, type AppLocale } from './index';

export interface PrivateSessionStrings {
  /** Section title and switch label in the device picker sheet. */
  title: string;
  /** Explains the effect while the session is off. */
  hint: string;
  /** Remaining time while the session is on. */
  remaining: (hours: number, minutes: number) => string;
  /** Small marker on the mini player and Now Playing while the session is on. */
  marker: string;
  markerAccessibility: (hours: number, minutes: number) => string;
  turnedOn: string;
  turnedOff: string;
  saveFailed: (detail: string) => string;
  loadFailed: (detail: string) => string;
}

function hoursMinutesDe(hours: number, minutes: number): string {
  if (hours <= 0) return `${minutes} Min.`;
  return `${hours} Std. ${minutes} Min.`;
}

function hoursMinutesEn(hours: number, minutes: number): string {
  if (hours <= 0) return `${minutes} min`;
  return `${hours} h ${minutes} min`;
}

const catalogs: Record<AppLocale, PrivateSessionStrings> = {
  de: {
    title: 'Private Sitzung',
    hint: 'Wiedergaben landen nicht in deinem Verlauf, deinen Statistiken oder Mixen, und Freunde sehen nicht, was du hörst. Endet automatisch nach 6 Stunden.',
    remaining: (hours, minutes) => `Aktiv · endet in ${hoursMinutesDe(hours, minutes)}`,
    marker: 'Privat',
    markerAccessibility: (hours, minutes) =>
      `Private Sitzung aktiv, endet in ${hoursMinutesDe(hours, minutes)}`,
    turnedOn: 'Private Sitzung gestartet.',
    turnedOff: 'Private Sitzung beendet.',
    saveFailed: (detail) => `Private Sitzung konnte nicht geändert werden (${detail}).`,
    loadFailed: (detail) => `Status der privaten Sitzung konnte nicht geladen werden (${detail}).`,
  },
  en: {
    title: 'Private session',
    hint: 'Plays stay out of your history, stats and mixes, and friends don’t see what you’re listening to. Ends automatically after 6 hours.',
    remaining: (hours, minutes) => `On · ends in ${hoursMinutesEn(hours, minutes)}`,
    marker: 'Private',
    markerAccessibility: (hours, minutes) =>
      `Private session on, ends in ${hoursMinutesEn(hours, minutes)}`,
    turnedOn: 'Private session started.',
    turnedOff: 'Private session ended.',
    saveFailed: (detail) => `The private session could not be changed (${detail}).`,
    loadFailed: (detail) => `The private session status could not be loaded (${detail}).`,
  },
};

export const privateSessionStrings = createRuntimeCatalog(catalogs);
