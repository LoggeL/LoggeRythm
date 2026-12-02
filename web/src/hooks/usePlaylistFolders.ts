"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { toast } from "@/store/toast";
import type { PlaylistFolder } from "@/types";

export const PLAYLIST_FOLDERS_KEY = ["playlist-folders"] as const;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The user's playlist folders, each with its playlist ids in folder order. */
export function usePlaylistFolders(enabled = true) {
  return useQuery<PlaylistFolder[]>({
    queryKey: PLAYLIST_FOLDERS_KEY,
    queryFn: () => api.playlistFolders(),
    enabled,
    retry: false,
  });
}

export function useCreatePlaylistFolder() {
  const qc = useQueryClient();
  return useMutation<PlaylistFolder, Error, string>({
    mutationFn: (name) => api.createPlaylistFolder(name),
    onSuccess: (folder) => {
      qc.invalidateQueries({ queryKey: PLAYLIST_FOLDERS_KEY });
      toast.success(`Ordner „${folder.name}“ erstellt.`);
    },
    onError: (err) => toast.error(`Ordner konnte nicht erstellt werden: ${errorMessage(err)}`),
  });
}

export function useRenamePlaylistFolder() {
  const qc = useQueryClient();
  return useMutation<PlaylistFolder, Error, { id: number; name: string }>({
    mutationFn: ({ id, name }) => api.renamePlaylistFolder(id, name),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: PLAYLIST_FOLDERS_KEY });
      toast.success("Ordner umbenannt.");
    },
    onError: (err) => toast.error(`Ordner konnte nicht umbenannt werden: ${errorMessage(err)}`),
  });
}

export function useDeletePlaylistFolder() {
  const qc = useQueryClient();
  return useMutation<void, Error, number>({
    mutationFn: (id) => api.deletePlaylistFolder(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: PLAYLIST_FOLDERS_KEY });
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
  const qc = useQueryClient();
  return useMutation<void, Error, MovePlaylistVars>({
    mutationFn: async ({ playlistId, folderId, fromFolderId }) => {
      if (folderId !== null) {
        const folders = await api.movePlaylistToFolder(folderId, playlistId);
        qc.setQueryData(PLAYLIST_FOLDERS_KEY, folders);
        return;
      }
      if (fromFolderId === null) {
        throw new Error("Die Playlist liegt in keinem Ordner, aus dem sie entfernt werden könnte.");
      }
      await api.removePlaylistFromFolder(fromFolderId, playlistId);
    },
    onSuccess: (_data, { folderId, targetName }) => {
      qc.invalidateQueries({ queryKey: PLAYLIST_FOLDERS_KEY });
      toast.success(folderId === null ? "Playlist liegt wieder in der Mediathek." : `In „${targetName}“ verschoben.`);
    },
    onError: (err) => toast.error(`Playlist konnte nicht verschoben werden: ${errorMessage(err)}`),
  });
}
