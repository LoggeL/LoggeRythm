"use client";

import { usePlayerStore } from "@/store/player";
import { ClockIcon } from "@/components/icons";
import Tooltip from "@/components/ui/Tooltip";

/** Only the next queue entry can own this hint, including duplicate songs. */
export default function PreloadHint({ trackId }: { trackId: string | number }) {
  const issue = usePlayerStore((state) => state.preloadError);
  if (!issue || issue.trackId !== String(trackId)) return null;
  const label = "Noch nicht vorgeladen";
  const detail = `${issue.reason}. Der Start kann etwas länger dauern.`;
  return (
    <Tooltip label={label} detail={detail}>
      <span data-preload-hint tabIndex={0} role="img" aria-label={`${label}. ${detail}`} className="inline-flex text-muted [@media(pointer:coarse)]:p-1.5">
        <ClockIcon width={14} height={14} aria-hidden="true" />
      </span>
    </Tooltip>
  );
}
