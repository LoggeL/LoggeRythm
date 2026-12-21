import { ApiError } from '../api/error';
import {
  apiErrorDetail,
  PROMPT_MIX_MAX_LENGTH,
  PROMPT_MIX_MIN_LENGTH,
} from '../api/promptMix';
import type { PlaylistCreateRequest, PlaylistSummary, PromptMixResponse, Track } from '../api/types';
import { skippedCount } from '../components/player/queueSaveModel';
import { promptMixStrings } from '../localization/promptMixStrings';
import type { LibraryPlaylistRouteParams } from './libraryModel';
import { playlistCreateRequest } from './libraryModel';
import { playlistNameValidation } from './playlistFeedback';
import { errorDetail, type Failure, failure } from '../components/ui/failure';

export type PromptMixFailureKind =
  | 'not-configured'
  | 'too-few'
  | 'rate-limited'
  | 'invalid'
  | 'offline'
  | 'error';

export interface PromptMixFailure {
  kind: PromptMixFailureKind;
  title: string;
  /** The server's own message when it sent one, so the cause stays visible. */
  message: string;
  /** The technical cause; absent when the message already names it. */
  detail?: string;
  /** Whether pressing retry can help (a missing server key cannot). */
  retryable: boolean;
  /** Retry by asking for a different selection instead of the same request. */
  retryWithReroll: boolean;
}

export interface PromptInputState {
  trimmedLength: number;
  canSubmit: boolean;
  /** Something was typed but it is still below the minimum. */
  tooShort: boolean;
}

export function promptInputState(input: string): PromptInputState {
  const trimmedLength = input.trim().length;
  return {
    trimmedLength,
    canSubmit: trimmedLength >= PROMPT_MIX_MIN_LENGTH && trimmedLength <= PROMPT_MIX_MAX_LENGTH,
    tooShort: trimmedLength > 0 && trimmedLength < PROMPT_MIX_MIN_LENGTH,
  };
}

function minutesFromSeconds(seconds: number): number {
  return Math.max(1, Math.ceil(seconds / 60));
}

/** Map a failed prompt-mix request to its inline error. Never hides the cause. */
export function promptMixFailure(error: unknown): PromptMixFailure {
  const copy = promptMixStrings;
  if (!(error instanceof ApiError)) {
    return {
      kind: 'error',
      title: copy.errorTitle,
      message: copy.unexpected,
      detail: errorDetail(error),
      retryable: true,
      retryWithReroll: false,
    };
  }
  if (error.status === 0) {
    return {
      kind: 'offline',
      title: copy.errorTitle,
      message: copy.offline,
      detail: error.message,
      retryable: true,
      retryWithReroll: false,
    };
  }
  const detail = apiErrorDetail(error);
  const message = detail ?? error.message;
  if (error.status === 503) {
    return { kind: 'not-configured', title: copy.notConfiguredTitle, message, retryable: false, retryWithReroll: false };
  }
  if (error.status === 429) {
    const wait = error.retryAfterSeconds;
    return {
      kind: 'rate-limited',
      title: copy.rateLimitedTitle,
      message: wait === null ? message : `${message} ${copy.rateLimitedRetryIn(minutesFromSeconds(wait))}`,
      retryable: true,
      retryWithReroll: false,
    };
  }
  if (error.status === 422) {
    if (detail === null) {
      // FastAPI's own validation error (detail is a list): the prompt itself was rejected.
      return {
        kind: 'invalid',
        title: copy.errorTitle,
        message: copy.invalidPrompt(PROMPT_MIX_MIN_LENGTH, PROMPT_MIX_MAX_LENGTH),
        retryable: false,
        retryWithReroll: false,
      };
    }
    return {
      kind: 'too-few',
      title: copy.tooFewTitle,
      message: `${detail}. ${copy.tooFewHint}`,
      retryable: true,
      // The same request would get the same model answer; ask for another selection.
      retryWithReroll: true,
    };
  }
  return {
    kind: 'error',
    title: copy.errorTitle,
    // The server's own reason is readable; without one the raw response goes into the detail.
    ...(detail === null ? { message: copy.unexpected, detail: error.message } : { message: detail }),
    retryable: true,
    retryWithReroll: false,
  };
}

export type PromptMixStatus = 'idle' | 'loading' | 'result' | 'error';

/** The current request of the screen's mutation. */
export interface PromptMixRequestState {
  pending: boolean;
  /** Its response, when it succeeded. */
  data: PromptMixResponse | null;
  failed: boolean;
  error: unknown;
}

export interface PromptMixDisplay {
  status: PromptMixStatus;
  /** The mix on screen: this request's, or the last one a failed or running reroll keeps. */
  result: PromptMixResponse | null;
  failure: PromptMixFailure | null;
}

/**
 * What the screen shows. `kept` is the last successful mix of this prompt: a reroll that is
 * running or failed keeps it (playable and savable) instead of throwing it away.
 */
export function promptMixDisplay(request: PromptMixRequestState, kept: PromptMixResponse | null): PromptMixDisplay {
  const failure = request.failed ? promptMixFailure(request.error) : null;
  const result = request.data ?? kept;
  const status: PromptMixStatus = request.pending
    ? 'loading'
    : failure !== null
      ? 'error'
      : result !== null
        ? 'result'
        : 'idle';
  return { status, result, failure };
}

export interface PromptMixSaveVariables {
  request: PlaylistCreateRequest;
  tracks: Track[];
}

/** Validate the save form; `{ error }` keeps the form open with the localized message. */
export function promptMixSaveVariables(
  result: PromptMixResponse,
  name: string,
  description: string,
): { error: string } | { variables: PromptMixSaveVariables } {
  const invalid = playlistNameValidation(name);
  if (invalid !== null) return { error: invalid };
  if (result.tracks.length === 0) throw new Error('Cannot save a prompt mix without tracks');
  return { variables: { request: playlistCreateRequest(name, description), tracks: result.tracks } };
}

export interface PromptMixSaveDeps {
  /** The shared create + bulk-add (`createPlaylistWithTracks`), which deletes the playlist again if the add fails. */
  createWithTracks: (
    request: PlaylistCreateRequest,
    tracks: readonly Track[],
  ) => Promise<{ playlist: PlaylistSummary; added: number }>;
  /** Invalidate playlist caches and refresh the Android Auto library tree. */
  refreshAfterSave: (playlistId: number) => Promise<unknown>;
}

export interface PromptMixSaved {
  route: LibraryPlaylistRouteParams;
  /** Announced to screen readers before navigating to the new playlist. */
  message: string;
}

/** „Als Playlist speichern": create, refresh caches, then hand back where to navigate. */
export async function savePromptMixAsPlaylist(
  deps: PromptMixSaveDeps,
  { request, tracks }: PromptMixSaveVariables,
): Promise<PromptMixSaved> {
  const { playlist, added } = await deps.createWithTracks(request, tracks);
  await deps.refreshAfterSave(playlist.id);
  return {
    route: { kind: 'playlist', playlistId: playlist.id, name: playlist.name },
    message: promptMixStrings.saved(added, playlist.name, skippedCount(tracks.length, added)),
  };
}

/** Save-form failure: the localized lead, with the real cause one tap away. */
export function promptMixSaveError(cause: unknown): Failure {
  return failure(promptMixStrings.saveFailed, cause);
}
