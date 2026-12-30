"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import type { KaraokeLibraryEntry, Track } from "@/types";
import { formatTime } from "@/lib/format";
import {
  type KaraokeSongFilter,
  type KaraokeSongOrder,
  planKaraokeSet,
  selectKaraokeSongs,
  vocalRange,
} from "@/lib/karaoke/library";
import { midiToNoteName } from "@/lib/karaoke/scoring";
import { KARAOKE_QUEUE_MAX_ITEMS, useKaraokeQueueStore } from "@/store/karaokeQueue";
import { toast } from "@/store/toast";
import { useStrings } from "@/hooks/useStrings";
import ArtistLinks from "@/components/ArtistLinks";
import Cover from "@/components/ui/Cover";
import ListFilter from "@/app/library/_tabs/ListFilter";
import {
  CheckIcon,
  MicrophoneIcon,
  MoreIcon,
  PlayIcon,
  PlusIcon,
  QueueIcon,
  SlidersIcon,
} from "@/components/icons";
import SongDetails from "./SongDetails";
import RangeFilter from "./RangeFilter";
import { songbookStrings } from "./songbookStrings";
import styles from "./studio.module.css";

const SONG_PAGE_SIZE = 30;
const ORDERS: KaraokeSongOrder[] = ["newest", "title", "artist", "duration", "range", "queue"];
const ALL_SONGS: KaraokeSongFilter = {
  term: "",
  order: "newest",
  queuedOnly: false,
  lowest: null,
  highest: null,
};

interface SongbookProps {
  entries: readonly KaraokeLibraryEntry[];
  queuePositions: ReadonlyMap<string, number>;
  onSing: (track: Track) => void;
}

