"use client";

import { useEffect, useRef } from "react";
import { useKaraokeQueueStore } from "@/store/karaokeQueue";
import { useDialogFocus } from "@/hooks/useDialogFocus";
import { trackArtistLabel } from "@/lib/trackArtists";
import Cover from "@/components/ui/Cover";
import { CloseIcon, SparklesIcon } from "@/components/icons";
import KaraokeStage, { type KaraokeStageHandle } from "./KaraokeStage";

/**
 * Standalone fullscreen Karaoke Studio overlay owned by `/karaoke`.
 * Completely decoupled from `NowPlaying` and the normal music player queue:
 * opening a track here pauses the normal audio deck via `karaokeAudioOwned`
 * without altering the music queue, and closing returns directly to `/karaoke`.
 */
export default function KaraokeFullscreenStage() {
  const stageTrack = useKaraokeQueueStore((s) => s.stageTrack);
  const stageRef = useRef<KaraokeStageHandle>(null);
  const closeStage = () => {
    if (!stageRef.current) throw new Error("Die Karaoke-Bühne ist nicht mehr verfügbar.");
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
      aria-label={`Karaoke-Studio: ${stageTrack.title}`}
      className="fixed inset-0 z-[85] flex h-dvh flex-col bg-[#09090b]/98 text-foreground backdrop-blur-2xl"
    >
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-white/10 bg-[#0f0e11]/95 px-4 py-2.5 sm:px-6">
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

        <div className="flex shrink-0 items-center gap-2.5">
          <span className="hidden items-center gap-1.5 rounded-full border border-accent/40 bg-accent/12 px-2.5 py-0.5 font-mono text-[10.5px] font-bold uppercase tracking-[0.14em] text-accent sm:inline-flex">
            <SparklesIcon width={11} height={11} aria-hidden="true" />
            Karaoke · Studio
          </span>
          <button
            data-dialog-autofocus
            type="button"
            onClick={closeStage}
            aria-label="Karaoke-Bühne schließen"
            title="Schließen (Esc)"
            className="action-secondary min-h-9 gap-1.5 px-3 text-xs"
          >
            <CloseIcon width={15} height={15} />
            <span>Schließen</span>
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col p-2.5 sm:p-4">
        <KaraokeStage key={stageTrack.id} ref={stageRef} track={stageTrack} />
      </div>
    </div>
  );
}
