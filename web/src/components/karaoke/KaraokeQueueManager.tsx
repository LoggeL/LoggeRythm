"use client";

import { useEffect, useRef, useState } from "react";
import type { ArtistSummary, KaraokeStatusResponse, Track } from "@/types";
import { api } from "@/lib/api";
import { formatTime } from "@/lib/format";
import { trackArtistLabel } from "@/lib/trackArtists";
import {
  KARAOKE_QUEUE_MAX_ITEMS,
  useKaraokeQueueStore,
} from "@/store/karaokeQueue";
import { toast } from "@/store/toast";
import Avatar from "@/components/Avatar";
import Cover from "@/components/ui/Cover";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  CloseIcon,
  MicrophoneIcon,
  PlayIcon,
  PlusIcon,
  QueueIcon,
  RefreshIcon,
  SearchIcon,
  SpinnerIcon,
  TrashIcon,
} from "@/components/icons";
import styles from "./karaoke.module.css";

const SEARCH_DEBOUNCE_MS = 300;
const SEARCH_TRACK_LIMIT = 6;
const SEARCH_ARTIST_LIMIT = 6;
const ARTIST_TOP_TRACK_LIMIT = 10;

export interface KaraokeQueueManagerProps {
  /** Active stage track ID so removing it from queue never cancels live stage compute. */
  activeStageTrackId?: string | null;
  /** Called when the user clicks "Jetzt singen" on a queued track. */
  onSelectTrack: (track: Track) => void;
  /** Optional close handler (shown in slide-over drawer mode; omitted when embedded on /karaoke). */
  onClose?: () => void;
  /** True when embedded inline inside `/karaoke` rather than the slide-over drawer. */
  embedded?: boolean;
  /** Active flag (false skips search network requests when drawer is closed). */
  active?: boolean;
}

interface CombinedSearchState {
  query: string;
  tracks: Track[];
  artists: ArtistSummary[];
  error: string | null;
}

interface ArtistTopState {
  artistId: string;
  tracks: Track[];
  error: string | null;
}

function formatShortEta(etaSec: number | null): string | null {
  if (etaSec === null || !Number.isFinite(etaSec) || etaSec < 0) return null;
  if (etaSec < 1) return "gleich fertig";
  return `ca. ${formatTime(Math.ceil(etaSec))}`;
}

function errorMessage(cause: unknown, fallback: string): string {
  if (cause instanceof Error && cause.message.trim()) return cause.message;
  return fallback;
}

/**
 * Shared personal On-Demand Karaoke Queue manager used in BOTH:
 * - `KaraokeQueueDrawer` (slide-over inside `KaraokeStage`)
 * - `/karaoke` dedicated Karaoke Hub page
 *
 * Includes parallel Song + Artist search with inline artist top-tracks drill-down
 * so users can search an artist (e.g. "Peter Fox", "Linkin Park") and queue
 * multiple songs on demand in 1 click each.
 */
