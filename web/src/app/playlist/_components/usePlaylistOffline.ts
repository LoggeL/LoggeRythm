"use client";

import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useMe } from "@/hooks/useAuth";
import { useDownloads } from "@/hooks/useDownloads";
import { api } from "@/lib/api";
import type { DownloadKind } from "@/lib/offlineDownloads";
import { userMessage } from "@/lib/userMessage";
import { toast } from "@/store/toast";
import type { Track } from "@/types";
import { collectionStrings } from "./collectionStrings";

const NUMERIC_ID_RE = /^\d+$/;

/**
 * Offline download state of one collection (playlist, liked songs, or album)
 * and the action that toggles it. For server playlists, fetches a lightweight
 * sync-manifest preview so the button can display estimated size before download.
 */
export function usePlaylistOffline(
  id: string,
  name: string,
  tracks: Track[],
  options: { kind?: DownloadKind; cover?: string } = {},
) {
  const { data: me } = useMe();
  const { isDownloaded, downloadCollection, removeDownload, progress, supported } = useDownloads();
  const running = useRef(false);
  const button = useRef<HTMLButtonElement>(null);
  const [pending, setPending] = useState<"download" | "remove" | null>(null);
  const [problem, setProblem] = useState<{ id: string; message: string } | null>(null);
  const downloaded = isDownloaded(id);
  const kind = options.kind ?? "playlist";

  const previewQuery = useQuery({
    queryKey: ["playlist-sync-preview", id],
    queryFn: () => api.playlistSyncManifest(id, { include_lyrics: false, preload: false }),
    enabled: Boolean(
      me?.is_approved &&
        supported &&
        !downloaded &&
        kind === "playlist" &&
        NUMERIC_ID_RE.test(id) &&
        tracks.length > 0,
    ),
    staleTime: 60_000,
    retry: false,
  });

  async function toggle() {
    if (running.current) return;
    const removing = downloaded;
    running.current = true;
    setProblem(null);
    setPending(removing ? "remove" : "download");
    try {
      if (removing) {
        await removeDownload(id, tracks);
        toast.info(collectionStrings.offline.removed);
      } else {
        await downloadCollection(id, name, tracks, options);
      }
    } catch (error) {
      if (!removing && error instanceof AggregateError) {
        console.error("Offline download incomplete", error);
        setProblem({ id, message: userMessage(error) });
      } else {
        const cause = userMessage(error);
        toast.error(removing ? collectionStrings.offline.removeFailed(cause) : collectionStrings.offline.saveFailed(cause));
      }
    } finally {
      running.current = false;
      setPending(null);
    }
  }

  return {
    /** Offline playback needs both Cache Storage and a service worker. */
    supported,
    downloaded,
    buttonRef: button,
    problem: !downloaded && problem?.id === id ? problem.message : null,
    dismissProblem: () => {
      setProblem(null);
      button.current?.focus({ preventScroll: true });
    },
    pending,
    progress: progress && progress.id === id ? progress : null,
    sizePreviewBytes: previewQuery.data?.total_known_bytes ?? null,
    toggle,
  };
}
