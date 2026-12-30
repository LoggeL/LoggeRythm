"use client";

import { useMemo, useSyncExternalStore } from "react";
import {
  keepPreviousData,
  useQuery,
  useMutation,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { playlistMutationStrings } from "@/hooks/playlistMutationStrings";
import { usePlaylistFoldersKey } from "@/hooks/usePlaylistFolders";
import { api } from "@/lib/api";
import { LIKE_MUTATION_ROOT, pendingLikes } from "@/lib/pendingLikes";
import { withoutPlaylist } from "@/lib/playlistFolders";
import {
  findLikedTrack,
  getLikedTrackIndex,
  isSameRecording,
  trackLikeIdentityKey,
} from "@/lib/trackIdentity";
import { userMessage } from "@/lib/userMessage";
import { toast } from "@/store/toast";
import type {
  Track,
  PlaylistSummary,
  PlaylistFolder,
  Playlist,
  PlaylistIncomingInvitation,
  PlaylistInviteCandidate,
  PlaylistJoinResult,
  PlaylistOutgoingInvitation,
} from "@/types";

export function useLikes(enabled = true) {
  return useQuery<Track[]>({
    queryKey: ["likes"],
    queryFn: () => api.likes(),
    enabled,
    retry: false,
  });
}

export function useLikedIds(enabled = true) {
  const { data } = useLikes(enabled);
  return new Set((data ?? []).map((t) => String(t.id)));
}

/**
 * Find the user's liked row matching `track` by ID, ISRC, or fallback metadata
 * so Single / EP / Album / Deluxe releases share one heart state.
 */
export function useLikedTrack(track: Track, enabled = true): Track | undefined {
  const { data } = useLikes(enabled);
  if (!data || data.length === 0) return undefined;
  return findLikedTrack(getLikedTrackIndex(data), track);
}

export function useLikePending(trackOrId: Track | Track["id"]): boolean {
  const likes = pendingLikes(useQueryClient().getMutationCache());
  const identity = trackLikeIdentityKey(trackOrId);
  return useSyncExternalStore(likes.subscribe, () => likes.has(identity), () => false);
}

interface ToggleLike {
  track: Track;
  liked: boolean;
  matchedLikeId?: Track["id"];
}

function toggleLikeOptions(qc: QueryClient, identity: string) {
  return {
    mutationKey: [LIKE_MUTATION_ROOT, identity] as const,
    mutationFn: async ({ track, liked, matchedLikeId }: ToggleLike) => {
      if (liked) await api.unlike(String(matchedLikeId ?? track.id));
      else await api.like(track);
      return { track, liked };
    },
    onMutate: async ({ track, liked }: ToggleLike) => {
      await qc.cancelQueries({ queryKey: ["likes"] });
      const prev = qc.getQueryData<Track[]>(["likes"]);
      qc.setQueryData<Track[]>(["likes"], (old = []) =>
        liked
          ? old.filter((t) => !isSameRecording(t, track))
          : [track, ...old.filter((t) => !isSameRecording(t, track))],
      );
      return { prev };
    },
    onError: (error: Error, { liked }: ToggleLike, ctx: { prev: Track[] | undefined } | undefined) => {
      if (ctx?.prev) qc.setQueryData(["likes"], ctx.prev);
      const cause = userMessage(error);
      toast.error(liked ? playlistMutationStrings.likeRemoveFailed(cause) : playlistMutationStrings.likeSaveFailed(cause));
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["likes"] });
    },
  };
}

export function useToggleLike(trackOrId: Track | Track["id"]) {
  const qc = useQueryClient();
  const identity = trackLikeIdentityKey(trackOrId);
  // Stable options: a list renders one of these per row, and changed options
  // are broadcast to every subscriber of the mutation cache.
  const options = useMemo(() => toggleLikeOptions(qc, identity), [qc, identity]);
  return useMutation(options);
}

export function usePlaylists(enabled = true) {
  return useQuery<PlaylistSummary[]>({
    queryKey: ["playlists"],
    queryFn: () => api.playlists(),
    enabled,
    retry: false,
  });
}

export function usePlaylist(id: string) {
  return useQuery<Playlist>({
    queryKey: ["playlist", id],
    queryFn: () => api.playlist(id),
    enabled: !!id,
    refetchOnWindowFocus: true,
  });
}

export function useCreatePlaylist() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      name,
      description,
      is_collaborative,
    }: {
      name: string;
      description?: string;
      is_collaborative?: boolean;
    }) => api.createPlaylist(name, description, is_collaborative),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["playlists"] });
      toast.success(playlistMutationStrings.created);
    },
    onError: (err) => toast.error(playlistMutationStrings.createFailed(userMessage(err))),
  });
}

export function useUpdatePlaylist() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      patch,
    }: {
      id: string;
      patch: { name?: string; description?: string };
    }) => api.updatePlaylist(id, patch),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: ["playlists"] });
      qc.invalidateQueries({ queryKey: ["playlist", vars.id] });
      toast.success(playlistMutationStrings.updated);
    },
    onError: (err) => toast.error(playlistMutationStrings.updateFailed(userMessage(err))),
  });
}

