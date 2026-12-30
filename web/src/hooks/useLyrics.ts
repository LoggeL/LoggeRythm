"use client";

import { useQuery, type QueryFunctionContext } from "@tanstack/react-query";
import { create } from "zustand";
import { api } from "@/lib/api";
import { refreshDownloadedLyrics } from "@/lib/offlineDownloads";
import { readOfflineLyrics } from "@/lib/offlineLyrics";
import { useMe } from "@/hooks/useAuth";
import { useBrowserOnline } from "@/hooks/useBrowserOnline";
import { lyricsJobStrings } from "@/hooks/lyricsJobStrings";
import { useStrings } from "@/hooks/useStrings";
import { usePlayerStore } from "@/store/player";
import { toast } from "@/store/toast";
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

type VocalJob = LyricsResponse["transcription"];
type LyricsQuery = { state: { data?: LyricsResponse | null; error: Error | null } };

function jobLabel(job: VocalJob, s: typeof lyricsJobStrings): string | null {
  switch (job?.state) {
    case "queued": return s.queued(job.position);
    case "processing":
      if (job.stage === "separating") {
        return job.stage_percent === undefined
          ? s.separating
          : s.separatingPercent(job.stage_percent);
      }
      if (job.stage === "transcribing") return s.transcribing;
      return s.preparing;
    default: return null;
  }
}

const lyricsRetryPolicy = {
  retry: false,
  refetchInterval: ({ state }: LyricsQuery) => {
    const job = state.data?.transcription;
    if (state.error || !job || job.state === "failed") return false;
    return job.state === "queued" || job.stage === "separating" ? 5_000 : 2_500;
  },
  staleTime: ({ state }: LyricsQuery) => {
    const job = state.data?.transcription;
    if (!job) return 3600_000;
    return job.state === "failed" ? 300_000 : 2_500;
  },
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
  /** Non-blocking progress or failure, also when the old text is readable. */
  progress: string | null;
  updateError: Error | null;
  /** True when lrclib explicitly identified this track as instrumental. */
  instrumental: boolean;
  /** Provider source label (e.g. "lrclib" or the karaoke engine version). */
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
  /** Which source the listener requested while the other one is visible. */
  wantAi: boolean;
  toggleVariant: () => void;
}

/**
 * Fetch a track's lyrics (passing `album` and `duration_sec` for higher lrclib
 * accuracy) and compute the currently active line. In Offline Mode (when
 * unauthenticated or offline), reads cached lyrics from `sf-lyrics` Cache Storage.
 */
// Use the same selection when going offline as when rendering a live query.
// An automatic switch to AI is just as visible as a manual one.
function selectSource(
  primary: LyricsResponse | null | undefined,
  catalogId: string | undefined,
  override: LyricsVariant | null,
  duration: number,
) {
  // Some instrumental labels cover tracks with spoken or sampled voices.
  // Leave them alone unless the listener explicitly requests recognition.
  const hasText = !!primary?.lines?.length && !primary.instrumental;
  const canToggle = !!catalogId && !!primary && !primary.ai_generated && (hasText || !!primary.instrumental);
  const suspicion = canToggle && hasText && primary.synced && primary.lines
    ? findLyricsSuspicion(primary.lines, duration)
    : null;
  const wantAi = canToggle && (override ?? (suspicion ? "ai" : "normal")) === "ai";
  const canUseWords = canToggle && hasText && primary.synced === true && !primary.word_alignment;
  return { canToggle, suspicion, wantAi, canUseWords };
}

function visibleText(
  primary: LyricsResponse | null | undefined,
  selection: ReturnType<typeof selectSource>,
  ai: LyricsResponse | undefined,
  timed: LyricsResponse | undefined,
) {
  if (selection.wantAi && ai?.lines?.length) return ai;
  if (selection.canUseWords && timed?.lines?.length) return timed;
  return primary;
}

