"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, karaokeEventsUrl } from "@/lib/api";
import { useKaraokeQueueStore } from "@/store/karaokeQueue";
import type { KaraokePayloadResponse, KaraokeStatusResponse, Track } from "@/types";
import { userMessage } from "@/lib/userMessage";

export interface UseKaraokeResult {
  status: KaraokeStatusResponse | null;
  payload: KaraokePayloadResponse | null;
  isCheckingStatus: boolean;
  isSubmitting: boolean;
  isCancelling: boolean;
  isLoadingPayload: boolean;
  error: string | null;
  prepare: (force?: boolean) => Promise<void>;
  cancel: () => Promise<void>;
  refresh: () => Promise<void>;
}

interface ScopedState<T> {
  trackId: string;
  value: T;
}

function errorMessage(cause: unknown, fallback: string): string {
  if (cause instanceof Error && cause.message.trim()) return userMessage(cause);
  return fallback;
}

function isActiveJob(status: KaraokeStatusResponse | null): boolean {
  return status?.status === "queued" || status?.status === "preparing";
}

function isValidStatusPayload(value: unknown): value is KaraokeStatusResponse {
  if (!value || typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.track_id === "string" &&
    typeof obj.status === "string" &&
    typeof obj.stage === "string" &&
    typeof obj.progress === "number"
  );
}

/**
 * Manages the on-demand Karaoke preparation lifecycle for `track`:
 * - Initial `GET /api/karaoke/{id}` status probe
 * - Live SSE stream (`/api/karaoke/{id}/events`) while queued/preparing
 * - Full payload load (`GET /api/karaoke/{id}/data`) once ready
 * - Loud error reporting on any API, SSE, or payload failure
 */