/** The playlist left the library: drop it from the cached folders before they refetch. */
function detachFromFolders(qc: QueryClient, id: string, key: ReturnType<typeof usePlaylistFoldersKey>) {
  const playlistId = Number(id);
  qc.setQueryData<PlaylistFolder[]>(key, (folders) =>
    folders === undefined ? undefined : withoutPlaylist(folders, playlistId),
  );
  qc.invalidateQueries({ queryKey: key });
}

export function useDeletePlaylist() {
  const qc = useQueryClient();
  const foldersKey = usePlaylistFoldersKey();
  return useMutation({
    mutationFn: (id: string) => api.deletePlaylist(id),
    onSuccess: (_data, id) => {
      qc.removeQueries({ queryKey: ["playlist", id] });
      qc.removeQueries({ queryKey: ["playlist-invitations", id] });
      qc.removeQueries({ queryKey: ["playlist-invite-candidates", id] });
      qc.invalidateQueries({ queryKey: ["playlists"] });
      detachFromFolders(qc, id, foldersKey);
      qc.invalidateQueries({ queryKey: ["public-playlists"] });
      toast.success(playlistMutationStrings.deleted);
    },
    onError: (err) => toast.error(playlistMutationStrings.deleteFailed(userMessage(err))),
  });
}

export function useAddToPlaylist() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      track,
      allowDuplicates,
    }: {
      id: string;
      track: Track;
      allowDuplicates?: boolean;
    }) =>
      allowDuplicates
        ? api.addToPlaylist(id, track, { allowDuplicates: true })
        : api.addToPlaylist(id, track),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: ["playlist", vars.id] });
      qc.invalidateQueries({ queryKey: ["playlists"] });
    },
    onError: (err) => toast.error(playlistMutationStrings.addFailed(userMessage(err))),
  });
}

interface PlaylistEdit {
  id: string;
  revision: number;
}

async function editPlaylistTracks(
  qc: QueryClient,
  { id, revision }: PlaylistEdit,
  edit: (tracks: Playlist["tracks"]) => Playlist["tracks"],
) {
  const key = ["playlist", id];
  await qc.cancelQueries({ queryKey: key });
  const prev = qc.getQueryData<Playlist>(key);
  if (!prev || prev.revision !== revision) {
    throw new Error(playlistMutationStrings.changed);
  }
  const updated = qc.setQueryData<Playlist>(key, { ...prev, tracks: edit(prev.tracks) });
  return () => {
    // Don't overwrite a newer live edit or resurrect a signed-out user's cache.
    if (qc.getQueryData(key) === updated) qc.setQueryData(key, prev);
  };
}

export function useRemoveFromPlaylist() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, entryId, revision }: PlaylistEdit & { entryId: number }) =>
      api.removePlaylistEntry(id, entryId, revision),
    onMutate: (vars) => editPlaylistTracks(qc, vars, (tracks) => {
      const remaining = tracks.filter((t) => t.playlist_entry_id !== vars.entryId);
      if (!Number.isSafeInteger(vars.entryId) || remaining.length !== tracks.length - 1) {
        throw new Error(playlistMutationStrings.entryUnclear);
      }
      return remaining;
    }),
    onError: (err, _vars, rollback) => {
      rollback?.();
      toast.error(playlistMutationStrings.removeFailed(userMessage(err)));
    },
    onSettled: (_data, _err, vars) => {
      qc.invalidateQueries({ queryKey: ["playlist", vars.id] });
      qc.invalidateQueries({ queryKey: ["playlists"] });
    },
  });
}

export function useReorderPlaylist() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, entryIds, revision }: PlaylistEdit & { entryIds: number[] }) =>
      api.reorderPlaylistEntries(id, entryIds, revision),
    onMutate: (vars) => editPlaylistTracks(qc, vars, (tracks) => {
      const byEntryId = new Map(tracks.map((t) => [t.playlist_entry_id, t]));
      if (vars.entryIds.length !== tracks.length || new Set(vars.entryIds).size !== tracks.length) {
        throw new Error(playlistMutationStrings.orderIncomplete);
      }
      return vars.entryIds.map((id) => {
        const track = byEntryId.get(id);
        if (!Number.isSafeInteger(id) || !track) throw new Error(playlistMutationStrings.entryMissing(id));
        return track;
      });
    }),
    onError: (err, _vars, rollback) => {
      rollback?.();
      toast.error(playlistMutationStrings.sortFailed(userMessage(err)));
    },
    onSettled: (_data, _err, vars) => {
      qc.invalidateQueries({ queryKey: ["playlist", vars.id] });
    },
  });
}

