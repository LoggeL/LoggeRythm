"use client";

import { useMemo, useState, type MouseEvent } from "react";
import type { Track } from "@/types";
import { usePlayerStore } from "@/store/player";
import { openSaveAsPlaylist } from "@/store/saveAsPlaylist";
import { toast } from "@/store/toast";
import ContextMenu, { type ContextMenuItem } from "@/components/ContextMenu";
import { isCollectionQueue } from "./collectionPlayback";
import { MoreIcon, PauseIcon, PlayIcon, QueueIcon, SavePlaylistIcon, ShuffleIcon, SparklesIcon, SpinnerIcon } from "@/components/icons";

/**
 * The hero's main control: plays the collection from the top, or pauses and
 * resumes it while it is the one playing. `context` is the queue label.
 */
export function PlayCollectionButton({ tracks, context }: { tracks: Track[]; context: string }) {
  const playQueue = usePlayerStore((state) => state.playQueue);
  const toggle = usePlayerStore((state) => state.toggle);
  const index = usePlayerStore((state) => state.index);
  const queue = usePlayerStore((state) => state.queue);
  const origins = usePlayerStore((state) => state.origins);
  const queueContext = usePlayerStore((state) => state.queueContext);
  const active = useMemo(() => isCollectionQueue({ index, queue, origins, queueContext }, context, tracks), [index, queue, origins, queueContext, context, tracks]);
  const playing = usePlayerStore((state) => state.isPlaying) && active;

  return (
    <button
      type="button"
      onClick={() => (active ? toggle() : playQueue(tracks, 0, context))}
      disabled={tracks.length === 0}
      aria-label={playing ? `${context} pausieren` : `${context} abspielen`}
      title={playing ? "Pausieren" : "Abspielen"}
      className="play-fab h-14 w-14"
    >
      {playing ? <PauseIcon width={28} height={28} /> : <PlayIcon width={28} height={28} />}
    </button>
  );
}

/** Starts the collection at a random track with shuffle switched on. */
export function useShufflePlay(tracks: Track[], context: string): () => void {
  const playQueue = usePlayerStore((state) => state.playQueue);
  const toggleShuffle = usePlayerStore((state) => state.toggleShuffle);
  const shuffle = usePlayerStore((state) => state.shuffle);
  return () => {
    if (!shuffle) toggleShuffle();
    playQueue(tracks, Math.floor(Math.random() * tracks.length), context);
  };
}

/** Second state of the shuffle control: Smart Shuffle (playlists only). */
export interface SmartShuffleControl {
  start: () => void;
  /** Suggestions are being fetched. */
  pending: boolean;
  /** The collection is playing as a Smart Shuffle right now. */
  active: boolean;
}

/**
 * Shuffle-play the collection. With `smart`, a right-click (or long-press on
 * touch) offers Smart Shuffle, and the control shows when it is running.
 */
export function ShuffleCollectionButton({
  tracks,
  context,
  smart,
}: {
  tracks: Track[];
  context: string;
  smart?: SmartShuffleControl;
}) {
  const shufflePlay = useShufflePlay(tracks, context);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const smartActive = smart?.active === true;
  const label = smart?.pending
    ? "Smart Shuffle startet…"
    : smartActive
      ? "Zufällig abspielen (Smart Shuffle läuft)"
      : "Zufällig abspielen";
  const title = smart ? `${label} · Rechtsklick oder gedrückt halten: Smart Shuffle` : label;

  function openMenu(event: MouseEvent<HTMLButtonElement>) {
    if (!smart) return;
    event.preventDefault();
    setMenu({ x: event.clientX, y: event.clientY });
  }

  return (
    <>
      <button
        type="button"
        onClick={shufflePlay}
        onContextMenu={openMenu}
        disabled={tracks.length === 0 || smart?.pending === true}
        aria-label={label}
        aria-haspopup={smart ? "menu" : undefined}
        aria-busy={smart?.pending === true}
        title={title}
        className={`action-icon relative h-11 w-11 ${smartActive ? "text-accent" : ""}`}
      >
        {smart?.pending ? (
          <SpinnerIcon width={20} height={20} className="animate-spin" />
        ) : (
          <ShuffleIcon width={22} height={22} />
        )}
        {smartActive && !smart?.pending && (
          <SparklesIcon aria-hidden="true" width={12} height={12} className="absolute right-1 top-1 text-accent" />
        )}
      </button>
      {menu && smart && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            { label: "Zufällig abspielen", icon: <ShuffleIcon width={18} height={18} />, onClick: shufflePlay },
            {
              label: "Smart Shuffle – mit passenden Titeln",
              icon: <SparklesIcon width={18} height={18} />,
              onClick: smart.start,
            },
          ]}
        />
      )}
    </>
  );
}

/** Menu entry that batch-appends the whole collection to the queue in one update. */
export function useQueueAllItem(tracks: Track[]): ContextMenuItem {
  const addManyToQueue = usePlayerStore((state) => state.addManyToQueue);
  return {
    label: "Zur Warteschlange hinzufügen",
    icon: <QueueIcon width={18} height={18} />,
    disabled: tracks.length === 0,
    onClick: () => {
      addManyToQueue(tracks);
      toast.info(`${tracks.length} Titel zur Warteschlange hinzugefügt.`);
    },
  };
}

/** Menu entry that saves an ephemeral track collection as a new permanent playlist. */
export function useSaveAsPlaylistItem(
  defaultName: string,
  tracks: Track[],
  description?: string,
): ContextMenuItem {
  return {
    label: "Als Playlist speichern",
    icon: <SavePlaylistIcon width={18} height={18} />,
    disabled: tracks.length === 0,
    onClick: () => openSaveAsPlaylist({ defaultName, description, tracks }),
  };
}

/** "…" button holding the rare and destructive actions of a collection. */
export function CollectionMenu({ label, items }: { label: string; items: ContextMenuItem[] }) {
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  if (items.length === 0) return null;

  function open(event: MouseEvent<HTMLButtonElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    setPosition({ x: rect.left, y: rect.bottom + 6 });
  }

  return (
    <>
      <button type="button" onClick={open} aria-label={label} aria-haspopup="menu" aria-expanded={position !== null} title={label} className="action-icon h-11 w-11">
        <MoreIcon width={22} height={22} />
      </button>
      {position && <ContextMenu x={position.x} y={position.y} items={items} onClose={() => setPosition(null)} />}
    </>
  );
}