export function useKaraoke(track: Track): UseKaraokeResult {
  const trackId = String(track.id);
  const queryClient = useQueryClient();

  const [statusEntry, setStatusEntry] = useState<ScopedState<KaraokeStatusResponse | null> | null>(null);
  const [payloadEntry, setPayloadEntry] = useState<
    (ScopedState<KaraokePayloadResponse | null> & { preparedAt: string | null }) | null
  >(null);
  const [errorEntry, setErrorEntry] = useState<ScopedState<string | null> | null>(null);
  const [submittingTrack, setSubmittingTrack] = useState<string | null>(null);
  const [cancellingTrack, setCancellingTrack] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const trackRef = useRef(track);
  useEffect(() => {
    trackRef.current = track;
  }, [track]);

  const statusChecked = statusEntry?.trackId === trackId;
  const status = statusChecked ? statusEntry.value : null;
  const activeJob = isActiveJob(status);
  const statusKind = status?.status ?? null;
  const preparedAt = status?.prepared_at ?? null;

  const payloadMatches =
    statusKind === "ready" &&
    payloadEntry?.trackId === trackId &&
    payloadEntry.preparedAt === preparedAt;
  const payload = payloadMatches ? payloadEntry.value : null;

  const sseUnsupportedError =
    activeJob && typeof EventSource === "undefined"
      ? "Server-Sent Events (EventSource) werden von diesem Browser nicht unterstützt."
      : null;
  const scopedError = errorEntry?.trackId === trackId ? errorEntry.value : null;
  const error = scopedError ?? sseUnsupportedError;

  const isCheckingStatus = !statusChecked && error === null;
  const isLoadingPayload = statusKind === "ready" && !payloadMatches && error === null;
  const isSubmitting = submittingTrack === trackId;
  const isCancelling = cancellingTrack === trackId;

  // Fetch initial (or refreshed) status whenever trackId or refreshNonce changes.
  useEffect(() => {
    let aborted = false;

    api
      .getKaraokeStatus(trackId)
      .then((nextStatus) => {
        if (aborted) return;
        setStatusEntry({ trackId, value: nextStatus });
        setErrorEntry({ trackId, value: null });
        useKaraokeQueueStore.getState().applyStatus(nextStatus);
      })
      .catch((cause) => {
        if (aborted) return;
        setStatusEntry({ trackId, value: null });
        setErrorEntry({
          trackId,
          value: errorMessage(cause, "Karaoke-Status konnte nicht abgefragt werden."),
        });
      });

    return () => {
      aborted = true;
    };
  }, [trackId, refreshNonce]);

  // Mirror live global queue/SSE updates for this track into local stage state.
  useEffect(() => {
    return useKaraokeQueueStore.subscribe((state, prev) => {
      const next = state.statuses[trackId];
      if (!next || next === prev.statuses[trackId]) return;
      setStatusEntry((current) => {
        if (current?.trackId === trackId && current.value === next) return current;
        return { trackId, value: next };
      });
    });
  }, [trackId]);

  // Open SSE progress stream whenever the backend job is queued or preparing.
  useEffect(() => {
    if (!activeJob || typeof EventSource === "undefined") return;

    let closedIntentionally = false;
    let consecutiveErrors = 0;
    const es = new EventSource(karaokeEventsUrl(trackId), { withCredentials: true });

    const handleFrame = (rawData: string) => {
      consecutiveErrors = 0;
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawData);
      } catch {
        closedIntentionally = true;
        es.close();
        setErrorEntry({
          trackId,
          value: "Ungültige Fortschrittsnachricht vom Karaoke-Server erhalten.",
        });
        return;
      }
      if (!isValidStatusPayload(parsed)) {
        closedIntentionally = true;
        es.close();
        setErrorEntry({
          trackId,
          value: "Karaoke-Status-Event hat ein unerwartetes Format.",
        });
        return;
      }
      setStatusEntry({ trackId, value: parsed });
      setErrorEntry({ trackId, value: null });
      useKaraokeQueueStore.getState().applyStatus(parsed);
      if (
        parsed.status === "ready" ||
        parsed.status === "failed" ||
        parsed.status === "not_prepared"
      ) {
        closedIntentionally = true;
        es.close();
      }
    };

    const onStatusEvent = (event: MessageEvent<string>) => {
      if (typeof event.data === "string") {
        handleFrame(event.data);
      }
    };

    es.addEventListener("status", onStatusEvent as EventListener);
    es.onmessage = onStatusEvent;

    es.onerror = () => {
      if (closedIntentionally) return;
      consecutiveErrors += 1;
      api
        .getKaraokeStatus(trackId)
        .then((latest) => {
          if (closedIntentionally) return;
          setStatusEntry({ trackId, value: latest });
          useKaraokeQueueStore.getState().applyStatus(latest);
          if (!isActiveJob(latest)) {
            closedIntentionally = true;
            es.close();
            setErrorEntry({ trackId, value: null });
          } else if (consecutiveErrors >= 3) {
            closedIntentionally = true;
            es.close();
            setErrorEntry({
              trackId,
              value: "Live-Verbindung zum Karaoke-Fortschritt unterbrochen. Bitte neu laden.",
            });
          }
        })
        .catch((cause) => {
          if (closedIntentionally) return;
          closedIntentionally = true;
          es.close();
          setErrorEntry({
            trackId,
            value: errorMessage(cause, "Verbindung zum Karaoke-Fortschrittsstream verloren."),
          });
        });
    };

    return () => {
      closedIntentionally = true;
      es.removeEventListener("status", onStatusEvent as EventListener);
      es.close();
    };
  }, [activeJob, trackId]);

  // Fetch full Karaoke payload automatically once status transitions to "ready".
  useEffect(() => {
    if (statusKind !== "ready") return;
    let aborted = false;

    api
      .getKaraokeData(trackId)
      .then((data) => {
        if (aborted) return;
        setPayloadEntry({ trackId, preparedAt, value: data });
        setErrorEntry({ trackId, value: null });
        // Upgraded vocal-aligned word timings are now stored in SQLite; refresh normal lyrics queries too.
        void queryClient.invalidateQueries({ queryKey: ["lyrics", trackId] });
      })
      .catch((cause) => {
        if (aborted) return;
        setPayloadEntry({ trackId, preparedAt, value: null });
        setErrorEntry({
          trackId,
          value: errorMessage(cause, "Karaoke-Daten konnten nicht geladen werden."),
        });
      });

    return () => {
      aborted = true;
    };
  }, [statusKind, preparedAt, trackId, refreshNonce, queryClient]);

  const prepare = useCallback(async (force = false) => {
    const current = trackRef.current;
    const id = String(current.id);
    setSubmittingTrack(id);
    setErrorEntry({ trackId: id, value: null });
    if (force) {
      setPayloadEntry(null);
    }
    try {
      const nextStatus = await api.prepareKaraoke(id, {
        force,
        priority: 0,
        artist: current.artist,
        title: current.title,
        album: current.album || undefined,
        duration_sec:
          typeof current.duration_sec === "number" && current.duration_sec > 0
            ? Math.round(current.duration_sec)
            : undefined,
      });
      setStatusEntry({ trackId: id, value: nextStatus });
      useKaraokeQueueStore.getState().applyStatus(nextStatus);
    } catch (cause) {
      setErrorEntry({
        trackId: id,
        value: errorMessage(cause, "Karaoke-Vorbereitung konnte nicht gestartet werden."),
      });
    } finally {
      setSubmittingTrack((prev) => (prev === id ? null : prev));
    }
  }, []);

  const cancel = useCallback(async () => {
    const id = String(trackRef.current.id);
    setCancellingTrack(id);
    setErrorEntry({ trackId: id, value: null });
    try {
      const nextStatus = await api.cancelKaraoke(id);
      setStatusEntry({ trackId: id, value: nextStatus });
      useKaraokeQueueStore.getState().applyStatus(nextStatus);
      setPayloadEntry(null);
    } catch (cause) {
      setErrorEntry({
        trackId: id,
        value: errorMessage(cause, "Karaoke-Vorbereitung konnte nicht abgebrochen werden."),
      });
    } finally {
      setCancellingTrack((prev) => (prev === id ? null : prev));
    }
  }, []);

  const refresh = useCallback(async () => {
    setErrorEntry(null);
    setStatusEntry(null);
    setPayloadEntry(null);
    setRefreshNonce((n) => n + 1);
  }, []);

  return {
    status,
    payload,
    isCheckingStatus,
    isSubmitting,
    isCancelling,
    isLoadingPayload,
    error,
    prepare,
    cancel,
    refresh,
  };
}
