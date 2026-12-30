"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import Modal from "@/components/Modal";
import Cover from "@/components/ui/Cover";
import EmptyState from "@/components/ui/EmptyState";
import { DownloadIcon, DownloadedIcon, PlayIcon, ShuffleIcon } from "@/components/icons";
import { useDownloads } from "@/hooks/useDownloads";
import { useStrings } from "@/hooks/useStrings";
import { legacyPlaylistTracks, type DownloadEntry } from "@/lib/offlineDownloads";
import { userMessage } from "@/lib/userMessage";
import { usePlayerStore } from "@/store/player";
import { toast } from "@/store/toast";
import { libraryStrings } from "../libraryStrings";
import TabHeader from "./TabHeader";

/** Liked Songs were stored under their name in the language of that time. */
function entryName(id: string, info: DownloadEntry): string {
  return info.kind === "liked" || id === "liked" ? libraryStrings.likedSongs : info.name;
}

function kindLabel(info: DownloadEntry): string {
  return info.kind === "liked" ? libraryStrings.likedSongs : libraryStrings.downloads.kinds[info.kind ?? "playlist"];
}

function entryHref(id: string, info: DownloadEntry): string {
  if (info.kind === "liked" || id === "liked") return "/library?tab=liked";
  if (info.kind === "album" || id.startsWith("album:")) {
    return `/album/${encodeURIComponent(id.replace(/^album:/, ""))}`;
  }
  return `/playlist/${encodeURIComponent(id)}`;
}

function playOfflineEntry(id: string, info: DownloadEntry, shuffled: boolean) {
  const tracks = info.tracks;
  if (!tracks || tracks.length === 0) {
    toast.info(libraryStrings.downloads.reloadNeeded);
    return;
  }
  usePlayerStore.getState().playQueue(tracks, shuffled ? "shuffle" : 0, entryName(id, info));
}

