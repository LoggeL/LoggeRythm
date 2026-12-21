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
import { folderCountLabel, folderOfPlaylist } from "@/lib/playlistFolders";
import { userMessage } from "@/lib/userMessage";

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
      title="In Ordner verschieben"
      description={<>Wähle einen Ordner für „{playlistName}“.</>}
      footer={
        <button type="button" onClick={onClose} disabled={busy} className="action-secondary">
          Abbrechen
        </button>
      }
    >
      <div className="flex flex-col gap-4">
        <QueryError label="Deine Ordner" query={folders} />
        {folders.isLoading && (
          <p role="status" className="text-sm text-muted">
            Ordner werden geladen…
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
                onClick={() => moveTo(null, "Mediathek")}
              >
                <LibraryIcon width={20} height={20} className="shrink-0 text-muted" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate font-semibold">Kein Ordner</span>
                {current === null && <CheckIcon width={18} height={18} className="text-accent" aria-label="Aktuell" />}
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
                    {isCurrent && <CheckIcon width={18} height={18} className="text-accent" aria-label="Aktuell" />}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {folders.data && (
          <form onSubmit={createAndMove} className="flex flex-col gap-2">
            <label className="label-mono" htmlFor={inputId}>
              Neuer Ordner
            </label>
            <div className="flex gap-2">
              <input
                id={inputId}
                className="field-input min-w-0 flex-1"
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                placeholder="Ordnername"
                maxLength={120}
                autoComplete="off"
              />
              <button type="submit" className="action-secondary shrink-0" disabled={!newName.trim() || busy} aria-label="Ordner erstellen und Playlist hineinverschieben">
                <PlusIcon width={18} height={18} aria-hidden="true" />
                {create.isPending ? "Wird erstellt…" : "Erstellen"}
              </button>
            </div>
          </form>
        )}
        {(move.isError || create.isError) && (
          <p role="alert" className="error-panel">
            {move.isError
              ? `Die Playlist konnte nicht verschoben werden: ${userMessage(move.error)}`
              : `Der Ordner konnte nicht erstellt werden: ${userMessage(create.error)}`}
          </p>
        )}
      </div>
    </Modal>
  );
}
