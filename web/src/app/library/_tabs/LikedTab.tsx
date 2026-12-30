"use client";

import Link from "next/link";
import QueryState, { type StatefulQuery } from "@/components/browse/QueryState";
import EmptyState from "@/components/ui/EmptyState";
import { RowListSkeleton } from "@/components/Skeleton";
import { DownloadIcon, DownloadedIcon, HeartIcon, RadioIcon, SpinnerIcon } from "@/components/icons";
import { collectionStrings } from "@/app/playlist/_components/collectionStrings";
import { usePlaylistOffline } from "@/app/playlist/_components/usePlaylistOffline";
import OfflineDownloadNotice from "@/app/playlist/_components/OfflineDownloadNotice";
import { useStrings } from "@/hooks/useStrings";
import { playlistStrings } from "@/lib/playlistStrings";
import type { Track } from "@/types";
import { libraryStrings } from "../libraryStrings";
import TabHeader from "./TabHeader";
import TrackCollection from "./TrackCollection";

function LikedRadioButton({ tracks }: { tracks: Track[] }) {
  const s = useStrings(libraryStrings).liked;
  if (tracks.length === 0) return null;
  return (
    <Link href="/radio/liked" className="action-secondary min-h-9 gap-1.5 px-3 text-xs">
      <RadioIcon aria-hidden="true" width={15} height={15} />
      {s.radio}
    </Link>
  );
}

function LikedOfflineButton({ offline }: { offline: ReturnType<typeof usePlaylistOffline> }) {
  const s = useStrings(libraryStrings).liked;
  const states = useStrings(collectionStrings).offline;
  const { buttonRef } = offline;
  const label =
    offline.pending === "remove"
      ? states.removing
      : offline.pending === "download"
        ? states.downloading
        : offline.downloaded
          ? states.remove
          : states.makeAvailable;
  return (
    <div className="flex items-center gap-2">
      {offline.progress && (
        <span role="status" className="text-xs tabular-nums text-muted">
          {offline.progress.done}/{offline.progress.total}
        </span>
      )}
      <button
        ref={buttonRef}
        type="button"
        onClick={() => void offline.toggle()}
        disabled={offline.pending !== null}
        aria-pressed={offline.downloaded}
        aria-busy={offline.pending !== null}
        aria-label={label}
        title={label}
        className="action-secondary min-h-9 px-3 text-xs"
      >
        {offline.pending ? (
          <SpinnerIcon width={15} height={15} className="animate-spin" />
        ) : offline.downloaded ? (
          <DownloadedIcon width={15} height={15} className="text-success" />
        ) : (
          <DownloadIcon width={16} height={16} />
        )}
        {offline.downloaded ? s.saved : s.save}
      </button>
    </div>
  );
}

export default function LikedTab({ query }: { query: StatefulQuery<Track[]> }) {
  const s = useStrings(libraryStrings);
  const tracks = query.data ?? [];
  const offline = usePlaylistOffline("liked", s.likedSongs, tracks, { kind: "liked" });
  return (
    <section aria-labelledby="liked-heading">
      <TabHeader id="liked-heading" title={s.likedSongs} meta={query.data ? playlistStrings.tracks(query.data.length) : undefined}>
        <div className="flex flex-wrap items-center gap-2">
          <LikedRadioButton tracks={tracks} />
          {offline.supported && tracks.length > 0 && <LikedOfflineButton offline={offline} />}
        </div>
      </TabHeader>
      <OfflineDownloadNotice offline={offline} />
      <QueryState
        query={query}
        label={s.liked.label}
        skeleton={<RowListSkeleton />}
        empty={
          <EmptyState
            icon={<HeartIcon width={24} height={24} />}
            title={s.liked.empty}
            action={
              <Link href="/search" className="action-secondary">
                {s.liked.find}
              </Link>
            }
          >
            {s.liked.emptyBody}
          </EmptyState>
        }
      >
        {(items) => <TrackCollection tracks={items} context={s.likedSongs} filterLabel={s.liked.search} sortable />}
      </QueryState>
    </section>
  );
}
