"use client";

import { useState } from "react";
import { playlistExportUrl } from "@/lib/api";
import { canEditPlaylistTracks, playlistMemberCount } from "@/lib/playlistPermissions";
import { startSeededRadio } from "@/lib/radio";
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
import styles from "./collection.module.css";

function formatPreviewMb(bytes: number | null): string | null {
  if (!bytes || bytes <= 0) return null;
  const mb = bytes / (1024 * 1024);
  return mb < 1 ? "<1 MB" : `~${mb.toLocaleString("de-DE", { maximumFractionDigits: mb >= 100 ? 0 : 1 })} MB`;
}

/**
 * Icon toggle for the playlist's offline copy with live progress. The size preview
 * lives in the label/tooltip only, so the button keeps a fixed width and the action
 * row does not shift when the preview arrives or a download starts.
 */
function OfflineButton({ offline, filtered }: { offline: ReturnType<typeof usePlaylistOffline>; filtered: boolean }) {
  const { buttonRef, downloaded, pending, progress, sizePreviewBytes } = offline;
  const sizeHint = !downloaded ? formatPreviewMb(sizePreviewBytes) : null;
  const action =
    pending === "remove"
      ? "Offline-Download wird entfernt…"
      : pending === "download"
        ? progress ? `${progress.done} von ${progress.total} Titeln geprüft` : "Wird heruntergeladen…"
        : downloaded
          ? "Offline-Download entfernen"
          : sizeHint
            ? `Offline verfügbar machen (${sizeHint})`
            : "Offline verfügbar machen";
  const label = filtered ? `Gesamte Playlist · ${action}` : action;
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
  const [startingRadio, setStartingRadio] = useState(false);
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
    "Als MP3-ZIP exportieren",
    (templateId) => playlistExportUrl(id, templateId),
    <ImportIcon width={18} height={18} />,
    tracks.length > 0,
  );

  async function handleStartRadio() {
    if (startingRadio || tracks.length === 0) return;
    setStartingRadio(true);
    try {
      await startSeededRadio(tracks, `Radio – ${playlist.name}`);
    } catch {
      // startSeededRadio surfaces toast.error loudly.
    } finally {
      setStartingRadio(false);
    }
  }

  const items: CollectionMenuItem[] = [];
  if (filtered) {
    items.push({
      label: tracks.length === 1 ? "Ganze Playlist abspielen" : `Alle ${tracks.length} Titel abspielen`,
      icon: <PlayIcon width={18} height={18} />,
      onClick: () => playQueue(tracks, 0, playlist.name),
    });
  }
  if (displayedTracks.length > 0) {
    items.push(filtered ? { ...queueAll, label: "Treffer zur Warteschlange" } : queueAll);
    items.push({
      label: smartShuffle.pending ? "Smart Shuffle startet…" : "Smart Shuffle",
      icon: <SparklesIcon width={18} height={18} />,
      disabled: smartShuffle.pending,
      toolbarAction: "smart-shuffle",
      onClick: smartShuffle.start,
    });
  }
  if (tracks.length > 0) {
    items.push({
      label: startingRadio ? "Playlist-Radio startet…" : "Playlist-Radio starten",
      icon: <RadioIcon width={18} height={18} />,
      disabled: startingRadio,
      toolbarAction: "radio",
      onClick: () => void handleStartRadio(),
    });
  }
  if (canEdit && tracks.length > 1 && onDeduplicate) {
    items.push({
      label: "Duplikate prüfen",
      icon: <DedupIcon width={18} height={18} />,
      separated: items.length > 0,
      onClick: onDeduplicate,
    });
  }
  if (isOwner) {
    items.push(
      { label: "Details bearbeiten", icon: <EditIcon />, separated: items.length > 0, onClick: onEdit },
      { label: coverUploading ? "Cover wird hochgeladen…" : "Cover ändern", icon: <ImageIcon />, disabled: coverUploading, onClick: onPickCover },
      { label: "Mitwirkende & Einladungen", icon: <UsersIcon />, toolbarAction: "collaborators", onClick: onManageCollaborators },
      {
        label: visibility.pending ? "Sichtbarkeit wird geändert…" : playlist.is_public ? "Privat machen" : "Öffentlich machen",
        icon: playlist.is_public ? <LockIcon /> : <GlobeIcon />,
        disabled: visibility.pending,
        onClick: () => void visibility.toggle(),
      },
    );
  } else if (isCollaborator) {
    items.push({
      label: "Mitwirkende anzeigen",
      icon: <UsersIcon />,
      toolbarAction: "collaborators",
      separated: items.length > 0,
      onClick: onManageCollaborators,
    });
  }
  if (isOwner || isCollaborator) {
    items.push({
      label: "In Ordner verschieben",
      icon: <FolderIcon width={18} height={18} />,
      onClick: onMoveToFolder,
    });
  }
  items.push(...exportItems);
  if (isOwner) {
    items.push({ label: "Playlist löschen", icon: <TrashIcon />, danger: true, separated: true, onClick: onDelete });
  } else if (isCollaborator) {
    items.push({ label: "Playlist verlassen", icon: <LogOutIcon />, danger: true, separated: true, onClick: onLeave });
  }

  return (
    <>
      <PlayCollectionButton tracks={displayedTracks} context={playbackContext} />
      <ShuffleCollectionButton tracks={displayedTracks} context={playbackContext} smart={smartShuffle} />
      {tracks.length > 0 && (
        <button
          data-action="radio"
          type="button"
          onClick={() => void handleStartRadio()}
          disabled={startingRadio}
          aria-label="Playlist-Radio starten"
          title="Playlist-Radio starten"
          className={`action-icon h-11 w-11 ${styles.radio}`}
        >
          {startingRadio ? <SpinnerIcon width={20} height={20} className="animate-spin" /> : <RadioIcon width={20} height={20} />}
        </button>
      )}
      {offline.supported && tracks.length > 0 && <OfflineButton offline={offline} filtered={filtered} />}
      {(isOwner || isCollaborator) && (
        <button
          data-action="collaborators"
          type="button"
          onClick={onManageCollaborators}
          data-shared={isCollaborative || isCollaborator}
          title={isOwner ? "Mitwirkende & Einladungen" : "Mitwirkende"}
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
              ? `Gemeinsam (${memberCount})`
              : isOwner
                ? "Einladen"
                : "Mitwirkende"}
            <span className="sr-only">
              {isCollaborative ? (isOwner ? " Mitwirkende verwalten" : " Mitwirkende anzeigen") : isOwner ? " zur Playlist" : " anzeigen"}
            </span>
          </span>
        </button>
      )}
      <CollectionMenu label="Weitere Optionen für diese Playlist" items={items} />
      <OfflineDownloadNotice offline={offline} />
    </>
  );
}
