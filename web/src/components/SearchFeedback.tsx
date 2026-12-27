"use client";

import { useCallback, useSyncExternalStore, type ReactNode } from "react";
import { InfoCircleIcon, WifiOffIcon } from "@/components/feedbackIcons";
import { ClockIcon, RefreshIcon } from "@/components/icons";
import type { searchFeedback } from "@/lib/searchFeedback";
import { formatGermanList, retryAfterSeconds, subscribeCountdown } from "@/lib/rateLimit";

/** A single quiet line beside useful results, or a recovery view when there are none. */
export default function SearchFeedback({
  feedback,
  standalone = false,
  alternative,
  className = "",
}: {
  feedback: ReturnType<typeof searchFeedback>;
  standalone?: boolean;
  alternative?: ReactNode;
  className?: string;
}) {
  const { paused, problems, cached, rateLimit, hasIssue, retryable, retry } = feedback;
  const remaining = useRetryCountdown(rateLimit?.retryAfterAt ?? null, rateLimit?.retryAfterSec ?? null);
  if (!hasIssue) return null;

  const coolingDown = remaining !== null && remaining > 0;
  const waiting = coolingDown && !retryable;
  const single = problems.length === 1 && !paused ? problems[0] : null;
  const title = paused ? "Du bist offline" : single?.reason ?? "Die Suche ist unvollständig";
  const Icon = paused ? WifiOffIcon : feedback.delayed ? ClockIcon : InfoCircleIcon;
  const message = (
    <div role={paused ? "status" : "alert"} className="min-w-0 flex-1 [overflow-wrap:anywhere]">
      <p className={standalone ? "font-display text-2xl font-bold tracking-tight sm:text-3xl" : "text-sm font-semibold"}>{title}</p>
      <div className={standalone ? "mx-auto mt-2 max-w-md text-sm leading-relaxed text-muted" : "mt-0.5 text-[13px] leading-relaxed text-muted"}>
        {paused && <p>Die Suche geht weiter, sobald du wieder online bist.</p>}
        {single ? <p>{single.scope} konnten nicht {cached ? "aktualisiert" : "geladen"} werden.</p> : (
          problems.map(({ scope, reason }) => <p key={reason}><span className="font-medium">{scope}</span> · {reason}</p>)
        )}
        {cached && <p>Du siehst die letzten Treffer für {cached}.</p>}
        {coolingDown && retryable && rateLimit && <p>{formatGermanList(rateLimit.labels)} können in {remaining} s erneut geladen werden.</p>}
      </div>
    </div>
  );
  const button = problems.length > 0 && !paused && (
    <button
      type="button"
      className={standalone ? "action-primary min-h-11" : "action-secondary min-h-9 shrink-0 px-3 text-xs max-sm:size-11 max-sm:px-0"}
      disabled={waiting}
      onClick={retry}
    >
      {!standalone && waiting ? <span aria-hidden="true" className="sm:hidden">{remaining} s</span> : null}
      <RefreshIcon aria-hidden="true" className={!standalone && waiting ? "max-sm:hidden" : undefined} width={16} height={16} />
      <span className={standalone ? undefined : "max-sm:sr-only"}>{waiting ? `Erneut versuchen (${remaining} s)` : "Erneut versuchen"}</span>
    </button>
  );

  if (!standalone) return (
    <div data-search-notice className={`flex items-center gap-3 rounded-xl border border-hairline bg-foreground/[0.04] px-4 py-3 ${className}`}>
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <Icon aria-hidden="true" className="mt-0.5 shrink-0 text-muted max-sm:hidden" />
        {message}
      </div>
      {button}
    </div>
  );

  return (
    <div data-search-notice className={`mx-auto flex w-full flex-col items-center px-2 py-10 text-center sm:py-16 ${className}`}>
      <div aria-hidden="true" className="mb-5 flex items-center gap-3 text-accent-soft">
        {[-1, 1].map((side) => (
          <div key={side} className={`flex items-center gap-1 ${side === 1 ? "order-last flex-row-reverse" : ""}`}>
            {[4, 8, 6, 14, 24, 10, 18, 30, 42, 24, 10].map((height, i) => (
              <span key={i} className="w-[3px] rounded-full bg-current" style={{ height, opacity: (i + 1) / 16 }} />
            ))}
          </div>
        ))}
        <span className="grid size-14 place-items-center rounded-full bg-accent/10">
          <Icon width={26} height={26} />
        </span>
      </div>
      {message}
      <div className="mt-6 flex max-w-full flex-col items-stretch justify-center gap-3 sm:flex-row">{button}{alternative}</div>
    </div>
  );
}

function useRetryCountdown(at: number | null, seconds: number | null) {
  const subscribe = useCallback((tick: () => void) => subscribeCountdown(at, tick), [at]);
  const read = useCallback(
    () => retryAfterSeconds({ status: 429, retryAfterAt: at, retryAfterSec: seconds }),
    [at, seconds],
  );
  const server = useCallback(() => seconds !== null && seconds >= 0 ? Math.ceil(seconds) : null, [seconds]);
  return useSyncExternalStore(subscribe, read, server);
}
