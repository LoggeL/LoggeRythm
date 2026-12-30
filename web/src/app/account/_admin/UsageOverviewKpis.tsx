import { useStrings } from "@/hooks/useStrings";
import {
  computeStorageShares,
  formatBytes,
  formatDuration,
  formatFullDateTime,
} from "@/lib/adminUsage";
import { adminUsageStrings } from "@/lib/adminUsageStrings";
import { formatNumber as formatCount } from "@/lib/i18n";
import type { AdminUsageOverview, AdminUsageRange } from "@/types";
import { usageStrings } from "./usageStrings";

function KpiCard({
  label,
  value,
  detail,
  accentDot,
}: {
  label: string;
  value: string;
  detail: string;
  accentDot?: "live" | "idle";
}) {
  return (
    <div className="surface-card flex min-w-0 flex-col justify-between gap-2.5 p-4">
      <dt className="flex items-center justify-between gap-2">
        <span className="label-mono [overflow-wrap:anywhere]">{label}</span>
        {accentDot && (
          <span
            aria-hidden="true"
            className={`h-2 w-2 shrink-0 rounded-full ${
              accentDot === "live"
                ? "bg-success shadow-[0_0_8px_var(--success)]"
                : "border border-subtle"
            }`}
          />
        )}
      </dt>
      <dd className="min-w-0">
        <p className="font-display text-[clamp(1.65rem,3vw,2.25rem)] font-extrabold leading-none tracking-[-0.04em] tabular-nums text-foreground [overflow-wrap:anywhere]">
          {value}
        </p>
        <p className="mt-2 text-xs leading-relaxed text-muted [overflow-wrap:anywhere]">
          {detail}
        </p>
      </dd>
    </div>
  );
}

