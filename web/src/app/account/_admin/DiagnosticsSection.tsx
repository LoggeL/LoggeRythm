"use client";

import { useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { ChevronDownIcon, PhoneIcon, RefreshIcon } from "@/components/icons";
import EmptyState from "@/components/ui/EmptyState";
import { Badge, formatCount, Metric, SectionError } from "@/app/account/presentation";
import {
  decodeAdminDiagnosticEventsPage,
  decodeAdminDiagnosticsOverview,
  DIAGNOSTIC_KIND_LABELS,
  DIAGNOSTICS_DAY_OPTIONS,
  diagnosticKey,
  formatDetailEntries,
} from "@/lib/adminDiagnostics";
import { formatFullDateTime, formatRelativeTimestamp } from "@/lib/adminUsage";
import type { AdminDiagnosticEventsPage, AdminDiagnosticsOverview, DiagnosticCodeSummary } from "@/types";

const EVENTS_PAGE_SIZE = 20;

const deviceTimeFormatter = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "medium" });

function RecentEvents({ summary }: { summary: DiagnosticCodeSummary }) {
  const events = useInfiniteQuery<AdminDiagnosticEventsPage>({
    queryKey: ["admin-diagnostic-events", summary.kind, summary.code],
    initialPageParam: null as number | null,
    queryFn: async ({ pageParam }) =>
      decodeAdminDiagnosticEventsPage(
        await api.adminDiagnosticEvents({
          kind: summary.kind,
          code: summary.code,
          limit: EVENTS_PAGE_SIZE,
          before: pageParam as number | null,
        }),
      ),
    getNextPageParam: (last) => last.next_before,
  });

  if (events.isLoading) {
    return <span role="status" aria-label="Ereignisse werden geladen" className="skeleton block h-20 rounded-xl" />;
  }
  if (events.error) {
    return (
      <SectionError
        label="Die Ereignisse"
        error={events.error}
        retrying={events.isFetching}
        onRetry={() => void events.refetch()}
      />
    );
  }
  const rows = events.data?.pages.flatMap((page) => page.events) ?? [];
  if (rows.length === 0) {
    return <p className="text-sm text-muted">Keine Ereignisse mehr im Aufbewahrungszeitraum.</p>;
  }

  return (
    <div className="flex flex-col gap-2">
      <ol className="flex flex-col gap-2">
        {rows.map((event) => {
          const detail = formatDetailEntries(event.detail);
          return (
            <li key={event.id} className="rounded-[var(--radius-card)] border border-hairline bg-white/[0.02] px-3.5 py-3">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-xs">
                <span className="font-semibold text-foreground">
                  {event.user_display_name ?? `Benutzer #${event.user_id}`}
                  <span className="font-normal text-muted"> · {event.device_model} · Android-SDK {event.android_sdk} · App {event.app_version}</span>
                </span>
                <time dateTime={event.received_at} title={formatFullDateTime(event.received_at)} className="font-mono text-subtle">
                  {formatRelativeTimestamp(event.received_at)}
                </time>
              </div>
              <p className="mt-1 font-mono text-[11px] text-subtle">
                Gerätezeit {deviceTimeFormatter.format(new Date(event.created_at_ms))}
                {(event.from_track_id || event.to_track_id) &&
                  ` · Titel ${event.from_track_id ?? "–"} → ${event.to_track_id ?? "–"}`}
              </p>
              {detail.length > 0 ? (
                <dl className="mt-2 grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-0.5 font-mono text-[11.5px]">
                  {detail.map(([key, value]) => (
                    <div key={key} className="contents">
                      <dt className="text-muted">{key}</dt>
                      <dd className="min-w-0 text-foreground [overflow-wrap:anywhere]">{value}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <p className="mt-2 text-xs text-muted">Keine Details übermittelt.</p>
              )}
            </li>
          );
        })}
      </ol>
      {events.hasNextPage && (
        <button
          type="button"
          onClick={() => void events.fetchNextPage()}
          disabled={events.isFetchingNextPage}
          className="action-secondary self-start"
        >
          {events.isFetchingNextPage ? "Wird geladen…" : "Ältere Ereignisse laden"}
        </button>
      )}
    </div>
  );
}

function CodeRow({
  summary,
  expanded,
  onToggle,
}: {
  summary: DiagnosticCodeSummary;
  expanded: boolean;
  onToggle: () => void;
}) {
  const panelId = `diagnostic-events-${summary.kind}-${summary.code}`;
  return (
    <li className="border-t border-hairline first:border-t-0">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={onToggle}
        className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-4 py-3.5 text-left transition-colors hover:bg-white/[0.03] sm:grid-cols-[minmax(0,1fr)_5rem_5rem_5rem_8rem_auto] sm:px-5"
      >
        <span className="min-w-0">
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={summary.kind === "mixer" ? "neutral" : "accent"}>{DIAGNOSTIC_KIND_LABELS[summary.kind]}</Badge>
            <code className="font-mono text-sm font-semibold text-foreground [overflow-wrap:anywhere]">{summary.code}</code>
          </span>
          <span className="mt-1 block truncate text-xs text-muted">
            {summary.top_app_versions.map((v) => `${v.app_version} (${formatCount(v.count)})`).join(" · ")}
          </span>
          <span className="mt-1 block text-xs text-subtle sm:hidden">
            {formatCount(summary.users)} Benutzer · {formatCount(summary.devices)} Geräte · zuletzt{" "}
            {formatRelativeTimestamp(summary.last_seen)}
          </span>
        </span>
        <span className="text-right font-display text-lg font-extrabold tabular-nums sm:text-base">
          {formatCount(summary.count)}
        </span>
        <span className="hidden text-right text-sm tabular-nums text-muted sm:block">{formatCount(summary.users)}</span>
        <span className="hidden text-right text-sm tabular-nums text-muted sm:block">{formatCount(summary.devices)}</span>
        <span
          className="hidden text-right text-xs text-muted sm:block"
          title={`Erstmals ${formatFullDateTime(summary.first_seen)}, zuletzt ${formatFullDateTime(summary.last_seen)}`}
        >
          {formatRelativeTimestamp(summary.last_seen)}
        </span>
        <ChevronDownIcon
          aria-hidden="true"
          width={16}
          height={16}
          className={`hidden text-subtle transition-transform motion-reduce:transition-none sm:block ${expanded ? "rotate-180" : ""}`}
        />
      </button>
      {expanded && (
        <div id={panelId} className="border-t border-hairline bg-white/[0.015] px-4 py-4 sm:px-5">
          <RecentEvents summary={summary} />
        </div>
      )}
    </li>
  );
}

/** "Diagnose" admin section: Android transition and mixer diagnostics per code, with recent events. */
export default function DiagnosticsSection() {
  const [days, setDays] = useState(7);
  const [expanded, setExpanded] = useState<string | null>(null);
  const overview = useQuery<AdminDiagnosticsOverview>({
    queryKey: ["admin-diagnostics", days],
    queryFn: async () => decodeAdminDiagnosticsOverview(await api.adminDiagnostics(days)),
  });
  const data = overview.data;

  return (
    <div className="flex min-w-0 flex-col gap-5" aria-busy={overview.isFetching}>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h2 className="font-display text-2xl font-extrabold tracking-[-0.03em]">Diagnose</h2>
          <p className="mt-1 max-w-prose text-sm text-muted">
            Fehlgeschlagene Übergänge und Mixer-Probleme aus der Android-App. Hier erscheinen nur Ereignisse,
            deren Übermittlung die Benutzer in ihren Privatsphäre-Einstellungen erlaubt haben; widerrufen sie
            die Erlaubnis, werden ihre Ereignisse gelöscht.
            {data && ` Aufbewahrung: ${data.retention_days} Tage.`}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void overview.refetch()}
          disabled={overview.isFetching}
          className="action-secondary min-h-10 px-3.5 text-xs"
        >
          <RefreshIcon
            width={15}
            height={15}
            className={overview.isFetching ? "animate-spin motion-reduce:animate-none" : ""}
          />
          Aktualisieren
        </button>
      </header>

      <div role="group" aria-label="Zeitraum" className="flex flex-wrap items-center gap-2 border-y border-hairline py-3.5">
        {DIAGNOSTICS_DAY_OPTIONS.map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={days === option}
            onClick={() => {
              setDays(option);
              setExpanded(null);
            }}
            className="filter-chip max-sm:min-h-11"
          >
            {option === 1 ? "24 Stunden" : `${option} Tage`}
          </button>
        ))}
      </div>

      {overview.isLoading && (
        <div role="status" aria-label="Diagnosedaten werden geladen" className="flex flex-col gap-3">
          <span className="skeleton block h-16 rounded-[var(--radius-panel)]" />
          <span className="skeleton block h-56 rounded-[var(--radius-panel)]" />
        </div>
      )}
      {overview.error && (
        <SectionError
          label="Die Diagnosedaten"
          error={overview.error}
          retrying={overview.isFetching}
          onRetry={() => void overview.refetch()}
        />
      )}

      {data && (
        <>
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            <Metric value={formatCount(data.total_events)} label="Ereignisse" />
            <Metric value={formatCount(data.codes.length)} label="Codes" />
            <Metric
              value={formatCount(data.codes.filter((c) => c.kind === "mixer").reduce((sum, c) => sum + c.count, 0))}
              label="davon Mixer"
            />
          </dl>

          {data.codes.length === 0 ? (
            <EmptyState icon={<PhoneIcon />} title="Keine Diagnoseereignisse">
              Im gewählten Zeitraum hat keine Android-App mit Einwilligung Ereignisse übermittelt.
            </EmptyState>
          ) : (
            <section aria-label="Diagnose-Codes" className="surface-card overflow-hidden">
              <div
                aria-hidden="true"
                className="hidden grid-cols-[minmax(0,1fr)_5rem_5rem_5rem_8rem_auto] gap-x-4 border-b border-hairline bg-white/[0.02] px-5 py-3 sm:grid"
              >
                <span className="label-mono">Code</span>
                <span className="label-mono text-right">Anzahl</span>
                <span className="label-mono text-right">Benutzer</span>
                <span className="label-mono text-right">Geräte</span>
                <span className="label-mono text-right">Zuletzt</span>
                <span className="w-4" />
              </div>
              <ul>
                {data.codes.map((summary) => {
                  const key = diagnosticKey(summary);
                  return (
                    <CodeRow
                      key={key}
                      summary={summary}
                      expanded={expanded === key}
                      onToggle={() => setExpanded((current) => (current === key ? null : key))}
                    />
                  );
                })}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
