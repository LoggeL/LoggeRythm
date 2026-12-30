"use client";

import { useCallback, useSyncExternalStore } from "react";
import { formatLabelList, isRateLimitError, retryAfterSeconds, subscribeCountdown, type RateLimitErrorLike } from "@/lib/rateLimit";
import { userMessage } from "@/lib/userMessage";
import { uiStrings } from "@/components/ui/uiStrings";
import { useStrings } from "@/hooks/useStrings";

/** The slice of a TanStack query needed to report a failure and retry it. */
export interface RetryableQuery {
  error: Error | null;
  isError: boolean;
  isFetching: boolean;
  refetch: () => Promise<unknown>;
}

interface Source { label: string; query: RetryableQuery }
interface Presentation { className?: string; pageTitle?: string }
type Strings = typeof uiStrings;

function deadline({ query }: Source): number | null {
  const at = (query.error as RateLimitErrorLike | null)?.retryAfterAt;
  return isRateLimitError(query.error) && typeof at === "number" && Number.isFinite(at) ? at : null;
}

function reason(error: Error | null, s: Strings) {
  return isRateLimitError(error) ? s.rateLimited : userMessage(error);
}

function retryButton(failed: Source[], primary: boolean, s: Strings, wait = 0) {
  const fetching = failed.some(({ query }) => query.isFetching);
  function retry() {
    // A mixed failure must not cause another request to an endpoint
    // still cooling down. Re-check the deadlines at click time.
    for (const source of failed) {
      const until = deadline(source);
      if (!source.query.isFetching && (until === null || until <= Date.now())) {
        void source.query.refetch();
      }
    }
  }
  return (
    <button
      type="button"
      className={`${primary ? "action-primary" : "action-secondary px-4 text-xs"} min-h-11 shrink-0 tabular-nums`}
      onClick={retry}
      disabled={fetching || wait > 0}
    >
      {fetching ? s.loadingBusy : wait > 0 ? s.retryIn(wait) : s.retry}
    </button>
  );
}

function TimedRetry({ failed, primary, at }: { failed: Source[]; primary: boolean; at: number }) {
  const s = useStrings(uiStrings);
  const subscribe = useCallback((tick: () => void) => subscribeCountdown(at, tick), [at]);
  const remaining = useSyncExternalStore(
    subscribe,
    () => retryAfterSeconds({ status: 429, retryAfterAt: at }),
    () => null,
  );
  return retryButton(failed, primary, s, remaining ?? 0);
}

/** One action for all failed sources. Other sections stay readable. */
function notice(failed: Source[], { pageTitle, className = "" }: Presentation, s: Strings) {
  if (failed.length === 0) return null;
  const causes = new Map<string, string[]>();
  for (const { label, query } of failed) {
    const cause = reason(query.error, s);
    causes.set(cause, [...(causes.get(cause) ?? []), label]);
  }
  const firstDeadline = Math.min(...failed.map((source) => deadline(source) ?? 0));
  const retry = firstDeadline > 0
    ? <TimedRetry at={firstDeadline} failed={failed} primary={!!pageTitle} />
    : retryButton(failed, !!pageTitle, s);
  const items = [...causes].map(([cause, labels]) => (
    <li key={cause}>{labels.join(", ")}: {cause}</li>
  ));
  if (pageTitle) {
    return (
      <section className={`mx-auto flex max-w-lg flex-col items-center px-2 py-12 text-center sm:py-20 ${className}`}>
        <div role="alert" className="mb-5 min-w-0 max-w-full [overflow-wrap:anywhere]">
          <h1 className="font-display text-2xl font-bold tracking-tight sm:text-3xl">{s.unavailable(pageTitle)}</h1>
          <div className="mt-2 text-sm leading-relaxed text-muted">
            {causes.size === 1 ? <p>{reason(failed[0].query.error, s)}</p> : <ul>{items}</ul>}
            {causes.size === 1 && failed.length > 1 && (
              <p>{s.missing(formatLabelList(failed.map(({ label }) => label)))}</p>
            )}
          </div>
        </div>
        {retry}
      </section>
    );
  }
  return (
    <div className={`flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-border bg-white/[0.035] p-4 text-sm ${className}`}>
      <div role="alert" className="min-w-0 flex-1 basis-52 [overflow-wrap:anywhere]">
        {failed.length === 1
          ? <p>{s.loadFailed(failed[0].label, reason(failed[0].query.error, s))}</p>
          : <ul className="space-y-1">{items}</ul>}
      </div>
      {retry}
    </div>
  );
}

export default function QueryError({ label, query, ...presentation }: Source & Presentation) {
  const s = useStrings(uiStrings);
  return query.isError ? notice([{ label, query }], presentation, s) : null;
}

export function QueryErrors({ sources, ...presentation }: { sources: Source[] } & Presentation) {
  const s = useStrings(uiStrings);
  return notice(sources.filter(({ query }) => query.isError), presentation, s);
}
