"use client";

import { useEffect } from "react";
import Link from "next/link";
import { useMe } from "@/hooks/useAuth";
import { useReleaseRadar, useReleaseRadarSeen } from "@/hooks/useReleaseRadar";
import { usePlayerStore } from "@/store/player";
import { formatDate } from "@/lib/i18n";
import { radarReasonLabel } from "@/lib/radarReason";
import { releaseRadarStrings } from "@/lib/releaseRadarStrings";
import type { RadarReason } from "@/types";
import TrackRow from "@/components/TrackRow";
import { RowListSkeleton } from "@/components/Skeleton";
import { RefreshIcon } from "@/components/icons";
import Cover from "@/components/ui/Cover";
import EmptyState from "@/components/ui/EmptyState";
import QueryError from "@/components/ui/QueryError";
import CollectionHero from "@/app/playlist/_components/CollectionHero";
import CollectionTracks from "@/app/playlist/_components/CollectionTracks";
import { useLoadingPlaceholder } from "@/app/playlist/_components/CollectionPageState";
import { CollectionMenu, PlayCollectionButton, ShuffleCollectionButton, useQueueAllItem, useSaveAsPlaylistItem } from "@/app/playlist/_components/CollectionActions";
import { tracksSummary } from "@/app/playlist/_components/collectionMeta";
import { uiStrings } from "@/components/ui/uiStrings";
import { useLocale, useStrings } from "@/hooks/useStrings";
import { stringsFor } from "@/lib/i18n";
import { radarStrings } from "./radarStrings";

const TIMESTAMP: Intl.DateTimeFormatOptions = { day: "numeric", month: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" };

/**
 * Why a track is in the radar, with the watched artist linked. That artist is
 * the source of the release and may differ from the track's own artists.
 */
function RadarReasonNote({ reason }: { reason: RadarReason }) {
  const label = radarReasonLabel(reason);
  return (
    <span title={label.text}>
      {label.lead}
      {label.artistName !== null && (
        <Link href={`/artist/${reason.artist_id}`} className="hover:text-foreground hover:underline">
          {label.artistName}
        </Link>
      )}
    </span>
  );
}

export default function RadarPage() {
  const s = useStrings(radarStrings);
  const locale = useLocale();
  const { title, rule } = useStrings(releaseRadarStrings);
  const ui = useStrings(uiStrings);
  const account = useMe();
  const me = account.data;
  const playQueue = usePlayerStore((s) => s.playQueue);
  const radar = useReleaseRadar(me);

  const tracks = radar.data ?? [];
  const cover = tracks.find((t) => t.cover)?.cover;
  const queueAll = useQueueAllItem(tracks);
  const savePlaylist = useSaveAsPlaylistItem(title, tracks, rule);
  // Deferred, so the loaded titles cross-fade in instead of replacing the placeholder rows at once.
  const loading = useLoadingPlaceholder(account.isLoading || radar.isLoading);
  const offline = (!me && account.isPaused) || (me && radar.isPaused && radar.data === undefined);
  const { markVisibleTracksSeen } = useReleaseRadarSeen(me?.id, tracks);

  useEffect(() => {
    markVisibleTracksSeen();
  }, [markVisibleTracksSeen]);

  return (
    <div>
      <CollectionHero
        eyebrow={s.eyebrow}
        title={title}
        description={rule}
        clampDescription={false}
        metadata={offline ? s.offline : loading ? ui.loadingBusy : tracksSummary(tracks)}
        coverUrl={cover}
        artwork={<Cover src={cover} eager />}
        actions={
          <>
            <PlayCollectionButton tracks={tracks} context={title} otherContext={stringsFor(releaseRadarStrings, locale === "de" ? "en" : "de").title} />
            <ShuffleCollectionButton tracks={tracks} context={title} />
            {tracks.length > 0 && (
              <CollectionMenu label={s.moreOptions} items={[queueAll, savePlaylist]} />
            )}
            <button
              type="button"
              onClick={() => radar.refresh()}
              disabled={!me || radar.running || radar.isPaused}
              aria-busy={radar.running}
              aria-label={s.refresh}
              title={s.refresh}
              className="action-icon h-11 w-11"
            >
              <RefreshIcon aria-hidden="true" width={22} height={22} className={radar.running ? "animate-spin" : undefined} />
            </button>
            {(radar.running || radar.updatedAt) && (
              <span role="status" className={`label-mono normal-case tracking-[0.04em] ${radar.running ? "" : "text-success"}`}>
                {radar.running ? s.refreshing(radar.completed ?? 0, radar.total ?? "…") : s.updated(formatDate(radar.updatedAt!, TIMESTAMP))}
              </span>
            )}
          </>
        }
      />

      <QueryError label={s.tracks} query={radar} className="mb-4" />
      {radar.missing.length > 0 && (
        <p role="status" className="mb-4 text-sm text-danger">
          {s.missing(radar.missing.slice(0, 3).join(", "))}
          {radar.missing.length > 3 && ` +${radar.missing.length - 3}`}
        </p>
      )}
      <QueryError label={ui.accountData} query={account} className="mb-4" />

      <CollectionTracks count={loading ? 0 : tracks.length} noteLabel={s.note}>
        {loading ? (
          <RowListSkeleton />
        ) : offline ? (
          <EmptyState title={ui.noConnection}>
            {s.offlineBody}
          </EmptyState>
        ) : !me ? (
          // A failed account lookup is reported above; only a signed-out
          // session is asked to sign in.
          account.isError ? null : (
            <EmptyState
              title={s.signIn}
              action={
                <Link href="/login" className="action-primary">
                  {ui.signIn}
                </Link>
              }
            />
          )
        ) : radar.isError && radar.data === undefined ? null : tracks.length === 0 ? (
          <EmptyState
            title={s.empty}
            action={
              <Link href="/search" className="action-secondary">
                {s.findArtists}
              </Link>
            }
          >
            {s.emptyBody}
          </EmptyState>
        ) : (
          tracks.map((track, i) => (
            <TrackRow key={track.id} track={track} index={i} onPlay={() => playQueue(tracks, i, title)} note={<RadarReasonNote reason={track.radar_reason} />} />
          ))
        )}
      </CollectionTracks>
    </div>
  );
}
