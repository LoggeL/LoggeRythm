import { createRuntimeCatalog, type AppLocale } from './index';

/** Copy for the "already in this playlist" warning before an add. */
export interface DuplicateAddStrings {
  /** Single track, one or more target playlists that already contain it. */
  singleTitle: (playlistNames: readonly string[]) => string;
  singleMessage: (trackTitle: string) => string;
  /** Same recording, but a different release (Single vs. Album, ISRC match). */
  singleRecordingMessage: (trackTitle: string, existingTitle: string) => string;
  addAnyway: string;
  cancel: string;
  /** Multi-add (e.g. "Alle zu … hinzufügen"). */
  multiTitle: (duplicates: number, total: number) => string;
  multiMessage: (playlistName: string) => string;
  addOnlyNew: (count: number) => string;
  addAll: (count: number) => string;
  allPresentTitle: (total: number) => string;
  checking: string;
  checkFailed: string;
}

function joinNames(names: readonly string[], conjunction: string, open: string, close: string) {
  const quoted = names.map((name) => `${open}${name}${close}`);
  if (quoted.length <= 1) return quoted.join('');
  return `${quoted.slice(0, -1).join(', ')} ${conjunction} ${quoted[quoted.length - 1]}`;
}

const catalogs: Record<AppLocale, DuplicateAddStrings> = {
  de: {
    singleTitle: (names) => `Schon in ${joinNames(names, 'und', '„', '“')}`,
    singleMessage: (title) => `„${title}“ ist dort bereits enthalten. Trotzdem noch einmal hinzufügen?`,
    singleRecordingMessage: (title, existing) =>
      `„${title}“ ist dort bereits als „${existing}“ enthalten (gleiche Aufnahme). Trotzdem hinzufügen?`,
    addAnyway: 'Trotzdem hinzufügen',
    cancel: 'Abbrechen',
    multiTitle: (duplicates, total) => `${duplicates} von ${total} schon vorhanden`,
    multiMessage: (name) => `Diese Titel sind bereits in „${name}“.`,
    addOnlyNew: (count) => `Nur neue hinzufügen (${count})`,
    addAll: (count) => `Alle hinzufügen (${count})`,
    allPresentTitle: (total) =>
      total === 1 ? 'Schon vorhanden' : `Alle ${total} schon vorhanden`,
    checking: 'Wird geprüft …',
    checkFailed: 'Konnte nicht prüfen, ob die Titel schon in der Playlist sind.',
  },
  en: {
    singleTitle: (names) => `Already in ${joinNames(names, 'and', '“', '”')}`,
    singleMessage: (title) => `“${title}” is already there. Add it again anyway?`,
    singleRecordingMessage: (title, existing) =>
      `“${title}” is already there as “${existing}” (same recording). Add it anyway?`,
    addAnyway: 'Add anyway',
    cancel: 'Cancel',
    multiTitle: (duplicates, total) => `${duplicates} of ${total} already there`,
    multiMessage: (name) => `These tracks are already in “${name}”.`,
    addOnlyNew: (count) => `Add only new (${count})`,
    addAll: (count) => `Add all (${count})`,
    allPresentTitle: (total) => (total === 1 ? 'Already there' : `All ${total} already there`),
    checking: 'Checking…',
    checkFailed: 'Could not check whether the tracks are already in the playlist.',
  },
};

export const duplicateAddStrings = createRuntimeCatalog(catalogs);
