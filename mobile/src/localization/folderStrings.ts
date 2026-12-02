import { createRuntimeCatalog, type AppLocale } from './index';

export interface FolderStrings {
  /** Title of the + menu in the Library. */
  createMenuTitle: string;
  createPlaylistHint: string;
  newFolder: string;
  newFolderHint: string;
  createTitle: string;
  create: string;
  creating: string;
  created: (name: string) => string;
  createFailed: string;
  nameRequired: string;
  rename: string;
  renameTitle: string;
  renameFailed: string;
  delete: string;
  deleteHint: string;
  deleteFailed: string;
  deleted: (name: string) => string;
  actionsTitle: string;
  openActions: (name: string) => string;
  playlistCount: (count: number) => string;
  openFolder: (name: string, count: number) => string;
  empty: string;
  emptyHint: string;
  notFound: string;
  loadFailed: string;
  /** Playlist ⋯ sheet entry and the picker it opens. */
  moveToFolder: string;
  moveToFolderCurrent: (folder: string) => string;
  pickerTitle: string;
  pickerEmpty: string;
  removeFromFolder: string;
  removeFromFolderHint: string;
  moved: (folder: string) => string;
  removed: string;
  moveFailed: string;
  currentFolder: string;
}

const catalogs: Record<AppLocale, FolderStrings> = {
  de: {
    createMenuTitle: 'Erstellen',
    createPlaylistHint: 'Eine neue, leere Playlist anlegen',
    newFolder: 'Neuer Ordner',
    newFolderHint: 'Playlists in einem Ordner zusammenfassen',
    createTitle: 'Neuer Ordner',
    create: 'Ordner erstellen',
    creating: 'Wird erstellt …',
    created: (name) => `Ordner „${name}“ erstellt.`,
    createFailed: 'Der Ordner konnte nicht erstellt werden.',
    nameRequired: 'Gib dem Ordner einen Namen.',
    rename: 'Umbenennen',
    renameTitle: 'Ordner umbenennen',
    renameFailed: 'Der Ordner konnte nicht umbenannt werden.',
    delete: 'Ordner löschen',
    deleteHint: 'Die Playlists bleiben erhalten und wandern zurück in die Mediathek.',
    deleteFailed: 'Der Ordner konnte nicht gelöscht werden.',
    deleted: (name) => `Ordner „${name}“ gelöscht.`,
    actionsTitle: 'Ordner-Aktionen',
    openActions: (name) => `Aktionen für Ordner „${name}“`,
    playlistCount: (count) => `${count} ${count === 1 ? 'Playlist' : 'Playlists'}`,
    openFolder: (name, count) =>
      `Ordner ${name} öffnen, ${count} ${count === 1 ? 'Playlist' : 'Playlists'}`,
    empty: 'Dieser Ordner ist leer.',
    emptyHint: 'Öffne eine Playlist und wähle im Menü ⋯ „In Ordner verschieben“.',
    notFound: 'Dieser Ordner existiert nicht mehr.',
    loadFailed: 'Ordner konnten nicht geladen werden.',
    moveToFolder: 'In Ordner verschieben',
    moveToFolderCurrent: (folder) => `Liegt in „${folder}“`,
    pickerTitle: 'In Ordner verschieben',
    pickerEmpty: 'Du hast noch keine Ordner. Lege über + in der Mediathek einen „Neuen Ordner“ an.',
    removeFromFolder: 'Aus Ordner entfernen',
    removeFromFolderHint: 'Zurück auf die oberste Ebene der Mediathek',
    moved: (folder) => `In „${folder}“ verschoben.`,
    removed: 'Aus dem Ordner entfernt.',
    moveFailed: 'Die Playlist konnte nicht verschoben werden.',
    currentFolder: 'Aktueller Ordner',
  },
  en: {
    createMenuTitle: 'Create',
    createPlaylistHint: 'Start a new, empty playlist',
    newFolder: 'New folder',
    newFolderHint: 'Group playlists in a folder',
    createTitle: 'New folder',
    create: 'Create folder',
    creating: 'Creating…',
    created: (name) => `Created folder “${name}”.`,
    createFailed: 'The folder could not be created.',
    nameRequired: 'Give the folder a name.',
    rename: 'Rename',
    renameTitle: 'Rename folder',
    renameFailed: 'The folder could not be renamed.',
    delete: 'Delete folder',
    deleteHint: 'Its playlists are kept and move back to your library.',
    deleteFailed: 'The folder could not be deleted.',
    deleted: (name) => `Deleted folder “${name}”.`,
    actionsTitle: 'Folder actions',
    openActions: (name) => `Actions for folder “${name}”`,
    playlistCount: (count) => `${count} ${count === 1 ? 'playlist' : 'playlists'}`,
    openFolder: (name, count) =>
      `Open folder ${name}, ${count} ${count === 1 ? 'playlist' : 'playlists'}`,
    empty: 'This folder is empty.',
    emptyHint: 'Open a playlist and choose “Move to folder” in its ⋯ menu.',
    notFound: 'This folder no longer exists.',
    loadFailed: 'Folders could not be loaded.',
    moveToFolder: 'Move to folder',
    moveToFolderCurrent: (folder) => `In “${folder}”`,
    pickerTitle: 'Move to folder',
    pickerEmpty: 'You have no folders yet. Use + in your library to add a “New folder”.',
    removeFromFolder: 'Remove from folder',
    removeFromFolderHint: 'Back to the top level of your library',
    moved: (folder) => `Moved to “${folder}”.`,
    removed: 'Removed from the folder.',
    moveFailed: 'The playlist could not be moved.',
    currentFolder: 'Current folder',
  },
};

export const folderStrings = createRuntimeCatalog(catalogs);
