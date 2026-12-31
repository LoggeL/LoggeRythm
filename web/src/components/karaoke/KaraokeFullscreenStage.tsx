"use client";

import { useEffect, useRef, type ReactNode } from "react";
import type { Track } from "@/types";
import { useKaraokeQueueStore } from "@/store/karaokeQueue";
import { useDialogFocus } from "@/hooks/useDialogFocus";
import { useStrings } from "@/hooks/useStrings";
import { trackArtistLabel } from "@/lib/trackArtists";
import Cover from "@/components/ui/Cover";
import { CloseIcon } from "@/components/icons";
import KaraokeStage, { type KaraokeStageHandle } from "./KaraokeStage";
import { stageStrings } from "./stageStrings";
import styles from "./karaoke.module.css";

/**
 * Standalone fullscreen Karaoke Studio overlay owned by `/karaoke`.
 * Completely decoupled from `NowPlaying` and the normal music player queue:
 * opening a track here pauses the normal audio deck via `karaokeAudioOwned`
 * without altering the music queue, and closing returns directly to `/karaoke`.
 */
export default function KaraokeFullscreenStage({ jam }: {
  jam?: { track: Track; banner: ReactNode; onClose: () => void };
} = {}) {
  const s = useStrings(stageStrings);
  const personal = useKaraokeQueueStore((s) => s.stageTrack);
  const stageTrack = jam?.track ?? personal;
  const stageRef = useRef<KaraokeStageHandle>(null);
  const closeStage = () => {
    if (!stageRef.current) throw new Error("The karaoke stage is no longer available.");
    stageRef.current.requestClose();
  };
  const rootRef = useRef<HTMLDivElement>(null);

  useDialogFocus(stageTrack !== null, rootRef, closeStage);

  useEffect(() => {
    if (!stageTrack) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [stageTrack]);

  if (!stageTrack) return null;

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label={s.dialog(stageTrack.title)}
      className="fixed inset-0 z-[85] flex h-dvh flex-col bg-backdrop text-foreground"
    >
      <header className={`${styles.stageHeader} flex shrink-0 items-center justify-between gap-3 border-b border-hairline bg-background px-4 py-2.5 sm:px-6`}>
        <div className="flex min-w-0 items-center gap-3">
          <Cover
            src={stageTrack.cover}
            className="h-10 w-10 shrink-0 rounded-md"
            eager
          />
          <div className="min-w-0">
            <p className="font-display truncate text-sm font-bold tracking-tight text-foreground sm:text-base">
              {stageTrack.title}
            </p>
            <p className="truncate text-xs text-muted">
              {trackArtistLabel(stageTrack)}
            </p>
          </div>
        </div>

        {jam?.banner}
        <div className="flex shrink-0 items-center gap-2.5">
          {!jam && <span className="hidden rounded-full border border-accent/35 bg-accent/10 px-2 py-0.5 font-mono text-[10.5px] font-bold uppercase tracking-[0.12em] text-accent sm:inline">{s.beta}</span>}
          <button
            data-dialog-autofocus
            type="button"
            onClick={closeStage}
            aria-label={s.closeStage}
            title={s.closeStageTitle}
            className="action-secondary min-h-9 gap-1.5 px-3 text-xs"
          >
            <CloseIcon width={15} height={15} />
            <span>{s.close}</span>
          </button>
        </div>
      </header>

      <div className={`${styles.stageBody} flex min-h-0 flex-1 flex-col p-2.5 sm:p-4`}>
        <KaraokeStage key={stageTrack.id} ref={stageRef} track={stageTrack} closeJamStage={jam?.onClose} />
      </div>
    </div>
  );
}
