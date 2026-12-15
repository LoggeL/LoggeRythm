"use client";

import { useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import { api } from "@/lib/api";
import { readOfflineLyrics } from "@/lib/offlineLyrics";
import { useMe } from "@/hooks/useAuth";
import { useBrowserOnline } from "@/hooks/useBrowserOnline";
import { usePlayerStore } from "@/store/player";
import { findLyricsSuspicion } from "@/lib/lyricsQuality";
import { lineStartsAt } from "@/lib/poster";
import { retryAfterSeconds } from "@/lib/rateLimit";
import type { LyricsLine, LyricsResponse } from "@/types";

export type LyricsVariant = "normal" | "ai";

// The dock, poster and text panel mount independently. Mounting another
// view must not start another request while the shared query is cooling down.
function canReloadLyrics(query: { state: { error: Error | null } }): boolean {
  return (retryAfterSeconds(query.state.error) ?? 0) === 0;
}

const lyricsRetryPolicy = {
  retry: false,
  retryOnMount: canReloadLyrics,
  refetchOnReconnect: canReloadLyrics,
};

interface LyricsVariantOverrideState {
  trackId: string | null;
  variant: LyricsVariant | null;
  setOverride: (trackId: string, variant: LyricsVariant) => void;
}

// A manual toggle wins over the auto heuristic. Keyed to a single track so it
// resets on track change; shared module-wide so the karaoke dock and both
// fullscreen lyric views stay in sync.
const useLyricsVariantOverride = create<LyricsVariantOverrideState>((set) => ({
  trackId: null,
  variant: null,
  setOverride: (trackId, variant) => set({ trackId, variant }),
}));

export interface LyricsData {
  lines: LyricsLine[];
  /** Index of the active line (last whose timestamp passed), or -1. */
  active: number;
  hasTimedLines: boolean;
  /** True when any line carries word-by-word karaoke timestamps. */
  hasWordTimings: boolean;
  /** How many lines of the provider text got word times, once checked. */
  wordAlignment: LyricsResponse["word_alignment"] | null;
  /** Word times for the provider text are being computed. */
  wordsLoading: boolean;
  /** Why the word times could not be computed; the text stays line-timed. */
  wordsError: Error | null;
  retryWords: () => void;
  /** True when lrclib explicitly identified this track as instrumental. */
  instrumental: boolean;
  /** Provider source label (e.g. "lrclib", "lrclib-plain", "groq-word-v4"). */
  source: string | null;
  isLoading: boolean;
  isPaused: boolean;
  offlineMode: boolean;
  isFetching: boolean;
  isError: boolean;
  error: Error | null;
  retry: () => void;
  isAiGenerated: boolean;
  /** Which lyrics are currently displayed. */
  variant: LyricsVariant;
  /** True when a separate AI transcription can be toggled to/from. */
  canToggle: boolean;
  /** True when the heuristic (not the user) picked the AI variant. */
  autoAi: boolean;
  /** Why the provider lyrics look wrong, when they do. */
  suspicion: string | null;
  /** The AI variant is wanted but still transcribing/loading. */
  aiLoading: boolean;
  /** The AI variant is wanted but the request failed. */
  aiError: Error | null;
  toggleVariant: () => void;
}

/**
 * Fetch a track's lyrics (passing `album` and `duration_sec` for higher lrclib
 * accuracy) and compute the currently active line. In Offline Mode (when
 * unauthenticated or offline), reads cached lyrics from `sf-lyrics` Cache Storage.
 */
export function useLyrics(
  artist: string,
  title: string,
  trackId: number | string,
  currentTime: number,
  options?: { album?: string; duration_sec?: number },
): LyricsData {
  const duration = usePlayerStore((s) => s.duration);
  const { data: me } = useMe();
  const override = useLyricsVariantOverride();
  const online = useBrowserOnline();
  const offlineMode = !me?.is_approved || !online;
  const effectiveDuration =
    options?.duration_sec && options.duration_sec > 0
      ? options.duration_sec
      : duration > 0
        ? duration
        : undefined;

  const { data, isLoading, isPaused, isFetching, isError, error, refetch } = useQuery<LyricsResponse | null>({
    queryKey: ["lyrics", String(trackId), offlineMode ? "offline" : "online"],
    queryFn: async () => {
      if (offlineMode) {
        return await readOfflineLyrics(String(trackId));
      }
      return await api.lyrics(artist, title, String(trackId), undefined, {
        album: options?.album,
        duration_sec: effectiveDuration,
      });
    },
    enabled: !!trackId,
    // Cache Storage is local. The default online policy would pause this read
    // before it even reaches the cache. Re-read after a new download or removal.
    networkMode: offlineMode ? "always" : "online",
    staleTime: offlineMode ? 0 : 3600_000,
    ...lyricsRetryPolicy,
  });

  const instrumental = Boolean(data?.instrumental);
  const normalLines = instrumental ? [] : (data?.lines ?? []);
  const normalIsAi = !!data?.ai_generated;
  const suspicion =
    !offlineMode && !instrumental && !normalIsAi && normalLines.length > 0 && data?.synced !== false
      ? findLyricsSuspicion(normalLines, duration)
      : null;

  // The toggle only exists when online, non-instrumental, and a distinct AI
  // transcription can be fetched.
  const canToggle = !offlineMode && !instrumental && !!trackId && normalLines.length > 0 && !normalIsAi;
  const overrideVariant =
    override.trackId === String(trackId) ? override.variant : null;
  const wantAi =
    canToggle && (overrideVariant ?? (suspicion ? "ai" : "normal")) === "ai";

  const aiQuery = useQuery({
    queryKey: ["lyrics", String(trackId), "ai"],
    queryFn: () =>
      api.lyrics(artist, title, String(trackId), "ai", {
        album: options?.album,
        duration_sec: effectiveDuration,
      }),
    enabled: wantAi,
    staleTime: 3600_000,
    ...lyricsRetryPolicy,
  });

  // Provider lyrics are timed line by line only. The server puts the word times
  // of a transcription under them, unless it already did.
  const wantWords =
    !offlineMode && !instrumental && !!trackId && !normalIsAi && !wantAi &&
    data?.synced === true && normalLines.length > 0 && !data.word_alignment;
  const wordsQuery = useQuery({
    queryKey: ["lyrics", String(trackId), "words"],
    queryFn: () =>
      api.lyrics(artist, title, String(trackId), "words", {
        album: options?.album,
        duration_sec: effectiveDuration,
      }),
    enabled: wantWords,
    staleTime: 3600_000,
    ...lyricsRetryPolicy,
  });

  const aiLines = aiQuery.data?.lines ?? [];
  const aiReady = wantAi && aiLines.length > 0;
  const wordsReady = wantWords && !!wordsQuery.data?.lines?.length;
  const providerPayload = wordsReady ? wordsQuery.data : data;
  const activePayload = aiReady ? aiQuery.data : providerPayload;
  const lines = aiReady ? aiLines : wordsReady ? (wordsQuery.data?.lines ?? []) : normalLines;
  const variant: LyricsVariant = aiReady || normalIsAi ? "ai" : "normal";

  const syncedFlag = activePayload?.synced;
  const hasTimedLines =
    syncedFlag !== false && lines.some((line) => typeof line.t === "number");
  const hasWordTimings =
    hasTimedLines && lines.some((line) => Array.isArray(line.words) && line.words.length > 0);

  let active = -1;
  if (hasTimedLines) {
    for (let i = 0; i < lines.length; i++) {
      if (lineStartsAt(lines[i]) <= currentTime + 0.15) active = i;
      else break;
    }
  }

  return {
    lines,
    active,
    hasTimedLines,
    hasWordTimings,
    wordAlignment: activePayload?.word_alignment ?? null,
    wordsLoading: wantWords && wordsQuery.isFetching,
    wordsError: wantWords && !wordsQuery.isFetching ? wordsQuery.error : null,
    retryWords: () => { void wordsQuery.refetch(); },
    instrumental,
    source: activePayload?.source ?? null,
    isLoading,
    isPaused,
    offlineMode,
    isFetching,
    isError,
    error,
    retry: () => { void refetch(); },
    isAiGenerated: variant === "ai",
    variant,
    canToggle,
    autoAi: wantAi && overrideVariant === null,
    suspicion,
    aiLoading: wantAi && aiQuery.isLoading,
    aiError: wantAi ? aiQuery.error : null,
    toggleVariant: () => {
      if (!canToggle) return;
      useLyricsVariantOverride
        .getState()
        .setOverride(String(trackId), wantAi ? "normal" : "ai");
    },
  };
}
