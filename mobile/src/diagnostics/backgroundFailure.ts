import { reasonCodeOf } from '../player/reasonCode';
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
  /** `syncPlaylistWithManifest`: lyrics of an offline playlist could not be stored (audio still downloads). */
  offlineLyricsSave: 'offline-lyrics-save-failed',
  /** A native player snapshot, progress tick or event did not have the agreed shape (player/playerFaults.ts). */
  playerContract: 'player-contract-invalid',
  /** The headless handler of a native player event failed. */
  playerBackgroundEvent: 'player-background-event-failed',
  /** The player did not take over the session's current cookie (an error banner is shown). */
  playerSessionCredential: 'player-session-credential-failed',
  /** The playback stack did not start (the start screen shows the error with a retry). */
  playerBootstrap: 'player-bootstrap-failed',
  /** The car library could not be published at app start (a player notice is shown). */
  startupBrowseRefresh: 'auto-browse-startup-refresh-failed',
  /** The offline manifest was unreadable: every download of this account was removed. */
  offlineManifestReset: 'offline-manifest-reset',
  /** Offline storage could not be opened; the app runs without downloads. */
  offlineHydration: 'offline-hydration-failed',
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

/** Without URLs (stream URLs are signed), cookies, tokens or catalog IDs. */
function redacted(text: string): string {
  return text
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, '<url>')
    .replace(/\b(?:bearer|basic)\s+[^\s;,]+/gi, '<redacted>')
    .replace(/([\w-]*(?:cookie|session|token|authorization|signature|password|secret))\s*[=:]\s*[^\s;,]+/gi, '$1=<redacted>')
    .replace(/\d{5,}/g, '#');
}

function describeLink(error: unknown): string {
  if (!(error instanceof Error)) {
    const code = reasonCodeOf((error as { code?: unknown } | null | undefined)?.code);
    return `Non-Error thrown: ${code ?? redacted(String(error))}`;
  }
  const code = reasonCodeOf((error as { code?: unknown }).code);
  return `${error.name}${code === null ? '' : ` [${code}]`}: ${redacted(error.message)}`;
}

/** One bounded, redacted line naming the error and what caused it. */
export function backgroundDiagnosticMessage(error: unknown): string {
  const links = [describeLink(error)];
  let cause = error instanceof Error ? error.cause : undefined;
  while (cause !== undefined && links.length < 4) {
    links.push(describeLink(cause));
    cause = cause instanceof Error ? cause.cause : undefined;
  }
  return boundedDiagnosticText(links.join(' <- '));
}

/**
 * Records `detail` in the diagnostics outbox. Recording is asynchronous; when the native outbox
 * refuses it (or is missing), that failure is logged loudly and never reaches the caller.
 * Resolves once the outbox has answered, for callers about to delete what the record explains.
 */
export async function recordBackgroundNote(
  code: BackgroundFailureCode,
  detail: BackgroundDiagnosticDetail,
): Promise<void> {
  await Promise.resolve()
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
  void recordBackgroundNote(code, { message: backgroundDiagnosticMessage(error) });
}
