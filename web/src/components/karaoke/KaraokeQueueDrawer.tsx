"use client";

import { useRef } from "react";
import { useDialogFocus } from "@/hooks/useDialogFocus";
import { useStrings } from "@/hooks/useStrings";
import type { Track } from "@/types";
import KaraokeQueueManager from "./KaraokeQueueManager";
import { queueManagerStrings } from "./queueManagerStrings";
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
  const s = useStrings(queueManagerStrings);
  const panelRef = useRef<HTMLElement>(null);
  useDialogFocus(open, panelRef, onClose);

  if (!open) return null;

  return (
    <div
      className={styles.drawerBackdrop}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <aside ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={s.title}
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
