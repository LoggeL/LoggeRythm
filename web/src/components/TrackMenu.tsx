"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import type { Track } from "@/types";
import { isQueueDocked, usePlayerStore } from "@/store/player";
import { usePartyStore } from "@/store/party";
import { useKaraokeQueueStore } from "@/store/karaokeQueue";
import { toast } from "@/store/toast";
import { trackDownloadUrl } from "@/lib/api";
import { radioHref, rememberRadioSong } from "@/lib/radioStation";
import { useMe } from "@/hooks/useAuth";
import { openKaraokeQueueDrawer, openTrackInKaraoke } from "@/hooks/useKaraokeQueueSync";
import { openAddToPlaylist } from "@/store/addToPlaylist";
import { DownloadIcon, MicrophoneIcon, MoreIcon, MusicNoteIcon, NextIcon, PlusIcon, QueueIcon, RadioIcon, TrashIcon, UserIcon } from "@/components/icons";
import ContextMenu, { type ContextMenuItem } from "@/components/ContextMenu";
import { useDownloadMenuItems } from "@/components/useDownloadMenuItems";
import { useStrings } from "@/hooks/useStrings";
import { trackStrings } from "./trackStrings";

const ICON = { width: 17, height: 17 } as const;

/**
 * The actions offered for a track, shared by the "…" button and right-click.
 * `extraItems` (e.g. reordering) are listed before the destructive removal.
 */
export function useTrackMenuItems(
  track: Track,
  onRemove?: () => void,
  removeLabel?: string,
  extraItems: ContextMenuItem[] = [],
): ContextMenuItem[] {
  const s = useStrings(trackStrings).menu;
  const router = useRouter();
  const client = useQueryClient();
  function navigate(url: string) {
    const player = usePlayerStore.getState();
    if (player.nowPlayingOpen) player.setNowPlayingOpen(false);
    if (player.queueOpen && !isQueueDocked()) player.setQueueOpen(false);
    router.push(url);
  }
  const playNext = usePlayerStore((s) => s.playNext);
  const addToQueue = usePlayerStore((s) => s.addToQueue);
  const partyActive = usePartyStore((s) => s.active && !s.detached);
  const { data: me } = useMe();
  const trackId = String(track.id);
  const karaokeReadyInSet = useKaraokeQueueStore((s) => Boolean(s.readyIds[trackId]));
  const karaokeStatusKind = useKaraokeQueueStore((s) => s.statuses[trackId]?.status ?? null);
  const karaokeProgress = useKaraokeQueueStore((s) => s.statuses[trackId]?.progress ?? 0);
  const karaokeServerPos = useKaraokeQueueStore((s) => s.statuses[trackId]?.queue_position ?? null);
  const karaokeLocalPos = useKaraokeQueueStore((s) => {
    const idx = s.items.findIndex((item) => String(item.id) === trackId);
    return idx >= 0 ? idx + 1 : null;
  });
  const downloadItems = useDownloadMenuItems(
    s.download,
    (templateId) => trackDownloadUrl(track.id, templateId),
    <DownloadIcon {...ICON} />,
    !!(me?.is_approved || me?.is_admin),
  );

  const items: ContextMenuItem[] = [
    {
      label: partyActive ? s.playNextInParty : s.playNext,
      icon: <NextIcon {...ICON} />,
      onClick: () => {
        playNext(track);
        toast.info(partyActive ? s.playsNextInParty : s.playsNext);
      },
    },
    {
      label: partyActive ? s.addToPartyQueue : s.addToQueue,
      icon: <QueueIcon {...ICON} />,
      onClick: () => {
        addToQueue(track);
        toast.info(partyActive ? s.addedToPartyQueue : s.addedToQueue);
      },
    },
    {
      label: s.toSongRadio,
      icon: <RadioIcon {...ICON} />,
      onClick: () => {
        rememberRadioSong(client, track);
        navigate(radioHref("song", track.id));
      },
    },
  ];
  // The server names the file from the user's download template.
  items.push(...downloadItems);
  if (me)
    items.push({
      label: s.addToPlaylist,
      icon: <PlusIcon {...ICON} />,
      onClick: () => openAddToPlaylist(track),
    });
  if (me?.is_approved || me?.is_admin) {
    if (karaokeStatusKind === "preparing") {
      const pct = Math.max(0, Math.min(100, Math.round(karaokeProgress * 100)));
      items.push({
        label: s.karaoke.preparing(pct),
        icon: <MicrophoneIcon {...ICON} />,
        separated: true,
        onClick: () => openTrackInKaraoke(track, { openDrawer: false }),
      });
    } else if (karaokeStatusKind === "queued") {
      const pos = karaokeServerPos ?? karaokeLocalPos;
      items.push({
        label: pos !== null ? s.karaoke.queuedAt(pos) : s.karaoke.queued,
        icon: <MicrophoneIcon {...ICON} />,
        separated: true,
        onClick: () => openKaraokeQueueDrawer(),
      });
    } else if (karaokeReadyInSet || karaokeStatusKind === "ready") {
      items.push({
        label: s.karaoke.sing,
        icon: <MicrophoneIcon {...ICON} />,
        separated: true,
        onClick: () => openTrackInKaraoke(track, { openDrawer: false }),
      });
      if (karaokeLocalPos === null) {
        items.push({
          label: s.karaoke.addToQueue,
          icon: <QueueIcon {...ICON} />,
          onClick: () => {
            void useKaraokeQueueStore
              .getState()
              .enqueue(track)
              .then(() => {
                toast.success(trackStrings.menu.karaoke.addedToQueue(track.title));
              })
              .catch(() => {});
          },
        });
      }
    } else {
      items.push({
        label: s.karaoke.prepare,
        icon: <MicrophoneIcon {...ICON} />,
        separated: true,
        onClick: () => {
          void useKaraokeQueueStore
            .getState()
            .enqueue(track, { force: karaokeStatusKind === "failed" })
            .then((nextStatus) => {
              if (nextStatus.status === "ready") {
                toast.success(trackStrings.menu.karaoke.readyAndQueued(track.title));
              } else {
                toast.info(trackStrings.menu.karaoke.isPreparing(track.title));
              }
            })
            .catch(() => {});
        },
      });
    }
  }
  if (track.album_id)
    items.push({
      label: s.toAlbum,
      icon: <MusicNoteIcon {...ICON} />,
      separated: true,
      onClick: () => navigate(`/album/${track.album_id}`),
    });
  if (track.artist_id)
    items.push({
      label: s.toArtist,
      icon: <UserIcon {...ICON} />,
      separated: !track.album_id,
      onClick: () => navigate(`/artist/${track.artist_id}`),
    });
  extraItems.forEach((item, index) => items.push({ ...item, separated: item.separated ?? index === 0 }));
  if (onRemove)
    items.push({
      label: removeLabel ?? s.removeFromPlaylist,
      icon: <TrashIcon {...ICON} />,
      danger: true,
      separated: true,
      onClick: onRemove,
    });

  return items;
}

