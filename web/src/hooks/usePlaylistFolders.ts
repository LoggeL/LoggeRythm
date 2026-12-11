"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useMe } from "@/hooks/useAuth";
import { toast } from "@/store/toast";
import type { PlaylistFolder, User } from "@/types";

export function usePlaylistFoldersKey() {
  const { data: me } = useMe();
  return ["playlist-folders", me?.is_approved ? String(me.id) : null] as const;
}

function useFolderMutationScope() {
  const qc = useQueryClient();
  const key = usePlaylistFoldersKey();
  // Late completions must not repopulate evicted folders or name them in a
  // toast on a different account.
  const current = () => {
    const me = qc.getQueryData<User | null>(["me"]);
    return Boolean(me?.is_approved && String(me.id) === key[1]);
  };
  return { qc, key, current };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The user's playlist folders, each with its playlist ids in folder order. */
export function usePlaylistFolders(enabled = true) {
  const key = usePlaylistFoldersKey();
  return useQuery<PlaylistFolder[]>({
    queryKey: key,
    queryFn: ({ signal }) => api.playlistFolders(signal),
    enabled: enabled && key[1] !== null,
    retry: false,
  });
}

export function useCreatePlaylistFolder() {
  const { qc, key, current } = useFolderMutationScope();
  return useMutation<PlaylistFolder, Error, string>({
    mutationKey: key,
    mutationFn: (name) => api.createPlaylistFolder(name),
    onSuccess: (folder) => {
      if (!current()) return;
      qc.invalidateQueries({ queryKey: key });
      toast.success(`Ordner „${folder.name}“ erstellt.`);
    },
    onError: (err) => toast.error(`Ordner konnte nicht erstellt werden: ${errorMessage(err)}`),
  });
}

export function useRenamePlaylistFolder() {
  const { qc, key, current } = useFolderMutationScope();
  return useMutation<PlaylistFolder, Error, { id: number; name: string }>({
    mutationKey: key,
    mutationFn: ({ id, name }) => api.renamePlaylistFolder(id, name),
    onSuccess: () => {
      if (!current()) return;
      qc.invalidateQueries({ queryKey: key });
      toast.success("Ordner umbenannt.");
    },
    onError: (err) => toast.error(`Ordner konnte nicht umbenannt werden: ${errorMessage(err)}`),
  });
}

export function useDeletePlaylistFolder() {
  const { qc, key, current } = useFolderMutationScope();
  return useMutation<void, Error, number>({
    mutationKey: key,
    mutationFn: (id) => api.deletePlaylistFolder(id),
    onSuccess: () => {
      if (!current()) return;
      qc.invalidateQueries({ queryKey: key });
      toast.success("Ordner gelöscht. Seine Playlists liegen wieder in der Mediathek.");
    },
    onError: (err) => toast.error(`Ordner konnte nicht gelöscht werden: ${errorMessage(err)}`),
  });
}

export interface MovePlaylistVars {
  playlistId: number;
  /** Target folder, or null to return the playlist to the top level. */
  folderId: number | null;
  /** Folder that currently holds the playlist (required when folderId is null). */
  fromFolderId: number | null;
  /** Name of the target, for the confirmation toast. */
  targetName: string;
}

/** Move a library playlist into a folder, or back out to the top level. */
export function useMovePlaylistToFolder() {
  const { qc, key, current } = useFolderMutationScope();
  return useMutation<void, Error, MovePlaylistVars>({
    mutationKey: key,
    mutationFn: async ({ playlistId, folderId, fromFolderId }) => {
      if (folderId !== null) {
        const folders = await api.movePlaylistToFolder(folderId, playlistId);
        if (current()) qc.setQueryData(key, folders);
        return;
      }
      if (fromFolderId === null) {
        throw new Error("Die Playlist liegt in keinem Ordner, aus dem sie entfernt werden könnte.");
      }
      await api.removePlaylistFromFolder(fromFolderId, playlistId);
    },
    onSuccess: (_data, { folderId, targetName }) => {
      if (!current()) return;
      qc.invalidateQueries({ queryKey: key });
      toast.success(folderId === null ? "Playlist liegt wieder in der Mediathek." : `In „${targetName}“ verschoben.`);
    },
    onError: (err) => toast.error(`Playlist konnte nicht verschoben werden: ${errorMessage(err)}`),
  });
}
