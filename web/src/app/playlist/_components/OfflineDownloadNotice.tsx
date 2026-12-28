"use client";

import { CloseIcon, RefreshIcon } from "@/components/icons";
import type { usePlaylistOffline } from "./usePlaylistOffline";

/** Keep the failed download at its source until the listener acts. */
export default function OfflineDownloadNotice({ offline }: { offline: ReturnType<typeof usePlaylistOffline> }) {
  if (!offline.problem) return null;
  return (
    <div role="alert" className="mt-1 flex min-w-0 basis-full items-center gap-1">
      <div className="flex min-w-0 max-w-full items-center gap-1 rounded-[var(--radius-control)] border border-border bg-panel/90 py-1.5 pl-3.5 pr-1 text-[13px] leading-snug">
        <div className="min-w-0 flex-1 pr-1 break-words">
          <p className="font-semibold text-foreground">Download unvollständig</p>
          <p className="mt-0.5 text-muted">{offline.problem}</p>
        </div>
        <button
          type="button"
          className="action-icon h-11 w-11 shrink-0 text-accent"
          aria-label="Download erneut versuchen"
          title="Download erneut versuchen"
          onClick={() => void offline.toggle()}
        >
          <RefreshIcon aria-hidden="true" />
        </button>
        <button
          type="button"
          className="action-icon h-11 w-11 shrink-0"
          aria-label="Hinweis schließen"
          title="Hinweis schließen"
          onClick={offline.dismissProblem}
        >
          <CloseIcon aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