/** Collections stored for offline listening on this device (playable with zero network). */
export default function DownloadsTab({
  playlistsHref,
  offlineOnly = false,
}: {
  playlistsHref: string;
  offlineOnly?: boolean;
}) {
  const s = useStrings(libraryStrings);
  const { downloads, removeDownload, clearAllDownloads, supported } = useDownloads();
  const [removing, setRemoving] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);
  const removeRequest = useRef<string | null>(null);
  const entries = Object.entries(downloads);

  const playOffline = playOfflineEntry;

  async function handleRemove(id: string) {
    if (removeRequest.current !== null) return;
    removeRequest.current = id;
    setRemoving(id);
    try {
      if (downloads[id].trackIds) {
        await removeDownload(id);
      } else {
        await removeDownload(id, await legacyPlaylistTracks(id, downloads[id].name));
      }
      toast.info(libraryStrings.downloads.removed);
    } catch (error) {
      toast.error(libraryStrings.downloads.removeFailed(userMessage(error)));
    } finally {
      removeRequest.current = null;
      setRemoving(null);
    }
  }

  async function handleClear() {
    if (removeRequest.current !== null) return;
    removeRequest.current = "all";
    setRemoving("all");
    setClearError(null);
    try {
      await clearAllDownloads();
      setConfirmClear(false);
      toast.info(libraryStrings.downloads.cleared);
    } catch (error) {
      setClearError(libraryStrings.downloads.clearFailed(userMessage(error)));
    } finally {
      removeRequest.current = null;
      setRemoving(null);
    }
  }

  return (
    <section aria-labelledby="download-heading" className="@container/downloads">
      <TabHeader id="download-heading" title={s.downloads.title} meta={s.downloads.deviceOnly} />

      {!supported ? (
        <EmptyState icon={<DownloadIcon width={24} height={24} />} title={s.downloads.unsupported}>
          {s.downloads.unsupportedBody}
        </EmptyState>
      ) : entries.length === 0 ? (
        <EmptyState
          icon={<DownloadIcon width={24} height={24} />}
          title={s.downloads.empty}
          action={
            !offlineOnly && (
              <Link href={playlistsHref} scroll={false} className="action-secondary">
                {s.downloads.openPlaylists}
              </Link>
            )
          }
        >
          {s.downloads.emptyBody}
        </EmptyState>
      ) : (
        <ul className="flex flex-col divide-y divide-hairline">
          {entries.map(([id, info]) => {
            const hasSnapshot = Array.isArray(info.tracks) && info.tracks.length > 0;
            const name = entryName(id, info);
            const titleBlock = (
              <>
                <span className="block text-sm font-semibold [overflow-wrap:anywhere] group-hover:underline">{name}</span>
                <span className="mt-0.5 block text-xs text-muted">
                  {s.downloads.summary(kindLabel(info), info.total)}
                </span>
              </>
            );
            return (
              <li key={id} className="grid grid-cols-[3rem_minmax(0,1fr)] items-center gap-3 py-4 @[28rem]/downloads:grid-cols-[3rem_minmax(0,1fr)_auto]">
                {info.cover ? (
                  <Cover src={info.cover} className="h-12 w-12 shrink-0 rounded-lg" />
                ) : (
                  <span aria-hidden="true" className="grid h-12 w-12 shrink-0 place-items-center rounded-lg bg-white/[0.07] text-success">
                    <DownloadedIcon width={20} height={20} />
                  </span>
                )}
                {offlineOnly ? (
                  <div className="min-w-0 flex-1">{titleBlock}</div>
                ) : (
                  <Link href={entryHref(id, info)} className="group min-w-0 flex-1">
                    {titleBlock}
                  </Link>
                )}
                <div className="col-span-2 flex items-center gap-2 @[28rem]/downloads:col-span-1">
                  {hasSnapshot && (
                    <>
                      <button
                        type="button"
                        onClick={() => playOffline(id, info, false)}
                        aria-label={s.downloads.play(name)}
                        title={s.downloads.playShort}
                        className="play-fab h-11 w-11 shadow-none"
                      >
                        <PlayIcon width={17} height={17} />
                      </button>
                      <button
                        type="button"
                        onClick={() => playOffline(id, info, true)}
                        aria-label={s.downloads.shuffle(name)}
                        title={s.downloads.shuffleShort}
                        className="action-icon h-11 w-11"
                      >
                        <ShuffleIcon width={17} height={17} />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleRemove(id)}
                    disabled={removing !== null}
                    aria-label={s.downloads.removeLabel(name)}
                    className="action-secondary ml-auto min-h-11 shrink-0 px-4 text-xs sm:min-h-9"
                  >
                    {removing === id ? s.downloads.removing : s.downloads.remove}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {supported && entries.length > 0 && (
        <div className="mt-4 flex justify-end border-t border-hairline pt-3">
          <button
            type="button"
            className="min-h-11 rounded-lg px-2 text-sm text-muted hover:text-danger focus-visible:text-danger"
            disabled={removing !== null}
            onClick={() => {
              setClearError(null);
              setConfirmClear(true);
            }}
          >
            {s.downloads.clearAll}
          </button>
        </div>
      )}

      <Modal
        open={confirmClear}
        title={s.downloads.clearAll}
        description={s.downloads.clearBody}
        onClose={() => {
          if (removing !== "all") setConfirmClear(false);
        }}
        footer={
          <>
            <button type="button" data-dialog-autofocus className="action-secondary" disabled={removing === "all"} onClick={() => setConfirmClear(false)}>
              {s.cancel}
            </button>
            <button type="button" className="action-secondary action-danger" disabled={removing === "all"} onClick={() => void handleClear()}>
              {removing === "all" ? s.downloads.clearing : s.downloads.clear}
            </button>
          </>
        }
      >
        <ul className="flex flex-col gap-2 text-sm">
          {entries.map(([id, info]) => (
            <li key={id} className="truncate">
              {entryName(id, info)} <span className="text-muted">{s.downloads.tracks(info.total)}</span>
            </li>
          ))}
        </ul>
        {clearError && (
          <p role="alert" className="error-panel mt-4">
            {clearError}
          </p>
        )}
      </Modal>
    </section>
  );
}
