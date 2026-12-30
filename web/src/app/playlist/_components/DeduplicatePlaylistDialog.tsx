"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useStrings } from "@/hooks/useStrings";
import { api, ApiError } from "@/lib/api";
import { userMessage } from "@/lib/userMessage";
import { toast } from "@/store/toast";
import Modal from "@/components/Modal";
import QueryError from "@/components/ui/QueryError";
import { CheckCircleIcon } from "@/components/feedbackIcons";
import type { Playlist } from "@/types";
import { duplicatePreview } from "./duplicatePreview";
import { playlistToolsStrings } from "./playlistToolsStrings";

type Preview = ReturnType<typeof duplicatePreview>;

function Edition({ entry, keep }: { entry: Preview["groups"][number]["keep"]; keep: boolean }) {
  const s = useStrings(playlistToolsStrings).duplicates;
  const { track, position } = entry;
  return (
    <li className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-3.5 py-2.5 text-sm">
      <span className={`w-24 shrink-0 text-xs font-semibold ${keep ? "text-success" : "text-danger"}`}>
        {keep ? s.keeps : s.removes}
      </span>
      <div className="min-w-0 flex-1 basis-44 [overflow-wrap:anywhere]">
        <p className="font-semibold text-foreground">{track.title} · {track.artist}</p>
        <p className="text-xs text-muted">
          {/* i18n-ignore: "ID" is the same in both languages */}
          {s.position(position)}{track.album && ` · ${track.album}`} · ID {track.id}
        </p>
      </div>
    </li>
  );
}

export default function DeduplicatePlaylistDialog({
  id,
  playlist,
  onClose,
}: {
  id: string;
  playlist: Playlist;
  onClose: () => void;
}) {
  const s = useStrings(playlistToolsStrings).duplicates;
  const qc = useQueryClient();
  const [openedRevision] = useState(playlist.revision);
  const query = useQuery({
    queryKey: ["playlist-duplicates", id, playlist.revision],
    queryFn: async () => {
      const result = await api.playlistDuplicates(id);
      if (result && result.revision !== playlist.revision) {
        void qc.invalidateQueries({ queryKey: ["playlist", id] });
      }
      return duplicatePreview(playlist, result);
    },
    retry: false,
    // Keep the displayed editions stable until the user acts or the revision changes.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
  });

  const runDedupe = useMutation({
    mutationFn: (preview: Preview) => api.deduplicatePlaylist(id, preview.revision, preview.removedIds),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ["playlist", id] });
      void qc.invalidateQueries({ queryKey: ["playlists"] });
      toast.success(playlistToolsStrings.duplicates.removed(res.removed_count));
    },
    onError: (cause) => {
      if (cause instanceof ApiError && cause.status === 409) {
        // Album metadata can change the winner without changing the playlist itself.
        void qc.invalidateQueries({ queryKey: ["playlist", id] });
        void qc.invalidateQueries({ queryKey: ["playlist-duplicates", id] });
      }
    },
  });

  const preview = query.isSuccess && !query.isFetching ? query.data : undefined;
  const count = preview?.removedIds.length;
  const conflict = runDedupe.error instanceof ApiError && runDedupe.error.status === 409;

  return (
    <Modal
      open
      size="lg"
      onClose={onClose}
      title={s.title}
      description={s.description(playlist.name)}
      footer={
        <>
          <button type="button" onClick={onClose} disabled={runDedupe.isPending} className="action-secondary">
            {s.close}
          </button>
          {preview && count !== undefined && count > 0 && (
            <button
              type="button"
              onClick={() => runDedupe.mutate(preview, { onSuccess: onClose })}
              disabled={runDedupe.isPending}
              className="action-primary"
            >
              {runDedupe.isPending ? s.removing : s.remove(count)}
            </button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-4 pt-1">
        {runDedupe.isError && (
          <p role="alert" className="error-panel">
            {conflict
              ? s.conflict
              : s.failed(userMessage(runDedupe.error))}
          </p>
        )}
        {!conflict && openedRevision !== playlist.revision && (
          <p role="status" className="text-sm text-accent-soft">
            {s.playlistChanged}
          </p>
        )}
        {query.isFetching && (
          <div role="status" aria-label={s.searching} className="flex flex-col gap-2.5">
            <span className="skeleton block h-11 rounded-lg" />
            <span className="skeleton block h-11 rounded-lg" />
          </div>
        )}
        {query.isError && <QueryError label={s.label} query={query} />}
        {count === 0 && (
          <div className="flex items-center gap-3 rounded-[var(--radius-card)] border border-hairline bg-white/[0.03] px-4 py-4 text-sm">
            <CheckCircleIcon width={20} height={20} className="shrink-0 text-success" />
            <p className="text-foreground">{s.none}</p>
          </div>
        )}
        {preview?.groups.map(({ keep, remove }) => (
          <ul key={keep.track.playlist_entry_id} className="divide-y divide-hairline rounded-[var(--radius-card)] border border-hairline bg-white/[0.02]">
            <Edition entry={keep} keep />
            {remove.map((entry) => <Edition key={entry.track.playlist_entry_id} entry={entry} keep={false} />)}
          </ul>
        ))}
      </div>
    </Modal>
  );
}
