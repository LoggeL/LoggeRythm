import { ApiError, isRateLimitStatus, rateLimitRetryAfterSeconds } from '../api/error';
import { strings } from '../localization';

/**
 * Only for requests scoped to the room itself. A 404 for a track or another
 * member, or a 403 for a host-only action, does not end our membership.
 */
export function partyAccessNotice(error: unknown, viewer: 'guest' | 'account'): string | null {
  if (!(error instanceof ApiError)) return null;
  switch (error.status) {
    case 401:
      return viewer === 'guest' ? strings.party.guestExpiredNotice : strings.party.accountExpiredNotice;
    case 403:
      return strings.party.accessLostNotice;
    case 404:
      return strings.party.unavailableNotice;
    default:
      return null;
  }
}

/** One readable cause for a failed party request. */
export function partyErrorDetail(error: unknown): string {
  if (isRateLimitStatus(error)) {
    const waitSec = rateLimitRetryAfterSeconds(error);
    if (waitSec !== null) return strings.search.rateLimitedWait(waitSec);
    if (error instanceof ApiError) {
      try {
        const parsed = JSON.parse(error.body) as { detail?: unknown };
        if (typeof parsed.detail === 'string' && parsed.detail.trim() !== '') return parsed.detail;
      } catch {
        // Not JSON: fall through to localized rate-limit copy.
      }
    }
    return strings.search.rateLimited;
  }
  if (!(error instanceof ApiError)) {
    return error instanceof Error ? error.message : String(error);
  }
  if (error.status === 0) return strings.party.serverUnreachable;
  if (error.status >= 200 && error.status < 300) return error.message;
  try {
    const parsed = JSON.parse(error.body) as { detail?: unknown };
    if (typeof parsed.detail === 'string' && parsed.detail.trim() !== '') return parsed.detail;
  } catch {
    // Not JSON: report the status without a server reason.
  }
  return strings.party.serverNoDetail(error.status);
}
