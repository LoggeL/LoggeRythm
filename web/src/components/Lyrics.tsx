"use client";

import { useState } from "react";
import { usePlayerStore, currentTrack } from "@/store/player";
import { useLyrics } from "@/hooks/useLyrics";
import { lineStartsAt } from "@/lib/poster";
import { useLivePlaybackTime } from "@/hooks/useLivePlaybackTime";
import KaraokeLine from "@/components/KaraokeLine";
import LyricsRetry from "@/components/LyricsRetry";
import LyricsVariantToggle from "@/components/LyricsVariantToggle";
import WordTimingStatus from "@/components/WordTimingStatus";
import { LyricsIcon, ChevronDownIcon } from "@/components/icons";
import { lyricsStrings } from "@/components/lyricsStrings";
import { useStrings } from "@/hooks/useStrings";

const LINE_H = 32; // px per lyric line
const COLLAPSED_ROWS = 3;
const EXPANDED_ROWS = 7;

/**
 * Lyrics dock at the bottom of the main panel: a short karaoke window that
 * follows the playing line (with word-by-word fill when available) or shows
 * clean unsynced / Instrumental states. Click a timed line to jump there.
 */
export default function Lyrics() {
  const text = useStrings(lyricsStrings);
  const open = usePlayerStore((s) => s.lyricsOpen);
  const track = usePlayerStore(currentTrack);
  const currentTime = useLivePlaybackTime(open);
  const seek = usePlayerStore((s) => s.seek);
  const [expanded, setExpanded] = useState(false);

  // Shares fetch, variant preference and toggle with the fullscreen view;
  // an empty trackId keeps the query disabled while the dock is closed.
  const lyrics = useLyrics(track?.artist ?? "", track?.title ?? "", open && track ? track.id : "", currentTime, {
    album: track?.album,
    duration_sec: track?.duration_sec,
  });
  const { lines, active, isLoading, hasTimedLines, instrumental } = lyrics;
  const a = active < 0 ? 0 : active;
  const hasLyrics = !!track && !isLoading && !lyrics.isError && !instrumental && lines.length > 0;

  const rows = expanded ? EXPANDED_ROWS : COLLAPSED_ROWS;
  // Lines shown above the active one: it sits in the middle of the window.
  const above = expanded ? 3 : 1;
  // Keep the bordering lines mounted while the current line slides up.
  const first = Math.max(0, a - above - 2);
  const last = a + above + 3;

  return (
    <div
      aria-hidden={!open}
      inert={!open}
      className={`grid flex-shrink-0 transition-[grid-template-rows,opacity] duration-300 ease-out motion-reduce:transition-none ${
        open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
      }`}
    >
      <div className="min-h-0 overflow-hidden">
        <section aria-label={text.title} className="glass grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 border-t border-hairline px-4 py-3 lg:flex lg:px-6">
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-muted lg:max-w-[40%]">
            <LyricsIcon width={16} height={16} />
            <span className="text-xs font-semibold max-sm:sr-only">{text.title}</span>
            <LyricsVariantToggle lyrics={lyrics} />
            <WordTimingStatus lyrics={lyrics} quiet />
          </div>

          {hasLyrics && !hasTimedLines ? (
            <div
              key={track.id}
              role="region"
              tabIndex={0}
              aria-label={text.untimed}
              className="col-span-2 row-start-2 min-w-0 flex-1 overflow-y-auto overscroll-contain rounded-md px-2 text-center text-sm leading-8 wrap-anywhere focus-visible:outline-2 focus-visible:outline-accent"
              style={{ height: rows * LINE_H }}
            >
              {lines.map((line, i) => <p key={i}>{line.text || "♪"}</p>)}
            </div>
          ) : hasLyrics ? (
            <div className="col-span-2 row-start-2 min-w-0 flex-1 overflow-hidden transition-[height] duration-300 ease-out motion-reduce:transition-none" style={{ height: rows * LINE_H }}>
              <div
                className="transition-transform duration-500 ease-out will-change-transform motion-reduce:transition-none"
                key={track.id}
                style={{ paddingTop: first * LINE_H, transform: `translateY(${(above - a) * LINE_H}px)` }}
              >
                {lines.slice(first, last).map((line, offset) => {
                  const i = first + offset;
                  const isActive = i === active;
                  const near = Math.abs(i - a) <= above;
                  return (
                    <button
                      key={i}
                      type="button"
                      onClick={() => seek(lineStartsAt(line))}
                      aria-hidden={!near}
                      tabIndex={near ? 0 : -1}
                      aria-current={isActive ? "true" : undefined}
                      style={{ height: LINE_H }}
                      className={`block w-full truncate px-2 text-center transition-colors duration-300 motion-reduce:transition-none ${
                        isActive ? "font-display text-base font-bold text-foreground" : "text-sm text-foreground/58 enabled:hover:text-foreground"
                      }`}
                    >
                      <KaraokeLine
                        line={line}
                        isActive={isActive}
                        isPast={active >= 0 && i < active}
                        currentTime={currentTime}
                      />
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="col-span-2 row-start-2 flex min-w-0 flex-1 items-center justify-center gap-3 text-center" style={{ minHeight: COLLAPSED_ROWS * LINE_H }}>
              {lyrics.isError ? (
                <p className="flex min-w-0 flex-wrap items-center justify-center gap-2 text-sm text-danger">
                  <LyricsRetry lyrics={lyrics} buttonClassName="action-secondary min-h-9 px-4 text-xs" />
                </p>
              ) : !track ? (
                <p className="truncate text-sm text-muted">{text.startTrack}</p>
              ) : lyrics.isPaused ? (
                <p role="status" className="text-sm text-muted">{text.waiting}</p>
              ) : lyrics.progress ? (
                <p role="status" className="text-sm text-muted">{lyrics.progress}</p>
              ) : isLoading ? (
                <span role="status" aria-label={text.loading} className="flex w-full max-w-sm flex-col items-center gap-2.5">
                  <span className="skeleton h-3.5 w-3/5 rounded" />
                  <span className="skeleton h-4 w-4/5 rounded" />
                  <span className="skeleton h-3.5 w-1/2 rounded" />
                </span>
              ) : instrumental ? (
                <p className="text-sm font-medium text-muted">{text.instrumental}</p>
              ) : (
                <p className="text-sm text-muted">
                  {lyrics.offlineMode ? text.dockNoneStored : text.dockNone}
                </p>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-label={expanded ? text.collapse : text.expand}
            aria-expanded={expanded}
            disabled={!hasLyrics}
            className="action-icon col-start-2 row-start-1 h-9 min-h-9 w-9"
          >
            <ChevronDownIcon width={20} height={20} className={`transition-transform duration-300 motion-reduce:transition-none ${expanded ? "" : "rotate-180"}`} />
          </button>
        </section>
      </div>
    </div>
  );
}
