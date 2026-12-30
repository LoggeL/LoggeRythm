"use client";

import { useCallback, useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useStrings } from "@/hooks/useStrings";
import { formatDate } from "@/lib/i18n";
import type { SystemStatus } from "@/types";
import { adminStatusStrings } from "./adminStatusStrings";
import { RefreshIcon } from "./statusIcons";
import { fetchSystemStatus, fetchDeezerStatus } from "./statusModel";
import { StatusBody } from "./StatusOverview";
import { userMessage } from "@/lib/userMessage";

function clockTime(value: string | number): string {
  return formatDate(value, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

const deezerKey = ["admin-status", "deezer"] as const;

function StatusSkeleton() {
  const s = useStrings(adminStatusStrings);
  return (
    <div role="status" aria-label={s.loading} className="flex flex-col gap-10">
      <div>
        <span className="skeleton block h-12 w-full max-w-xl rounded-[var(--radius-card)] sm:h-14" />
        <div className="mt-7 grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4">
          {Array.from({ length: 4 }).map((_, index) => (
            <span key={index} className="block border-t-2 border-hairline pt-3">
              <span className="skeleton block h-10 rounded-[var(--radius-card)]" />
            </span>
          ))}
        </div>
      </div>
      <div className="grid gap-x-12 gap-y-10 lg:grid-cols-2">
        {Array.from({ length: 4 }).map((_, index) => (
          <span key={index} className="block border-t border-hairline pt-4">
            <span className="skeleton block h-36 rounded-[var(--radius-card)]" />
          </span>
        ))}
      </div>
    </div>
  );
}

/** "Systemstatus" admin section: live diagnostics embedded in the Administration hub. */
export default function StatusSection() {
  const s = useStrings(adminStatusStrings);
  const { data: status, dataUpdatedAt, isLoading, isFetching, error, refetch } = useQuery<SystemStatus>({
    queryKey: ["admin-status"],
    queryFn: fetchSystemStatus,
  });

  const client = useQueryClient();
  const checkOnReturn = useRef(false);
  const probe = useQuery({
    queryKey: deezerKey,
    queryFn: ({ signal }) => fetchDeezerStatus(signal),
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    retry: false,
  });
  const { refetch: checkAccess } = probe;
  const ready = Boolean(status);
  useEffect(() => {
    // The target does not exist until the admin status request completes.
    if (ready && window.location.hash === "#status-deezer") {
      document.getElementById("status-deezer")?.scrollIntoView();
    }
  }, [ready]);

  const checkFresh = useCallback(() => {
    checkOnReturn.current = false;
    // Do not let a probe started before sign-in or a session change win the race.
    void client.cancelQueries({ queryKey: deezerKey, exact: true }).then(() => checkAccess());
  }, [client, checkAccess]);

  useEffect(() => {
    // A return is a reason to check the server, never proof of a successful login.
    // Some mobile browsers send pageshow or visibilitychange without focus.
    function onReturn() {
      if (!checkOnReturn.current || document.visibilityState !== "visible") return;
      checkFresh();
    }
    window.addEventListener("focus", onReturn);
    window.addEventListener("pageshow", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      window.removeEventListener("focus", onReturn);
      window.removeEventListener("pageshow", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
    };
  }, [checkFresh]);

  const checkNow = () => { checkOnReturn.current = false; void checkAccess(); };
  const refresh = () => { void refetch(); checkNow(); };
  const busy = isFetching || probe.isFetching;
  const updatedAt =
    status && dataUpdatedAt > 0 ? clockTime(dataUpdatedAt) : null;

  return (
    <div className="flex min-w-0 flex-col gap-6" aria-busy={busy}>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h2 className="font-display text-2xl font-extrabold tracking-[-0.03em]">
            {s.title}
          </h2>
          <p className="mt-1 text-sm text-muted">
            {s.description}
          </p>
        </div>

        <div className="flex items-center gap-4 max-sm:w-full max-sm:justify-between">
          <p aria-live="polite" className="min-w-0 sm:text-right">
            <span className="label-mono block">{isFetching ? s.status : s.lastChecked}</span>
            <strong className="mt-0.5 block font-mono text-xs font-medium tabular-nums text-foreground">
              {isFetching ? s.refreshing : (updatedAt ?? s.neverMeasured)}
            </strong>
          </p>
          <button
            type="button"
            onClick={refresh}
            disabled={busy}
            className="action-secondary min-h-10 px-3.5 text-xs"
          >
            <RefreshIcon className={`h-4 w-4 ${busy ? "animate-spin motion-reduce:animate-none" : ""}`} />
            {s.checkAgain}
          </button>
        </div>
      </header>

      {isLoading && <StatusSkeleton />}

      {error && (
        <div role="alert" className="error-panel flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <p className="flex items-center gap-2.5 font-mono text-[11px] font-medium uppercase tracking-[0.16em] text-danger">
              <span aria-hidden="true" className="inline-block h-2 w-2 rotate-45 rounded-[1px] bg-danger" />
              {status ? s.stale : s.noReading}
            </p>
            <strong className="mt-2 block text-base font-semibold text-foreground">
              {status ? s.refreshFailed : s.loadFailed}
            </strong>
            <p className="mt-1 [overflow-wrap:anywhere]">{userMessage(error)}</p>
          </div>
          <button
            type="button"
            onClick={refresh}
            disabled={isFetching}
            className="action-secondary"
          >
            {isFetching ? s.checking : s.retry}
          </button>
        </div>
      )}

      {status && (
        <StatusBody
          status={{
            ...status,
            deezer: {
              ...status.deezer,
              arl_ok: probe.error || probe.isFetching ? null : (probe.data ?? null),
            },
          }}
          deezerCheck={{
            busy: probe.isFetching,
            error: probe.isFetching ? null : probe.error,
            checkedAt: probe.dataUpdatedAt > 0 ? clockTime(probe.dataUpdatedAt) : null,
            onOpen: () => { checkOnReturn.current = true; },
            onCheck: checkNow,
            onSaved: checkFresh,
          }}
        />
      )}
    </div>
  );
}
