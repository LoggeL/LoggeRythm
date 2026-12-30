"use client";

import { useStrings } from "@/hooks/useStrings";
import { usePlayerStore } from "@/store/player";
import { ClockIcon } from "@/components/icons";
import Tooltip from "@/components/ui/Tooltip";
import { queueStrings } from "./queueStrings";

/** Only the next queue entry can own this hint, including duplicate songs. */
export default function PreloadHint({ trackId }: { trackId: string | number }) {
  const strings = useStrings(queueStrings);
  const issue = usePlayerStore((state) => state.preloadError);
  if (!issue || issue.trackId !== String(trackId)) return null;
  const label = strings.notPreloaded;
  const detail = strings.notPreloadedBecause(issue.reason);
  return (
    <Tooltip label={label} detail={detail}>
      <span data-preload-hint tabIndex={0} role="img" aria-label={`${label}. ${detail}`} className="inline-flex text-muted [@media(pointer:coarse)]:p-1.5">
        <ClockIcon width={14} height={14} aria-hidden="true" />
      </span>
    </Tooltip>
  );
}
