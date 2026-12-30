import { privateSessionStrings } from "./privateSessionStrings";

/**
 * Private listening session (`private_session_until` in GET/PATCH /api/me/settings). While it
 * runs the server records no plays and hides the account from friends activity; it ends on its
 * own after 6 hours. The server is the source of truth, this only formats the remaining time.
 */

/** Remaining milliseconds while the session runs, `null` when off or expired. */
export function privateSessionRemainingMs(until: string | null | undefined, nowMs: number): number | null {
  if (until === null || until === undefined) return null;
  const untilMs = Date.parse(until);
  if (Number.isNaN(untilMs)) {
    throw new Error(`private_session_until is not a date-time: ${until}`);
  }
  const remaining = untilMs - nowMs;
  return remaining > 0 ? remaining : null;
}

/** "endet in 5 Std. 12 Min.", "ends in 5 h 12 min" (rounded up to the minute, never "0 Min." while on). */
export function privateSessionRemainingLabel(remainingMs: number): string {
  const totalMinutes = Math.max(1, Math.ceil(remainingMs / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours > 0 ? privateSessionStrings.endsInHours(hours, minutes) : privateSessionStrings.endsInMinutes(minutes);
}
