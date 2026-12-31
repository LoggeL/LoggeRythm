"use client";

import { useState } from "react";
import Cover from "@/components/ui/Cover";
import { useStrings } from "@/hooks/useStrings";
import { formatTime } from "@/lib/format";
import type { LyricHit } from "@/lib/searchDecoders";
import { usePlayerStore } from "@/store/player";
import type { Track } from "@/types";
import { searchStrings } from "../searchStrings";

type Props = { hits: LyricHit[]; play: (track: Track, at?: number) => void };

export default function LyricResults({ hits, play }: Props) {
  const s = useStrings(searchStrings);
  const [expanded, setExpanded] = useState<string | null>(null);
  const local = usePlayerStore((state) => !state.partyBridge && !state.remoteBridge && !state.karaokeAudioOwned);
  return (
    <ul className="divide-y divide-hairline">
      {hits.map(({ track, excerpt, highlights, times, approximate }) => {
        const open = expanded === track.id;
        const visible = open || times.length <= 4 ? times : [times[0], times[1], times[times.length - 1]];
        return (
          <li key={track.id} className="flex min-w-0 flex-col gap-2 py-3">
            <button type="button" className="group flex min-w-0 items-start gap-3 rounded-md text-left"
              onClick={() => play(track)} aria-label={s.playTrack(track.title, track.artist)}>
              <Cover src={track.cover} className="size-12 shrink-0 rounded-[var(--radius-art)] sm:size-14" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-display font-semibold group-hover:underline">
                  {track.title} <span className="font-normal text-muted">· {track.artist}</span>
                </span>
                <span className="mt-1 block text-sm leading-relaxed wrap-anywhere">
                  {excerpt.split(" ").map((word, i) => highlights.includes(i)
                    ? <mark key={i} className="bg-transparent font-semibold text-accent">{word} </mark>
                    : word + " ")}
                </span>
              </span>
            </button>
            <div className="flex flex-wrap items-center gap-1.5 sm:pl-[4.25rem]">
              {approximate && <span className="mr-1 text-xs text-muted">{s.nearLine}</span>}
              {times.length === 0 || !local
                ? <span className="text-xs text-muted">{times.length ? s.localOnly : s.untimed}</span>
                : visible.map(t => (
                  <button key={t} type="button" className="filter-chip min-h-10 tabular-nums hover:text-accent"
                    aria-label={s.jump(track.title, formatTime(t))} onClick={() => play(track, t)}>
                    {formatTime(t)}
                  </button>
                ))}
              {local && times.length > 4 && (
                <button type="button" className="filter-chip min-h-10" aria-expanded={open}
                  onClick={() => setExpanded(open ? null : track.id)}>
                  {s.times(times.length, open)}
                </button>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
