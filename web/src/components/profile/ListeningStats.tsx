"use client";

import Link from "next/link";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import Cover from "@/components/ui/Cover";
import EmptyState from "@/components/ui/EmptyState";
import { MusicNoteIcon, PlayIcon, SavePlaylistIcon, SparklesIcon, SpinnerIcon } from "@/components/icons";
import { useStrings } from "@/hooks/useStrings";
import { api } from "@/lib/api";
import { formatTime } from "@/lib/format";
import { formatDate, formatNumber } from "@/lib/i18n";
import {
  INSIGHTS_RANGES,
  decodeUserStatsInsights,
  formatListeningHours,
} from "@/lib/statsInsights";
import { statsInsightsStrings } from "@/lib/statsInsightsStrings";
import { trackArtistLabel } from "@/lib/trackArtists";
import { userMessage } from "@/lib/userMessage";
import { usePlayerStore } from "@/store/player";
import { openSaveAsPlaylist } from "@/store/saveAsPlaylist";
import { toast } from "@/store/toast";
import type {
  StatEntry,
  StatsInsightsRange,
  TimestampedPlay,
  Track,
  UserStatsInsights,
} from "@/types";
import { listeningStatsStrings } from "./listeningStatsStrings";

const RECENT_PREVIEW = 6;
const NUMERIC_ID_RE = /^\d+$/;

async function fetchStatsInsights(range: StatsInsightsRange): Promise<UserStatsInsights> {
  return decodeUserStatsInsights(await api.statsInsights(range));
}

function recentToTrack(entry: TimestampedPlay): Track {
  return {
    id: entry.id,
    title: entry.title,
    artist: entry.artist,
    artist_id: entry.artist_id || undefined,
    artists: entry.artists.length > 0 ? entry.artists : undefined,
    album: entry.album,
    album_id: entry.album_id || undefined,
    cover: entry.cover,
    duration_sec: entry.duration_sec,
  };
}

function formatPlayedAt(iso: string): string {
  const text = listeningStatsStrings.recent;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const diffMin = Math.round((Date.now() - date.getTime()) / 60_000);
  if (diffMin < 1) return text.justNow;
  if (diffMin < 60) return text.minutesAgo(diffMin);
  const diffHours = Math.round(diffMin / 60);
  if (diffHours < 24) return text.hoursAgo(diffHours);
  return formatDate(date, { day: "2-digit", month: "2-digit" });
}

function Kpi({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="min-w-0 rounded-[var(--radius-card)] border border-hairline bg-panel/60 p-4">
      <dt className="label-mono truncate">{label}</dt>
      <dd className="font-display mt-2 text-2xl font-extrabold leading-none tracking-[-0.04em] tabular-nums sm:text-3xl">
        {value}
      </dd>
      {hint && <p className="mt-1.5 truncate text-xs text-muted">{hint}</p>}
    </div>
  );
}

