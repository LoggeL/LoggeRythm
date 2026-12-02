import type { PlaylistFolder, PlaylistSummary } from "@/types";

export interface PlaylistFolderGroup {
  folder: PlaylistFolder;
  /** The folder's playlists in folder order. */
  playlists: PlaylistSummary[];
}

export interface PlaylistFolderLayout {
  groups: PlaylistFolderGroup[];
  /** Playlists that sit in no folder, in the order they were given. */
  topLevel: PlaylistSummary[];
}

/** Numeric id of a library playlist; the folder API only knows numeric ids. */
export function numericPlaylistId(playlist: Pick<PlaylistSummary, "id">): number {
  const id = typeof playlist.id === "number" ? playlist.id : Number(playlist.id);
  if (!Number.isInteger(id)) {
    throw new Error(`Playlist-ID „${String(playlist.id)}“ ist keine Bibliotheks-Playlist und passt in keinen Ordner.`);
  }
  return id;
}

/**
 * Split the library into folders (with their playlists) and the playlists
 * outside any folder. A folder that names a playlist missing from the
 * library list means both responses disagree; that is reported loudly
 * instead of quietly dropping the entry.
 */
export function layoutPlaylistFolders(
  playlists: PlaylistSummary[],
  folders: PlaylistFolder[],
): PlaylistFolderLayout {
  const byId = new Map<number, PlaylistSummary>();
  for (const playlist of playlists) {
    const id = Number(playlist.id);
    if (Number.isInteger(id)) byId.set(id, playlist);
  }
  const foldered = new Set<number>();
  const groups = folders.map((folder) => ({
    folder,
    playlists: folder.playlist_ids.map((id) => {
      const playlist = byId.get(id);
      if (!playlist) {
        throw new Error(
          `Ordner „${folder.name}“ enthält Playlist ${id}, die nicht in deiner Mediathek geladen ist.`,
        );
      }
      foldered.add(id);
      return playlist;
    }),
  }));
  const topLevel = playlists.filter((playlist) => !foldered.has(Number(playlist.id)));
  return { groups, topLevel };
}

/** The folder that holds the playlist, or null when it sits at the top level. */
export function folderOfPlaylist(folders: PlaylistFolder[], playlistId: number): PlaylistFolder | null {
  return folders.find((folder) => folder.playlist_ids.includes(playlistId)) ?? null;
}

/** Drop a playlist from every folder (it left the library). */
export function withoutPlaylist(folders: PlaylistFolder[], playlistId: number): PlaylistFolder[] {
  return folders.map((folder) =>
    folder.playlist_ids.includes(playlistId)
      ? { ...folder, playlist_ids: folder.playlist_ids.filter((id) => id !== playlistId) }
      : folder,
  );
}

export function folderCountLabel(count: number): string {
  return `${count} ${count === 1 ? "Playlist" : "Playlists"}`;
}
