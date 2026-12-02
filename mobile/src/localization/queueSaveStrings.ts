import { createRuntimeCatalog, type AppLocale } from './index';

/** Copy for "Warteschlange als Playlist speichern" in the queue tools. */
export interface QueueSaveStrings {
  /** Queue tool pill and sheet title. */
  toolLabel: string;
  toolHint: string;
  sheetTitle: string;
  close: string;
  /** "N Titel: der aktuelle und alle nächsten" */
  summary: (count: number) => string;
  newPlaylist: string;
  newPlaylistHint: string;
  addToExisting: string;
  addToExistingHint: string;
  pickTitle: string;
  back: string;
  loadingPlaylists: string;
  playlistsFailed: string;
  retry: string;
  noEditablePlaylists: string;
  /** Default name of a new queue playlist, e.g. "Warteschlange 2.12.2026". */
  defaultName: (date: Date) => string;
  defaultDescription: string;
  formTitle: string;
  formSubmit: string;
  formBusy: string;
  saving: string;
  /** Result shown after a save, including how many repeats the server skipped. */
  saved: (added: number, playlistName: string, skipped: number) => string;
  done: string;
  createFailed: string;
  addFailed: string;
}

const catalogs: Record<AppLocale, QueueSaveStrings> = {
  de: {
    toolLabel: 'Als Playlist speichern',
    toolHint: 'Speichert den aktuellen und alle nächsten Titel als Playlist.',
    sheetTitle: 'Warteschlange speichern',
    close: 'Schließen',
    summary: (count) =>
      count === 1
        ? '1 Titel: der aktuelle Titel'
        : `${count} Titel: der aktuelle und alle nächsten, in dieser Reihenfolge`,
    newPlaylist: 'Neue Playlist',
    newPlaylistHint: 'Name vor dem Speichern anpassen',
    addToExisting: 'Zu Playlist hinzufügen …',
    addToExistingHint: 'Ans Ende einer deiner Playlists anhängen',
    pickTitle: 'Zu Playlist hinzufügen',
    back: 'Zurück',
    loadingPlaylists: 'Playlists werden geladen …',
    playlistsFailed: 'Deine Playlists konnten nicht geladen werden.',
    retry: 'Erneut versuchen',
    noEditablePlaylists: 'Du hast noch keine Playlist, in die du Titel hinzufügen kannst.',
    defaultName: (date) =>
      `Warteschlange ${date.getDate()}.${date.getMonth() + 1}.${date.getFullYear()}`,
    defaultDescription: 'Aus der Warteschlange gespeichert',
    formTitle: 'Warteschlange als Playlist',
    formSubmit: 'Playlist speichern',
    formBusy: 'Wird gespeichert …',
    saving: 'Wird gespeichert …',
    saved: (added, name, skipped) => {
      const base = added === 1
        ? `1 Titel in „${name}“ gespeichert.`
        : `${added} Titel in „${name}“ gespeichert.`;
      if (skipped === 0) return base;
      return skipped === 1
        ? `${base} 1 Titel war schon enthalten oder doppelt in der Warteschlange.`
        : `${base} ${skipped} Titel waren schon enthalten oder doppelt in der Warteschlange.`;
    },
    done: 'Fertig',
    createFailed: 'Die Playlist konnte nicht gespeichert werden.',
    addFailed: 'Die Titel konnten nicht zur Playlist hinzugefügt werden.',
  },
  en: {
    toolLabel: 'Save as playlist',
    toolHint: 'Saves the current and all upcoming tracks as a playlist.',
    sheetTitle: 'Save queue',
    close: 'Close',
    summary: (count) =>
      count === 1
        ? '1 track: the current one'
        : `${count} tracks: the current one and everything up next, in this order`,
    newPlaylist: 'New playlist',
    newPlaylistHint: 'Adjust the name before saving',
    addToExisting: 'Add to playlist…',
    addToExistingHint: 'Append to the end of one of your playlists',
    pickTitle: 'Add to playlist',
    back: 'Back',
    loadingPlaylists: 'Loading playlists…',
    playlistsFailed: 'Your playlists could not be loaded.',
    retry: 'Try again',
    noEditablePlaylists: 'You have no playlist you can add tracks to yet.',
    defaultName: (date) => {
      const month = String(date.getMonth() + 1).padStart(2, '0');
      const day = String(date.getDate()).padStart(2, '0');
      return `Queue ${date.getFullYear()}-${month}-${day}`;
    },
    defaultDescription: 'Saved from the queue',
    formTitle: 'Queue as playlist',
    formSubmit: 'Save playlist',
    formBusy: 'Saving…',
    saving: 'Saving…',
    saved: (added, name, skipped) => {
      const base = added === 1
        ? `Saved 1 track to “${name}”.`
        : `Saved ${added} tracks to “${name}”.`;
      if (skipped === 0) return base;
      return skipped === 1
        ? `${base} 1 track was already there or repeated in the queue.`
        : `${base} ${skipped} tracks were already there or repeated in the queue.`;
    },
    done: 'Done',
    createFailed: 'The playlist could not be saved.',
    addFailed: 'The tracks could not be added to the playlist.',
  },
};

export const queueSaveStrings = createRuntimeCatalog(catalogs);
