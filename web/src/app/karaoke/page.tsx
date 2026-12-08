"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import type { KaraokeLibraryEntry, Track } from "@/types";
import {
  fetchKaraokeLibrary,
  KARAOKE_LIBRARY_QUERY_KEY,
} from "@/lib/karaoke/library";
import { formatTime } from "@/lib/format";
import { matchesTrackFilter } from "@/app/library/_tabs/filter";
import ListFilter, { NoFilterMatch } from "@/app/library/_tabs/ListFilter";
import { useKaraokeQueueStore } from "@/store/karaokeQueue";
import { usePlayerStore, currentTrack } from "@/store/player";
import { toast } from "@/store/toast";
import { openTrackInKaraoke } from "@/hooks/useKaraokeQueueSync";
import ArtistLinks from "@/components/ArtistLinks";
import TrackMenu from "@/components/TrackMenu";
import Cover from "@/components/ui/Cover";
import EmptyState from "@/components/ui/EmptyState";
import { RowListSkeleton } from "@/components/Skeleton";
import KaraokeQueueManager from "@/components/karaoke/KaraokeQueueManager";
import {
  MicrophoneIcon,
  PlayIcon,
  RefreshIcon,
  SparklesIcon,
} from "@/components/icons";

function lyricsQualityLabel(entry: KaraokeLibraryEntry): string {
  const src = entry.lyrics_source;
  const base =
    src === "karaoke-ref-aligned" || src?.includes("ref")
      ? "Vocal-Alignment"
      : src
        ? "Vocal-ASR"
        : "Songtext";
  if (entry.word_alignment && entry.word_alignment.text_lines > 0) {
    return `${base} · ${entry.word_alignment.aligned_lines}/${entry.word_alignment.text_lines} Zeilen`;
  }
  return base;
}

function formatPreparedDate(iso: string | null): string | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return null;
  return new Intl.DateTimeFormat("de-DE", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(new Date(parsed));
}

