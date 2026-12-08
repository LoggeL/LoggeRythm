"use client";

import type { MouseEvent } from "react";
import type { Track } from "@/types";
import { MicrophoneIcon } from "@/components/icons";
import Tooltip from "@/components/ui/Tooltip";
import { useKaraokeQueueStore } from "@/store/karaokeQueue";
import {
  openKaraokeQueueDrawer,
  openTrackInKaraoke,
} from "@/hooks/useKaraokeQueueSync";

/**
 * Compact O(1) Karaoke availability / progress marker rendered alongside
 * `<CacheMarker />` in track lists:
 * - Lime microphone (`#d6ff4b`): Karaoke stems & pitch are ready — click to sing immediately.
 * - Pulsing soft-lime microphone: currently preparing or queued — click to view progress / queue.
 * - Renders nothing for tracks that are neither ready nor active/queued.
 */
export default function KaraokeMarker({
  track,
  className = "",
}: {
  track: Track;
  className?: string;
}) {
  const trackId = String(track.id);
  const readyInSet = useKaraokeQueueStore((s) => Boolean(s.readyIds[trackId]));
  const statusKind = useKaraokeQueueStore(
    (s) => s.statuses[trackId]?.status ?? null,
  );
  const progress = useKaraokeQueueStore(
    (s) => s.statuses[trackId]?.progress ?? 0,
  );
  const serverQueuePos = useKaraokeQueueStore(
    (s) => s.statuses[trackId]?.queue_position ?? null,
  );
  const localQueuePos = useKaraokeQueueStore((s) => {
    const idx = s.items.findIndex((item) => String(item.id) === trackId);
    return idx >= 0 ? idx + 1 : null;
  });

  const isPreparing = statusKind === "preparing";
  const isQueued = statusKind === "queued";
  const isReady = !isPreparing && !isQueued && (readyInSet || statusKind === "ready");

  if (!isReady && !isPreparing && !isQueued) return null;

  if (isReady) {
    const handleOpenReady = (event: MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation();
      openTrackInKaraoke(track, { openDrawer: false });
    };
    return (
      <span className={`inline-flex shrink-0 items-center ${className}`}>
        <Tooltip label="Karaoke bereit — klicken zum Singen">
          <button
            type="button"
            onClick={handleOpenReady}
            aria-label={`Karaoke bereit für ${track.title} — klicken zum Singen`}
            data-karaoke-marker="ready"
            className="inline-flex h-4 w-4 items-center justify-center rounded-sm text-accent transition-transform hover:scale-110 hover:text-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <MicrophoneIcon width={13} height={13} aria-hidden="true" />
          </button>
        </Tooltip>
      </span>
    );
  }

  const pct = Math.max(0, Math.min(100, Math.round(progress * 100)));
  const pos = serverQueuePos ?? localQueuePos;
  const label = isPreparing
    ? `Karaoke wird vorbereitet (${pct} %)`
    : pos !== null
      ? `In Karaoke-Warteschlange (#${pos})`
      : "In Karaoke-Warteschlange";
  const detail = isPreparing
    ? "Klicken für Fortschritt"
    : "Klicken für Karaoke-Warteschlange";

  const handleOpenPending = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (isPreparing) {
      openTrackInKaraoke(track, { openDrawer: false });
    } else {
      openKaraokeQueueDrawer(track);
    }
  };

  return (
    <span className={`inline-flex shrink-0 items-center ${className}`}>
      <Tooltip label={label} detail={detail}>
        <button
          type="button"
          onClick={handleOpenPending}
          aria-label={`${label}: ${track.title}`}
          data-karaoke-marker={isPreparing ? "preparing" : "queued"}
          className="inline-flex h-4 w-4 animate-pulse items-center justify-center rounded-sm text-accent-soft transition-colors hover:text-accent motion-reduce:animate-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <MicrophoneIcon width={13} height={13} aria-hidden="true" />
        </button>
      </Tooltip>
    </span>
  );
}