export function useSetPlaylistCollaborative(id: string) {
  const qc = useQueryClient();
  return useMutation<PlaylistSummary, Error, boolean>({
    mutationFn: (isCollaborative) =>
      api.setPlaylistCollaborative(id, isCollaborative),
    onSuccess: (_data, isCollaborative) => {
      qc.invalidateQueries({ queryKey: ["playlist", id] });
      qc.invalidateQueries({ queryKey: ["playlists"] });
      // Disabling collaboration deletes every pending invitation server-side.
      qc.invalidateQueries({ queryKey: ["playlist-invitations", id] });
      qc.invalidateQueries({ queryKey: ["playlist-invite-candidates", id] });
      qc.invalidateQueries({ queryKey: ["public-playlists"] });
      toast.success(
        isCollaborative
          ? playlistMutationStrings.collaborationOn
          : playlistMutationStrings.collaborationOff,
      );
    },
    onError: (err) =>
      toast.error(
        playlistMutationStrings.collaborationFailed(userMessage(err)),
      ),
  });
}

/**
 * Owner-only account search for the invite dialog. `query` must already be
 * trimmed and debounced; an empty query disables the request.
 */
export function usePlaylistInviteCandidates(id: string, query: string, enabled = true) {
  return useQuery<PlaylistInviteCandidate[]>({
    queryKey: ["playlist-invite-candidates", id, query],
    queryFn: ({ signal }) => api.playlistInviteCandidates(id, query, signal),
    enabled: Boolean(id) && query.length > 0 && enabled,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

/** Owner-only: invitations of this playlist that are still unanswered. */
export function usePlaylistOutgoingInvitations(id: string, enabled = true) {
  return useQuery<PlaylistOutgoingInvitation[]>({
    queryKey: ["playlist-invitations", id],
    queryFn: () => api.playlistInvitations(id),
    enabled: Boolean(id) && enabled,
    retry: false,
  });
}

export function useInviteToPlaylist(id: string) {
  const qc = useQueryClient();
  return useMutation<
    PlaylistOutgoingInvitation,
    Error,
    { userId: number; name: string }
  >({
    mutationFn: ({ userId }) => api.inviteToPlaylist(id, userId),
    onSuccess: (_invitation, vars) => {
      qc.invalidateQueries({ queryKey: ["playlist-invitations", id] });
      qc.invalidateQueries({ queryKey: ["playlist-invite-candidates", id] });
      toast.success(playlistMutationStrings.invited(vars.name));
    },
  });
}

export function useWithdrawPlaylistInvitation(id: string) {
  const qc = useQueryClient();
  return useMutation<void, Error, { userId: number; name: string }>({
    mutationFn: ({ userId }) => api.withdrawPlaylistInvitation(id, userId),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: ["playlist-invitations", id] });
      qc.invalidateQueries({ queryKey: ["playlist-invite-candidates", id] });
      toast.success(playlistMutationStrings.inviteWithdrawn(vars.name));
    },
  });
}

export function useRemovePlaylistCollaborator(id: string) {
  const qc = useQueryClient();
  return useMutation<void, Error, { userId: number; name?: string | null }>({
    mutationFn: ({ userId }) => api.removePlaylistCollaborator(id, userId),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: ["playlist", id] });
      qc.invalidateQueries({ queryKey: ["playlists"] });
      qc.invalidateQueries({ queryKey: ["playlist-invite-candidates", id] });
      toast.success(playlistMutationStrings.collaboratorRemoved(vars.name));
    },
    onError: (err) =>
      toast.error(playlistMutationStrings.removeFailed(userMessage(err))),
  });
}

export function useLeavePlaylist() {
  const qc = useQueryClient();
  const foldersKey = usePlaylistFoldersKey();
  return useMutation<void, Error, string>({
    mutationFn: (id) => api.leavePlaylist(id),
    onSuccess: (_data, id) => {
      qc.removeQueries({ queryKey: ["playlist", id] });
      qc.invalidateQueries({ queryKey: ["playlists"] });
      detachFromFolders(qc, id, foldersKey);
      qc.invalidateQueries({ queryKey: ["public-playlists"] });
      toast.success(playlistMutationStrings.left);
    },
    onError: (err) =>
      toast.error(playlistMutationStrings.leaveFailed(userMessage(err))),
  });
}

/** Pending playlist invitations addressed to the current account. */
export function useMyPlaylistInvitations(enabled = true) {
  return useQuery<PlaylistIncomingInvitation[]>({
    queryKey: ["my-playlist-invitations"],
    queryFn: () => api.myPlaylistInvitations(),
    enabled,
    retry: false,
  });
}

export function useAcceptPlaylistInvitation() {
  const qc = useQueryClient();
  return useMutation<PlaylistJoinResult, Error, number>({
    mutationFn: (invitationId) => api.acceptPlaylistInvitation(invitationId),
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ["my-playlist-invitations"] });
      qc.invalidateQueries({ queryKey: ["playlists"] });
      qc.invalidateQueries({
        queryKey: ["playlist", String(result.playlist_id)],
      });
      qc.invalidateQueries({ queryKey: ["public-playlists"] });
    },
  });
}

export function useDeclinePlaylistInvitation() {
  const qc = useQueryClient();
  return useMutation<void, Error, { invitationId: number; playlistName: string }>({
    mutationFn: ({ invitationId }) => api.declinePlaylistInvitation(invitationId),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: ["my-playlist-invitations"] });
      toast.success(playlistMutationStrings.inviteDeclined(vars.playlistName));
    },
  });
}
