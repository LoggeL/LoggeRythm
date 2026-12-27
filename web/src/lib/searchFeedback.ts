import { formatGermanList, isRateLimitError, partitionRateLimitFailures, retryAfterSeconds, type RetryableErrorLike } from "@/lib/rateLimit";
import { userMessage } from "@/lib/userMessage";

export type SearchSource = {
  label: string;
  result: RetryableErrorLike & {
    isError: boolean;
    isPaused?: boolean;
    data?: readonly unknown[];
  };
};

/** Keep transport diagnostics on the error object, including on older API versions. */
function searchFailureReason(error: Error | null): { reason: string; delayed?: boolean } {
  const detail = userMessage(error);
  const status = (error as { status?: number } | null)?.status;
  if (isRateLimitError(error)) return { reason: "Zu viele Suchanfragen auf einmal", delayed: true };
  if (status === 408 || status === 504 || /timed? out|timeout|zeitüberschreitung|nicht rechtzeitig/i.test(detail)) {
    return { reason: /deezer/i.test(detail) ? "Deezer antwortet zu langsam" : "Die Suche dauert zu lange", delayed: true };
  }
  if (status === 0 || /failed to fetch|networkerror|netzwerkfehler/i.test(detail)) return { reason: "Keine Verbindung zum Server" };
  if (status === 401) return { reason: "Deine Sitzung ist abgelaufen" };
  if (status === 403) return { reason: "Du hast keinen Zugriff auf diese Ergebnisse" };
  if (status === 200 || /invalid (json|data)|must be an array|expected an object/i.test(detail)) {
    return { reason: "Die Suchantwort ist ungültig" };
  }
  if (/deezer/i.test(detail)) return { reason: "Deezer ist gerade nicht erreichbar" };
  if (status !== undefined && status >= 500) return { reason: "Die Suche ist gerade nicht verfügbar" };
  if (status !== undefined) return { reason: `Der Server meldet einen Fehler (HTTP ${status})` };
  // Locally generated, specific errors (e.g. validation) have no HTTP status.
  return { reason: detail };
}

/**
 * Active sources only. A paused observer is waiting for a connection, and a
 * failed refresh can still have usable rows. Neither means zero matches.
 */
export function searchFeedback(sources: readonly SearchSource[]) {
  const paused = sources.some(({ result }) => result.isPaused);
  const failures = sources.filter(({ result }) => result.isError && !result.isPaused && !result.isFetching);
  const { rateLimit, other } = partitionRateLimitFailures(failures);
  const groups = new Map<string, string[]>();
  const cached: string[] = [];
  let delayed = false;
  for (const { label, result } of failures) {
    const { reason, delayed: waiting } = searchFailureReason(result.error);
    if (waiting) delayed = true;
    groups.set(reason, [...(groups.get(reason) ?? []), label]);
    if (result.data?.length) cached.push(label);
  }
  const problems = [...groups].map(([reason, labels]) => ({ reason, scope: formatGermanList(labels) }));
  return {
    paused,
    delayed,
    problems,
    cached: cached.length > 0 ? formatGermanList(cached) : null,
    rateLimit,
    hasIssue: paused || failures.length > 0,
    retryable: other.length > 0,
    retry() {
      if (paused) return;
      const coolingDown = rateLimit && retryAfterSeconds({ status: 429, ...rateLimit });
      for (const { result } of coolingDown ? other : failures) void result.refetch({ cancelRefetch: false });
    },
  };
}
