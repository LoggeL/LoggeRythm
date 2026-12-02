import type { LibraryPin, LibraryPinKind } from '../../data/libraryPinsModel';
import type { LibraryRouteCallbacks } from '../../screens/libraryModel';
import { libraryStrings } from '../../screens/libraryStrings';

/** Opens a pinned item through the Library's existing route callbacks. */
/** Pins open only playlists, folders, albums and artists; the history route is not needed. */
export type LibraryPinRouteCallbacks = Pick<
  LibraryRouteCallbacks,
  'onOpenPlaylist' | 'onOpenFolder' | 'onOpenAlbum' | 'onOpenArtist'
>;

export function openLibraryPin(pin: LibraryPin, callbacks: LibraryPinRouteCallbacks): void {
  switch (pin.kind) {
    case 'playlist': {
      const playlistId = Number(pin.item_id);
      if (!Number.isSafeInteger(playlistId) || playlistId <= 0) {
        throw new Error(`Pinned playlist has an invalid id ${JSON.stringify(pin.item_id)}`);
      }
      callbacks.onOpenPlaylist({ kind: 'playlist', playlistId, name: pin.title });
      return;
    }
    case 'folder': {
      const folderId = Number(pin.item_id);
      if (!Number.isSafeInteger(folderId) || folderId <= 0) {
        throw new Error(`Pinned folder has an invalid id ${JSON.stringify(pin.item_id)}`);
      }
      callbacks.onOpenFolder({ folderId, name: pin.title });
      return;
    }
    case 'album':
      callbacks.onOpenAlbum({ albumId: pin.item_id, title: pin.title });
      return;
    case 'artist':
      callbacks.onOpenArtist({ artistId: pin.item_id, name: pin.title });
      return;
    case 'liked':
      callbacks.onOpenPlaylist({ kind: 'liked', name: libraryStrings.library.likedTracks });
      return;
  }
}

export function libraryPinKindLabel(kind: LibraryPinKind): string {
  switch (kind) {
    case 'playlist':
      return libraryStrings.pins.kindPlaylist;
    case 'folder':
      return libraryStrings.pins.kindFolder;
    case 'album':
      return libraryStrings.pins.kindAlbum;
    case 'artist':
      return libraryStrings.pins.kindArtist;
    case 'liked':
      return libraryStrings.pins.kindLiked;
  }
}

/** The liked collection's localized title; the server only stores a German snapshot. */
export function libraryPinTitle(pin: LibraryPin): string {
  return pin.kind === 'liked' ? libraryStrings.library.likedTracks : pin.title;
}

/** One quiet line under a pin tile: what it is plus its size or artist. */
export function libraryPinSubtitle(pin: LibraryPin): string {
  const parts: string[] = [libraryPinKindLabel(pin.kind)];
  switch (pin.kind) {
    case 'playlist':
    case 'liked':
      if (pin.item_count !== null) parts.push(libraryStrings.common.tracks(pin.item_count));
      break;
    case 'folder':
      if (pin.item_count !== null) parts.push(libraryStrings.pins.folderCount(pin.item_count));
      break;
    case 'album':
      if (pin.subtitle.trim().length > 0) parts.push(pin.subtitle.trim());
      break;
    case 'artist':
      break;
  }
  return parts.join(' · ');
}

/** Rows of a two-column grid; the last row may hold one tile. */
export function libraryPinGridRows(
  pins: readonly LibraryPin[],
  columns = 2,
): LibraryPin[][] {
  if (!Number.isInteger(columns) || columns < 1) {
    throw new Error(`Pin grid needs a positive column count, got ${columns}`);
  }
  const rows: LibraryPin[][] = [];
  for (let index = 0; index < pins.length; index += columns) {
    rows.push(pins.slice(index, index + columns));
  }
  return rows;
}
