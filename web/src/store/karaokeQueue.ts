import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type {
  KaraokeBatchStatusResponse,
  KaraokeStatusResponse,
  Track,
} from "@/types";
import { api } from "@/lib/api";
import { changedOnlyStorage } from "@/lib/changedOnlyStorage";
import { toast } from "@/store/toast";
import { userMessage } from "@/lib/userMessage";

export const KARAOKE_QUEUE_STORAGE_KEY = "loggerythm_karaoke_queue_v1";
export const KARAOKE_QUEUE_MAX_ITEMS = 50;

function errorText(cause: unknown, fallback: string): string {
  if (cause instanceof Error && cause.message.trim()) return userMessage(cause);
  return fallback;
}

function shouldCancelJob(
  status: KaraokeStatusResponse | undefined,
  trackId: string,
  activeStageTrackId?: string | null,
): boolean {
  if (!status) return false;
  if (status.status === "queued") return true;
  if (status.status === "preparing") {
    return activeStageTrackId == null || String(activeStageTrackId) !== trackId;
  }
  return false;
}

export interface KaraokeQueueState {
  /** Invalidates queue work that completes after a sign-out or account switch. */
  accountEpoch: number;
  /** Persisted ordered personal Karaoke queue (max 50 tracks). */
  items: Track[];
  /** Live backend job statuses keyed by string track ID. */
  statuses: Record<string, KaraokeStatusResponse>;
  /** O(1) lookup set of all Karaoke-ready track IDs on this server. */
  readyIds: Record<string, true>;
  /** True after the initial `GET /api/karaoke/ready` has succeeded. */
  readyLoaded: boolean;
  /** Track ID currently preparing on the backend worker, if any. */
  activeTrackId: string | null;
  /** Backend queued execution order (track IDs). */
  queuedTrackIds: string[];
  /** Currently open track inside the standalone fullscreen Karaoke Stage on `/karaoke`. */
  stageTrack: Track | null;
  /** Whether the Karaoke Queue Drawer is open inside KaraokeStage. */
  drawerOpen: boolean;
  /** Latest unrecovered queue/SSE error, surfaced loudly in UI. */
  streamError: string | null;
  /** Bumped when the user explicitly requests reconnecting the global SSE stream. */
  reconnectNonce: number;

  openStage: (track: Track, options?: { openDrawer?: boolean }) => void;
  closeStage: () => void;
  setDrawerOpen: (open: boolean) => void;
  toggleDrawer: () => void;
  setStreamError: (error: string | null) => void;
  reconnectStream: () => void;
  loadReadyIds: () => Promise<string[]>;
  applyStatus: (status: KaraokeStatusResponse) => void;
  applySnapshot: (snapshot: KaraokeBatchStatusResponse) => void;
  enqueue: (track: Track, options?: { force?: boolean }) => Promise<KaraokeStatusResponse>;
  /**
   * Append already-prepared ready tracks to the personal Karaoke queue with
   * ZERO backend `POST /prepare` compute calls (e.g. "Alle im Karaoke spielen").
   */
  enqueueReadyTracks: (tracks: readonly Track[]) => number;
  /** Delete cached Karaoke stems/data on the server (`DELETE /api/karaoke/{id}`). */
  deletePrepared: (trackId: string, title?: string) => Promise<KaraokeStatusResponse>;
  /** Force re-preparation of a track at priority 0 (`POST /api/karaoke/{id}/prepare`). */
  reprepareTrack: (track: Track) => Promise<KaraokeStatusResponse>;
  remove: (trackId: string, activeStageTrackId?: string | null) => Promise<void>;
  move: (fromIndex: number, toIndex: number) => Promise<void>;
  clear: (activeStageTrackId?: string | null) => Promise<void>;
  syncStatuses: () => Promise<KaraokeBatchStatusResponse | null>;
  popNext: () => Track | null;
  takeTrack: (trackId: string) => Track | null;
}

