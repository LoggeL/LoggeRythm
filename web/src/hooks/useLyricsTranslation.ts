"use client";

import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { api, ApiError } from "@/lib/api";
import type { LyricsData } from "@/hooks/useLyrics";
import type { LyricsLine, LyricsTranslationResponse } from "@/types";

export type LyricsTranslationStatus =
  | "off"
  | "loading"
  | "ready"
  | "already-in-language"
  | "unavailable"
  | "failed"
  | "mismatch";

export interface LyricsTranslationState {
  /** The toggle is offered only for Deezer tracks with lyric text. */
  available: boolean;
  status: LyricsTranslationStatus;
  /** Index-aligned with `lyrics.lines`; set only when `status` is "ready". */
  translations: string[] | null;
  error: Error | null;
  retry: () => void;
}

const DEEZER_TRACK_ID = /^\d+$/;

/**
 * Attach translations only when the server translated exactly the lines on
 * screen (count, timestamps and text); anything else is a visible mismatch.
 */
export function alignLyricsTranslation(
  lines: readonly LyricsLine[],
  data: LyricsTranslationResponse,
): string[] | null {
  const translated = data.lines;
  if (translated === null || translated.length !== lines.length) return null;
  for (let i = 0; i < lines.length; i++) {
    if (translated[i].text.trim() !== lines[i].text.trim() || Math.abs(translated[i].t - lines[i].t) > 0.01) {
      return null;
    }
  }
  return translated.map((line) => line.translation);
}

/** German line-by-line translation of the displayed lyrics (web UI is German). */
export function useLyricsTranslation(
  trackId: number | string,
  lyrics: LyricsData,
  enabled: boolean,
): LyricsTranslationState {
  const id = String(trackId);
  const available =
    !lyrics.offlineMode && DEEZER_TRACK_ID.test(id) && !lyrics.instrumental && lyrics.lines.some((line) => line.text.trim().length > 0);
  const variant = lyrics.variant === "ai" ? "ai" : "default";
  const query = useQuery({
    // A replacement may have the same track and variant but different text
    // and line boundaries. Do not retain the old translation for an hour.
    queryKey: ["lyrics-translation", id, "de", variant, lyrics.source],
    queryFn: () => api.lyricsTranslation(id, "de", variant),
    enabled: enabled && available,
    staleTime: 3600_000,
    // A miss runs a paid Groq completion; the UI exposes an explicit retry.
    retry: false,
  });
  const retry = () => {
    void query.refetch();
  };
  const lines = lyrics.lines;
  const payload = enabled && available ? query.data : undefined;
  const translations = useMemo(
    () => payload && !payload.already_in_target ? alignLyricsTranslation(lines, payload) : null,
    [lines, payload],
  );

  if (!enabled || !available) return { available, status: "off", translations: null, error: null, retry };
  if (query.isFetching || (!query.data && !query.error)) {
    return { available, status: "loading", translations: null, error: null, retry };
  }
  if (query.error) {
    const unavailable = query.error instanceof ApiError && query.error.status === 503;
    return { available, status: unavailable ? "unavailable" : "failed", translations: null, error: query.error, retry };
  }
  const data = query.data as LyricsTranslationResponse;
  if (data.already_in_target) return { available, status: "already-in-language", translations: null, error: null, retry };
  if (translations === null) {
    return {
      available,
      status: "mismatch",
      translations: null,
      error: new Error(`Übersetzung für Titel ${id} passt nicht zum angezeigten Songtext.`),
      retry,
    };
  }
  return { available, status: "ready", translations, error: null, retry };
}
