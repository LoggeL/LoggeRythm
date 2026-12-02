import type { PlaylistFolder, PlaylistSummary } from '../../api/types';

export interface FolderedPlaylists {
  /** Folders in their saved order, each with its resolved playlists. */
  folders: { folder: PlaylistFolder; playlists: PlaylistSummary[] }[];
  /** Playlists that sit in no folder. */
  topLevel: PlaylistSummary[];
}

/**
 * Splits the library playlists into folders and the top level. A folder id
 * that is not in the playlist list (e.g. a playlist the list has not
 * refetched yet) is left out of that folder's rows; it is never invented.
 */
export function groupPlaylistsByFolder(
  playlists: readonly PlaylistSummary[],
  folders: readonly PlaylistFolder[],
): FolderedPlaylists {
  const byId = new Map(playlists.map((playlist) => [playlist.id, playlist]));
  const filed = new Set<number>();
  const grouped = folders.map((folder) => {
    const rows: PlaylistSummary[] = [];
    for (const id of folder.playlist_ids) {
      if (filed.has(id)) {
        throw new Error(`Playlist ${id} is listed in more than one folder`);
      }
      filed.add(id);
      const playlist = byId.get(id);
      if (playlist !== undefined) rows.push(playlist);
    }
    return { folder, playlists: rows };
  });
  return {
    folders: grouped,
    topLevel: playlists.filter((playlist) => !filed.has(playlist.id)),
  };
}