interface TrackActionsMenuProps {
  track: Track;
  onRemove?: () => void;
  removeLabel?: string;
  extraItems?: ContextMenuItem[];
  x: number;
  y: number;
  onClose: () => void;
}

/**
 * The open track menu. Mount it only while it is open: a list has one closed
 * menu per row, and the actions follow the account, the download templates and
 * the karaoke queue.
 */
export function TrackActionsMenu({ track, onRemove, removeLabel, extraItems, x, y, onClose }: TrackActionsMenuProps) {
  const items = useTrackMenuItems(track, onRemove, removeLabel, extraItems);
  return <ContextMenu x={x} y={y} items={items} onClose={onClose} />;
}

/** "…" button that opens the track's action menu below itself. */
export default function TrackMenu({
  track,
  onRemove,
  extraItems,
}: Pick<TrackActionsMenuProps, "track" | "onRemove" | "extraItems">) {
  const s = useStrings(trackStrings).menu;
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);

  function openMenu(e: React.MouseEvent<HTMLButtonElement>) {
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    // open anchored to the bottom-right corner of the trigger button
    setPos({ x: r.right, y: r.bottom + 4 });
  }

  return (
    <>
      <button
        type="button"
        onClick={openMenu}
        aria-label={s.moreOptionsFor(track.title)}
        aria-haspopup="menu"
        aria-expanded={!!pos}
        title={s.moreOptions}
        className="action-icon h-9 min-h-9 w-9 aria-expanded:bg-foreground/[0.08] aria-expanded:text-foreground max-sm:h-11 max-sm:w-11"
      >
        <MoreIcon />
      </button>
      {pos && <TrackActionsMenu track={track} onRemove={onRemove} extraItems={extraItems} x={pos.x} y={pos.y} onClose={() => setPos(null)} />}
    </>
  );
}
