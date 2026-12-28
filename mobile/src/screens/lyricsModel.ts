import type { LyricsLine, LyricsResponse, LyricsTranslationResponse } from '../api/types';
import { ApiError } from '../api/error';
import {
  resolveRemoteVisualState,
  type RemoteBody,
  type RemoteFetchStatus,
  type RemoteNotice,
} from '../data/remoteState';

/** Match the production web player, which advances a line 150 ms early. */
export const LYRIC_ACTIVE_LEAD_SECONDS = 0.15;

export interface LyricsQueryState {
  data: LyricsResponse | undefined;
  error: unknown;
  isPending: boolean;
  isFetching: boolean;
  isStale: boolean;
  fetchStatus: RemoteFetchStatus;
}

export type LyricsBodyState = RemoteBody;
export type LyricsNoticeState = RemoteNotice;

export interface LyricsVisualState {
  body: LyricsBodyState;
  notice: LyricsNoticeState;
}

export interface LyricsFollowIdentity {
  trackId: string;
  activeIndex: number;
}

export interface LyricsFollowTarget {
  index: number;
  animated: boolean;
}

export type LyricsSourceKind = 'lrclib' | 'loggerythm-ai' | 'external' | null;

/** Heard words may start a line this much before its provider timestamp. */
const MAX_EARLY_START_SECONDS = 1;

/** When `line` takes over: its timestamp, or just before it if the first word is already sung. */
export function lineStartsAt(line: LyricsLine): number {
  if (!line.words?.length) return line.t;
  return Math.max(line.t - MAX_EARLY_START_SECONDS, Math.min(line.t, line.words[0].t));
}

/** The provider's instrumental flag may miss speech or sampled vocals.
 * Offer the same explicit alternative, without requesting it on open. */
export function canSelectAi(response: LyricsResponse | undefined, trackId: string): boolean {
  return /^\d{1,32}$/.test(trackId)
    && response !== undefined
    && !response.ai_generated
    && (response.instrumental === true || !!response.lines?.length);
}

/**
 * Timed provider lyrics whose words the server has not timed yet. Providers time
 * line by line only; the server puts a transcription's word times under them.
 */
export function needsWordTimings(response: LyricsResponse | undefined): boolean {
  return (
    response !== undefined
    && response.synced
    && !response.instrumental
    && !response.ai_generated
    && (response.lines?.length ?? 0) > 0
    && response.word_alignment === undefined
  );
}

/**
 * Return the last lyric line that has started. The server contract orders lines
 * by timestamp; stopping at the first future line mirrors web.
 */
export function activeLyricIndex(
  lines: readonly LyricsLine[],
  positionSeconds: number,
): number {
  if (!Number.isFinite(positionSeconds) || positionSeconds < 0) return -1;
  const threshold = positionSeconds + LYRIC_ACTIVE_LEAD_SECONDS;
  let active = -1;
  for (let index = 0; index < lines.length; index += 1) {
    if (lineStartsAt(lines[index]) <= threshold) active = index;
    else break;
  }
  return active;
}

/** Keep last-good and known-empty lyrics visible across every remote state. */
export function resolveLyricsVisualState(state: LyricsQueryState): LyricsVisualState {
  const hasResponse = state.data !== undefined;
  const hasLines = (state.data?.lines?.length ?? 0) > 0;
  return resolveRemoteVisualState({
    hasData: hasResponse,
    empty: !hasLines,
    pending: state.isPending,
    fetching: state.isFetching,
    stale: state.isStale,
    fetchStatus: state.fetchStatus,
    error: state.error,
  });
}

/**
 * Decide whether auto-follow should move. A new track is positioned without
 * animation; later lines on the same track move smoothly. Negative indexes
 * deliberately withdraw the old track's target before its first line.
 */
export function lyricsFollowTarget(
  previous: LyricsFollowIdentity | null,
  current: LyricsFollowIdentity,
): LyricsFollowTarget | null {
  if (current.activeIndex < 0) return null;
  if (
    previous?.trackId === current.trackId &&
    previous.activeIndex === current.activeIndex
  ) {
    return null;
  }
  return {
    index: current.activeIndex,
    animated:
      previous?.trackId === current.trackId && previous.activeIndex >= 0,
  };
}

/** Never render an arbitrary backend string as provider/UI diagnostics. */
export function lyricsSourceKind(source: string | null): LyricsSourceKind {
  const normalized = source?.trim().toLowerCase();
  if (!normalized) return null;
  if (normalized === 'lrclib' || normalized === 'lrclib-plain' || normalized.startsWith('karaoke-ref-')) {
    return 'lrclib';
  }
  if (
    normalized === 'groq'
    || normalized.startsWith('groq-word-')
    || normalized.startsWith('karaoke-groq-')
    || normalized.startsWith('karaoke-cohere2-')
  ) {
    return 'loggerythm-ai';
  }
  return 'external';
}

export function lyricLineKey(line: LyricsLine, index: number): string {
  return `${line.t}:${index}`;
}

/** What the lyrics panel shows for the "Übersetzen" toggle besides the lines. */
export type LyricsTranslationStatus =
  | 'off'
  | 'loading'
  | 'ready'
  | 'already-in-language'
  | 'unavailable'
  | 'failed'
  | 'mismatch';

export interface LyricsTranslationView {
  status: LyricsTranslationStatus;
  /** Index-aligned with the displayed lines; only set when `status` is 'ready'. */
  translations: readonly string[] | null;
}

const TRANSLATION_TIMESTAMP_TOLERANCE_SECONDS = 0.01;

/**
 * Align a server translation with the lines on screen. The server translates
 * exactly the stored lyrics, so any difference in count, timestamp, or text
 * (e.g. offline-cached lyrics that diverged) is reported as a mismatch instead
 * of attaching translations to the wrong lines.
 */
export function resolveLyricsTranslation(state: {
  enabled: boolean;
  lines: readonly LyricsLine[];
  data: LyricsTranslationResponse | undefined;
  error: unknown;
  isFetching: boolean;
}): LyricsTranslationView {
  if (!state.enabled) return { status: 'off', translations: null };
  if (state.isFetching) return { status: 'loading', translations: null };
  if (state.error) {
    return {
      status: state.error instanceof ApiError && state.error.status === 503 ? 'unavailable' : 'failed',
      translations: null,
    };
  }
  const data = state.data;
  if (data === undefined) return { status: 'loading', translations: null };
  if (data.already_in_target) return { status: 'already-in-language', translations: null };
  const translated = data.lines;
  if (
    translated === null
    || translated.length !== state.lines.length
    || translated.some((line, index) => {
      const shown = state.lines[index];
      return (
        line.text.trim() !== shown.text.trim()
        || Math.abs(line.t - shown.t) > TRANSLATION_TIMESTAMP_TOLERANCE_SECONDS
      );
    })
  ) {
    return { status: 'mismatch', translations: null };
  }
  return { status: 'ready', translations: translated.map((line) => line.translation) };
}