export function useLyrics(
  artist: string,
  title: string,
  trackId: number | string,
  currentTime: number,
  options?: { album?: string; duration_sec?: number },
): LyricsData {
  const strings = useStrings(lyricsJobStrings);
  const duration = usePlayerStore((s) => s.duration);
  const { data: me } = useMe();
  const override = useLyricsVariantOverride();
  const online = useBrowserOnline();
  const offlineMode = !me?.is_approved || !online;
  const catalogId = /^\d{1,32}$/.test(String(trackId)) ? String(trackId) : undefined;
  const overrideVariant = override.trackId === String(trackId) ? override.variant : null;
  const effectiveDuration =
    options?.duration_sec && options.duration_sec > 0
      ? options.duration_sec
      : duration > 0
        ? duration
        : undefined;

  const lookup = (variant?: "ai" | "words") =>
    async ({ client, queryKey, signal }: QueryFunctionContext) => {
      const job = client.getQueryData<LyricsResponse>(queryKey)?.transcription;
      const response = await api.lyrics(artist, title, catalogId, variant, {
        album: options?.album,
        duration_sec: effectiveDuration,
        action: job?.state === "failed" ? "retry" : job ? "poll" : undefined,
        signal,
      });
      if (catalogId && !signal.aborted) {
        // A long download can hold the write lock. Do not delay the
        // readable online result or turn a disk error into a failed lookup.
        void refreshDownloadedLyrics(catalogId, response, variant).catch((cause) => {
          console.error("Could not update downloaded lyrics", cause);
          toast.error(lyricsJobStrings.notStoredOffline);
        });
      }
      return response;
    };
  const primary = useQuery<LyricsResponse | null>({
    ...lyricsRetryPolicy,
    queryKey: ["lyrics", String(trackId), offlineMode ? "offline" : "online"],
    queryFn: offlineMode ? ({ client }) => {
      // A connection loss during an upgrade must not clear readable lyrics
      // or keep polling. A disk-only download still uses the offline store.
      if (me?.is_approved) {
        const id = String(trackId);
        const live = client.getQueryData<LyricsResponse>(["lyrics", id, "online"]);
        const text = visibleText(
          live,
          selectSource(live, catalogId, overrideVariant, duration),
          client.getQueryData<LyricsResponse>(["lyrics", id, "ai"]),
          client.getQueryData<LyricsResponse>(["lyrics", id, "words"]),
        );
        if (text?.lines?.length || text?.instrumental) return { ...text, transcription: undefined };
      }
      return readOfflineLyrics(String(trackId));
    } : lookup(),
    enabled: !!trackId,
    networkMode: offlineMode ? "always" : "online",
    // A download can replace or remove the offline entry at any time.
    staleTime: offlineMode ? 0 : lyricsRetryPolicy.staleTime,
  });
  const { data } = primary;

  const selection = selectSource(data, offlineMode ? undefined : catalogId, overrideVariant, duration);
  const { canToggle, suspicion, wantAi } = selection;

  const aiQuery = useQuery({
    queryKey: ["lyrics", String(trackId), "ai"],
    queryFn: lookup("ai"),
    enabled: wantAi,
    ...lyricsRetryPolicy,
  });

  // Provider lyrics are timed line by line only. The server puts the word times
  // of a transcription under them, unless it already did.
  const wantWords = selection.canUseWords && !wantAi;
  const wordsQuery = useQuery({
    queryKey: ["lyrics", String(trackId), "words"],
    queryFn: lookup("words"),
    enabled: wantWords,
    ...lyricsRetryPolicy,
  });

  const activePayload = visibleText(data, selection, aiQuery.data, wordsQuery.data);
  const instrumental = !!data?.instrumental && !wantAi;
  const lines = instrumental ? [] : (activePayload?.lines ?? []);
  const variant: LyricsVariant = activePayload?.ai_generated || (wantAi && aiQuery.data?.lines?.length) ? "ai" : "normal";

  const request = wantAi ? aiQuery : wantWords ? wordsQuery : primary;
  const job = request.data?.transcription;
  const failure = request.error ?? (job?.state === "failed" ? new Error(job.message) : null);
  const progress = failure ? null : jobLabel(job, strings) ??
    (wantAi && aiQuery.isLoading ? strings.aiLoading : null);
  const fatal = !lines.length && !instrumental && !!failure;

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
    progress,
    updateError: fatal || request.isFetching ? null : failure,
    instrumental,
    source: activePayload?.source ?? null,
    isLoading: primary.isLoading || (!lines.length && !!progress),
    isPaused: request.isPaused,
    offlineMode,
    isFetching: request.isFetching,
    isError: fatal,
    error: fatal ? failure : null,
    retry: () => { void request.refetch(); },
    isAiGenerated: variant === "ai",
    variant,
    canToggle,
    autoAi: wantAi && overrideVariant === null,
    suspicion,
    wantAi,
    toggleVariant: () => {
      if (!canToggle) return;
      useLyricsVariantOverride
        .getState()
        .setOverride(String(trackId), wantAi ? "normal" : "ai");
    },
  };
}
