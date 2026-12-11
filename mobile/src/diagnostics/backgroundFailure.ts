import { recordBackgroundDiagnostic, type BackgroundDiagnosticDetail } from '../player/nativeAudioCraft';

/*
 * Failures of work the listener did not start (car library refreshes at a daypart boundary, after
 * the mix offline sync, after a hide) are diagnostics for the developer, not notices for the
 * listener: each one is logged and recorded in the durable diagnostics outbox (kind background),
 * which the uploader sends to the server. No toast, no banner.
 */

/** The server's (and the native outbox's) limit for a detail string. */
export const BACKGROUND_DIAGNOSTIC_MESSAGE_MAX = 160;

/** Stable reason codes of the JS background jobs (kebab-case, see api/app/schemas/diagnostics.py). */
export const BACKGROUND_FAILURE_CODES = {
  /** `startDaypartBrowseRefresh`: the car's Tagesmix republish at a daypart boundary. */
  daypartBrowseRefresh: 'auto-browse-daypart-refresh-failed',
  /** `refreshMixAutoBrowse`: the car's mix nodes after the „Mixe offline halten“ sync. */
  mixSyncBrowseRefresh: 'auto-browse-mix-sync-refresh-failed',
  /** The car's inlined mixes after a hide or unhide. */
  hiddenBrowseRefresh: 'auto-browse-hidden-refresh-failed',
  /** Hörjahr: a cover or portrait could not be loaded (drawn as „COVER FEHLT“ in the frame). */
  wrappedImage: 'wrapped-image-failed',
  /** Hörjahr: a story frame could not be rendered (the story shows the error with a retry). */
  wrappedRender: 'wrapped-render-failed',
  /** A player error banner was shown to the listener (see player/errors.ts). */
  playerErrorShown: 'player-error-shown',
} as const;

export type BackgroundFailureCode = (typeof BACKGROUND_FAILURE_CODES)[keyof typeof BACKGROUND_FAILURE_CODES];

/** One line of at most {@link BACKGROUND_DIAGNOSTIC_MESSAGE_MAX} characters. */
export function boundedDiagnosticText(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= BACKGROUND_DIAGNOSTIC_MESSAGE_MAX
    ? flat
    : `${flat.slice(0, BACKGROUND_DIAGNOSTIC_MESSAGE_MAX - 1)}…`;
}

/** One bounded line naming the error. */
export function backgroundDiagnosticMessage(error: unknown): string {
  return boundedDiagnosticText(
    error instanceof Error ? `${error.name}: ${error.message}` : `Non-Error thrown: ${String(error)}`,
  );
}

/**
 * Records `detail` in the diagnostics outbox. Recording is asynchronous; when the native outbox
 * refuses it (or is missing), that failure is logged loudly and never reaches the caller.
 */
export function recordBackgroundNote(code: BackgroundFailureCode, detail: BackgroundDiagnosticDetail): void {
  void Promise.resolve()
    .then(() => recordBackgroundDiagnostic(code, detail))
    .catch((recordError: unknown) => {
      console.error(
        `[LoggeRythm] Recording diagnostic ${code} in the outbox failed; the failure is only in this log:`,
        recordError,
      );
    });
}

/** Logs `error` and records it in the diagnostics outbox. */
export function reportBackgroundFailure(code: BackgroundFailureCode, context: string, error: unknown): void {
  console.error(`[LoggeRythm] ${context} failed (${code}):`, error);
  recordBackgroundNote(code, { message: backgroundDiagnosticMessage(error) });
}
