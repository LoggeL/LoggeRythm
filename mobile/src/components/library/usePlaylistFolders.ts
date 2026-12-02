import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PlaylistFolder, PlaylistSummary } from '../../api/types';
import { musicQueries, musicRepository, queryKeys, type QueryScope } from '../../data';

function requireMethod<T>(method: T | undefined, name: string): T {
  if (method === undefined) {
    throw new Error(`PlaylistsRepository.${name} is not configured`);
  }
  return method;
}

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

/** The folder holding `playlistId`, or null when it sits at the top level. */
export function folderOfPlaylist(
  folders: readonly PlaylistFolder[] | undefined,
  playlistId: number,
): PlaylistFolder | null {
  return folders?.find((folder) => folder.playlist_ids.includes(playlistId)) ?? null;
}

/** Folder list query plus every folder mutation, all writing the same cache entry. */
export function usePlaylistFolders(scope: QueryScope) {
  const queryClient = useQueryClient();
  const query = useQuery(musicQueries.playlistFolders(scope));
  const key = queryKeys.playlists.folders(scope);

  const replaceOne = (updated: PlaylistFolder) =>
    queryClient.setQueryData<PlaylistFolder[]>(key, (current) => {
      if (current === undefined) return undefined;
      return current.map((folder) => (folder.id === updated.id ? updated : folder));
    });
  const refresh = () => queryClient.invalidateQueries({ queryKey: key, exact: true });

  const create = useMutation({
    mutationFn: (name: string) =>
      requireMethod(musicRepository.createPlaylistFolder, 'createPlaylistFolder')(name),
    onSuccess: refresh,
  });
  const rename = useMutation({
    mutationFn: ({ id, name }: { id: number; name: string }) =>
      requireMethod(musicRepository.renamePlaylistFolder, 'renamePlaylistFolder')(id, name),
    onSuccess: replaceOne,
  });
  const remove = useMutation({
    mutationFn: (id: number) =>
      requireMethod(musicRepository.deletePlaylistFolder, 'deletePlaylistFolder')(id),
    onSuccess: refresh,
  });
  const move = useMutation({
    mutationFn: ({ folderId, playlistId }: { folderId: number; playlistId: number }) =>
      requireMethod(musicRepository.movePlaylistToFolder, 'movePlaylistToFolder')(
        folderId,
        playlistId,
      ),
    onSuccess: (folders) => queryClient.setQueryData(key, folders),
  });
  const unfile = useMutation({
    mutationFn: ({ folderId, playlistId }: { folderId: number; playlistId: number }) =>
      requireMethod(musicRepository.removePlaylistFromFolder, 'removePlaylistFromFolder')(
        folderId,
        playlistId,
      ),
    onSuccess: replaceOne,
  });

  return useMemo(
    () => ({ query, create, rename, remove, move, unfile }),
    [query, create, rename, remove, move, unfile],
  );
}