export const useKaraokeQueueStore = create<KaraokeQueueState>()(
  persist(
    (set, get) => ({
      accountEpoch: 0,
      items: [],
      statuses: {},
      readyIds: {},
      readyLoaded: false,
      activeTrackId: null,
      queuedTrackIds: [],
      stageTrack: null,
      drawerOpen: false,
      streamError: null,
      reconnectNonce: 0,

      openStage: (track, options = {}) =>
        set((s) => ({
          stageTrack: { ...track, id: String(track.id) },
          drawerOpen: options.openDrawer ?? s.drawerOpen,
        })),
      closeStage: () => set({ stageTrack: null, drawerOpen: false }),
      setDrawerOpen: (open) => set({ drawerOpen: open }),
      toggleDrawer: () => set((s) => ({ drawerOpen: !s.drawerOpen })),
      setStreamError: (error) => set({ streamError: error }),
      reconnectStream: () =>
        set((s) => ({ streamError: null, reconnectNonce: s.reconnectNonce + 1 })),

      loadReadyIds: async () => {
        const epoch = get().accountEpoch;
        try {
          const response = await api.getKaraokeReadyTrackIds();
          if (epoch !== get().accountEpoch) return response.track_ids;
          const nextReady: Record<string, true> = {};
          for (const id of response.track_ids) {
            nextReady[String(id)] = true;
          }
          set({
            readyIds: nextReady,
            readyLoaded: true,
            streamError: null,
          });
          return response.track_ids;
        } catch (cause) {
          if (epoch !== get().accountEpoch) throw cause;
          const message = errorText(
            cause,
            "Karaoke-Verfügbarkeit konnte nicht geladen werden.",
          );
          set({ streamError: message });
          throw new Error(message, { cause });
        }
      },

      applyStatus: (status) => {
        const id = String(status.track_id);
        set((s) => {
          if (s.statuses[id] === status) return s;
          const nextStatuses = { ...s.statuses, [id]: status };
          const nextReady = { ...s.readyIds };
          if (status.status === "ready") {
            nextReady[id] = true;
          } else {
            delete nextReady[id];
          }

          let nextActive = s.activeTrackId;
          if (status.status === "preparing") {
            nextActive = id;
          } else if (nextActive === id) {
            nextActive = null;
          }

          let nextQueued = s.queuedTrackIds;
          if (status.status === "queued") {
            if (!nextQueued.includes(id)) {
              nextQueued = [...nextQueued, id];
            }
          } else if (nextQueued.includes(id)) {
            nextQueued = nextQueued.filter((queuedId) => queuedId !== id);
          }

          return {
            statuses: nextStatuses,
            readyIds: nextReady,
            activeTrackId: nextActive,
            queuedTrackIds: nextQueued,
          };
        });
      },

      applySnapshot: (snapshot) => {
        set((s) => {
          const nextStatuses: Record<string, KaraokeStatusResponse> = { ...s.statuses };
          const nextReady: Record<string, true> =
            snapshot.ready_track_ids !== undefined ? {} : { ...s.readyIds };

          if (snapshot.ready_track_ids !== undefined) {
            for (const id of snapshot.ready_track_ids) {
              nextReady[String(id)] = true;
            }
            // A reconnect snapshot lists active jobs separately. A job that
            // completed offline can now appear only in ready_track_ids.
            for (const [id, prior] of Object.entries(nextStatuses)) {
              if ((prior.status === "ready") !== Boolean(nextReady[id])) {
                delete nextStatuses[id];
              }
            }
          }

          for (const [rawId, status] of Object.entries(snapshot.items)) {
            const id = String(status.track_id || rawId);
            nextStatuses[id] = status;
            if (status.status === "ready") {
              nextReady[id] = true;
            } else {
              delete nextReady[id];
            }
          }

          return {
            statuses: nextStatuses,
            readyIds: nextReady,
            readyLoaded: s.readyLoaded || snapshot.ready_track_ids !== undefined,
            activeTrackId: snapshot.active_track_id,
            queuedTrackIds: [...snapshot.queued_track_ids],
          };
        });
      },

      enqueue: async (track, options = {}) => {
        const epoch = get().accountEpoch;
        const id = String(track.id);
        const state = get();
        const existingIndex = state.items.findIndex((item) => String(item.id) === id);
        const wasAdded = existingIndex < 0;

        if (wasAdded && state.items.length >= KARAOKE_QUEUE_MAX_ITEMS) {
          const fullMsg = `Karaoke-Warteschlange ist voll (maximal ${KARAOKE_QUEUE_MAX_ITEMS} Songs).`;
          toast.error(fullMsg);
          throw new Error(fullMsg);
        }

        const normalizedTrack: Track = { ...track, id };
        const nextItems = wasAdded ? [...state.items, normalizedTrack] : state.items;
        const priority = wasAdded ? nextItems.length : existingIndex + 1;

        if (wasAdded) {
          set({ items: nextItems, streamError: null });
        } else {
          set({ streamError: null });
        }

        try {
          const response = await api.prepareKaraoke(id, {
            force: options.force ?? false,
            priority,
            artist: track.artist,
            title: track.title,
            album: track.album || undefined,
            duration_sec:
              typeof track.duration_sec === "number" && track.duration_sec > 0
                ? Math.round(track.duration_sec)
                : undefined,
          });
          if (epoch !== get().accountEpoch) return response;
          get().applyStatus(response);
          return response;
        } catch (cause) {
          if (epoch !== get().accountEpoch) throw cause;
          // Roll back a brand-new queue entry if the backend rejected preparation.
          if (wasAdded) {
            set((prev) => ({
              items: prev.items.filter((item) => String(item.id) !== id),
            }));
          }
          const message = errorText(
            cause,
            `„${track.title}“ konnte nicht für Karaoke eingereiht werden.`,
          );
          set({ streamError: message });
          toast.error(message);
          throw new Error(message, { cause });
        }
      },

      enqueueReadyTracks: (tracks) => {
        if (tracks.length === 0) return 0;
        let addedCount = 0;
        set((s) => {
          const seen = new Set(s.items.map((item) => String(item.id)));
          const nextItems = [...s.items];
          const nextReady = { ...s.readyIds };
          for (const track of tracks) {
            const id = String(track.id);
            nextReady[id] = true;
            if (seen.has(id)) continue;
            if (nextItems.length >= KARAOKE_QUEUE_MAX_ITEMS) break;
            seen.add(id);
            nextItems.push({ ...track, id });
            addedCount += 1;
          }
          return {
            items: nextItems,
            readyIds: nextReady,
          };
        });
        return addedCount;
      },

      deletePrepared: async (trackId, title) => {
        const epoch = get().accountEpoch;
        const id = String(trackId);
        set({ streamError: null });
        try {
          const response = await api.deleteKaraokeTrack(id);
          if (epoch !== get().accountEpoch) return response;
          get().applyStatus(response);
          set((s) => ({
            items: s.items.filter((item) => String(item.id) !== id),
            stageTrack:
              s.stageTrack && String(s.stageTrack.id) === id ? null : s.stageTrack,
          }));
          toast.success(
            title
              ? `Karaoke-Daten für „${title}“ wurden gelöscht.`
              : "Karaoke-Daten wurden gelöscht.",
          );
          return response;
        } catch (cause) {
          if (epoch !== get().accountEpoch) throw cause;
          const message = errorText(
            cause,
            title
              ? `Karaoke-Daten für „${title}“ konnten nicht gelöscht werden.`
              : "Karaoke-Daten konnten nicht gelöscht werden.",
          );
          set({ streamError: message });
          toast.error(message);
          throw new Error(message, { cause });
        }
      },

      reprepareTrack: async (track) => {
        const epoch = get().accountEpoch;
        const id = String(track.id);
        set({ streamError: null });
        try {
          const response = await api.prepareKaraoke(id, {
            force: true,
            priority: 0,
            artist: track.artist,
            title: track.title,
            album: track.album || undefined,
            duration_sec:
              typeof track.duration_sec === "number" && track.duration_sec > 0
                ? Math.round(track.duration_sec)
                : undefined,
          });
          if (epoch !== get().accountEpoch) return response;
          get().applyStatus(response);
          toast.info(`„${track.title}“ wird für Karaoke neu berechnet…`);
          return response;
        } catch (cause) {
          if (epoch !== get().accountEpoch) throw cause;
          const message = errorText(
            cause,
            `„${track.title}“ konnte nicht neu berechnet werden.`,
          );
          set({ streamError: message });
          toast.error(message);
          throw new Error(message, { cause });
        }
      },

      remove: async (trackId, activeStageTrackId) => {
        const epoch = get().accountEpoch;
        const id = String(trackId);
        const prev = get();
        const prevStatus = prev.statuses[id];
        const nextItems = prev.items.filter((item) => String(item.id) !== id);
        set({ items: nextItems, streamError: null });

        const failures: string[] = [];

        if (shouldCancelJob(prevStatus, id, activeStageTrackId)) {
          try {
            const cancelled = await api.cancelKaraoke(id);
            if (epoch !== get().accountEpoch) return;
            get().applyStatus(cancelled);
          } catch (cause) {
            if (epoch !== get().accountEpoch) throw cause;
            failures.push(
              errorText(cause, `Vorbereitung für Track ${id} konnte nicht abgebrochen werden.`),
            );
          }
        }

        const remainingIds = nextItems.map((item) => String(item.id));
        const hasRemainingQueued = remainingIds.some(
          (remId) => get().statuses[remId]?.status === "queued",
        );
        if (remainingIds.length > 0 && hasRemainingQueued) {
          try {
            const batch = await api.reorderKaraokeQueue(remainingIds);
            if (epoch !== get().accountEpoch) return;
            get().applySnapshot(batch);
          } catch (cause) {
            if (epoch !== get().accountEpoch) throw cause;
            failures.push(
              errorText(cause, "Reihenfolge der Karaoke-Warteschlange konnte nicht synchronisiert werden."),
            );
          }
        }

        if (failures.length > 0) {
          const message = failures.join(" · ");
          set({ streamError: message });
          toast.error(message);
          throw new Error(message);
        }
      },

      move: async (fromIndex, toIndex) => {
        const epoch = get().accountEpoch;
        const prev = get().items;
        if (
          !Number.isInteger(fromIndex) ||
          !Number.isInteger(toIndex) ||
          fromIndex < 0 ||
          toIndex < 0 ||
          fromIndex >= prev.length ||
          toIndex >= prev.length ||
          fromIndex === toIndex
        ) {
          return;
        }

        const nextItems = [...prev];
        const [moved] = nextItems.splice(fromIndex, 1);
        nextItems.splice(toIndex, 0, moved);
        set({ items: nextItems, streamError: null });

        try {
          const batch = await api.reorderKaraokeQueue(
            nextItems.map((item) => String(item.id)),
          );
          if (epoch !== get().accountEpoch) return;
          get().applySnapshot(batch);
        } catch (cause) {
          if (epoch !== get().accountEpoch) throw cause;
          const message = errorText(
            cause,
            "Reihenfolge der Karaoke-Warteschlange konnte nicht gespeichert werden.",
          );
          set({ streamError: message });
          toast.error(message);
          throw new Error(message, { cause });
        }
      },

      clear: async (activeStageTrackId) => {
        const epoch = get().accountEpoch;
        const prev = get();
        const toCancel = prev.items
          .map((item) => String(item.id))
          .filter((id) => shouldCancelJob(prev.statuses[id], id, activeStageTrackId));

        set({ items: [], streamError: null });

        if (toCancel.length === 0) return;

        const results = await Promise.allSettled(
          toCancel.map(async (id) => {
            const cancelled = await api.cancelKaraoke(id);
            if (epoch !== get().accountEpoch) return;
            get().applyStatus(cancelled);
          }),
        );

        const failures: string[] = [];
        for (const [index, result] of results.entries()) {
          if (result.status === "rejected") {
            failures.push(
              `${toCancel[index]}: ${errorText(result.reason, "Abbruch fehlgeschlagen")}`,
            );
          }
        }

        if (failures.length > 0) {
          const message = `Einige Karaoke-Jobs konnten nicht abgebrochen werden: ${failures.join("; ")}`;
          if (epoch !== get().accountEpoch) throw new Error(message);
          set({ streamError: message });
          toast.error(message);
          throw new Error(message);
        }
      },

      syncStatuses: async () => {
        const epoch = get().accountEpoch;
        const ids = get().items.map((item) => String(item.id));
        if (ids.length === 0) return null;
        try {
          const batch = await api.getKaraokeStatusBatch(ids);
          if (epoch !== get().accountEpoch) return batch;
          get().applySnapshot(batch);
          set({ streamError: null });
          return batch;
        } catch (cause) {
          if (epoch !== get().accountEpoch) throw cause;
          const message = errorText(
            cause,
            "Karaoke-Warteschlangenstatus konnte nicht aktualisiert werden.",
          );
          set({ streamError: message });
          throw new Error(message, { cause });
        }
      },

      popNext: () => {
        const current = get().items;
        if (current.length === 0) return null;
        const [first, ...rest] = current;
        set({ items: rest });
        return first;
      },

      takeTrack: (trackId) => {
        const id = String(trackId);
        const current = get().items;
        const found = current.find((item) => String(item.id) === id) ?? null;
        if (!found) return null;
        set({ items: current.filter((item) => String(item.id) !== id) });
        return found;
      },
    }),
    {
      // AppShell selects and restores the account key before opening Karaoke.
      skipHydration: true,
      name: KARAOKE_QUEUE_STORAGE_KEY,
      storage: createJSONStorage(changedOnlyStorage),
      partialize: (state) => ({
        items: state.items,
      }),
    },
  ),
);
