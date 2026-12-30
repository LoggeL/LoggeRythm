"use client";

import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import TrackRow from "@/components/TrackRow";
import { PlayIcon, ShuffleIcon } from "@/components/icons";
import { useLocale, useStrings } from "@/hooks/useStrings";
import { localeTag } from "@/lib/i18n";
import { usePlayerStore } from "@/store/player";
import type { Track } from "@/types";
import { libraryStrings } from "../libraryStrings";
import ListFilter, { NoFilterMatch } from "./ListFilter";
import { FILTER_THRESHOLD, matchesTrackFilter } from "./filter";

const SORTS = ["added", "title", "artist"] as const;
type SortKey = (typeof SORTS)[number];

function sortTracks(tracks: Track[], sort: SortKey, language: string): Track[] {
  if (sort === "added") return tracks;
  const collator = new Intl.Collator(language);
  return [...tracks].sort((a, b) => collator.compare(a[sort], b[sort]));
}

/** A key per entry that survives filtering and sorting, also when a song is listed twice. */
function withRowKeys(tracks: Track[]): { key: string; track: Track }[] {
  const seen = new Map<string, number>();
  return tracks.map((track) => {
    const id = String(track.id);
    const occurrence = seen.get(id) ?? 0;
    seen.set(id, occurrence + 1);
    return { key: `${id}-${occurrence}`, track };
  });
}

/** Renders again only when its own song or position changes, not on every keystroke in the filter. */
const CollectionRow = memo(function CollectionRow({ track, index, onPlayAt }: { track: Track; index: number; onPlayAt: (index: number) => void }) {
  const onPlay = useCallback(() => onPlayAt(index), [onPlayAt, index]);
  return <TrackRow track={track} index={index} onPlay={onPlay} />;
});

/**
 * A playable track list with play-all, shuffle and, for longer lists, a
 * filter and sort order. Playback always queues what is currently listed.
 * `context` names the queue, e.g. "Lieblingssongs".
 */
export default function TrackCollection({ tracks, context, filterLabel, sortable = false }: { tracks: Track[]; context: string; filterLabel: string; sortable?: boolean }) {
  const s = useStrings(libraryStrings).list;
  const language = localeTag(useLocale());
  const playQueue = usePlayerStore((state) => state.playQueue);
  const [term, setTerm] = useState("");
  const [sort, setSort] = useState<SortKey>("added");
  const sorted = useMemo(() => sortTracks(tracks, sort, language), [tracks, sort, language]);
  const listed = useMemo(() => sorted.filter((track) => matchesTrackFilter(term, track)), [sorted, term]);
  const rows = useMemo(() => withRowKeys(listed), [listed]);
  // Rows start the list as it is on screen, without receiving it as a prop.
  const onScreen = useRef({ listed, context });
  useLayoutEffect(() => {
    onScreen.current = { listed, context };
  }, [listed, context]);
  const playAt = useCallback((index: number) => playQueue(onScreen.current.listed, index, onScreen.current.context), [playQueue]);
  const long = tracks.length > FILTER_THRESHOLD;

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <button type="button" className="play-fab h-12 w-12" aria-label={s.play(context)} disabled={listed.length === 0} onClick={() => playQueue(listed, 0, context)}>
          <PlayIcon width={20} height={20} />
        </button>
        <button type="button" className="action-icon" aria-label={s.shuffleName(context)} title={s.shuffle} disabled={listed.length === 0} onClick={() => playQueue(listed, "shuffle", context)}>
          <ShuffleIcon width={20} height={20} />
        </button>
        {long && (
          // Phones: sorting stands beside the buttons, the filter takes its own line.
          <div className="ml-auto flex min-w-0 flex-1 items-center justify-end gap-2 max-sm:contents">
            <ListFilter
              label={filterLabel}
              placeholder={s.filterPlaceholder}
              value={term}
              onChange={setTerm}
              className="flex-1 max-sm:order-1 max-sm:basis-full sm:max-w-72"
            />
            {sortable && (
              <select
                aria-label={s.sortBy}
                value={sort}
                onChange={(event) => setSort(event.target.value as SortKey)}
                className="field-input ml-auto w-auto shrink-0 rounded-full sm:ml-0 py-2 pl-4 pr-3 text-xs font-semibold sm:min-h-10"
              >
                {SORTS.map((item) => (
                  <option key={item} value={item}>
                    {s.sort[item]}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}
      </div>
      {listed.length === 0 ? (
        <NoFilterMatch term={term} onReset={() => setTerm("")} />
      ) : (
        <div className="@container/tracks flex min-w-0 flex-col">
          {rows.map(({ key, track }, index) => (
            <CollectionRow key={key} track={track} index={index} onPlayAt={playAt} />
          ))}
        </div>
      )}
    </>
  );
}