function ActivityHeatmaps({
  hourly,
  weekday,
}: {
  hourly: number[];
  weekday: number[];
}) {
  const strings = useStrings(listeningStatsStrings);
  const s = strings.heatmaps;
  const maxHour = Math.max(1, ...hourly);
  const maxDay = Math.max(1, ...weekday);
  const peakHour = hourly.indexOf(Math.max(...hourly));
  const peakDay = weekday.indexOf(Math.max(...weekday));
  const hasData = hourly.some((n) => n > 0) || weekday.some((n) => n > 0);
  if (!hasData) return null;

  return (
    <section aria-label={s.label} className="grid gap-4 lg:grid-cols-2">
      <div className="rounded-[var(--radius-panel)] border border-hairline bg-panel/50 p-4">
        <div className="mb-3 flex items-baseline justify-between gap-2">
          <h3 className="label-mono">{s.hours}</h3>
          <span className="font-mono text-[11px] text-muted">
            {s.peak(s.hour(String(peakHour).padStart(2, "0")))}
          </span>
        </div>
        <div className="grid h-24 grid-cols-24 items-end gap-1" role="img" aria-label={s.hoursChart}>
          {hourly.map((count, hour) => {
            const ratio = count / maxHour;
            const heightPct = count === 0 ? 6 : Math.max(14, Math.round(ratio * 100));
            return (
              <div
                key={hour}
                title={`${s.hour(String(hour).padStart(2, "0"))} · ${strings.plays(count, count)}`}
                style={{ height: `${heightPct}%` }}
                className={`rounded-t-sm transition-colors ${
                  count === 0
                    ? "bg-foreground/10"
                    : ratio > 0.65
                      ? "bg-accent"
                      : ratio > 0.3
                        ? "bg-accent/55"
                        : "bg-foreground/35"
                }`}
              />
            );
          })}
        </div>
        <div aria-hidden="true" className="mt-2 flex justify-between font-mono text-[10px] text-subtle">
          <span>00</span>
          <span>06</span>
          <span>12</span>
          <span>18</span>
          <span>23</span>
        </div>
      </div>

      <div className="rounded-[var(--radius-panel)] border border-hairline bg-panel/50 p-4">
        <div className="mb-3 flex items-baseline justify-between gap-2">
          <h3 className="label-mono">{s.weekdaysTitle}</h3>
          <span className="font-mono text-[11px] text-muted">
            {s.favorite(s.weekdays[peakDay])}
          </span>
        </div>
        <div className="grid h-24 grid-cols-7 items-end gap-2" role="img" aria-label={s.weekdaysChart}>
          {weekday.map((count, idx) => {
            const ratio = count / maxDay;
            const heightPct = count === 0 ? 8 : Math.max(16, Math.round(ratio * 100));
            return (
              <div key={idx} className="flex h-full flex-col items-center justify-end gap-1.5">
                <div
                  title={`${s.weekdays[idx]} · ${strings.plays(count, count)}`}
                  style={{ height: `${heightPct}%` }}
                  className={`w-full rounded-t-md transition-colors ${
                    count === 0
                      ? "bg-foreground/10"
                      : ratio > 0.7
                        ? "bg-accent"
                        : ratio > 0.35
                          ? "bg-accent/55"
                          : "bg-foreground/35"
                  }`}
                />
              </div>
            );
          })}
        </div>
        <div aria-hidden="true" className="mt-2 grid grid-cols-7 gap-2 text-center font-mono text-[10px] text-subtle">
          {s.weekdays.map((day) => (
            <span key={day}>{day}</span>
          ))}
        </div>
      </div>
    </section>
  );
}

