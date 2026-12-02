import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PlaylistFolder } from '../../api/types';
import { musicQueries, musicRepository, queryKeys, type QueryScope } from '../../data';
import { refreshAutoBrowse } from './autoBrowse';

export { groupPlaylistsByFolder, type FolderedPlaylists } from './playlistFolderGrouping';

function requireMethod<T>(method: T | undefined, name: string): T {
  if (method === undefined) {
    throw new Error(`PlaylistsRepository.${name} is not configured`);
  }
  return method;
}

/** The folder holding `playlistId`, or null when it sits at the top level. */
export function folderOfPlaylist(
  folders: readonly PlaylistFolder[] | undefined,
  playlistId: number,
): PlaylistFolder | null {
  return folders?.find((folder) => folder.playlist_ids.includes(playlistId)) ?? null;
}

/** The folders in the given order with positions renumbered; every folder exactly once. */
export function applyFolderOrder(
  folders: readonly PlaylistFolder[],
  folderIds: readonly number[],
): PlaylistFolder[] {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  if (folderIds.length !== byId.size || new Set(folderIds).size !== folderIds.length) {
    throw new Error(
      `Folder order [${folderIds.join(', ')}] must list each of the ${byId.size} folders once`,
    );
  }
  return folderIds.map((id, position) => {
    const folder = byId.get(id);
    if (folder === undefined) throw new Error(`Folder order names unknown folder ${id}`);
    return { ...folder, position };
  });
}

/**
 * A folder's complete playlist order after the shown playlists were
 * reordered. Ids the screen does not show (not yet in the playlist list)
 * keep their slots; the shown ids fill the remaining slots in their new order.
 */
export function mergeShownPlaylistOrder(
  playlistIds: readonly number[],
  shownOrder: readonly number[],
): number[] {
  const shown = new Set(shownOrder);
  if (shown.size !== shownOrder.length) {
    throw new Error(`Playlist order [${shownOrder.join(', ')}] lists a playlist twice`);
  }
  const inFolder = new Set(playlistIds);
  for (const id of shownOrder) {
    if (!inFolder.has(id)) throw new Error(`Playlist ${id} is not in this folder`);
  }
  let next = 0;
  return playlistIds.map((id) => (shown.has(id) ? shownOrder[next++] : id));
}

/** Folder list query plus every folder mutation, all writing the same cache entry. */
export function usePlaylistFolders(scope: QueryScope) {
  const queryClient = useQueryClient();
  const query = useQuery(musicQueries.playlistFolders(scope));
  const key = queryKeys.playlists.folders(scope);

  // Every saved folder change also republishes the Android Auto playlist tree;
  // a failed republication is reported by refreshAutoBrowse, never swallowed.
  // Pins show a folder's name and size, and a deleted folder is unpinned on the server.
  const pinsKey = queryKeys.library.pins(scope);
  const refreshPins = () => void queryClient.invalidateQueries({ queryKey: pinsKey, exact: true });
  const replaceOne = (updated: PlaylistFolder) => {
    refreshPins();
    void refreshAutoBrowse();
    queryClient.setQueryData<PlaylistFolder[]>(key, (current) => {
      if (current === undefined) return undefined;
      return current.map((folder) => (folder.id === updated.id ? updated : folder));
    });
  };
  const replaceAll = (folders: PlaylistFolder[]) => {
    refreshPins();
    void refreshAutoBrowse();
    queryClient.setQueryData(key, folders);
  };
  const refresh = () => {
    refreshPins();
    void refreshAutoBrowse();
    return queryClient.invalidateQueries({ queryKey: key, exact: true });
  };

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
    onSuccess: replaceAll,
  });
  const unfile = useMutation({
    mutationFn: ({ folderId, playlistId }: { folderId: number; playlistId: number }) =>
      requireMethod(musicRepository.removePlaylistFromFolder, 'removePlaylistFromFolder')(
        folderId,
        playlistId,
      ),
    onSuccess: replaceOne,
  });

  /** Shows `next` at once; the caller's mutation restores the snapshot when the save fails. */
  const applyOptimistic = async (next: (current: PlaylistFolder[]) => PlaylistFolder[]) => {
    await queryClient.cancelQueries({ queryKey: key, exact: true });
    const previous = queryClient.getQueryData<PlaylistFolder[]>(key);
    if (previous === undefined) {
      throw new Error('Playlist folders must be loaded before they can be reordered');
    }
    queryClient.setQueryData<PlaylistFolder[]>(key, next(previous));
    return { previous };
  };
  // A rejected reorder usually means the cached folders are out of date (a
  // playlist or folder was deleted, left or created elsewhere). Restoring the
  // snapshot alone would make every retry fail the same way, so refetch too.
  const rollback = (context: { previous: PlaylistFolder[] } | undefined) => {
    if (context !== undefined) queryClient.setQueryData(key, context.previous);
    return queryClient.invalidateQueries({ queryKey: key, exact: true });
  };

  const reorderFolders = useMutation({
    mutationFn: (folderIds: readonly number[]) =>
      requireMethod(musicRepository.reorderPlaylistFolders, 'reorderPlaylistFolders')(folderIds),
    onMutate: (folderIds) => applyOptimistic((current) => applyFolderOrder(current, folderIds)),
    onError: (_error, _folderIds, context) => rollback(context),
    onSuccess: replaceAll,
  });
  const reorderPlaylists = useMutation({
    mutationFn: ({ folderId, playlistIds }: { folderId: number; playlistIds: readonly number[] }) =>
      requireMethod(musicRepository.reorderFolderPlaylists, 'reorderFolderPlaylists')(
        folderId,
        playlistIds,
      ),
    onMutate: ({ folderId, playlistIds }) =>
      applyOptimistic((current) => {
        if (!current.some((folder) => folder.id === folderId)) {
          throw new Error(`Folder ${folderId} is not in the loaded folder list`);
        }
        return current.map((folder) =>
          folder.id === folderId ? { ...folder, playlist_ids: [...playlistIds] } : folder,
        );
      }),
    onError: (_error, _variables, context) => rollback(context),
    onSuccess: replaceOne,
  });

  return useMemo(
    () => ({ query, create, rename, remove, move, unfile, reorderFolders, reorderPlaylists }),
    [query, create, rename, remove, move, unfile, reorderFolders, reorderPlaylists],
  );
}
