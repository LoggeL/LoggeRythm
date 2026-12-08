"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { karaokeGlobalEventsUrl } from "@/lib/api";
import { KARAOKE_LIBRARY_QUERY_KEY } from "@/lib/karaoke/library";
import { useKaraokeQueueStore } from "@/store/karaokeQueue";
import { usePlayerStore, currentTrack } from "@/store/player";
import { toast } from "@/store/toast";
import { setNowPlayingOpen } from "@/components/player/usePlayerSideEffects";
import type {
  KaraokeBatchStatusResponse,
  KaraokeStatusResponse,
  Track,
} from "@/types";

const MAX_CONSECUTIVE_SSE_ERRORS = 3;

function errorText(cause: unknown, fallback: string): string {
  if (cause instanceof Error && cause.message.trim()) return cause.message;
  return fallback;
}

function isStatusPayload(value: unknown): value is KaraokeStatusResponse {
  if (!value || typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.track_id === "string" &&
    typeof obj.status === "string" &&
    typeof obj.stage === "string" &&
    typeof obj.progress === "number"
  );
}

function isSnapshotPayload(value: unknown): value is KaraokeBatchStatusResponse {
  if (!value || typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  return (
    obj.items !== null &&
    typeof obj.items === "object" &&
    !Array.isArray(obj.items) &&
    Array.isArray(obj.queued_track_ids) &&
    (obj.active_track_id === null || typeof obj.active_track_id === "string") &&
    (obj.ready_track_ids === undefined || Array.isArray(obj.ready_track_ids))
  );
}

/**
 * Pure decision for whether the shared `/api/karaoke/events` SSE stream should
 * be active. Always active on `/karaoke` (embedded Hub) even with an empty
 * local queue so ready-songs updates from other tabs/users appear live.
 */
export function shouldOpenKaraokeEventStream(params: {
  enabled: boolean;
  pathname: string | null;
  itemsCount: number;
  drawerOpen: boolean;
  karaokeAudioOwned: boolean;
  activeTrackId: string | null;
  queuedCount: number;
}): boolean {
  if (!params.enabled) return false;
  const onKaraokeHub =
    params.pathname === "/karaoke" ||
    Boolean(params.pathname?.startsWith("/karaoke/"));
  return (
    onKaraokeHub ||
    params.itemsCount > 0 ||
    params.drawerOpen ||
    params.karaokeAudioOwned ||
    params.activeTrackId !== null ||
    params.queuedCount > 0
  );
}

/**
 * Returns true if applying `snapshot` changes the set of ready track IDs
 * compared to `prevReady` (e.g. a song finished preparing while disconnected).
 */
export function snapshotChangedReadyIds(
  prevReady: Readonly<Record<string, true>>,
  snapshot: KaraokeBatchStatusResponse,
): boolean {
  const nextReady =
    snapshot.ready_track_ids !== undefined
      ? new Set(snapshot.ready_track_ids.map(String))
      : new Set(Object.keys(prevReady));
  for (const [rawId, status] of Object.entries(snapshot.items)) {
    const id = String(status.track_id || rawId);
    if (status.status === "ready") {
      nextReady.add(id);
    } else if (status.status === "not_prepared" || status.status === "failed") {
      nextReady.delete(id);
    }
  }
  const prevKeys = Object.keys(prevReady);
  if (nextReady.size !== prevKeys.length) return true;
  for (const id of nextReady) {
    if (!prevReady[id]) return true;
  }
  return false;
}

/**
 * Open a specific track directly in the Karaoke view inside `NowPlaying`.
 * Claims `karaokeAudioOwned` synchronously before `playTrack` so the normal
 * `<audio>` decks in `PlaybackEngine` never start playing underneath Karaoke.
 */
export function openTrackInKaraoke(
  track: Track,
  options: { openDrawer?: boolean } = {},
): void {
  const player = usePlayerStore.getState();
  const current = currentTrack(player);
  const sameTrack = current !== null && String(current.id) === String(track.id);

  player.setKaraokeAudioOwned(true);
  if (!sameTrack) {
    player.playTrack(track);
    player.pause();
  }
  player.openNowPlayingOnView("karaoke");
  setNowPlayingOpen(true);

  if (options.openDrawer !== undefined) {
    useKaraokeQueueStore.getState().setDrawerOpen(options.openDrawer);
  }
}

/**
 * Open Karaoke with the personal Karaoke Queue Drawer expanded. Keeps the
 * currently loaded track on stage if one exists; otherwise loads `fallbackTrack`
 * so `NowPlaying` can mount.
 */
export function openKaraokeQueueDrawer(fallbackTrack?: Track): void {
  const player = usePlayerStore.getState();
  const current = currentTrack(player);
  if (!current && fallbackTrack) {
    openTrackInKaraoke(fallbackTrack, { openDrawer: true });
    return;
  }
  if (!current) {
    useKaraokeQueueStore.getState().setDrawerOpen(true);
    return;
  }
  player.setKaraokeAudioOwned(true);
  player.openNowPlayingOnView("karaoke");
  setNowPlayingOpen(true);
  useKaraokeQueueStore.getState().setDrawerOpen(true);
}

/**
 * Global Karaoke synchronization hook (mounted once inside the signed-in shell):
 * 1. Fetches `GET /api/karaoke/ready` once on mount (O(1) Karaoke-ready badge
 *    lookups across all track lists with zero N+1 requests) and syncs any
 *    persisted personal queue items via `POST /api/karaoke/status/batch`.
 * 2. Opens ONE shared `EventSource("/api/karaoke/events")` only while needed
 *    (personal queue non-empty, Queue Drawer open, Karaoke Stage active, or a
 *    backend preparation job is active/queued).
 * 3. Surfaces real stream/API errors loudly into `streamError` and announces
 *    completed/failed background queue preparations with toasts.
 */
export function useKaraokeQueueSync(options: { enabled?: boolean } = {}): void {
  const enabled = options.enabled ?? true;
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const itemsCount = useKaraokeQueueStore((s) => s.items.length);
  const drawerOpen = useKaraokeQueueStore((s) => s.drawerOpen);
  const activeTrackId = useKaraokeQueueStore((s) => s.activeTrackId);
  const queuedCount = useKaraokeQueueStore((s) => s.queuedTrackIds.length);
  const reconnectNonce = useKaraokeQueueStore((s) => s.reconnectNonce);
  const karaokeAudioOwned = usePlayerStore((s) => s.karaokeAudioOwned);

  const initialSyncedRef = useRef(false);
  const syncedPersistedQueueRef = useRef(false);

  // Initial O(1) ready-list fetch + persisted queue hydration once per approved session.
  useEffect(() => {
    if (!enabled) return;
    if (initialSyncedRef.current) return;
    initialSyncedRef.current = true;

    const store = useKaraokeQueueStore.getState();
    void store.loadReadyIds().catch((cause: unknown) => {
      // `loadReadyIds` already records `streamError` loudly on the store.
      console.error("[karaoke] initial ready-track fetch failed", cause);
    });
    if (store.items.length > 0) {
      syncedPersistedQueueRef.current = true;
      void store.syncStatuses().catch((cause: unknown) => {
        console.error("[karaoke] initial queue batch sync failed", cause);
      });
    }
  }, [enabled]);

  // If persisted queue items hydrate after initial mount, sync their statuses once.
  useEffect(() => {
    if (!enabled || itemsCount === 0 || syncedPersistedQueueRef.current) return;
    syncedPersistedQueueRef.current = true;
    void useKaraokeQueueStore
      .getState()
      .syncStatuses()
      .catch((cause: unknown) => {
        console.error("[karaoke] hydrated queue batch sync failed", cause);
      });
  }, [enabled, itemsCount]);

  // Open ONE shared global SSE stream when Karaoke Hub or any Karaoke activity is active.
  const shouldStream = shouldOpenKaraokeEventStream({
    enabled,
    pathname,
    itemsCount,
    drawerOpen,
    karaokeAudioOwned,
    activeTrackId,
    queuedCount,
  });

  useEffect(() => {
    if (!shouldStream) return;
    if (typeof EventSource === "undefined") {
      useKaraokeQueueStore
        .getState()
        .setStreamError(
          "Server-Sent Events (EventSource) werden von diesem Browser nicht unterstützt.",
        );
      return;
    }

    let closedIntentionally = false;
    let consecutiveErrors = 0;
    const es = new EventSource(karaokeGlobalEventsUrl(), {
      withCredentials: true,
    });

    const onSnapshot = (event: MessageEvent<string>) => {
      consecutiveErrors = 0;
      if (typeof event.data !== "string") return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(event.data);
      } catch {
        useKaraokeQueueStore
          .getState()
          .setStreamError("Ungültiger Karaoke-Snapshot vom Server erhalten.");
        return;
      }
      if (!isSnapshotPayload(parsed)) {
        useKaraokeQueueStore
          .getState()
          .setStreamError("Karaoke-Snapshot hat ein unerwartetes Format.");
        return;
      }
      const store = useKaraokeQueueStore.getState();
      const readyChanged = snapshotChangedReadyIds(store.readyIds, parsed);
      store.applySnapshot(parsed);
      store.setStreamError(null);
      if (readyChanged) {
        void queryClient.invalidateQueries({ queryKey: KARAOKE_LIBRARY_QUERY_KEY });
      }
    };

    const onStatus = (event: MessageEvent<string>) => {
      consecutiveErrors = 0;
      if (typeof event.data !== "string") return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(event.data);
      } catch {
        useKaraokeQueueStore
          .getState()
          .setStreamError("Ungültiges Karaoke-Status-Event vom Server erhalten.");
        return;
      }
      if (!isStatusPayload(parsed)) {
        useKaraokeQueueStore
          .getState()
          .setStreamError("Karaoke-Status-Event hat ein unerwartetes Format.");
        return;
      }

      const store = useKaraokeQueueStore.getState();
      const id = String(parsed.track_id);
      const prevStatus = store.statuses[id]?.status;
      const wasReady = Boolean(store.readyIds[id]);
      const queuedTrack = store.items.find((item) => String(item.id) === id);
      const wasActive = prevStatus === "queued" || prevStatus === "preparing";

      store.applyStatus(parsed);
      store.setStreamError(null);

      // Refresh the dedicated `/karaoke` Ready-Songs Playlist whenever readiness changes.
      if (
        (parsed.status === "ready" && !wasReady) ||
        (wasReady && (parsed.status === "not_prepared" || parsed.status === "failed"))
      ) {
        void queryClient.invalidateQueries({ queryKey: KARAOKE_LIBRARY_QUERY_KEY });
      }

      // Announce background completions/failures for songs in the user's queue.
      if (queuedTrack && wasActive) {
        const activeStageTrack = currentTrack(usePlayerStore.getState());
        const viewingThisOnStage =
          usePlayerStore.getState().karaokeAudioOwned &&
          activeStageTrack !== null &&
          String(activeStageTrack.id) === id;
        if (!viewingThisOnStage) {
          if (parsed.status === "ready") {
            toast.success(`Karaoke bereit: „${queuedTrack.title}“`);
          } else if (parsed.status === "failed") {
            const detail = parsed.error ? ` ${parsed.error}` : "";
            toast.error(
              `Karaoke-Vorbereitung fehlgeschlagen: „${queuedTrack.title}“.${detail}`,
            );
          }
        }
      }
    };

    es.addEventListener("snapshot", onSnapshot as EventListener);
    es.addEventListener("status", onStatus as EventListener);

    es.onerror = () => {
      if (closedIntentionally) return;
      consecutiveErrors += 1;
      const store = useKaraokeQueueStore.getState();
      const syncTasks: Promise<unknown>[] = [store.loadReadyIds()];
      if (store.items.length > 0) {
        syncTasks.push(store.syncStatuses());
      }
      void Promise.all(syncTasks)
        .then(() => {
          if (closedIntentionally) return;
          if (consecutiveErrors >= MAX_CONSECUTIVE_SSE_ERRORS) {
            closedIntentionally = true;
            es.close();
            useKaraokeQueueStore
              .getState()
              .setStreamError(
                "Live-Verbindung zur Karaoke-Warteschlange unterbrochen. Bitte neu laden.",
              );
          }
        })
        .catch((cause: unknown) => {
          if (closedIntentionally) return;
          if (consecutiveErrors >= MAX_CONSECUTIVE_SSE_ERRORS) {
            closedIntentionally = true;
            es.close();
          }
          useKaraokeQueueStore
            .getState()
            .setStreamError(
              errorText(
                cause,
                "Verbindung zum Karaoke-Eventstream verloren.",
              ),
            );
        });
    };

    return () => {
      closedIntentionally = true;
      es.removeEventListener("snapshot", onSnapshot as EventListener);
      es.removeEventListener("status", onStatus as EventListener);
      es.close();
    };
  }, [shouldStream, reconnectNonce, queryClient]);
}

/** Headless shell watcher mounted once inside the approved signed-in workspace. */
export function KaraokeQueueWatcher() {
  useKaraokeQueueSync({ enabled: true });
  return null;
}
