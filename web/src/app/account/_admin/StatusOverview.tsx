import Link from "next/link";
import { useStrings } from "@/hooks/useStrings";
import { formatDate, formatNumber } from "@/lib/i18n";
import { serverText } from "@/lib/serverStrings";
import type { SystemStatus } from "@/types";
import { userMessage } from "@/lib/userMessage";
import { ContentIcon, DiskIcon, ExternalLinkIcon, KeyIcon, PlugIcon, RefreshIcon, ServerIcon, UsersIcon } from "./statusIcons";
import { adminStatusStrings } from "./adminStatusStrings";
import { buildAdminSectionHref } from "./sections";
import { DeezerArlForm } from "./DeezerArlForm";
import { formatBytes } from "./statusModel";
import { Metric, MetricGrid, Panel, Pill, Row, Signal, TONE_FILL, ToneGlyph, type StatusTone } from "./statusParts";

const DISK_CRITICAL_PCT = 90;
const linkClass = "section-link inline-flex min-h-11 items-center";

type Fault = { target: string; area: string; message: string };

type DeezerCheck = {
  busy: boolean;
  error: Error | null;
  checkedAt: string | null;
  onOpen: () => void;
  onCheck: () => void;
  onSaved: () => void;
};

export function StatusBody({ status, deezerCheck }: { status: SystemStatus; deezerCheck: DeezerCheck }) {
  const s = useStrings(adminStatusStrings);
  const diskPct = (status.storage.disk_used / status.storage.disk_total) * 100;
  const diskShown = Math.floor(diskPct);
  const diskTone: StatusTone = diskPct >= DISK_CRITICAL_PCT ? "critical" : "ok";
  const cleanupStopped =
    status.storage.cleanup_stopped_at !== null && status.storage.cleanup_error !== null
      ? {
          at: formatDate(status.storage.cleanup_stopped_at, { dateStyle: "medium", timeStyle: "short" }),
          error: serverText(status.storage.cleanup_error),
        }
      : null;
  const environmentIsProduction = status.system.app_env === "production" || status.system.app_env === "prod";
  const cookiesAreCritical = environmentIsProduction && !status.system.cookie_secure;
  const systemNeedsCheck = !status.system.jwt_secure || cookiesAreCritical;
  const unverified = status.deezer.arl_ok === null;
  const deezerTone = deezerCheck.error ? "critical" : unverified ? "neutral" : status.deezer.arl_ok ? "ok" : "critical";
  const deezerLabel = deezerCheck.busy ? s.checking : deezerCheck.error ? s.deezer.checkFailed
    : unverified ? s.overview.pending : status.deezer.arl_ok ? s.deezer.connected
      : status.deezer.arl_configured ? s.deezer.rejected : s.deezer.notSetUp;
  const diskUsage = s.storage.usedOf(formatBytes(status.storage.disk_used), formatBytes(status.storage.disk_total));
  const integrationsConfigured =
    Number(status.integrations.spotify_configured) +
    Number(status.integrations.lastfm_configured) +
    Number(status.integrations.mail_configured) +
    Number(status.integrations.google_oauth_configured);

  const faults: Fault[] = [];
  if (deezerCheck.error) {
    faults.push({ target: "status-deezer", area: "Deezer", message: s.faults.deezerUnchecked });
  } else if (status.deezer.arl_ok === false) {
    faults.push({
      target: "status-deezer",
      area: "Deezer",
      message: status.deezer.arl_configured ? s.faults.deezerRejected : s.faults.deezerMissing,
    });
  }
  if (diskTone === "critical") {
    faults.push({ target: "status-storage", area: s.storage.title, message: s.faults.diskFull(diskShown) });
  }
  if (cleanupStopped) {
    faults.push({
      target: "status-storage",
      area: s.storage.title,
      message: s.faults.cleanupStopped(cleanupStopped.at),
    });
  }
  if (!status.system.jwt_secure) {
    faults.push({ target: "status-system", area: s.system.title, message: s.faults.jwtDefault });
  }
  if (cookiesAreCritical) {
    faults.push({ target: "status-system", area: s.system.title, message: s.faults.insecureCookies });
  }
  const healthy = faults.length === 0;

  return (
    <div className="flex flex-col gap-10 sm:gap-12">
      <section aria-labelledby="system-overview-title">
        <p className={`flex items-center gap-2.5 font-mono text-[11px] font-medium uppercase tracking-[0.16em] ${healthy ? "text-success" : "text-danger"}`}>
          <ToneGlyph tone={healthy ? "ok" : "critical"} />
          <span className="text-muted">{s.overview.state}</span>
          <span aria-hidden="true" className="text-subtle">
            /
          </span>
          <span>{healthy && unverified ? s.overview.pending : healthy ? s.overview.ok : s.overview.faulty}</span>
        </p>
        <h2
          id="system-overview-title"
          className={`mt-3 text-[clamp(2rem,5.4vw,3.75rem)] font-extrabold leading-[0.98] tracking-[-0.045em] [overflow-wrap:anywhere] [text-wrap:balance] ${healthy ? "" : "text-danger"}`}
        >
          {healthy && unverified ? s.overview.unverifiedTitle : healthy ? s.overview.okTitle : s.overview.faultsTitle(faults.length)}
        </h2>

        {!healthy && (
          <ul aria-label={s.overview.faults} className="mt-6 border-t border-danger/40">
            {faults.map((fault) => (
              <li key={fault.message} className="border-b border-hairline">
                <a
                  href={`#${fault.target}`}
                  className="group flex min-h-11 flex-wrap items-baseline gap-x-4 gap-y-0.5 py-3 text-sm transition-colors hover:bg-white/[0.03] motion-reduce:transition-none"
                >
                  <span className="label-mono w-20 shrink-0 text-danger">{fault.area}</span>
                  <span className="min-w-0 flex-1 basis-48 font-medium [overflow-wrap:anywhere]">{fault.message}</span>
                  <span aria-hidden="true" className="label-mono group-hover:text-foreground">
                    {s.overview.details}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        )}

        <dl className="mt-7 grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4">
          <Signal label="Deezer" value={deezerLabel} tone={deezerTone} />
          <Signal label={s.storage.title} value={s.storage.percentUsed(diskShown)} tone={diskTone} />
          <Signal label={s.system.jwtSecret} value={status.system.jwt_secure ? s.system.secure : s.system.defaultValue} tone={status.system.jwt_secure ? "ok" : "critical"} />
          <Signal label={s.system.environment} value={status.system.app_env} tone={environmentIsProduction ? "ok" : "neutral"} />
        </dl>
      </section>

      <div className="grid gap-x-12 gap-y-10 lg:grid-cols-2">
        <Panel
          id="status-deezer"
          index="01"
          title="Deezer"
          Icon={KeyIcon}
          summary={<span role="status"><Pill tone={deezerTone}>{deezerLabel}</Pill></span>}
        >
          <Row label={s.deezer.serverAccess}>
            {deezerCheck.busy || deezerCheck.error || !deezerCheck.checkedAt
              ? deezerLabel : s.deezer.checkedAt(deezerCheck.checkedAt)}
          </Row>
          <Row label={s.deezer.quality}>{status.deezer.quality}</Row>
          {deezerCheck.error && (
            <p role="alert" className="error-panel mt-3 [overflow-wrap:anywhere]">
              {s.deezer.checkError(userMessage(deezerCheck.error))}
            </p>
          )}
          {status.deezer.arl_ok === false && (
            <p className="mt-3 text-sm leading-relaxed text-foreground">
              {s.deezer.needsArl}
            </p>
          )}
          <DeezerArlForm onSaved={deezerCheck.onSaved} />
          <div className="mt-4 flex flex-wrap gap-2">
            <a
              href="https://www.deezer.com/login"
              target="_blank"
              rel="noopener noreferrer"
              onClick={deezerCheck.onOpen}
              className="action-secondary max-sm:w-full"
            >
              {s.deezer.signIn}
              <ExternalLinkIcon className="h-4 w-4" />
              <span className="sr-only">{s.deezer.newTab}</span>
            </a>
            <button type="button" onClick={deezerCheck.onCheck} disabled={deezerCheck.busy}
              className="action-secondary max-sm:w-full">
              <RefreshIcon className={`h-4 w-4 ${deezerCheck.busy ? "animate-spin motion-reduce:animate-none" : ""}`} />
              {s.deezer.checkAccess}
            </button>
          </div>
          <p className="mt-3 text-sm leading-relaxed text-muted">
            {s.deezer.loginHint}
          </p>
        </Panel>

        <Panel id="status-system" index="02" title={s.system.title} Icon={ServerIcon} summary={<Pill tone={systemNeedsCheck ? "critical" : "ok"}>{systemNeedsCheck ? s.system.check : s.system.secure}</Pill>}>
          <Row label={s.system.environment}>
            <Pill tone={environmentIsProduction ? "ok" : "neutral"}>{status.system.app_env}</Pill>
          </Row>
          <Row label={s.system.database}>{status.system.database}</Row>
          <Row label={s.system.jwtSecret}>
            <Pill tone={status.system.jwt_secure ? "ok" : "critical"}>{status.system.jwt_secure ? s.system.secure : s.system.defaultValue}</Pill>
          </Row>
          <Row label={s.system.secureCookies}>
            <Pill tone={status.system.cookie_secure ? "ok" : cookiesAreCritical ? "critical" : "neutral"}>{status.system.cookie_secure ? s.system.on : s.system.off}</Pill>
          </Row>
        </Panel>

        <Panel id="status-storage" index="03" title={s.storage.title} Icon={DiskIcon} wide summary={cleanupStopped ? <Pill tone="critical">{s.storage.cleanupStopped}</Pill> : <Pill tone={diskTone}>{s.storage.percentUsed(diskShown)}</Pill>}>
          <div className="grid gap-x-12 gap-y-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:items-end">
            <div className="min-w-0">
              <p className="flex items-baseline gap-3">
                <span className={`font-display text-[clamp(3rem,9vw,4.5rem)] font-extrabold leading-none tracking-[-0.05em] tabular-nums ${diskTone === "critical" ? "text-danger" : ""}`}>
                  {diskShown}
                  <span className="ml-1 text-[0.45em] tracking-normal">%</span>
                </span>
                <span className="label-mono">{s.storage.used}</span>
              </p>
              <div className="relative mt-4 pb-5">
                <div
                  role="progressbar"
                  aria-label={s.storage.usage}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={diskShown}
                  aria-valuetext={diskUsage}
                  className="h-2 overflow-hidden rounded-[2px] bg-white/10"
                >
                  <span className={`block h-full ${TONE_FILL[diskTone]}`} style={{ width: `${Math.min(100, diskPct)}%` }} />
                </div>
                <span aria-hidden="true" className="absolute top-0 h-3.5 w-px bg-danger" style={{ left: `${DISK_CRITICAL_PCT}%` }} />
                <span aria-hidden="true" className="label-mono absolute right-0 bottom-0 text-[10px]">
                  {s.storage.warnAt(DISK_CRITICAL_PCT)}
                </span>
              </div>
              <p className="text-sm tabular-nums text-muted">{diskUsage}</p>
            </div>
            <dl className="grid grid-cols-2 gap-x-6 sm:grid-cols-4 lg:grid-cols-2 xl:grid-cols-4">
              <Metric value={status.storage.track_count} label={s.storage.cachedTracks} />
              <Metric value={formatBytes(status.storage.total_bytes)} label={s.storage.usedByTracks} />
              <Metric value={formatBytes(status.storage.disk_free)} label={s.storage.free} />
              <Metric value={formatBytes(status.storage.disk_total)} label={s.storage.total} />
            </dl>
          </div>
          {cleanupStopped ? (
            <p role="alert" className="mt-4 border-t border-hairline pt-2 text-sm text-danger [overflow-wrap:anywhere]">
              {s.storage.cleanupStoppedSince(cleanupStopped.at, cleanupStopped.error)}
            </p>
          ) : null}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-1 border-t border-hairline pt-2">
            <span className="text-sm text-muted">
              {status.storage.retention_days > 0
                ? s.storage.retention(status.storage.retention_days)
                : s.storage.noRetention}
            </span>
            <Link href={buildAdminSectionHref("storage")} className={linkClass}>
              {s.storage.manage}
            </Link>
          </div>
        </Panel>

        <Panel id="status-users" index="04" title={s.users.title} Icon={UsersIcon} summary={<Pill tone="neutral">{s.users.count(status.users.total, formatNumber(status.users.total))}</Pill>}>
          <dl className="grid grid-cols-2 gap-x-6">
            <Metric value={status.users.total} label={s.users.total} />
            <Metric value={status.users.approved} label={s.users.approved} />
            <Metric value={status.users.pending} label={s.users.pending} />
            <Metric value={status.users.admins} label={s.users.admins} />
          </dl>
          {status.users.pending > 0 && (
            <div className="border-t border-hairline pt-1">
              <Link href={buildAdminSectionHref("users")} className={`${linkClass} whitespace-normal`}>
                {s.users.handlePending(status.users.pending, formatNumber(status.users.pending))}
              </Link>
            </div>
          )}
        </Panel>

        <Panel id="status-integrations" index="05" title={s.integrations.title} Icon={PlugIcon} summary={<Pill tone="neutral">{s.integrations.configuredCount(integrationsConfigured)}</Pill>}>
          <Row label={s.integrations.spotify}>
            <Pill tone={status.integrations.spotify_configured ? "ok" : "neutral"}>{status.integrations.spotify_configured ? s.integrations.configured : s.integrations.notConfigured}</Pill>
          </Row>
          <Row label={s.integrations.lastfm}>
            <Pill tone={status.integrations.lastfm_configured ? "ok" : "neutral"}>{status.integrations.lastfm_configured ? s.integrations.configured : s.integrations.notConfigured}</Pill>
          </Row>
          <Row label={s.integrations.resend}>
            <Pill tone={status.integrations.mail_configured ? "ok" : "neutral"}>{status.integrations.mail_configured ? s.integrations.configured : s.integrations.notConfigured}</Pill>
          </Row>
          <Row label={s.integrations.google}>
            <Pill tone={status.integrations.google_oauth_configured ? "ok" : "neutral"}>{status.integrations.google_oauth_configured ? s.integrations.configured : s.integrations.notConfigured}</Pill>
          </Row>
        </Panel>

        <Panel id="status-content" index="06" title={s.content.title} Icon={ContentIcon} wide summary={<Pill tone="neutral">{s.content.playlistCount(status.content.playlists, formatNumber(status.content.playlists))}</Pill>}>
          <MetricGrid>
            <Metric value={status.content.playlists} label={s.content.playlists} />
            <Metric value={status.content.likes} label={s.content.likes} />
            <Metric value={status.content.follows} label={s.content.follows} />
            <Metric value={status.content.plays} label={s.content.plays} />
            <Metric value={status.content.stored_lyrics} label={s.content.lyrics} />
            <Metric value={status.content.parties} label={s.content.parties} />
            <Metric value={`${formatNumber(status.content.invites_used)} / ${formatNumber(status.content.invites_total)}`} label={s.content.invitesUsed} />
          </MetricGrid>
        </Panel>
      </div>
    </div>
  );
}
