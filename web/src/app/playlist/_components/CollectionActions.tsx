"use client";

import { useMemo, useState, type MouseEvent } from "react";
import type { Track } from "@/types";
import { useStrings } from "@/hooks/useStrings";
import { usePlayerStore } from "@/store/player";
import { openSaveAsPlaylist } from "@/store/saveAsPlaylist";
import { toast } from "@/store/toast";
import ContextMenu, { type ContextMenuItem } from "@/components/ContextMenu";
import { isCollectionQueue } from "./collectionPlayback";
import { collectionStrings } from "./collectionStrings";
import { MoreIcon, PauseIcon, PlayIcon, QueueIcon, SavePlaylistIcon, ShuffleIcon, SparklesIcon, SpinnerIcon } from "@/components/icons";

/**
 * The hero's main control: plays the collection from the top, or pauses and
 * resumes it while it is the one playing. `context` is the queue label;
 * `otherContext` is the same label in the other language, which a queue
 * started before a language change still carries.
 */
export function PlayCollectionButton({ tracks, context, otherContext }: { tracks: Track[]; context: string; otherContext?: string }) {
  const s = useStrings(collectionStrings);
  const playQueue = usePlayerStore((state) => state.playQueue);
  const toggle = usePlayerStore((state) => state.toggle);
  const index = usePlayerStore((state) => state.index);
  const queue = usePlayerStore((state) => state.queue);
  const origins = usePlayerStore((state) => state.origins);
  const queueContext = usePlayerStore((state) => state.queueContext);
  const label = otherContext !== undefined && queueContext === otherContext ? otherContext : context;
  const active = useMemo(() => isCollectionQueue({ index, queue, origins, queueContext }, label, tracks), [index, queue, origins, queueContext, label, tracks]);
  const playing = usePlayerStore((state) => state.isPlaying) && active;

  return (
    <button
      type="button"
      onClick={() => (active ? toggle() : playQueue(tracks, 0, context))}
      disabled={tracks.length === 0}
      aria-label={playing ? s.pauseName(context) : s.playName(context)}
      title={playing ? s.pause : s.play}
      className="play-fab h-14 w-14"
    >
      {playing ? <PauseIcon width={28} height={28} /> : <PlayIcon width={28} height={28} />}
    </button>
  );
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
 * A tap starts ordinary shuffle. Playlists also offer a Smart Shuffle action,
 * available in the compact layout via the shuffle menu or playlist menu.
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
  const s = useStrings(collectionStrings);
  const playQueue = usePlayerStore((state) => state.playQueue);
  const shufflePlay = () => playQueue(tracks, "shuffle", context);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const smartActive = smart?.active === true;
  const label = smart?.pending
    ? s.smartShuffle.starting
    : smartActive
      ? s.smartShuffle.shuffleWhileActive
      : s.shuffle;
  const title = smart ? s.smartShuffle.withHint(label) : label;
  const smartLabel = smart?.pending
    ? s.smartShuffle.starting
    : smartActive
      ? s.smartShuffle.restart
      : s.smartShuffle.start;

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
        onKeyDown={(event) => {
          if (!smart || event.key !== "ArrowDown") return;
          event.preventDefault();
          const rect = event.currentTarget.getBoundingClientRect();
          setMenu({ x: rect.left, y: rect.bottom + 6 });
        }}
        disabled={tracks.length === 0 || smart?.pending === true}
        aria-label={label}
        aria-haspopup={smart ? "menu" : undefined}
        aria-expanded={smart ? menu !== null : undefined}
        aria-keyshortcuts={smart ? "ArrowDown" : undefined}
        aria-busy={smart?.pending === true}
        title={title}
        className={`action-icon relative h-11 w-11 ${smartActive ? "text-accent" : ""}`}
      >
        {smart?.pending ? (
          <SpinnerIcon width={20} height={20} className="animate-spin" />
        ) : (
          <ShuffleIcon width={22} height={22} />
        )}
        {smart && !smart.pending && (
          <SparklesIcon aria-hidden="true" width={12} height={12} className={`absolute right-0.5 top-0.5 sm:hidden ${smartActive ? "text-accent" : "text-muted"}`} />
        )}
      </button>
      {smart && (
        <button
          data-action="smart-shuffle"
          type="button"
          onClick={smart.start}
          disabled={tracks.length === 0 || smart.pending}
          title={smartLabel}
          aria-label={smartLabel}
          aria-busy={smart.pending}
          className={`hidden h-11 min-w-11 items-center justify-center gap-2 rounded-full border text-sm font-semibold hover:bg-white/10 disabled:opacity-50 sm:inline-flex 2xl:px-3 ${smartActive ? "border-accent/40 bg-accent/10 text-accent-soft" : "border-hairline text-foreground"}`}
        >
          <SparklesIcon width={19} height={19} aria-hidden="true" />
          {/* i18n-ignore: feature name, the same in both languages */}
          <span className="hidden 2xl:inline">Smart Shuffle</span>
        </button>
      )}
      {menu && smart && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            { label: s.shuffle, icon: <ShuffleIcon width={18} height={18} />, onClick: shufflePlay },
            {
              label: smartLabel,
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
  const s = useStrings(collectionStrings);
  const addManyToQueue = usePlayerStore((state) => state.addManyToQueue);
  return {
    label: s.queueAll,
    icon: <QueueIcon width={18} height={18} />,
    disabled: tracks.length === 0,
    onClick: () => {
      addManyToQueue(tracks);
      toast.info(collectionStrings.queued(tracks.length));
    },
  };
}

/** Menu entry that saves an ephemeral track collection as a new permanent playlist. */
export function useSaveAsPlaylistItem(
  defaultName: string,
  tracks: Track[],
  description?: string,
): ContextMenuItem {
  const s = useStrings(collectionStrings);
  return {
    label: s.saveAsPlaylist,
    icon: <SavePlaylistIcon width={18} height={18} />,
    disabled: tracks.length === 0,
    onClick: () => openSaveAsPlaylist({ defaultName, description, tracks }),
  };
}

export interface CollectionMenuItem extends ContextMenuItem {
  /** `data-action` of the toolbar button that does the same; the entry is left out while that button is on screen. */
  toolbarAction?: string;
}

/** "…" button holding the rare and destructive actions of a collection. */
export function CollectionMenu({ label, items }: { label: string; items: CollectionMenuItem[] }) {
  const [position, setPosition] = useState<{ x: number; y: number; inToolbar: ReadonlySet<string | undefined> } | null>(null);
  if (items.length === 0) return null;

  function open(event: MouseEvent<HTMLButtonElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    // Which toolbar buttons fit is up to CSS (viewport and container queries), so look at the
    // rendered result. The menu closes on resize, so this stays true while it is open.
    const toolbar = event.currentTarget.parentElement?.querySelectorAll<HTMLElement>("[data-action]") ?? [];
    const inToolbar = new Set(Array.from(toolbar).filter((button) => button.getClientRects().length > 0).map((button) => button.dataset.action));
    setPosition({ x: rect.left, y: rect.bottom + 6, inToolbar });
  }

  return (
    <>
      <button type="button" onClick={open} aria-label={label} aria-haspopup="menu" aria-expanded={position !== null} title={label} className="action-icon h-11 w-11">
        <MoreIcon width={22} height={22} />
      </button>
      {position && <ContextMenu x={position.x} y={position.y} items={items.filter((item) => !item.toolbarAction || !position.inToolbar.has(item.toolbarAction))} onClose={() => setPosition(null)} />}
    </>
  );
}
