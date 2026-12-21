"use client";

import { userMessage } from "@/lib/userMessage";
/** The slice of a TanStack query needed to report a failure and retry it. */
export interface RetryableQuery {
  error: Error | null;
  isError: boolean;
  isFetching: boolean;
  refetch: () => Promise<unknown>;
}

type RateLimitErrorShape = Error & {
  status?: unknown;
  retryAfterSec?: unknown;
  retryAfterAt?: unknown;
};

function rateLimitMessage(label: string, error: Error | null): string | null {
  const err = error as RateLimitErrorShape | null;
  if (!err || err.status !== 429) return null;
  let waitSec: number | null = null;
  if (typeof err.retryAfterAt === "number" && Number.isFinite(err.retryAfterAt)) {
    waitSec = Math.max(0, Math.ceil((err.retryAfterAt - Date.now()) / 1000));
  } else if (typeof err.retryAfterSec === "number" && Number.isFinite(err.retryAfterSec) && err.retryAfterSec >= 0) {
    waitSec = Math.ceil(err.retryAfterSec);
  }
  if (waitSec !== null && waitSec > 0) {
    const unit = waitSec === 1 ? "Sekunde" : "Sekunden";
    return `${label}: Anfragelimit erreicht – bitte in ${waitSec} ${unit} erneut versuchen.`;
  }
  return `${label}: Anfragelimit erreicht – bitte kurz warten und erneut versuchen.`;
}

/**
 * Inline failure notice with a retry action. Renders nothing while the query
 * is healthy, so it can sit unconditionally above the content it belongs to.
 * `label` names what failed, e.g. "Deine Mixe" → "Deine Mixe konnten nicht
 * geladen werden: …". Surfaces HTTP 429 rate limits with `Retry-After` guidance.
 */
export default function QueryError({ label, query, className = "" }: { label: string; query: RetryableQuery; className?: string }) {
  if (!query.isError) return null;
  const rateLimited = rateLimitMessage(label, query.error);
  return (
    <div role="alert" className={`error-panel flex flex-wrap items-center justify-between gap-3 ${className}`}>
      <p className="min-w-0 [overflow-wrap:anywhere]">
        {rateLimited ?? `${label} konnten nicht geladen werden: ${userMessage(query.error)}`}
      </p>
      <button type="button" className="action-secondary min-h-9 px-4 text-xs" onClick={() => void query.refetch()} disabled={query.isFetching}>
        {query.isFetching ? "Wird geladen…" : "Erneut versuchen"}
      </button>
    </div>
  );
}

/**
 * One notice for several queries of the same page or section. Every failed
 * query stays listed with its cause (areas with the same cause share a line),
 * and one button retries exactly those that failed.
 */
export function QueryErrors({ sources, className = "" }: { sources: { label: string; query: RetryableQuery }[]; className?: string }) {
  const failed = sources.filter(({ query }) => query.isError);
  if (failed.length === 0) return null;
  if (failed.length === 1) return <QueryError {...failed[0]} className={className} />;
  const causes = new Map<string, string[]>();
  for (const { label, query } of failed) {
    const cause = userMessage(query.error);
    causes.set(cause, [...(causes.get(cause) ?? []), label]);
  }
  const fetching = failed.some(({ query }) => query.isFetching);
  return (
    <div role="alert" className={`error-panel flex flex-wrap items-center justify-between gap-3 ${className}`}>
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <p className="font-semibold">Das konnte nicht geladen werden:</p>
        <ul className="mt-1">
          {[...causes].map(([cause, labels]) => (
            <li key={cause}>
              {labels.join(", ")}: {cause}
            </li>
          ))}
        </ul>
      </div>
      <button
        type="button"
        className="action-secondary min-h-9 px-4 text-xs"
        onClick={() => failed.forEach(({ query }) => void query.refetch())}
        disabled={fetching}
      >
        {fetching ? "Wird geladen…" : "Erneut versuchen"}
      </button>
    </div>
  );
}
