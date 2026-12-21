import {
  BACKGROUND_FAILURE_CODES,
  backgroundDiagnosticMessage,
  boundedDiagnosticText,
  recordBackgroundNote,
} from '../diagnostics/backgroundFailure';

/** Which part of the native player contract broke. */
export type PlayerFaultSource =
  | 'snapshot'
  | 'progress'
  | 'event'
  | 'command-result'
  | 'background-handler';

export interface PlayerFault {
  readonly source: PlayerFaultSource;
  readonly error: unknown;
}

/** A broken progress payload comes back every second: one report per cause within this window. */
const FAULT_REPORT_INTERVAL_MS = 60_000;
const reportedAt = new Map<string, number>();

/**
 * Reports a player message this app cannot read, or a failed headless event handler. Playback
 * itself is not affected, so no stream recovery runs and nothing is shown: recovering would
 * restart a healthy stream and hide the cause. Only redacted text leaves here, because native
 * messages can quote signed URLs and cookies.
 */
export function reportPlayerFault({ source, error }: PlayerFault): void {
  const message = boundedDiagnosticText(`${source}: ${backgroundDiagnosticMessage(error)}`);
  const now = Date.now();
  const last = reportedAt.get(message);
  // `now >= last`: a device clock set backwards must not mute the report.
  if (last !== undefined && now >= last && now - last < FAULT_REPORT_INTERVAL_MS) return;
  if (reportedAt.size >= 64) reportedAt.clear();
  reportedAt.set(message, now);
  const code = source === 'background-handler'
    ? BACKGROUND_FAILURE_CODES.playerBackgroundEvent
    : BACKGROUND_FAILURE_CODES.playerContract;
  console.error(`[LoggeRythm] Native player fault (${code}): ${message}`);
  void recordBackgroundNote(code, { message });
}
