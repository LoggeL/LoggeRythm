"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { useStrings } from "@/hooks/useStrings";
import { playlistExportUrl } from "@/lib/api";
import { formatNumber } from "@/lib/i18n";
import { canEditPlaylistTracks, playlistMemberCount } from "@/lib/playlistPermissions";
import { radioHref } from "@/lib/radioStation";
import { usePlayerStore } from "@/store/player";
import { useDownloadMenuItems } from "@/components/useDownloadMenuItems";
import {
  DedupIcon,
  DownloadIcon,
  DownloadedIcon,
  EditIcon,
  FolderIcon,
  GlobeIcon,
  ImageIcon,
  ImportIcon,
  LockIcon,
  LogOutIcon,
  PlayIcon,
  RadioIcon,
  SparklesIcon,
  SpinnerIcon,
  TrashIcon,
  UsersIcon,
} from "@/components/icons";
import type { Playlist } from "@/types";
import { CollectionMenu, type CollectionMenuItem, PlayCollectionButton, ShuffleCollectionButton, useQueueAllItem } from "./CollectionActions";
import { usePlaylistOffline } from "./usePlaylistOffline";
import OfflineDownloadNotice from "./OfflineDownloadNotice";
import { useSmartShuffle } from "./useSmartShuffle";
import { usePlaylistVisibility } from "./usePlaylistSettings";
import { collaboratorStrings } from "./collaboratorStrings";
import { collectionStrings } from "./collectionStrings";
import { playlistPageStrings } from "./playlistPageStrings";
import styles from "./collection.module.css";

function formatPreviewMb(bytes: number | null): string | null {
  if (!bytes || bytes <= 0) return null;
  const mb = bytes / (1024 * 1024);
  return mb < 1 ? "<1 MB" : `~${formatNumber(mb, { maximumFractionDigits: mb >= 100 ? 0 : 1 })} MB`;
}

/**
 * Icon toggle for the playlist's offline copy with live progress. The size preview
 * lives in the label/tooltip only, so the button keeps a fixed width and the action
 * row does not shift when the preview arrives or a download starts.
 */
function OfflineButton({ offline, filtered }: { offline: ReturnType<typeof usePlaylistOffline>; filtered: boolean }) {
  const s = useStrings(collectionStrings).offline;
  const page = useStrings(playlistPageStrings);
  const { buttonRef, downloaded, pending, progress, sizePreviewBytes } = offline;
  const sizeHint = !downloaded ? formatPreviewMb(sizePreviewBytes) : null;
  const action =
    pending === "remove"
      ? s.removing
      : pending === "download"
        ? progress ? s.progress(progress.done, progress.total) : s.downloading
        : downloaded
          ? s.remove
          : sizeHint
            ? s.makeAvailableWithSize(sizeHint)
            : s.makeAvailable;
  const label = filtered ? page.menu.wholePlaylist(action) : action;
  const percent = progress && Math.round((progress.done / progress.total) * 100);
  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={() => void offline.toggle()}
      disabled={pending !== null}
      aria-pressed={downloaded}
      aria-busy={pending !== null}
      aria-label={label}
      title={label}
      className="action-icon h-11 w-11"
    >
      {percent !== null ? (
        <span className="relative grid h-10 w-10 place-items-center text-[11px] font-semibold tabular-nums text-foreground">
          <svg aria-hidden="true" className="absolute inset-0 -rotate-90" viewBox="0 0 40 40" fill="none" strokeWidth={2}>
            <circle cx={20} cy={20} r={18} stroke="var(--border)" />
            <circle cx={20} cy={20} r={18} stroke="var(--accent)" pathLength={100} strokeDasharray={`${percent} 100`} />
          </svg>
          {percent}%
        </span>
      ) : pending ? (
        <SpinnerIcon width={22} height={22} className="animate-spin" />
      ) : downloaded ? (
        <DownloadedIcon width={22} height={22} className="text-success" />
      ) : (
        <DownloadIcon width={24} height={24} />
      )}
    </button>
  );
}

/**
 * The playlist hero's action row: play, shuffle (right-click/long-press and
 * the menu offer Smart Shuffle), playlist radio, offline download
 * and an overflow menu with rare (edit, deduplicate, cover, visibility, export,
 * folder) and destructive (delete) actions. Owner-only entries are left out for guests.
 */