export default function UsageOverviewKpis({
  overview,
  range,
  requestTrackingSince,
}: {
  overview: AdminUsageOverview;
  range: AdminUsageRange;
  requestTrackingSince: string | null;
}) {
  const s = useStrings(usageStrings);
  const { ranges } = useStrings(adminUsageStrings);
  const { storage } = overview;
  const shares = computeStorageShares(storage);
  const diskPctShown = Math.round(shares.diskUsedPct);
  const diskCritical = shares.diskUsedPct >= 90;
  const trackingDate = formatFullDateTime(requestTrackingSince);
  const rangeLabel = ranges[range];

  const userDetailParts = [s.kpis.approved(formatCount(overview.approved_users))];
  if (overview.pending_users > 0) {
    userDetailParts.push(s.kpis.pending(formatCount(overview.pending_users)));
  }

  const connectDetailParts = [s.kpis.usersOnline(overview.online_connect_users, formatCount(overview.online_connect_users))];
  if (overview.active_parties > 0) {
    connectDetailParts.push(s.kpis.activeParties(overview.active_parties, formatCount(overview.active_parties)));
  }

  return (
    <section aria-label={s.kpis.label} className="flex flex-col gap-4">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <KpiCard
          label={s.kpis.activeUsers(rangeLabel)}
          value={`${formatCount(overview.active_users)} / ${formatCount(overview.total_users)}`}
          detail={userDetailParts.join(" · ")}
        />
        <KpiCard
          label={s.kpis.plays(rangeLabel)}
          value={formatCount(overview.total_plays)}
          detail={`${formatDuration(overview.total_listening_sec)} · ${s.tracks(overview.unique_tracks_played, formatCount(overview.unique_tracks_played))}`}
        />
        <KpiCard
          label={s.kpis.requested(rangeLabel)}
          value={formatCount(overview.tracks_requested)}
          detail={s.kpis.fetched(formatCount(overview.tracks_materialized), formatBytes(overview.materialized_bytes))}
        />
        <KpiCard
          label={s.kpis.cache}
          value={formatBytes(storage.total_audio_bytes)}
          detail={s.kpis.cacheDetail(storage.cached_tracks, formatCount(storage.cached_tracks), formatBytes(storage.exclusive_audio_bytes))}
        />
        <KpiCard
          label={s.kpis.connect}
          value={formatCount(overview.online_connect_devices)}
          detail={connectDetailParts.join(" · ")}
          accentDot={overview.online_connect_devices > 0 ? "live" : "idle"}
        />
      </dl>

      <section
        aria-labelledby="usage-storage-distribution-title"
        className="surface-card p-5 sm:p-6"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
          <div className="min-w-0">
            <h2
              id="usage-storage-distribution-title"
              className="font-display text-lg font-bold tracking-[-0.02em]"
            >
              {s.distribution.title}
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-muted">
              {storage.retention_days > 0 ? s.distribution.retention(storage.retention_days) : s.distribution.noRetention}
            </p>
          </div>
          <p className="font-mono text-xs tabular-nums text-muted">
            <span className={diskCritical ? "font-semibold text-danger" : "font-semibold text-foreground"}>
              {s.distribution.percent(diskPctShown)}
            </span>
            {s.distribution.diskUsed(formatBytes(storage.disk_used), formatBytes(storage.disk_total), formatBytes(storage.disk_free))}
          </p>
        </div>

        <div
          role="img"
          aria-label={s.distribution.chart(formatBytes(storage.exclusive_audio_bytes), formatBytes(storage.shared_audio_bytes), formatBytes(storage.unattributed_audio_bytes))}
          className="mt-4 flex h-2.5 w-full overflow-hidden rounded-full bg-white/[0.08]"
        >
          {shares.exclusivePct > 0 && (
            <span
              className="block h-full bg-accent"
              style={{ width: `${shares.exclusivePct}%` }}
            />
          )}
          {shares.sharedPct > 0 && (
            <span
              className="block h-full bg-foreground/55"
              style={{ width: `${shares.sharedPct}%` }}
            />
          )}
          {shares.unattributedPct > 0 && (
            <span
              className="block h-full bg-white/20"
              style={{ width: `${shares.unattributedPct}%` }}
            />
          )}
        </div>

        <dl className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="grid min-w-0 grid-cols-[auto_1fr] gap-x-2.5">
            <dt className="label-mono col-span-2 grid grid-cols-subgrid">
              <span aria-hidden="true" className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-[2px] bg-accent" />
              <span>{s.distribution.exclusive}</span>
            </dt>
            <dd className="col-start-2 mt-0.5 text-sm font-semibold tabular-nums text-foreground">
              {formatBytes(storage.exclusive_audio_bytes)}{" "}
              <span className="font-normal text-muted">
                {s.distribution.share(storage.exclusive_audio_tracks, formatCount(storage.exclusive_audio_tracks), Math.round(shares.exclusivePct))}
              </span>
            </dd>
          </div>
          <div className="grid min-w-0 grid-cols-[auto_1fr] gap-x-2.5">
            <dt className="label-mono col-span-2 grid grid-cols-subgrid">
              <span aria-hidden="true" className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-[2px] bg-foreground/55" />
              <span>{s.distribution.shared}</span>
            </dt>
            <dd className="col-start-2 mt-0.5 text-sm font-semibold tabular-nums text-foreground">
              {formatBytes(storage.shared_audio_bytes)}{" "}
              <span className="font-normal text-muted">
                {s.distribution.share(storage.shared_audio_tracks, formatCount(storage.shared_audio_tracks), Math.round(shares.sharedPct))}
              </span>
            </dd>
          </div>
          <div className="grid min-w-0 grid-cols-[auto_1fr] gap-x-2.5">
            <dt className="label-mono col-span-2 grid grid-cols-subgrid">
              <span aria-hidden="true" className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-[2px] bg-white/20" />
              <span>{s.distribution.unattributed}</span>
            </dt>
            <dd className="col-start-2 mt-0.5 text-sm font-semibold tabular-nums text-foreground">
              {formatBytes(storage.unattributed_audio_bytes)}{" "}
              <span className="font-normal text-muted">
                {s.distribution.share(storage.unattributed_audio_tracks, formatCount(storage.unattributed_audio_tracks), Math.round(shares.unattributedPct))}
              </span>
            </dd>
          </div>
        </dl>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-hairline pt-3 text-xs text-muted">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 tabular-nums">
            <span>
              {s.distribution.attributed}
              <strong className="font-semibold text-foreground">
                {formatBytes(storage.directly_attributed_bytes)}
              </strong>
              {s.distribution.attributedTracks(storage.directly_attributed_tracks, formatCount(storage.directly_attributed_tracks))}
            </span>
            <span>
              {s.distribution.uploads}
              <strong className="font-semibold text-foreground">
                {formatBytes(storage.upload_bytes)}
              </strong>
            </span>
          </div>
          <span className="font-mono text-[11px] text-subtle">
            {trackingDate ? s.distribution.trackedSince(trackingDate) : s.distribution.notTracked}
          </span>
        </div>
      </section>
    </section>
  );
}