function LinkedRanking({
  title,
  entries,
  hrefFor,
  roundCover = false,
}: {
  title: string;
  entries: StatEntry[];
  hrefFor: (entry: StatEntry) => string;
  roundCover?: boolean;
}) {
  const s = useStrings(listeningStatsStrings);
  const max = entries.length > 0 ? Math.max(...entries.map((entry) => entry.count)) : 0;
  return (
    <section className="min-w-0" aria-label={title}>
      <h3 className="label-mono border-b border-hairline pb-2.5">{title}</h3>
      {entries.length === 0 ? (
        <p className="py-4 text-sm leading-relaxed text-muted">{s.rankings.empty}</p>
      ) : (
        <ol className="flex flex-col">
          {entries.map((entry, index) => (
            <li key={`${entry.key}-${index}`} className="border-b border-hairline">
              <Link
                href={hrefFor(entry)}
                className="group flex min-h-14 min-w-0 items-center gap-3 rounded-lg px-1 py-2.5 transition-colors hover:bg-foreground/[0.04]"
              >
                <span aria-hidden="true" className="w-6 shrink-0 font-mono text-xs tabular-nums text-subtle">
                  {String(index + 1).padStart(2, "0")}
                </span>
                {entry.cover && (
                  <Cover
                    src={entry.cover}
                    className={`h-10 w-10 shrink-0 ${roundCover ? "rounded-full" : "rounded-art"}`}
                  />
                )}
                <div className="min-w-0 flex-1">
                  <strong className="block truncate text-sm font-semibold group-hover:underline">{entry.label}</strong>
                  {entry.sublabel && <span className="mt-0.5 block truncate text-xs text-muted">{entry.sublabel}</span>}
                  <div aria-hidden="true" className="mt-2 h-0.5 overflow-hidden bg-foreground/[0.08]">
                    <span className="block h-full bg-foreground/55 transition-colors group-hover:bg-accent" style={{ width: `${(entry.count / max) * 100}%` }} />
                  </div>
                </div>
                <span className="min-w-10 shrink-0 text-right font-mono text-sm font-medium tabular-nums" aria-label={s.plays(entry.count, formatNumber(entry.count))}>
                  {formatNumber(entry.count)}
                  <small aria-hidden="true" className="ml-0.5 text-[0.625rem] font-normal text-subtle">
                    ×
                  </small>
                </span>
              </Link>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function TrackRanking({
  title,
  entries,
  periodLabel,
  recentById,
}: {
  title: string;
  entries: StatEntry[];
  periodLabel: string;
  recentById: ReadonlyMap<string, TimestampedPlay>;
}) {
  const { rankings: strings, plays } = useStrings(listeningStatsStrings);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const [loadingKey, setLoadingKey] = useState<string | null>(null);
  const max = entries.length > 0 ? Math.max(...entries.map((entry) => entry.count)) : 0;

  async function resolveTracks(list: StatEntry[]): Promise<Track[]> {
    const results = await Promise.allSettled(
      list.map(async (entry) => {
        const cached = recentById.get(entry.key);
        if (cached) return recentToTrack(cached);
        if (!NUMERIC_ID_RE.test(entry.key)) {
          throw new Error(listeningStatsStrings.rankings.invalidTrackId(entry.key));
        }
        return await api.track(entry.key);
      }),
    );
    const resolved: Track[] = [];
    const failures: string[] = [];
    results.forEach((result, idx) => {
      if (result.status === "fulfilled") {
        resolved.push(result.value);
      } else {
        const entry = list[idx];
        const reason = userMessage(result.reason);
        failures.push(listeningStatsStrings.rankings.trackFailure(entry.label, reason));
      }
    });
    if (failures.length > 0) {
      throw new Error(listeningStatsStrings.rankings.tracksFailed(failures.length, failures.join("; ")));
    }
    return resolved;
  }

  async function playFrom(startIndex: number, busyKey?: string) {
    if (loadingKey !== null || entries.length === 0) return;
    const key = busyKey ?? entries[startIndex].key;
    setLoadingKey(key);
    try {
      const tracks = await resolveTracks(entries);
      playQueue(tracks, Math.max(0, startIndex), listeningStatsStrings.rankings.queueName(periodLabel));
    } catch (cause) {
      toast.error(listeningStatsStrings.rankings.playFailed(userMessage(cause)));
    } finally {
      setLoadingKey(null);
    }
  }

  async function saveTopTracks() {
    if (loadingKey !== null || entries.length === 0) return;
    setLoadingKey("save");
    try {
      const tracks = await resolveTracks(entries);
      openSaveAsPlaylist({
        defaultName: listeningStatsStrings.rankings.playlistName(tracks.length, periodLabel),
        description: listeningStatsStrings.rankings.playlistDescription,
        tracks,
      });
    } catch (cause) {
      toast.error(listeningStatsStrings.rankings.loadFailed(userMessage(cause)));
    } finally {
      setLoadingKey(null);
    }
  }

  return (
    <section className="min-w-0" aria-label={title}>
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-2 border-b border-hairline pb-2">
        <h3 className="label-mono">{title}</h3>
        {entries.length > 0 && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={loadingKey !== null}
              onClick={() => void playFrom(0, "all")}
              className="action-secondary min-h-8 gap-1.5 px-2.5 text-xs"
            >
              {loadingKey === "all" ? <SpinnerIcon width={13} height={13} className="animate-spin" /> : <PlayIcon width={13} height={13} />}
              {strings.playTop(entries.length)}
            </button>
            <button
              type="button"
              disabled={loadingKey !== null}
              onClick={() => void saveTopTracks()}
              aria-label={strings.saveTopTracks}
              title={strings.save}
              className="action-icon h-8 min-h-8 w-8 border border-border"
            >
              {loadingKey === "save" ? <SpinnerIcon width={14} height={14} className="animate-spin" /> : <SavePlaylistIcon width={14} height={14} />}
            </button>
          </div>
        )}
      </div>
      {entries.length === 0 ? (
        <p className="py-4 text-sm leading-relaxed text-muted">{strings.empty}</p>
      ) : (
        <ol className="flex flex-col">
          {entries.map((entry, index) => {
            const busy = loadingKey === entry.key;
            return (
              <li key={`${entry.key}-${index}`} className="border-b border-hairline">
                <button
                  type="button"
                  disabled={loadingKey !== null}
                  onClick={() => void playFrom(index)}
                  aria-label={strings.play(entry.label)}
                  className="group flex min-h-14 w-full min-w-0 items-center gap-3 rounded-lg px-1 py-2.5 text-left transition-colors hover:bg-foreground/[0.04] disabled:opacity-60"
                >
                  <span aria-hidden="true" className="w-6 shrink-0 font-mono text-xs tabular-nums text-subtle">
                    {String(index + 1).padStart(2, "0")}
                  </span>
                  <span className="relative shrink-0">
                    <Cover src={entry.cover} className="h-10 w-10 rounded-art" />
                    <span className="absolute inset-0 grid place-items-center rounded-art bg-black/55 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                      {busy ? <SpinnerIcon width={15} height={15} className="animate-spin text-white" /> : <PlayIcon width={15} height={15} className="text-white" />}
                    </span>
                  </span>
                  <div className="min-w-0 flex-1">
                    <strong className="block truncate text-sm font-semibold group-hover:underline">{entry.label}</strong>
                    {entry.sublabel && <span className="mt-0.5 block truncate text-xs text-muted">{entry.sublabel}</span>}
                    <div aria-hidden="true" className="mt-2 h-0.5 overflow-hidden bg-foreground/[0.08]">
                      <span className="block h-full bg-foreground/55 transition-colors group-hover:bg-accent" style={{ width: `${(entry.count / max) * 100}%` }} />
                    </div>
                  </div>
                  <span className="min-w-10 shrink-0 text-right font-mono text-sm font-medium tabular-nums" aria-label={plays(entry.count, formatNumber(entry.count))}>
                    {formatNumber(entry.count)}
                    <small aria-hidden="true" className="ml-0.5 text-[0.625rem] font-normal text-subtle">
                      ×
                    </small>
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

function RecentList({ tracks }: { tracks: TimestampedPlay[] }) {
  const strings = useStrings(listeningStatsStrings).recent;
  const playQueue = usePlayerStore((s) => s.playQueue);
  const [expanded, setExpanded] = useState(false);
  if (tracks.length === 0) return null;

  const shown = expanded ? tracks : tracks.slice(0, RECENT_PREVIEW);
  const hidden = tracks.length - shown.length;
  const playable = tracks.map(recentToTrack);

  return (
    <section aria-labelledby="recent-plays-heading" className="min-w-0">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-hairline pb-2.5">
        <h3 id="recent-plays-heading" className="label-mono">
          {strings.title}
        </h3>
        <span className="label-mono tabular-nums">{strings.count(tracks.length)}</span>
      </div>
      <ol className="flex flex-col">
        {shown.map((track, index) => (
          <li key={`${track.id}-${track.played_at}-${index}`} className="border-b border-hairline">
            <button
              type="button"
              onClick={() => playQueue(playable, index, strings.title)}
              aria-label={strings.play(track.title, trackArtistLabel(track))}
              className="group flex min-h-14 w-full min-w-0 items-center gap-3 rounded-lg px-1 py-2 text-left transition-colors hover:bg-foreground/[0.04]"
            >
              <span className="relative shrink-0">
                <Cover src={track.cover} className="h-10 w-10 rounded-art" />
                <span className="absolute inset-0 grid place-items-center rounded-art bg-black/55 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                  <PlayIcon width={15} height={15} className="text-white" />
                </span>
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium group-hover:underline">{track.title}</p>
                <p className="truncate text-xs text-muted">{trackArtistLabel(track)}</p>
              </div>
              {track.played_at && (
                <span className="hidden shrink-0 font-mono text-[11px] text-subtle sm:inline">
                  {formatPlayedAt(track.played_at)}
                </span>
              )}
              {track.duration_sec > 0 && (
                <span className="shrink-0 font-mono text-xs tabular-nums text-subtle">{formatTime(track.duration_sec)}</span>
              )}
            </button>
          </li>
        ))}
      </ol>
      {(hidden > 0 || expanded) && (
        <button type="button" onClick={() => setExpanded((value) => !value)} className="action-secondary mt-3">
          {expanded ? strings.showLess : strings.showAll(tracks.length)}
        </button>
      )}
    </section>
  );
}

function StatsSkeleton() {
  const s = useStrings(listeningStatsStrings);
  return (
    <div role="status" aria-label={s.loading} className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {Array.from({ length: 5 }, (_, idx) => (
          <div key={idx} className="skeleton h-24 rounded-[var(--radius-card)]" />
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="skeleton h-36 rounded-[var(--radius-panel)]" />
        <div className="skeleton h-36 rounded-[var(--radius-panel)]" />
      </div>
      <div className="grid gap-8 lg:grid-cols-2">
        {Array.from({ length: 2 }, (_, column) => (
          <div key={column} className="flex flex-col gap-3">
            <span className="skeleton block h-4 w-32 rounded" />
            {Array.from({ length: 5 }, (_, row) => (
              <span key={row} className="skeleton block h-14 rounded-lg" />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Rich Listening Insights / Personal Wrapped view (`GET /api/me/stats/insights`).
 */
export default function ListeningStats() {
  const s = useStrings(listeningStatsStrings);
  const { ranges } = useStrings(statsInsightsStrings);
  const [range, setRange] = useState<StatsInsightsRange>("30d");

  const { data, isLoading, isFetching, error, refetch } = useQuery<UserStatsInsights>({
    queryKey: ["stats-insights", range],
    queryFn: () => fetchStatsInsights(range),
    staleTime: 60_000,
  });

  const periodLabel = ranges[range];

  return (
    <div className="flex min-w-0 flex-col gap-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label={s.choosePeriod} className="flex flex-wrap items-center gap-1.5">
          {INSIGHTS_RANGES.map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={range === item}
              onClick={() => setRange(item)}
              className="filter-chip min-h-9 px-3.5 text-xs"
            >
              {ranges[item]}
            </button>
          ))}
        </div>
        <Link href="/wrapped" className="action-secondary min-h-9 gap-2 px-3.5 text-xs">
          <SparklesIcon width={15} height={15} />
          {s.yearInSound}
        </Link>
      </div>

      {isLoading && !data ? (
        <StatsSkeleton />
      ) : error && !data ? (
        <div role="alert" className="error-panel flex flex-col items-start gap-3">
          <p className="font-semibold text-foreground">{s.loadFailed}</p>
          <p className="text-sm [overflow-wrap:anywhere]">{userMessage(error)}</p>
          <button type="button" onClick={() => void refetch()} disabled={isFetching} className="action-secondary min-h-9 px-4 text-xs">
            {isFetching ? s.retrying : s.retry}
          </button>
        </div>
      ) : !data || data.play_count === 0 ? (
        <EmptyState
          icon={<MusicNoteIcon />}
          title={s.empty.title(periodLabel)}
          action={
            <Link href="/search" className="action-primary">
              {s.empty.discover}
            </Link>
          }
        >
          {s.empty.body}
        </EmptyState>
      ) : (
        <>
          {error && (
            <div role="alert" className="error-panel flex flex-wrap items-center justify-between gap-3">
              <p className="min-w-0 [overflow-wrap:anywhere]">{s.refreshFailed(userMessage(error))}</p>
              <button type="button" onClick={() => void refetch()} disabled={isFetching} className="action-secondary min-h-9 px-4 text-xs">
                {s.retry}
              </button>
            </div>
          )}

          <Link
            href="/wrapped"
            className="group relative flex flex-col gap-4 overflow-hidden rounded-[var(--radius-panel)] border border-hairline bg-[#121110] p-5 transition-colors hover:border-[#c9a25a]/60 focus-visible:outline-2 focus-visible:outline-offset-2 sm:flex-row sm:items-center sm:justify-between sm:p-6"
          >
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 opacity-80"
              style={{
                backgroundImage:
                  "radial-gradient(22rem 14rem at 12% -10%, rgba(255, 236, 200, 0.16), transparent 70%), radial-gradient(18rem 12rem at 100% 120%, rgba(201, 162, 90, 0.14), transparent 70%)",
              }}
            />
            <span className="relative min-w-0">
              <span className="label-mono block text-[10px] tracking-[0.16em] text-[#c9a25a]">{s.exhibition.eyebrow}</span>
              <span className="font-display mt-1.5 block text-2xl font-bold leading-tight tracking-[-0.02em] text-[#f1ece3] sm:text-3xl">
                {s.exhibition.title(new Date().getFullYear())}
              </span>
              <span className="mt-1.5 block max-w-xl text-sm leading-relaxed text-[#b8b0a3]">
                {s.exhibition.body}
              </span>
            </span>
            <span className="relative inline-flex shrink-0 items-center gap-2 self-start rounded-full border border-[#c9a25a]/50 px-4 py-2 text-sm font-semibold text-[#f1ece3] transition-colors group-hover:bg-[#c9a25a]/15 sm:self-auto">
              <PlayIcon width={14} height={14} />
              {s.exhibition.open}
            </span>
          </Link>

          <dl aria-label={s.figures.label} className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            <Kpi label={s.figures.listeningTime} value={formatListeningHours(data.listening_sec)} hint={s.plays(data.play_count, formatNumber(data.play_count))} />
            <Kpi label={s.figures.tracks} value={formatNumber(data.unique_tracks)} />
            <Kpi
              label={s.figures.artists}
              value={formatNumber(data.unique_artists)}
              hint={data.new_artists_count > 0 ? s.figures.newArtists(formatNumber(data.new_artists_count)) : undefined}
            />
            <Kpi
              label={s.figures.currentStreak}
              value={s.figures.days(data.current_streak_days)}
            />
            <Kpi
              label={s.figures.longestStreak}
              value={s.figures.days(data.longest_streak_days)}
            />
          </dl>

          <ActivityHeatmaps hourly={data.hourly_distribution} weekday={data.weekday_distribution} />

          {(() => {
            const recentById = new Map<string, TimestampedPlay>();
            for (const item of data.recent_plays) {
              if (!recentById.has(item.id)) recentById.set(item.id, item);
            }
            return (
              <div className="grid gap-10 lg:grid-cols-2">
                <TrackRanking title={s.rankings.tracks} entries={data.top_tracks} periodLabel={periodLabel} recentById={recentById} />
                <LinkedRanking
                  title={s.rankings.artists}
                  entries={data.top_artists}
                  roundCover
                  hrefFor={(entry) =>
                    NUMERIC_ID_RE.test(entry.key)
                      ? `/artist/${encodeURIComponent(entry.key)}`
                      : `/search?q=${encodeURIComponent(entry.label)}`
                  }
                />
              </div>
            );
          })()}

          {data.top_albums.length > 0 && (
            <LinkedRanking
              title={s.rankings.albums}
              entries={data.top_albums}
              hrefFor={(entry) =>
                NUMERIC_ID_RE.test(entry.key)
                  ? `/album/${encodeURIComponent(entry.key)}`
                  : `/search?q=${encodeURIComponent(entry.label)}`
              }
            />
          )}

          <RecentList tracks={data.recent_plays} />
        </>
      )}
    </div>
  );
}
