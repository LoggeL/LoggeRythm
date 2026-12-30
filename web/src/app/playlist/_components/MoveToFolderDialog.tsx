"use client";

import { useId, useState, type FormEvent } from "react";
import Modal from "@/components/Modal";
import QueryError from "@/components/ui/QueryError";
import { CheckIcon, FolderIcon, LibraryIcon, PlusIcon } from "@/components/icons";
import {
  useCreatePlaylistFolder,
  useMovePlaylistToFolder,
  usePlaylistFolders,
} from "@/hooks/usePlaylistFolders";
import { useStrings } from "@/hooks/useStrings";
import { folderCountLabel, folderOfPlaylist } from "@/lib/playlistFolders";
import { userMessage } from "@/lib/userMessage";
import { playlistToolsStrings } from "./playlistToolsStrings";

const ROW =
  "flex min-h-12 w-full items-center gap-3 rounded-[var(--radius-control)] px-3 py-2 text-left text-sm transition-colors hover:bg-foreground/[0.06] disabled:opacity-60";

/**
 * Pick the library folder for a playlist, return it to the top level, or
 * create a new folder and move the playlist straight into it.
 */
export default function MoveToFolderDialog({
  playlistId,
  playlistName,
  onClose,
}: {
  playlistId: number;
  playlistName: string;
  onClose: () => void;
}) {
  const s = useStrings(playlistToolsStrings).folder;
  const folders = usePlaylistFolders();
  const move = useMovePlaylistToFolder();
  const create = useCreatePlaylistFolder();
  const inputId = useId();
  const [newName, setNewName] = useState("");
  const busy = move.isPending || create.isPending;
  const current = folders.data ? folderOfPlaylist(folders.data, playlistId) : null;

  function moveTo(folderId: number | null, targetName: string) {
    if (busy) return;
    move.mutate(
      { playlistId, folderId, fromFolderId: current?.id ?? null, targetName },
      { onSuccess: onClose },
    );
  }

  function createAndMove(event: FormEvent) {
    event.preventDefault();
    const name = newName.trim();
    if (!name || busy) return;
    create.mutate(name, { onSuccess: (folder) => moveTo(folder.id, folder.name) });
  }

  return (
    <Modal
      open
      size="sm"
      onClose={() => {
        if (!busy) onClose();
      }}
      title={s.title}
      description={s.description(playlistName)}
      footer={
        <button type="button" onClick={onClose} disabled={busy} className="action-secondary">
          {s.cancel}
        </button>
      }
    >
      <div className="flex flex-col gap-4">
        <QueryError label={s.label} query={folders} />
        {folders.isLoading && (
          <p role="status" className="text-sm text-muted">
            {s.loading}
          </p>
        )}
        {folders.data && (
          <ul className="-mx-3 flex flex-col">
            <li>
              <button
                type="button"
                className={ROW}
                disabled={busy || current === null}
                aria-current={current === null ? "true" : undefined}
                onClick={() => moveTo(null, s.library)}
              >
                <LibraryIcon width={20} height={20} className="shrink-0 text-muted" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate font-semibold">{s.none}</span>
                {current === null && <CheckIcon width={18} height={18} className="text-accent" aria-label={s.current} />}
              </button>
            </li>
            {folders.data.map((folder) => {
              const isCurrent = current?.id === folder.id;
              return (
                <li key={folder.id}>
                  <button
                    type="button"
                    className={ROW}
                    disabled={busy || isCurrent}
                    aria-current={isCurrent ? "true" : undefined}
                    onClick={() => moveTo(folder.id, folder.name)}
                  >
                    <FolderIcon width={20} height={20} className="shrink-0 text-muted" aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">{folder.name}</span>
                      <span className="block truncate text-xs text-muted">{folderCountLabel(folder.playlist_ids.length)}</span>
                    </span>
                    {isCurrent && <CheckIcon width={18} height={18} className="text-accent" aria-label={s.current} />}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {folders.data && (
          <form onSubmit={createAndMove} className="flex flex-col gap-2">
            <label className="label-mono" htmlFor={inputId}>
              {s.newFolder}
            </label>
            <div className="flex gap-2">
              <input
                id={inputId}
                className="field-input min-w-0 flex-1"
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                placeholder={s.namePlaceholder}
                maxLength={120}
                autoComplete="off"
              />
              <button type="submit" className="action-secondary shrink-0" disabled={!newName.trim() || busy} aria-label={s.createAndMove}>
                <PlusIcon width={18} height={18} aria-hidden="true" />
                {create.isPending ? s.creating : s.create}
              </button>
            </div>
          </form>
        )}
        {(move.isError || create.isError) && (
          <p role="alert" className="error-panel">
            {move.isError
              ? s.moveFailed(userMessage(move.error))
              : s.createFailed(userMessage(create.error))}
          </p>
        )}
      </div>
    </Modal>
  );
}
