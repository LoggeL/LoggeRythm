"use client";

import { useEffect } from "react";
import type { Track } from "@/types";
import KaraokeQueueManager from "./KaraokeQueueManager";
import styles from "./karaoke.module.css";

export interface KaraokeQueueDrawerProps {
  open: boolean;
  activeStageTrackId: string;
  onClose: () => void;
  onSelectTrack: (track: Track) => void;
}

export default function KaraokeQueueDrawer({
  open,
  activeStageTrackId,
  onClose,
  onSelectTrack,
}: KaraokeQueueDrawerProps) {
  // Close drawer on Escape without also dismissing NowPlaying behind it.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className={styles.drawerBackdrop}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Karaoke-Warteschlange"
        className="flex h-full w-full justify-end"
      >
        <KaraokeQueueManager
          activeStageTrackId={activeStageTrackId}
          onSelectTrack={onSelectTrack}
          onClose={onClose}
          active={open}
        />
      </aside>
    </div>
  );
}