export default function PlaylistActions({
  id,
  playlist,
  displayedTracks,
  playbackContext,
  filtered,
  coverUploading,
  onEdit,
  onPickCover,
  onDelete,
  onManageCollaborators,
  onLeave,
  onDeduplicate,
  onMoveToFolder,
}: {
  id: string;
  playlist: Playlist;
  displayedTracks: Playlist["tracks"];
  playbackContext: string;
  filtered: boolean;
  coverUploading: boolean;
  onEdit: () => void;
  onPickCover: () => void;
  onDelete: () => void;
  onManageCollaborators: () => void;
  onLeave: () => void;
  onDeduplicate?: () => void;
  onMoveToFolder: () => void;
}) {
  const s = useStrings(playlistPageStrings);
  const people = useStrings(collaboratorStrings);
  const shared = useStrings(collectionStrings);
  const router = useRouter();
  const station = radioHref("playlist", playlist.id);
  const playQueue = usePlayerStore((state) => state.playQueue);
  const tracks = playlist.tracks;
  const isOwner = Boolean(playlist.is_owner);
  const isCollaborator = Boolean(playlist.is_collaborator);
  const isCollaborative = Boolean(playlist.is_collaborative);
  const canEdit = canEditPlaylistTracks(playlist);
  const memberCount = playlistMemberCount(playlist);
  const offline = usePlaylistOffline(id, playlist.name, tracks, {
    kind: "playlist",
    cover: playlist.cover_url,
  });
  const visibility = usePlaylistVisibility(id, !!playlist.is_public);
  const queueAll = useQueueAllItem(displayedTracks);
  const smartShuffle = useSmartShuffle(id, displayedTracks, playbackContext);
  const exportItems = useDownloadMenuItems(
    s.menu.export,
    (templateId) => playlistExportUrl(id, templateId),
    <ImportIcon width={18} height={18} />,
    tracks.length > 0,
  );

  const items: CollectionMenuItem[] = [];
  if (filtered) {
    items.push({
      label: s.menu.playAll(tracks.length),
      icon: <PlayIcon width={18} height={18} />,
      onClick: () => playQueue(tracks, 0, playlist.name),
    });
  }
  if (displayedTracks.length > 0) {
    items.push(filtered ? { ...queueAll, label: s.menu.queueMatches } : queueAll);
    items.push({
      // i18n-ignore: feature name, the same in both languages
      label: smartShuffle.pending ? shared.smartShuffle.starting : "Smart Shuffle",
      icon: <SparklesIcon width={18} height={18} />,
      disabled: smartShuffle.pending,
      toolbarAction: "smart-shuffle",
      onClick: smartShuffle.start,
    });
  }
  if (tracks.length > 0) {
    items.push({
      label: s.menu.radio,
      icon: <RadioIcon width={18} height={18} />,
      toolbarAction: "radio",
      onClick: () => router.push(station),
    });
  }
  if (canEdit && tracks.length > 1 && onDeduplicate) {
    items.push({
      label: s.menu.checkDuplicates,
      icon: <DedupIcon width={18} height={18} />,
      separated: items.length > 0,
      onClick: onDeduplicate,
    });
  }
  if (isOwner) {
    items.push(
      { label: s.menu.edit, icon: <EditIcon />, separated: items.length > 0, onClick: onEdit },
      { label: coverUploading ? s.menu.coverUploading : s.menu.changeCover, icon: <ImageIcon />, disabled: coverUploading, onClick: onPickCover },
      { label: people.collaboratorsAndInvites, icon: <UsersIcon />, toolbarAction: "collaborators", onClick: onManageCollaborators },
      {
        label: visibility.pending ? s.menu.visibilityPending : playlist.is_public ? s.menu.makePrivate : s.menu.makePublic,
        icon: playlist.is_public ? <LockIcon /> : <GlobeIcon />,
        disabled: visibility.pending,
        onClick: () => void visibility.toggle(),
      },
    );
  } else if (isCollaborator) {
    items.push({
      label: people.show,
      icon: <UsersIcon />,
      toolbarAction: "collaborators",
      separated: items.length > 0,
      onClick: onManageCollaborators,
    });
  }
  if (isOwner || isCollaborator) {
    items.push({
      label: s.menu.moveToFolder,
      icon: <FolderIcon width={18} height={18} />,
      onClick: onMoveToFolder,
    });
  }
  items.push(...exportItems);
  if (isOwner) {
    items.push({ label: s.menu.delete, icon: <TrashIcon />, danger: true, separated: true, onClick: onDelete });
  } else if (isCollaborator) {
    items.push({ label: s.menu.leave, icon: <LogOutIcon />, danger: true, separated: true, onClick: onLeave });
  }

  return (
    <>
      <PlayCollectionButton tracks={displayedTracks} context={playbackContext} />
      <ShuffleCollectionButton tracks={displayedTracks} context={playbackContext} smart={smartShuffle} />
      {tracks.length > 0 && (
        <Link
          data-action="radio"
          href={station}
          aria-label={s.menu.radio}
          title={s.menu.radio}
          className={`action-icon h-11 w-11 ${styles.radio}`}
        >
          <RadioIcon width={20} height={20} />
        </Link>
      )}
      {offline.supported && tracks.length > 0 && <OfflineButton offline={offline} filtered={filtered} />}
      {(isOwner || isCollaborator) && (
        <button
          data-action="collaborators"
          type="button"
          onClick={onManageCollaborators}
          data-shared={isCollaborative || isCollaborator}
          title={isOwner ? people.collaboratorsAndInvites : people.collaborators}
          className={`action-secondary h-11 min-h-0 px-3.5 text-sm ${styles.collaborators} ${
            isCollaborative
              ? "border-accent/45 text-foreground hover:border-accent"
              : ""
          }`}
        >
          <UsersIcon
            width={18}
            height={18}
            aria-hidden="true"
            className={isCollaborative ? "text-accent" : "text-muted"}
          />
          <span>
            {isCollaborative
              ? people.button.shared(memberCount)
              : isOwner
                ? people.button.invite
                : people.button.collaborators}
            <span className="sr-only">
              {isCollaborative ? (isOwner ? people.button.sharedManage : people.button.sharedShow) : isOwner ? people.button.inviteTo : people.button.collaboratorsShow}
            </span>
          </span>
        </button>
      )}
      <CollectionMenu label={shared.morePlaylistOptions} items={items} />
      <OfflineDownloadNotice offline={offline} />
    </>
  );
}
