"use client";

import { useId, useState, type FormEvent } from "react";
import Modal from "@/components/Modal";
import {
  useCreatePlaylistFolder,
  useDeletePlaylistFolder,
  useRenamePlaylistFolder,
} from "@/hooks/usePlaylistFolders";
import type { PlaylistFolder } from "@/types";
import { userMessage } from "@/lib/userMessage";

const FOLDER_NAME_MAX_LENGTH = 120;

/**
 * Create a folder (no `folder`) or rename one. Mount it only while open, so the
 * field always starts from the folder's current name.
 */
export function FolderNameDialog({ folder, onClose }: { folder?: PlaylistFolder; onClose: () => void }) {
  const create = useCreatePlaylistFolder();
  const rename = useRenamePlaylistFolder();
  const mutation = folder ? rename : create;
  const formId = useId();
  const inputId = useId();
  const [name, setName] = useState(folder?.name ?? "");
  const trimmed = name.trim();

  function save(event: FormEvent) {
    event.preventDefault();
    if (!trimmed || mutation.isPending) return;
    if (folder) rename.mutate({ id: folder.id, name: trimmed }, { onSuccess: onClose });
    else create.mutate(trimmed, { onSuccess: onClose });
  }

  return (
    <Modal
      open
      size="sm"
      onClose={() => {
        if (!mutation.isPending) onClose();
      }}
      title={folder ? "Ordner umbenennen" : "Neuer Ordner"}
      footer={
        <>
          <button type="button" onClick={onClose} disabled={mutation.isPending} className="action-secondary">
            Abbrechen
          </button>
          <button type="submit" form={formId} disabled={!trimmed || mutation.isPending} className="action-primary">
            {mutation.isPending ? "Wird gespeichert…" : folder ? "Umbenennen" : "Erstellen"}
          </button>
        </>
      }
    >
      <form id={formId} onSubmit={save} className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <label className="label-mono flex items-baseline justify-between gap-3" htmlFor={inputId}>
            <span>Name</span>
            <span aria-hidden="true" className="tabular-nums">
              {name.length}/{FOLDER_NAME_MAX_LENGTH}
            </span>
          </label>
          <input
            id={inputId}
            className="field-input font-display text-lg font-bold tracking-tight placeholder:font-semibold"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="z. B. Sport"
            maxLength={FOLDER_NAME_MAX_LENGTH}
            autoComplete="off"
            required
            data-dialog-autofocus
          />
        </div>
        {mutation.isError && (
          <p role="alert" className="error-panel">
            {folder ? "Der Ordner konnte nicht umbenannt werden" : "Der Ordner konnte nicht erstellt werden"}: {userMessage(mutation.error)}
          </p>
        )}
      </form>
    </Modal>
  );
}

/** Confirms deleting a folder; its playlists return to the library top level. */
export function DeleteFolderDialog({ folder, onClose }: { folder: PlaylistFolder; onClose: () => void }) {
  const remove = useDeletePlaylistFolder();
  const count = folder.playlist_ids.length;
  return (
    <Modal
      open
      size="sm"
      onClose={() => {
        if (!remove.isPending) onClose();
      }}
      title="Ordner löschen?"
      description={
        count === 0 ? (
          <>„{folder.name}“ ist leer und wird gelöscht.</>
        ) : (
          <>
            „{folder.name}“ wird gelöscht. {count === 1 ? "Die Playlist darin bleibt" : `Die ${count} Playlists darin bleiben`} erhalten und
            {count === 1 ? " liegt" : " liegen"} wieder direkt in deiner Mediathek.
          </>
        )
      }
      footer={
        <>
          <button type="button" data-dialog-autofocus onClick={onClose} disabled={remove.isPending} className="action-secondary">
            Abbrechen
          </button>
          <button
            type="button"
            onClick={() => {
              if (!remove.isPending) remove.mutate(folder.id, { onSuccess: onClose });
            }}
            disabled={remove.isPending}
            className="action-secondary action-danger border-danger/40 hover:border-danger/70"
          >
            {remove.isPending ? "Wird gelöscht…" : "Löschen"}
          </button>
        </>
      }
    >
      {remove.isError ? (
        <p role="alert" className="error-panel">
          Der Ordner konnte nicht gelöscht werden: {userMessage(remove.error)}
        </p>
      ) : null}
    </Modal>
  );
}