export default function KaraokeQueueManager({
  activeStageTrackId = null,
  onSelectTrack,
  onClose,
  embedded = false,
  active = true,
}: KaraokeQueueManagerProps) {
  const items = useKaraokeQueueStore((s) => s.items);
  const statuses = useKaraokeQueueStore((s) => s.statuses);
  const readyIds = useKaraokeQueueStore((s) => s.readyIds);
  const queuedTrackIds = useKaraokeQueueStore((s) => s.queuedTrackIds);
  const streamError = useKaraokeQueueStore((s) => s.streamError);
  const enqueue = useKaraokeQueueStore((s) => s.enqueue);
  const remove = useKaraokeQueueStore((s) => s.remove);
  const move = useKaraokeQueueStore((s) => s.move);
  const clear = useKaraokeQueueStore((s) => s.clear);
  const loadReadyIds = useKaraokeQueueStore((s) => s.loadReadyIds);
  const syncStatuses = useKaraokeQueueStore((s) => s.syncStatuses);
  const reconnectStream = useKaraokeQueueStore((s) => s.reconnectStream);

  const [query, setQuery] = useState("");
  const [searchState, setSearchState] = useState<CombinedSearchState | null>(null);
  const [selectedArtist, setSelectedArtist] = useState<ArtistSummary | null>(null);
  const [artistTopState, setArtistTopState] = useState<ArtistTopState | null>(null);
  const [enqueuingId, setEnqueuingId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);

  const searchInputRef = useRef<HTMLInputElement>(null);

  const trimmed = query.trim();

  // Debounced parallel track + artist search.
  useEffect(() => {
    if (!active || trimmed.length < 2) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      Promise.allSettled([
        api.search(trimmed, "track", controller.signal),
        api.searchArtists(trimmed, controller.signal),
      ]).then(([tracksRes, artistsRes]) => {
        if (controller.signal.aborted) return;
        const tracks =
          tracksRes.status === "fulfilled"
            ? tracksRes.value.slice(0, SEARCH_TRACK_LIMIT)
            : [];
        const artists =
          artistsRes.status === "fulfilled"
            ? artistsRes.value.slice(0, SEARCH_ARTIST_LIMIT)
            : [];
        const errors: string[] = [];
        if (tracksRes.status === "rejected") {
          errors.push(errorMessage(tracksRes.reason, "Titel-Suche fehlgeschlagen."));
        }
        if (artistsRes.status === "rejected") {
          errors.push(errorMessage(artistsRes.reason, "Interpreten-Suche fehlgeschlagen."));
        }
        setSearchState({
          query: trimmed,
          tracks,
          artists,
          error: errors.length > 0 ? errors.join(" · ") : null,
        });
      });
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [active, trimmed]);

  // Fetch inline top tracks whenever the user clicks an artist chip.
  const selectedArtistId = selectedArtist ? String(selectedArtist.id) : null;
  useEffect(() => {
    if (!active || !selectedArtistId) return;
    const controller = new AbortController();
    api
      .artistTop(selectedArtistId, controller.signal)
      .then((tracks) => {
        if (controller.signal.aborted) return;
        setArtistTopState({
          artistId: selectedArtistId,
          tracks: tracks.slice(0, ARTIST_TOP_TRACK_LIMIT),
          error: null,
        });
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setArtistTopState({
          artistId: selectedArtistId,
          tracks: [],
          error: errorMessage(cause, "Top-Songs des Interpreten konnten nicht geladen werden."),
        });
      });

    return () => {
      controller.abort();
    };
  }, [active, selectedArtistId]);

  const isSearching =
    trimmed.length >= 2 &&
    selectedArtist === null &&
    (searchState === null || searchState.query !== trimmed);
  const searchTracks =
    trimmed.length >= 2 && searchState?.query === trimmed ? searchState.tracks : [];
  const searchArtists =
    trimmed.length >= 2 && searchState?.query === trimmed ? searchState.artists : [];
  const searchError =
    trimmed.length >= 2 && searchState?.query === trimmed ? searchState.error : null;

  const isLoadingArtistTop =
    selectedArtistId !== null &&
    (artistTopState === null || artistTopState.artistId !== selectedArtistId);
  const artistTopTracks =
    selectedArtistId !== null && artistTopState?.artistId === selectedArtistId
      ? artistTopState.tracks
      : [];
  const artistTopError =
    selectedArtistId !== null && artistTopState?.artistId === selectedArtistId
      ? artistTopState.error
      : null;

  const queuedIdSet = new Set(items.map((item) => String(item.id)));

  const handleEnqueueTrack = async (track: Track, force = false) => {
    const id = String(track.id);
    setEnqueuingId(id);
    try {
      const status = await enqueue(track, { force });
      if (status.status === "ready") {
        toast.success(`„${track.title}“ ist bereit und in der Karaoke-Queue.`);
      } else {
        toast.info(`„${track.title}“ wird für Karaoke vorbereitet…`);
      }
    } catch {
      // `enqueue` already surfaced the exact error via `toast.error` & `streamError`.
    } finally {
      setEnqueuingId((current) => (current === id ? null : current));
    }
  };

  const handleRemoveTrack = async (trackId: string) => {
    setRemovingId(trackId);
    try {
      await remove(trackId, activeStageTrackId);
    } catch {
      // `remove` already surfaced any cancellation/reorder error via toast & `streamError`.
    } finally {
      setRemovingId((current) => (current === trackId ? null : current));
    }
  };

  const handleClearQueue = async () => {
    setClearing(true);
    try {
      await clear(activeStageTrackId);
    } catch {
      // `clear` already surfaced any cancellation errors loudly.
    } finally {
      setClearing(false);
    }
  };

  const handleReconnect = async () => {
    setReconnecting(true);
    try {
      reconnectStream();
      await loadReadyIds();
      if (useKaraokeQueueStore.getState().items.length > 0) {
        await syncStatuses();
      }
    } catch {
      // Store already updates `streamError` loudly.
    } finally {
      setReconnecting(false);
    }
  };

  const renderSearchTrackRow = (result: Track) => {
    const id = String(result.id);
    const alreadyQueued = queuedIdSet.has(id);
    const isReady = Boolean(readyIds[id]);
    const busy = enqueuingId === id;
    return (
      <li key={id} className={styles.searchResultRow}>
        <Cover src={result.cover} className="h-9 w-9 shrink-0 rounded-md" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-xs font-semibold text-foreground">
              {result.title}
            </span>
            {isReady && (
              <span
                className="shrink-0 font-mono text-[10px] font-bold uppercase tracking-wider text-accent"
                title="Bereits für Karaoke vorbereitet"
              >
                Bereit
              </span>
            )}
          </div>
          <p className="truncate text-[11px] text-muted">
            {trackArtistLabel(result)} · {formatTime(result.duration_sec)}
          </p>
        </div>
        {alreadyQueued ? (
          <span className={`${styles.queuePill} ${styles.queuePillReady}`}>
            <CheckIcon width={11} height={11} />
            Eingereiht
          </span>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleEnqueueTrack(result, false)}
            className={styles.enqueueBtn}
          >
            {busy ? (
              <SpinnerIcon width={12} height={12} className="animate-spin" />
            ) : (
              <PlusIcon width={12} height={12} />
            )}
            Einreihen
          </button>
        )}
      </li>
    );
  };

  const renderStatusMeta = (
    track: Track,
    status: KaraokeStatusResponse | undefined,
    index: number,
  ) => {
    const id = String(track.id);
    const isReady = status?.status === "ready" || (!status && Boolean(readyIds[id]));
    if (isReady) {
      return (
        <span className={`${styles.queuePill} ${styles.queuePillReady}`}>
          <CheckIcon width={11} height={11} />
          Bereit
        </span>
      );
    }

    if (status?.status === "preparing") {
      const pct = Math.max(0, Math.min(100, Math.round((status.progress || 0) * 100)));
      const eta = formatShortEta(status.eta_s);
      return (
        <div className={styles.queueProgressBlock}>
          <div className={styles.queueProgressMeta}>
            <span className={`${styles.queuePill} ${styles.queuePillPreparing}`}>
              <SpinnerIcon width={11} height={11} className="animate-spin" />
              Bereitet vor · {pct} %
            </span>
            {eta && <span className="font-mono text-[11px] text-muted">{eta}</span>}
          </div>
          <div
            className={styles.queueMiniTrack}
            role="progressbar"
            aria-valuenow={pct}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className={styles.queueMiniBar}
              style={{ width: `${Math.max(5, pct)}%` }}
            />
          </div>
        </div>
      );
    }

    if (status?.status === "queued") {
      const serverPos =
        status.queue_position ??
        (() => {
          const idx = queuedTrackIds.indexOf(id);
          return idx >= 0 ? idx + 1 : index + 1;
        })();
      return (
        <span className={`${styles.queuePill} ${styles.queuePillQueued}`}>
          Wartet (#{serverPos})
        </span>
      );
    }

    if (status?.status === "failed") {
      return (
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={`${styles.queuePill} ${styles.queuePillFailed}`}
              title={status.error || "Vorbereitung fehlgeschlagen"}
            >
              Fehler
            </span>
            <button
              type="button"
              disabled={enqueuingId === id}
              onClick={() => void handleEnqueueTrack(track, true)}
              className={styles.queueInlineRetry}
            >
              <RefreshIcon width={11} height={11} />
              Erneut versuchen
            </button>
          </div>
          {status.error && (
            <p className="text-[11px] leading-snug text-danger/90 [overflow-wrap:anywhere]">
              {status.error}
            </p>
          )}
        </div>
      );
    }

    return (
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={styles.queuePill}>Nicht gestartet</span>
        <button
          type="button"
          disabled={enqueuingId === id}
          onClick={() => void handleEnqueueTrack(track, false)}
          className={styles.queueInlineRetry}
        >
          <PlayIcon width={10} height={10} />
          Vorbereiten
        </button>
      </div>
    );
  };

  return (
    <div className={embedded ? styles.embeddedQueueCard : styles.drawerPanel}>
      <div className={styles.drawerHeader}>
        <div className="flex min-w-0 items-center gap-2">
          <QueueIcon width={17} height={17} className="shrink-0 text-accent" />
          <h2 className="font-display truncate text-base font-bold">
            {embedded ? "Hintergrund-Queue & Vorbereitung" : "Karaoke-Warteschlange"}
          </h2>
          <span className={styles.queueCountPill}>
            {items.length}/{KARAOKE_QUEUE_MAX_ITEMS}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {items.length > 0 && (
            <button
              type="button"
              disabled={clearing}
              onClick={() => void handleClearQueue()}
              className={styles.drawerGhostBtn}
              title="Alle Songs aus der Karaoke-Warteschlange entfernen und ausstehende Jobs abbrechen"
            >
              {clearing ? (
                <SpinnerIcon width={13} height={13} className="animate-spin" />
              ) : (
                <TrashIcon width={13} height={13} />
              )}
              Leeren
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Karaoke-Warteschlange schließen"
              className={styles.drawerIconBtn}
            >
              <CloseIcon width={16} height={16} />
            </button>
          )}
        </div>
      </div>

      {/* Loud SSE / Queue error banner */}
      {streamError && (
        <div role="alert" className={styles.drawerError}>
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            {streamError}
          </span>
          <button
            type="button"
            disabled={reconnecting}
            onClick={() => void handleReconnect()}
            className="shrink-0 rounded-md border border-danger/40 px-2 py-1 text-[11px] font-semibold text-foreground hover:bg-danger/20"
          >
            {reconnecting ? "Verbindet…" : "Erneut laden"}
          </button>
        </div>
      )}

      {/* Inline Song & Artist Quick-Search to enqueue on demand */}
      <div className={styles.drawerSearchSection}>
        <div className={styles.drawerSearchBox}>
          <SearchIcon width={15} height={15} className="shrink-0 text-muted" />
          <input
            ref={searchInputRef}
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              if (selectedArtist !== null) setSelectedArtist(null);
            }}
            placeholder="Song oder Interpret suchen & einreihen…"
            aria-label="Song oder Interpret für Karaoke suchen und einreihen"
            className={styles.drawerSearchInput}
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setSelectedArtist(null);
                searchInputRef.current?.focus();
              }}
              aria-label="Suche leeren"
              className="text-muted hover:text-foreground"
            >
              <CloseIcon width={14} height={14} />
            </button>
          )}
        </div>

        {(trimmed.length >= 2 || selectedArtist !== null) && (
          <div className={styles.drawerSearchResults}>
            {selectedArtist ? (
              <div className="flex flex-col gap-1.5">
                <div className={styles.artistDrillHeader}>
                  <button
                    type="button"
                    onClick={() => setSelectedArtist(null)}
                    className={styles.artistBackBtn}
                  >
                    <ChevronLeftIcon width={13} height={13} />
                    Alle Ergebnisse
                  </button>
                  <div className="flex min-w-0 items-center gap-1.5">
                    <Avatar
                      src={selectedArtist.picture}
                      name={selectedArtist.name}
                      size={20}
                    />
                    <span className="truncate text-xs font-semibold text-foreground">
                      {selectedArtist.name}
                    </span>
                  </div>
                </div>

                {isLoadingArtistTop && (
                  <div className="flex items-center gap-2 px-2.5 py-2 text-xs text-muted">
                    <SpinnerIcon width={14} height={14} className="animate-spin text-accent" />
                    Top-Songs von {selectedArtist.name} werden geladen…
                  </div>
                )}
                {artistTopError && (
                  <p role="alert" className="px-2.5 py-2 text-xs text-danger">
                    {artistTopError}
                  </p>
                )}
                {!isLoadingArtistTop && !artistTopError && artistTopTracks.length === 0 && (
                  <p className="px-2.5 py-2 text-xs text-muted">
                    Keine Top-Songs für {selectedArtist.name} gefunden.
                  </p>
                )}
                {!isLoadingArtistTop && !artistTopError && artistTopTracks.length > 0 && (
                  <ul className="flex flex-col gap-1">
                    {artistTopTracks.map(renderSearchTrackRow)}
                  </ul>
                )}
              </div>
            ) : (
              <>
                {isSearching && (
                  <div className="flex items-center gap-2 px-2.5 py-2 text-xs text-muted">
                    <SpinnerIcon width={14} height={14} className="animate-spin text-accent" />
                    Suche nach „{trimmed}“…
                  </div>
                )}
                {searchError && (
                  <p role="alert" className="px-2.5 py-2 text-xs text-danger">
                    {searchError}
                  </p>
                )}
                {!isSearching &&
                  !searchError &&
                  searchArtists.length === 0 &&
                  searchTracks.length === 0 && (
                    <p className="px-2.5 py-2 text-xs text-muted">
                      Keine passenden Songs oder Interpreten für „{trimmed}“ gefunden.
                    </p>
                  )}

                {!isSearching && searchArtists.length > 0 && (
                  <div className={styles.artistChipSection}>
                    <p className={styles.artistChipLabel}>Interpreten</p>
                    <div className={styles.artistChipRow}>
                      {searchArtists.map((artist) => (
                        <button
                          key={String(artist.id)}
                          type="button"
                          onClick={() => setSelectedArtist(artist)}
                          className={styles.artistChip}
                          title={`Top-Songs von ${artist.name} anzeigen`}
                        >
                          <Avatar
                            src={artist.picture}
                            name={artist.name}
                            size={20}
                          />
                          <span className="max-w-[9rem] truncate">{artist.name}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {!isSearching && searchTracks.length > 0 && (
                  <ul className="flex flex-col gap-1">
                    {searchTracks.map(renderSearchTrackRow)}
                  </ul>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Ordered Personal Karaoke Queue */}
      <div className={styles.drawerBody}>
        {items.length === 0 ? (
          <div className={styles.drawerEmpty}>
            <span className={styles.drawerEmptyIcon}>
              <MicrophoneIcon width={22} height={22} />
            </span>
            <p className="text-sm font-semibold text-foreground">
              Deine Karaoke-Warteschlange ist leer
            </p>
            <p className="max-w-[20rem] text-xs leading-relaxed text-muted">
              Songs werden erst auf Anfrage vorbereitet, um Rechenleistung zu sparen.
              Suche oben nach einem Song oder Interpreten oder nutze „Für Karaoke
              vorbereiten“ im Song-Menü.
            </p>
          </div>
        ) : (
          <ol className="flex flex-col gap-2">
            {items.map((item, idx) => {
              const id = String(item.id);
              const status = statuses[id];
              const isReady =
                status?.status === "ready" || (!status && Boolean(readyIds[id]));
              const isCurrentStage =
                activeStageTrackId !== null && id === String(activeStageTrackId);
              const willCancel =
                status?.status === "queued" ||
                (status?.status === "preparing" && !isCurrentStage);
              const busyRemove = removingId === id;

              return (
                <li
                  key={id}
                  data-current={isCurrentStage ? "true" : undefined}
                  className={styles.queueRow}
                >
                  <span className={styles.queuePos}>#{idx + 1}</span>
                  <Cover
                    src={item.cover}
                    className="h-11 w-11 shrink-0 rounded-md"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-foreground">
                      {item.title}
                    </p>
                    <p className="truncate text-xs text-muted">
                      {trackArtistLabel(item)}
                    </p>
                    <div className="mt-1">
                      {renderStatusMeta(item, status, idx)}
                    </div>
                  </div>

                  <div className={styles.queueRowActions}>
                    <button
                      type="button"
                      onClick={() => onSelectTrack(item)}
                      className={
                        isReady ? styles.singNowBtnReady : styles.singNowBtn
                      }
                      title={
                        isReady
                          ? `„${item.title}“ jetzt im Karaoke singen`
                          : `„${item.title}“ auf der Karaoke-Bühne öffnen`
                      }
                    >
                      <PlayIcon width={12} height={12} />
                      Jetzt singen
                    </button>

                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => void move(idx, idx - 1).catch(() => {})}
                        aria-label={`${item.title} nach oben verschieben`}
                        title="Nach oben"
                        className={styles.drawerIconBtn}
                      >
                        <ChevronDownIcon width={14} height={14} className="rotate-180" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === items.length - 1}
                        onClick={() => void move(idx, idx + 1).catch(() => {})}
                        aria-label={`${item.title} nach unten verschieben`}
                        title="Nach unten"
                        className={styles.drawerIconBtn}
                      >
                        <ChevronDownIcon width={14} height={14} />
                      </button>
                      <button
                        type="button"
                        disabled={busyRemove}
                        onClick={() => void handleRemoveTrack(id)}
                        aria-label={`${item.title} aus Karaoke-Warteschlange entfernen`}
                        title={
                          willCancel
                            ? "Entfernen & ausstehende Vorbereitung abbrechen"
                            : "Aus Warteschlange entfernen"
                        }
                        className={`${styles.drawerIconBtn} hover:text-danger`}
                      >
                        {busyRemove ? (
                          <SpinnerIcon width={13} height={13} className="animate-spin" />
                        ) : (
                          <CloseIcon width={14} height={14} />
                        )}
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </div>
  );
}
