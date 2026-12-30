"use client";

import { useId, useState, type FormEvent } from "react";
import { useUpdatePlaylist } from "@/hooks/useLibrary";
import { useStrings } from "@/hooks/useStrings";
import Modal from "@/components/Modal";
import type { Playlist } from "@/types";
import { userMessage } from "@/lib/userMessage";
import { playlistPageStrings } from "./playlistPageStrings";

/**
 * Rename a playlist and edit its description. Mount it only while open, so
 * the form always starts from the playlist's current values.
 */
export default function EditPlaylistDialog({ id, playlist, onClose }: { id: string; playlist: Playlist; onClose: () => void }) {
  const s = useStrings(playlistPageStrings);
  const update = useUpdatePlaylist();
  const formId = useId();
  const errorId = useId();
  const [name, setName] = useState(playlist.name);
  const [description, setDescription] = useState(playlist.description ?? "");
  const [nameMissing, setNameMissing] = useState(false);

  function save(event: FormEvent) {
    event.preventDefault();
    if (update.isPending) return;
    const nextName = name.trim();
    if (!nextName) {
      setNameMissing(true);
      return;
    }
    update.mutate({ id, patch: { name: nextName, description } }, { onSuccess: onClose });
  }

  return (
    <Modal
      open
      onClose={() => {
        if (!update.isPending) onClose();
      }}
      title={s.edit.title}
      footer={
        <>
          <button type="button" onClick={onClose} disabled={update.isPending} className="action-secondary">
            {s.cancel}
          </button>
          <button type="submit" form={formId} disabled={update.isPending} className="action-primary">
            {update.isPending ? s.edit.saving : s.edit.save}
          </button>
        </>
      }
    >
      <form id={formId} onSubmit={save} className="flex flex-col gap-4" noValidate>
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          {s.edit.name}
          <input
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setNameMissing(false);
            }}
            required
            maxLength={200}
            data-dialog-autofocus
            disabled={update.isPending}
            aria-invalid={nameMissing || undefined}
            aria-describedby={nameMissing ? errorId : undefined}
            className="field-input font-normal"
          />
          {nameMissing && (
            <span id={errorId} role="alert" className="font-normal text-danger">
              {s.edit.nameMissing}
            </span>
          )}
        </label>
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          {s.edit.description}
          <textarea
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            disabled={update.isPending}
            rows={3}
            placeholder={s.edit.descriptionPlaceholder}
            className="field-input resize-none font-normal"
          />
        </label>
        {update.isError && (
          <p role="alert" className="error-panel">
            {s.edit.failed(userMessage(update.error))}
          </p>
        )}
      </form>
    </Modal>
  );
}
