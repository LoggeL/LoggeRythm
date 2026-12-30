"use client";

import { use, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { usePlayerStore } from "@/store/player";
import TrackRow from "@/components/TrackRow";
import Cover from "@/components/ui/Cover";
import EmptyState from "@/components/ui/EmptyState";
import ListFilter, { NoFilterMatch } from "@/app/library/_tabs/ListFilter";
import { FILTER_THRESHOLD, matchesTrackFilter } from "@/app/library/_tabs/filter";
import { DownloadIcon, DownloadedIcon, SpinnerIcon, UserIcon } from "@/components/icons";
import CollectionHero from "@/app/playlist/_components/CollectionHero";
import CollectionPageState from "@/app/playlist/_components/CollectionPageState";
import CollectionTracks from "@/app/playlist/_components/CollectionTracks";
import { CollectionMenu, PlayCollectionButton, ShuffleCollectionButton, useQueueAllItem, useSaveAsPlaylistItem } from "@/app/playlist/_components/CollectionActions";
import { usePlaylistOffline } from "@/app/playlist/_components/usePlaylistOffline";
import OfflineDownloadNotice from "@/app/playlist/_components/OfflineDownloadNotice";
import { tracksSummary } from "@/app/playlist/_components/collectionMeta";
import { useStrings } from "@/hooks/useStrings";
import { formatDate } from "@/lib/i18n";
import type { Album } from "@/types";
import { albumStrings } from "./albumStrings";

export default function AlbumPage({ params }: { params: Promise<{ id: string }> }) {
  const s = useStrings(albumStrings);
  const { id } = use(params);
  const album = useQuery<Album>({
    queryKey: ["album", id],
    queryFn: () => api.album(id),
    enabled: !!id,
  });

  return (
    <CollectionPageState pageTitle={s.album} query={album} label={s.details} missing={s.notFound}>
      {(data) => <AlbumView album={data} />}
    </CollectionPageState>
  );
}

/** "12. März 2021" / "March 12, 2021" for a full ISO date; anything else is shown as delivered. */
function releaseDateLabel(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return value;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return value;
  return formatDate(date, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

function AlbumView({ album }: { album: Album }) {
  const s = useStrings(albumStrings);
  const router = useRouter();
  const playQueue = usePlayerStore((state) => state.playQueue);
  const tracks = useMemo(() => album.tracks ?? [], [album.tracks]);
  const [filterTerm, setFilterTerm] = useState("");
  const displayedTracks = useMemo(
    () =>
      filterTerm.trim()
        ? tracks.filter((track) => matchesTrackFilter(filterTerm, track))
        : tracks,
    [tracks, filterTerm],
  );
  const year = album.release_date ? album.release_date.slice(0, 4) : "";
  const offline = usePlaylistOffline(`album:${album.id}`, album.title, tracks, {
    kind: "album",
    cover: album.cover,
  });
  const queueAll = useQueueAllItem(tracks);
  const savePlaylist = useSaveAsPlaylistItem(album.title, tracks, s.playlistDescription(album.artist));
  const menu = [queueAll, savePlaylist];
  if (album.artist_id) {
    menu.push({ label: s.toArtist, icon: <UserIcon width={18} height={18} />, separated: true, onClick: () => router.push(`/artist/${album.artist_id}`) });
  }
  const { buttonRef } = offline;
  const offlineLabel =
    offline.pending === "remove"
      ? s.offline.removing
      : offline.pending === "download"
        ? s.offline.downloading
        : offline.downloaded
          ? s.offline.remove
          : s.offline.make;

  return (
    <>
      <CollectionHero
        eyebrow={s.album}
        title={album.title}
        coverUrl={album.cover}
        artwork={<Cover src={album.cover} alt={s.cover(album.title)} eager />}
        metadata={
          <>
            {album.artist_id ? <Link href={`/artist/${album.artist_id}`}>{album.artist}</Link> : <strong>{album.artist}</strong>}
            {" · "}
            {[year, tracksSummary(tracks)].filter(Boolean).join(" · ")}
          </>
        }
        actions={
          <>
            <PlayCollectionButton tracks={tracks} context={album.title} />
            <ShuffleCollectionButton tracks={tracks} context={album.title} />
            {offline.supported && tracks.length > 0 && (
              <>
                <button
                  ref={buttonRef}
                  type="button"
                  onClick={() => void offline.toggle()}
                  disabled={offline.pending !== null}
                  aria-pressed={offline.downloaded}
                  aria-busy={offline.pending !== null}
                  aria-label={offlineLabel}
                  title={offlineLabel}
                  className="action-icon h-11 w-11"
                >
                  {offline.pending ? (
                    <SpinnerIcon width={22} height={22} className="animate-spin" />
                  ) : offline.downloaded ? (
                    <DownloadedIcon width={22} height={22} className="text-success" />
                  ) : (
                    <DownloadIcon width={24} height={24} />
                  )}
                </button>
                {offline.progress && (
                  <span role="status" className="text-sm tabular-nums text-muted">
                    {s.offline.checked(offline.progress.done, offline.progress.total)}
                  </span>
                )}
              </>
            )}
            <CollectionMenu label={s.moreOptions} items={menu} />
            <OfflineDownloadNotice offline={offline} />
          </>
        }
      />
      {tracks.length > FILTER_THRESHOLD && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <ListFilter
            label={s.filterLabel}
            placeholder={s.filterPlaceholder}
            value={filterTerm}
            onChange={setFilterTerm}
            className="flex-1 sm:max-w-72"
          />
        </div>
      )}
      <CollectionTracks key={album.id} count={displayedTracks.length} showAlbum={false}>
        {(visible) => tracks.length === 0 ? (
          <EmptyState
            title={s.empty}
            action={
              album.artist_id && (
                <Link href={`/artist/${album.artist_id}`} className="action-secondary">
                  {s.moreFrom(album.artist)}
                </Link>
              )
            }
          />
        ) : displayedTracks.length === 0 ? (
          <NoFilterMatch term={filterTerm} onReset={() => setFilterTerm("")} />
        ) : (
          displayedTracks.slice(0, visible).map((track, index) => (
            <TrackRow key={`${track.id}:${index}`} track={track} index={index} showAlbum={false} showCover={false} onPlay={() => playQueue(displayedTracks, index, album.title)} />
          ))
        )}
      </CollectionTracks>
      {tracks.length > 0 && (album.release_date || album.artist_id) && (
        <footer className="mt-6 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-hairline pt-4">
          {album.release_date && (
            <p className="label-mono tabular-nums">
              {s.releasedBefore}<time dateTime={album.release_date} className="text-foreground">{releaseDateLabel(album.release_date)}</time>
            </p>
          )}
          {album.artist_id && (
            <Link href={`/artist/${album.artist_id}`} className="section-link ml-auto inline-flex min-h-11 items-center gap-1.5 whitespace-normal text-right">
              {s.moreFrom(album.artist)}
            </Link>
          )}
        </footer>
      )}
    </>
  );
}
