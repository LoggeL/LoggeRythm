import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { DeezerId, Track } from '../../api/types';
import {
  invalidatePlaylistCaches,
  musicMutations,
  optimisticallyRemovePlaylistTrack,
  optimisticallyRemovePlaylistTracks,
  queryKeys,
  optimisticallyReorderPlaylistTracks,
  optimisticallySetPlaylistCollaborative,
  optimisticallySetPlaylistVisibility,
  optimisticallyUpdatePlaylist,
  removeDeletedPlaylistFromCache,
  restorePlaylistCache,
  type PlaylistCacheSnapshot,
  type PlaylistCollaborativeVariables,
  type PlaylistVisibilityVariables,
  type RemovePlaylistEntriesVariables,
  type RemovePlaylistTrackVariables,
  type ReorderPlaylistVariables,
  type UpdatePlaylistVariables,
} from '../../data';
import { refreshAutoBrowse } from './autoBrowse';

export interface PlaylistMutationCallbacks {
  /** The playlist no longer exists (deleted or left); the screen must leave. */
  onDeleted: () => void;
}

/**
 * Every write of the playlist detail screen. The in-place edits share
 * one optimistic lifecycle: apply to the cache, roll back on failure, refetch
 * and republish the car library on success, and refetch after a failure so
 * the cache never keeps a half-applied state. Failures stay on the mutation
 * (`error`) for the screen to show; nothing is swallowed here.
 */
export function usePlaylistMutations(
  scope: string,
  { onDeleted }: PlaylistMutationCallbacks,
) {
  const queryClient = useQueryClient();

  const optimistic = <Variables extends { id: number }>(
    apply: (variables: Variables) => Promise<PlaylistCacheSnapshot>,
  ) => ({
    onMutate: apply,
    onError: (
      _error: unknown,
      { id }: Variables,
      snapshot: PlaylistCacheSnapshot | undefined,
    ) => {
      if (snapshot !== undefined) restorePlaylistCache(queryClient, scope, id, snapshot);
    },
    onSuccess: async (_result: unknown, { id }: Variables) => {
      void refreshAutoBrowse();
      await invalidatePlaylistCaches(queryClient, scope, id);
    },
    onSettled: async (_result: unknown, error: unknown, { id }: Variables) => {
      if (error !== null) await invalidatePlaylistCaches(queryClient, scope, id);
    },
  });

  const update = useMutation({
    ...musicMutations.updatePlaylist(scope),
    ...optimistic(({ id, patch }: UpdatePlaylistVariables) =>
      optimisticallyUpdatePlaylist(queryClient, scope, id, patch)),
  });
  const visibility = useMutation({
    ...musicMutations.setPlaylistVisibility(scope),
    ...optimistic(({ id, isPublic }: PlaylistVisibilityVariables) =>
      optimisticallySetPlaylistVisibility(queryClient, scope, id, isPublic)),
  });
  const collaborative = useMutation({
    ...musicMutations.setPlaylistCollaborative(scope),
    ...optimistic(({ id, isCollaborative }: PlaylistCollaborativeVariables) =>
      optimisticallySetPlaylistCollaborative(queryClient, scope, id, isCollaborative)),
  });
  const removeTrack = useMutation({
    ...musicMutations.removeFromPlaylist(scope),
    ...optimistic(({ id, entryId }: RemovePlaylistTrackVariables) =>
      optimisticallyRemovePlaylistTrack(queryClient, scope, id, entryId)),
  });
  // Selection mode "Entfernen": one atomic request, one live-sync revision.
  const removeEntries = useMutation({
    ...musicMutations.removePlaylistEntries(scope),
    ...optimistic(({ id, entryIds }: RemovePlaylistEntriesVariables) =>
      optimisticallyRemovePlaylistTracks(queryClient, scope, id, entryIds)),
  });
  // Selection mode "Entfernen" on Lieblingstitel. The liked list drives the
  // liked-songs download job and "Lieblingstitel automatisch offline"; the
  // auto-offline runner waits until this request has settled (see
  // likesMutationFilter), so only a confirmed unlike releases those downloads.
  const likesKey = queryKeys.library.likes(scope);
  const invalidateLikes = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: likesKey, exact: true }),
    // A pinned Lieblingstitel tile shows the liked-tracks count.
    queryClient.invalidateQueries({ queryKey: queryKeys.library.pins(scope), exact: true }),
  ]);
  const unlikeTracks = useMutation({
    ...musicMutations.unlikeTracks(scope),
    onMutate: async (deezerIds: DeezerId[]) => {
      await queryClient.cancelQueries({ queryKey: likesKey, exact: true });
      const previous = queryClient.getQueryData<Track[]>(likesKey);
      if (previous !== undefined) {
        const doomed = new Set(deezerIds.map(String));
        queryClient.setQueryData<Track[]>(
          likesKey,
          previous.filter((track) => !doomed.has(String(track.id))),
        );
      }
      return { previous };
    },
    onError: (_error, _ids, context) => {
      if (context?.previous !== undefined) queryClient.setQueryData(likesKey, context.previous);
    },
    onSuccess: async () => {
      void refreshAutoBrowse();
      await invalidateLikes();
    },
    onSettled: async (_result, error) => {
      if (error !== null) await invalidateLikes();
    },
  });
  const reorder = useMutation({
    ...musicMutations.reorderPlaylist(scope),
    ...optimistic(({ id, entryIds }: ReorderPlaylistVariables) =>
      optimisticallyReorderPlaylistTracks(queryClient, scope, id, entryIds)),
  });
  const remove = useMutation({
    ...musicMutations.deletePlaylist(scope),
    onSuccess: async (_result, id) => {
      removeDeletedPlaylistFromCache(queryClient, scope, id);
      void refreshAutoBrowse();
      await invalidatePlaylistCaches(queryClient, scope);
      onDeleted();
    },
  });
  const leave = useMutation({
    ...musicMutations.leavePlaylist(scope),
    onSuccess: async (_result, id) => {
      removeDeletedPlaylistFromCache(queryClient, scope, id);
      void refreshAutoBrowse();
      await invalidatePlaylistCaches(queryClient, scope);
      onDeleted();
    },
  });

  const all = [update, visibility, collaborative, removeTrack, reorder, remove, leave] as const;
  return {
    update,
    visibility,
    collaborative,
    removeTrack,
    // The selection bar owns these two failures (shown above the bar, selection kept),
    // so they stay out of `error` and `pending`.
    removeEntries,
    unlikeTracks,
    reorder,
    remove,
    leave,
    pending: all.some((mutation) => mutation.isPending),
    /** The first failure in declaration order, or null. */
    error:
      update.error
      ?? visibility.error
      ?? collaborative.error
      ?? removeTrack.error
      ?? reorder.error
      ?? remove.error
      ?? leave.error,
    resetErrors: () => all.forEach((mutation) => mutation.reset()),
  };
}

export type PlaylistMutations = ReturnType<typeof usePlaylistMutations>;