export default function KaraokeHubPage() {
  const [filterTerm, setFilterTerm] = useState("");
  const queueItems = useKaraokeQueueStore((s) => s.items);
  const queueStatuses = useKaraokeQueueStore((s) => s.statuses);
  const enqueueReadyTracks = useKaraokeQueueStore((s) => s.enqueueReadyTracks);
  const takeTrack = useKaraokeQueueStore((s) => s.takeTrack);
  const stageTrack = usePlayerStore(currentTrack);
  const karaokeAudioOwned = usePlayerStore((s) => s.karaokeAudioOwned);

  const libraryQuery = useQuery({
    queryKey: KARAOKE_LIBRARY_QUERY_KEY,
    queryFn: ({ signal }) => fetchKaraokeLibrary(signal),
    staleTime: 30_000,
  });

  const entries = useMemo(
    () => libraryQuery.data?.tracks ?? [],
    [libraryQuery.data],
  );

  const filteredEntries = useMemo(
    () =>
      entries.filter((entry) => matchesTrackFilter(filterTerm, entry.track)),
    [entries, filterTerm],
  );

  const activeJobsCount = queueItems.filter((item) => {
    const st = queueStatuses[String(item.id)]?.status;
    return st === "preparing" || st === "queued";
  }).length;

  const handleSingTrack = (track: Track) => {
    openTrackInKaraoke(track, { openDrawer: false });
  };

  const handleSingFromQueue = (track: Track) => {
    takeTrack(String(track.id));
    openTrackInKaraoke(track, { openDrawer: false });
  };

  const handlePlayAllReady = () => {
    if (filteredEntries.length === 0) return;
    const [first, ...rest] = filteredEntries;
    if (rest.length > 0) {
      // Strictly zero backend compute: these songs are already prepared and ready.
      const added = enqueueReadyTracks(rest.map((entry) => entry.track));
      if (added > 0) {
        toast.info(
          added === 1
            ? "1 weiterer bereiter Song zur Karaoke-Queue hinzugefügt."
            : `${added} weitere bereite Songs zur Karaoke-Queue hinzugefügt.`,
        );
      }
    }
    openTrackInKaraoke(first.track, { openDrawer: false });
  };

  return (
    <div className="flex flex-col gap-6 pb-8">
      {/* Studio Header */}
      <header className="relative overflow-hidden rounded-[var(--radius-panel)] border border-hairline bg-panel/80 p-5 sm:p-6">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 -z-0 bg-[radial-gradient(85%_95%_at_10%_0%,rgb(214_255_75/0.11),transparent_60%)]"
        />
        <div className="relative z-10 flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0 max-w-2xl">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-accent/40 bg-accent/12 px-2.5 py-0.5 font-mono text-[10.5px] font-bold uppercase tracking-[0.14em] text-accent">
              <SparklesIcon width={12} height={12} aria-hidden="true" />
              Karaoke · Web Beta
            </span>
            <h1 className="page-title mt-2.5">Karaoke-Studio</h1>
            <p className="mt-1.5 text-sm leading-relaxed text-muted">
              Starte bereits vorbereitete Songs direkt mit getrennten Stems,
              Wort-Synchronisation und Live-Tonhöhe — oder reihe neue Titel gezielt
              auf Anfrage für den Hintergrund ein.
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted">
              <span className="rounded-full border border-hairline bg-background/60 px-2.5 py-0.5 tabular-nums text-foreground">
                {entries.length} {entries.length === 1 ? "Song bereit" : "Songs bereit"}
              </span>
              {activeJobsCount > 0 && (
                <span className="rounded-full border border-accent/35 bg-accent/10 px-2.5 py-0.5 tabular-nums text-accent">
                  {activeJobsCount} in Vorbereitung
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {filteredEntries.length > 0 && (
              <button
                type="button"
                onClick={handlePlayAllReady}
                className="action-primary min-h-11 gap-2 px-5 text-sm"
              >
                <PlayIcon width={16} height={16} />
                Alle im Karaoke spielen
              </button>
            )}
            <button
              type="button"
              onClick={() => void libraryQuery.refetch()}
              disabled={libraryQuery.isFetching}
              aria-label="Bereite Karaoke-Songs aktualisieren"
              title="Aktualisieren"
              className="action-secondary min-h-11 gap-1.5 px-3.5 text-xs"
            >
              <RefreshIcon
                width={15}
                height={15}
                className={libraryQuery.isFetching ? "animate-spin" : undefined}
              />
              Aktualisieren
            </button>
          </div>
        </div>
      </header>

      {/* Main 2-Column Hub: Ready Karaoke Playlist + Background On-Demand Queue */}
      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,1.45fr)_minmax(22rem,0.95fr)]">
        {/* Section A: Ready Karaoke Playlist */}
        <section
          aria-labelledby="karaoke-ready-heading"
          className="flex min-w-0 flex-col gap-4 rounded-[var(--radius-panel)] border border-hairline bg-panel/60 p-4 sm:p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-baseline gap-2.5">
              <h2
                id="karaoke-ready-heading"
                className="font-display text-lg font-bold tracking-tight"
              >
                Bereite Karaoke-Songs
              </h2>
              <span className="label-mono tabular-nums text-subtle">
                {filterTerm.trim()
                  ? `${filteredEntries.length} / ${entries.length}`
                  : entries.length}
              </span>
            </div>
            {entries.length > 0 && (
              <ListFilter
                label="Bereite Karaoke-Songs filtern"
                placeholder="Nach Titel oder Interpret filtern…"
                value={filterTerm}
                onChange={setFilterTerm}
                className="w-full sm:w-72"
              />
            )}
          </div>

          {libraryQuery.isPending && entries.length === 0 ? (
            <RowListSkeleton count={6} />
          ) : libraryQuery.isError ? (
            <div role="alert" className="error-panel flex flex-col gap-3">
              <div>
                <p className="label-mono text-danger">Fehler beim Laden</p>
                <p className="mt-1 text-sm font-medium [overflow-wrap:anywhere]">
                  {libraryQuery.error instanceof Error
                    ? libraryQuery.error.message
                    : "Bereite Karaoke-Songs konnten nicht geladen werden."}
                </p>
              </div>
              <div>
                <button
                  type="button"
                  onClick={() => void libraryQuery.refetch()}
                  className="action-secondary min-h-9 px-3.5 text-xs"
                >
                  Erneut versuchen
                </button>
              </div>
            </div>
          ) : entries.length === 0 ? (
            <EmptyState
              icon={<MicrophoneIcon width={24} height={24} />}
              title="Noch keine Karaoke-Songs vorbereitet"
            >
              Suche rechts nach einem Song oder Interpreten und klicke auf{" "}
              <strong className="text-foreground">+ Einreihen</strong> — oder wähle
              im Song-Menü eines beliebigen Titels{" "}
              <strong className="text-foreground">„Für Karaoke vorbereiten“</strong>.
            </EmptyState>
          ) : filteredEntries.length === 0 ? (
            <NoFilterMatch term={filterTerm} onReset={() => setFilterTerm("")} />
          ) : (
            <ul className="flex flex-col divide-y divide-hairline">
              {filteredEntries.map((entry) => {
                const { track } = entry;
                const durationSec =
                  track.duration_sec > 0
                    ? track.duration_sec
                    : Math.round(entry.duration_s ?? 0);
                const preparedLabel = formatPreparedDate(entry.prepared_at);

                return (
                  <li
                    key={String(track.id)}
                    className="group flex flex-wrap items-center gap-3 py-3 first:pt-1 last:pb-1 sm:flex-nowrap"
                  >
                    <button
                      type="button"
                      onClick={() => handleSingTrack(track)}
                      aria-label={`${track.title} im Karaoke singen`}
                      className="group/cover relative shrink-0 overflow-hidden rounded-md"
                    >
                      <Cover src={track.cover} className="h-12 w-12 rounded-md" />
                      <span className="absolute inset-0 grid place-items-center bg-black/55 text-accent opacity-0 transition-opacity group-hover/cover:opacity-100 group-focus-visible/cover:opacity-100">
                        <MicrophoneIcon width={18} height={18} />
                      </span>
                    </button>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        {track.album_id ? (
                          <Link
                            href={`/album/${track.album_id}`}
                            className="truncate text-[0.9375rem] font-semibold leading-snug text-foreground hover:underline"
                          >
                            {track.title}
                          </Link>
                        ) : (
                          <span className="truncate text-[0.9375rem] font-semibold leading-snug text-foreground">
                            {track.title}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted">
                        <ArtistLinks
                          track={track}
                          className="truncate"
                          linkClassName="hover:text-foreground hover:underline"
                        />
                        {durationSec > 0 && (
                          <span className="shrink-0 font-mono text-[11px] tabular-nums text-subtle before:mr-1.5 before:content-['·']">
                            {formatTime(durationSec)}
                          </span>
                        )}
                      </div>

                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 font-mono text-[10.5px]">
                        <span className="rounded-full border border-success/35 bg-success/10 px-2 py-0.5 text-success">
                          {lyricsQualityLabel(entry)}
                        </span>
                        {entry.pitch_summary && entry.pitch_summary.note_count > 0 && (
                          <span className="rounded-full border border-hairline bg-white/[0.04] px-2 py-0.5 tabular-nums text-muted">
                            {entry.pitch_summary.note_count} Noten
                          </span>
                        )}
                        {entry.pitch_summary && entry.pitch_summary.golden_count > 0 && (
                          <span className="rounded-full border border-[#ffd166]/40 bg-[#ffd166]/10 px-2 py-0.5 tabular-nums text-[#ffd166]">
                            ★ {entry.pitch_summary.golden_count} Gold
                          </span>
                        )}
                        {preparedLabel && (
                          <span className="hidden text-subtle sm:inline">
                            · {preparedLabel}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="ml-auto flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleSingTrack(track)}
                        className="action-primary min-h-9 gap-1.5 px-3.5 text-xs"
                      >
                        <MicrophoneIcon width={14} height={14} />
                        Im Karaoke singen
                      </button>
                      <TrackMenu track={track} />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Section B: Embedded On-Demand Background Queue & Song/Artist Search */}
        <section
          aria-label="Hintergrund-Queue und Karaoke-Suche"
          className="min-w-0 xl:sticky xl:top-20"
        >
          <KaraokeQueueManager
            embedded
            activeStageTrackId={karaokeAudioOwned && stageTrack ? String(stageTrack.id) : null}
            onSelectTrack={handleSingFromQueue}
          />
        </section>
      </div>
    </div>
  );
}