export default function Songbook({ entries, queuePositions, onSing }: SongbookProps) {
  const s = useStrings(songbookStrings);
  const [filter, setFilter] = useState<KaraokeSongFilter>(ALL_SONGS);
  const [showRange, setShowRange] = useState(false);
  const [limit, setLimit] = useState(SONG_PAGE_SIZE);
  const [announcement, setAnnouncement] = useState("");
  const [details, setDetails] = useState<KaraokeLibraryEntry | null>(null);
  const enqueueReadyTracks = useKaraokeQueueStore((s) => s.enqueueReadyTracks);
  const matches = useMemo(
    () => selectKaraokeSongs(entries, queuePositions, filter),
    [entries, queuePositions, filter],
  );
  const plan = planKaraokeSet(matches, queuePositions, KARAOKE_QUEUE_MAX_ITEMS);
  const hasRange = filter.lowest !== null || filter.highest !== null;
  const filtering = hasRange || filter.queuedOnly || !!filter.term.trim();
  const maxed = queuePositions.size >= KARAOKE_QUEUE_MAX_ITEMS;

  function update(patch: Partial<KaraokeSongFilter>) {
    setFilter((current) => ({ ...current, ...patch }));
    setLimit(SONG_PAGE_SIZE);
  }

  function addToQueue(tracks: readonly Track[]) {
    const count = enqueueReadyTracks(tracks);
    if (count !== tracks.length) {
      const message = s.partlyQueued(count, tracks.length);
      toast.error(message);
      throw new Error(message);
    }
    setAnnouncement(count === 1 ? s.queuedOne(tracks[0].title) : s.queuedMany(count));
  }

  function singMatches() {
    if (!plan) return;
    onSing(plan.first);
    if (plan.append.length > 0) addToQueue(plan.append);
  }

  return (
    <>
      <div role="status" className="sr-only">{announcement}</div>
      <div className={styles.controls}>
        <div className={styles.find}>
          <ListFilter
            label={s.filterLabel}
            placeholder={s.filterPlaceholder}
            value={filter.term}
            onChange={(term) => update({ term })}
          />
          <select
            className={styles.sort}
            aria-label={s.sortLabel}
            value={filter.order}
            onChange={(event) => update({ order: event.target.value as KaraokeSongOrder })}
          >
            {ORDERS.map((order) => <option key={order} value={order}>{s.order[order]}</option>)}
          </select>
        </div>
        <div className={styles.filters}>
          <button
            type="button"
            className="filter-chip"
            aria-pressed={filter.queuedOnly}
            onClick={() => update({ queuedOnly: !filter.queuedOnly })}
          >
            <QueueIcon width={15} height={15} aria-hidden />
            {s.queued}
          </button>
          <button
            type="button"
            className="filter-chip"
            aria-controls={showRange ? "karaoke-range" : undefined}
            aria-expanded={showRange}
            data-active={hasRange || showRange}
            onClick={() => setShowRange(!showRange)}
          >
            <SlidersIcon width={15} height={15} aria-hidden />
            {s.range}
          </button>
          {filtering && (
            <button type="button" className={styles.reset} onClick={() => update(ALL_SONGS)}>
              {s.reset}
            </button>
          )}
        </div>
        {showRange ? <RangeFilter lowest={filter.lowest} highest={filter.highest} onChange={update} /> : hasRange && (
          <span className="text-sm text-muted">
            {filter.lowest !== null && s.rangeFrom(midiToNoteName(filter.lowest))}
            {filter.highest !== null && s.rangeTo(midiToNoteName(filter.highest))}
          </span>
        )}
      </div>
      <div className={styles.summary}>
        <div role="status" aria-live="polite">
          <h2 id="karaoke-ready-heading">{filtering ? s.matches : s.readyToSing}</h2>
          <span className={styles.count}>
            {filtering ? s.matchCount(matches.length, entries.length) : entries.length}
          </span>
        </div>
        {plan && (
          <button
            type="button"
            className={styles.start}
            onClick={singMatches}
            title={s.startTitle(plan.first.title, plan.append.length)}
          >
            <PlayIcon width={14} height={14} aria-hidden />
            {plan.count === 1
              ? s.singNow
              : plan.count < matches.length
                ? s.singFirst(plan.count)
                : filtering ? s.singMatches : s.singAll}
          </button>
        )}
      </div>
      {plan && plan.count < matches.length && (
        <p className={styles.hint}>
          {s.limitHint(maxed, KARAOKE_QUEUE_MAX_ITEMS, plan.first.title)}
          {plan.append.length > 0 && s.roomHint(plan.append.length)}
        </p>
      )}
      {!plan && (
        <p className={styles.hint}>
          {filter.queuedOnly ? s.noQueuedMatch : s.noMatch}
        </p>
      )}
      <ul className={styles.songs} aria-labelledby="karaoke-ready-heading">
        {matches.slice(0, limit).map((entry) => {
          const { track } = entry;
          const id = String(track.id);
          const range = vocalRange(entry);
          const position = queuePositions.get(id);
          return (
            <li key={id} className={styles.song}>
              <button
                type="button"
                onClick={() => onSing(track)}
                aria-label={s.singLabel(track.title)}
                className={styles.art}
              >
                <Cover src={track.cover} className="h-full w-full" />
                <span><PlayIcon width={17} height={17} aria-hidden /></span>
              </button>
              <div className={styles.info}>
                {track.album_id ? (
                  <Link href={`/album/${track.album_id}`} className="block truncate hover:underline" title={track.title}>
                    {track.title}
                  </Link>
                ) : (
                  <span className="block truncate" title={track.title}>{track.title}</span>
                )}
                <ArtistLinks track={track} className={styles.artist} />
                <div className={styles.meta}>
                  {track.duration_sec > 0 && <span>{formatTime(track.duration_sec)}</span>}
                  {range && (
                    <span title={s.detectedRange}>
                      {s.noteRange(midiToNoteName(range.min_midi), midiToNoteName(range.max_midi))}
                    </span>
                  )}
                </div>
              </div>
              <button
                type="button"
                aria-label={s.singByLabel(track.title, track.artist)}
                title={s.singNow}
                className={styles.sing}
                onClick={() => onSing(track)}
              >
                <MicrophoneIcon width={18} height={18} aria-hidden />
                <span>{s.sing}</span>
              </button>
              {position !== undefined ? (
                <span className={styles.queued} title={s.queuePlace(position)}>
                  <CheckIcon width={13} height={13} aria-hidden />
                  <span className="sr-only">{s.queuePlacePrefix}</span>{position}
                </span>
              ) : (
                <button
                  type="button"
                  disabled={maxed}
                  className="action-icon"
                  onClick={() => addToQueue([track])}
                  aria-label={s.addLabel(track.title)}
                  title={maxed ? s.queueFull : s.add}
                >
                  <PlusIcon width={18} height={18} aria-hidden />
                </button>
              )}
              <button
                type="button"
                className="action-icon"
                aria-label={s.optionsLabel(track.title)}
                aria-haspopup="dialog"
                title={s.options}
                onClick={() => setDetails(entry)}
              >
                <MoreIcon width={17} height={17} aria-hidden />
              </button>
            </li>
          );
        })}
      </ul>
      {matches.length > limit && (
        <button type="button" className="action-secondary mt-3 w-full" onClick={() => setLimit(limit + SONG_PAGE_SIZE)}>
          {s.showMore(Math.min(SONG_PAGE_SIZE, matches.length - limit))}
        </button>
      )}
      {details && <SongDetails entry={details} onClose={() => setDetails(null)} />}
    </>
  );
}
