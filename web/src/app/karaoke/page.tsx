"use client";

import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Track } from "@/types";
import {
  fetchKaraokeLibrary,
  formatKaraokeStorageBytes,
  KARAOKE_LIBRARY_QUERY_KEY,
} from "@/lib/karaoke/library";
import { trackArtistLabel } from "@/lib/trackArtists";
import { useKaraokeQueueStore } from "@/store/karaokeQueue";
import { useStrings } from "@/hooks/useStrings";
import Cover from "@/components/ui/Cover";
import EmptyState from "@/components/ui/EmptyState";
import QueryError from "@/components/ui/QueryError";
import { RowListSkeleton } from "@/components/Skeleton";
import KaraokeQueueManager from "@/components/karaoke/KaraokeQueueManager";
import KaraokeQueueImport from "@/components/karaoke/KaraokeQueueImport";
import KaraokeFullscreenStage from "@/components/karaoke/KaraokeFullscreenStage";
import { MicrophoneIcon, PlusIcon, QueueIcon, RefreshIcon } from "@/components/icons";
import Songbook from "./Songbook";
import { songbookStrings } from "./songbookStrings";
import styles from "./studio.module.css";

export default function KaraokeHubPage() {
  const s = useStrings(songbookStrings);
  const [composerOpen, setComposerOpen] = useState(false);
  const switchAnchor = useRef<HTMLDivElement>(null);
  const queueItems = useKaraokeQueueStore((s) => s.items);
  const statuses = useKaraokeQueueStore((s) => s.statuses);
  const streamError = useKaraokeQueueStore((s) => s.streamError);
  const stageTrack = useKaraokeQueueStore((s) => s.stageTrack);
  const openStage = useKaraokeQueueStore((s) => s.openStage);
  const takeTrack = useKaraokeQueueStore((s) => s.takeTrack);
  const library = useQuery({
    queryKey: KARAOKE_LIBRARY_QUERY_KEY,
    queryFn: ({ signal }) => fetchKaraokeLibrary(signal),
    staleTime: 30_000,
  });

  // Live jobs can supersede an earlier cached manifest, in particular during re-preparation.
  const entries = useMemo(
    () => library.data?.tracks.filter(({ track }) => {
      const current = statuses[String(track.id)];
      return !current || current.status === "ready";
    }),
    [library.data, statuses],
  );
  const queuePositions = useMemo(
    () => new Map(queueItems.map((track, index) => [String(track.id), index + 1])),
    [queueItems],
  );
  const readyIds = new Set(entries?.map(({ track }) => String(track.id)));
  const next = queueItems.find((item) => readyIds.has(String(item.id)));
  const activeJobs = queueItems.filter((item) => {
    const status = statuses[String(item.id)]?.status;
    return status === "preparing" || status === "queued";
  }).length;

  function selectSong(track: Track) {
    // All launch paths consume this track exactly once, including the first song of a set.
    if (queuePositions.has(String(track.id))) takeTrack(String(track.id));
    openStage(track, { openDrawer: false });
  }

  function showComposer(open: boolean) {
    setComposerOpen(open);
    switchAnchor.current?.scrollIntoView({ block: "nearest" });
  }

  return (
    <>
      <div className={styles.studio}>
        <header className={styles.heading}>
          <div className="min-w-0">
            <h1>{s.title}</h1>
            <Link href="/karaoke/party" className="action-secondary mt-3 min-h-10 gap-2 px-4 text-sm">
              <MicrophoneIcon width={16} height={16} aria-hidden />{s.karaokeJam}
            </Link>
            <div className={styles.stats}>
              {library.isSuccess && entries && (
                <>
                  <span>{s.songsReady(entries.length)}</span>
                  {entries.length > 0 && entries.every((entry) => entry.storage_bytes != null) && (
                    <span>{formatKaraokeStorageBytes(entries.reduce((sum, entry) => sum + entry.storage_bytes!, 0))}</span>
                  )}
                </>
              )}
              {activeJobs > 0 && <span className="text-accent">{s.inPreparation(activeJobs)}</span>}
            </div>
          </div>
          {library.isSuccess && next && (
            <button type="button" className={styles.next} onClick={() => selectSong(next)}>
              <Cover src={next.cover} className="h-12 w-12 rounded-md" />
              <span className="min-w-0 flex-1">
                <span className={styles.nextLabel}>{s.singNext}</span>
                <span className="block truncate text-base font-semibold">{next.title}</span>
                <span className="block truncate text-xs text-muted">{trackArtistLabel(next)}</span>
              </span>
              <span className={styles.mic}><MicrophoneIcon width={20} height={20} aria-hidden /></span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void library.refetch()}
            disabled={library.isFetching}
            aria-label={s.reloadLabel}
            title={s.reload}
            className={`action-icon ${styles.reload}`}
          >
            <RefreshIcon width={17} height={17} className={library.isFetching ? "animate-spin" : undefined} aria-hidden />
          </button>
        </header>

        <KaraokeQueueImport />
        <div ref={switchAnchor} className={styles.anchor} />
        <div role="group" aria-label={s.view} className={styles.switch}>
          <button type="button" aria-controls="karaoke-library" aria-pressed={!composerOpen} onClick={() => showComposer(false)}>
            <MicrophoneIcon width={16} height={16} aria-hidden />
            {s.sing}
          </button>
          <button type="button" aria-controls="karaoke-composer" aria-pressed={composerOpen} onClick={() => showComposer(true)}>
            <QueueIcon width={16} height={16} aria-hidden />
            {s.queue}{queueItems.length > 0 && ` · ${queueItems.length}`}
          </button>
        </div>

        <div className={styles.columns} data-composer={composerOpen}>
          <section id="karaoke-library" aria-label={s.readySongs} className={styles.library}>
            {streamError && (
              <div role="alert" className={`error-panel ${styles.streamError}`}>
                <p className="break-words">{streamError}</p>
                <button type="button" className="mt-2 underline" onClick={() => showComposer(true)}>{s.openQueue}</button>
              </div>
            )}
            {library.isPending ? (
              <RowListSkeleton count={6} />
            ) : library.isError ? (
              <QueryError label={s.librarySource} query={library} />
            ) : entries && entries.length > 0 ? (
              <Songbook entries={entries} queuePositions={queuePositions} onSing={selectSong} />
            ) : (
              <EmptyState
                icon={<MicrophoneIcon width={24} height={24} />}
                title={activeJobs > 0 ? s.emptyPreparing : s.empty}
              >
                {s.emptyHint}
              </EmptyState>
            )}
            <button type="button" className={`action-secondary ${styles.prepare}`} onClick={() => showComposer(true)}>
              <PlusIcon width={17} height={17} aria-hidden /> {s.prepareSongs}
            </button>
          </section>

          <section id="karaoke-composer" aria-label={s.composer} className={styles.composer}>
            <KaraokeQueueManager
              embedded
              activeStageTrackId={stageTrack ? String(stageTrack.id) : null}
              onSelectTrack={selectSong}
            />
          </section>
        </div>
      </div>
      <KaraokeFullscreenStage />
    </>
  );
}
