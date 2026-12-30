"use client";

import { useId, useState, type FormEvent } from "react";
import Modal from "@/components/Modal";
import {
  useCreatePlaylistFolder,
  useDeletePlaylistFolder,
  useRenamePlaylistFolder,
} from "@/hooks/usePlaylistFolders";
import { useStrings } from "@/hooks/useStrings";
import type { PlaylistFolder } from "@/types";
import { userMessage } from "@/lib/userMessage";
import { libraryStrings } from "../libraryStrings";

const FOLDER_NAME_MAX_LENGTH = 120;

/**
 * Create a folder (no `folder`) or rename one. Mount it only while open, so the
 * field always starts from the folder's current name.
 */
export function FolderNameDialog({ folder, onClose }: { folder?: PlaylistFolder; onClose: () => void }) {
  const s = useStrings(libraryStrings);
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
      title={folder ? s.folders.renameTitle : s.folders.newFolder}
      footer={
        <>
          <button type="button" onClick={onClose} disabled={mutation.isPending} className="action-secondary">
            {s.cancel}
          </button>
          <button type="submit" form={formId} disabled={!trimmed || mutation.isPending} className="action-primary">
            {mutation.isPending ? s.folders.saving : folder ? s.folders.rename : s.folders.create}
          </button>
        </>
      }
    >
      <form id={formId} onSubmit={save} className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <label className="label-mono flex items-baseline justify-between gap-3" htmlFor={inputId}>
            <span>{s.name}</span>
            <span aria-hidden="true" className="tabular-nums">
              {name.length}/{FOLDER_NAME_MAX_LENGTH}
            </span>
          </label>
          <input
            id={inputId}
            className="field-input font-display text-lg font-bold tracking-tight placeholder:font-semibold"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={s.folders.namePlaceholder}
            maxLength={FOLDER_NAME_MAX_LENGTH}
            autoComplete="off"
            required
            data-dialog-autofocus
          />
        </div>
        {mutation.isError && (
          <p role="alert" className="error-panel">
            {folder ? s.folders.renameFailed(userMessage(mutation.error)) : s.folders.createFailed(userMessage(mutation.error))}
          </p>
        )}
      </form>
    </Modal>
  );
}

/** Confirms deleting a folder; its playlists return to the library top level. */
export function DeleteFolderDialog({ folder, onClose }: { folder: PlaylistFolder; onClose: () => void }) {
  const s = useStrings(libraryStrings);
  const remove = useDeletePlaylistFolder();
  return (
    <Modal
      open
      size="sm"
      onClose={() => {
        if (!remove.isPending) onClose();
      }}
      title={s.folders.deleteTitle}
      description={s.folders.deleteBody(folder.name, folder.playlist_ids.length)}
      footer={
        <>
          <button type="button" data-dialog-autofocus onClick={onClose} disabled={remove.isPending} className="action-secondary">
            {s.cancel}
          </button>
          <button
            type="button"
            onClick={() => {
              if (!remove.isPending) remove.mutate(folder.id, { onSuccess: onClose });
            }}
            disabled={remove.isPending}
            className="action-secondary action-danger border-danger/40 hover:border-danger/70"
          >
            {remove.isPending ? s.folders.deleting : s.folders.deleteConfirm}
          </button>
        </>
      }
    >
      {remove.isError ? (
        <p role="alert" className="error-panel">
          {s.folders.deleteFailed(userMessage(remove.error))}
        </p>
      ) : null}
    </Modal>
  );
}
