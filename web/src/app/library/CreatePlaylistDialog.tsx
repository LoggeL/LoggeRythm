"use client";

import { useState } from "react";
import Modal from "@/components/Modal";
import Switch from "@/components/ui/Switch";
import { useCreatePlaylist } from "@/hooks/useLibrary";
import { userMessage } from "@/lib/userMessage";

export default function CreatePlaylistDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [isCollaborative, setIsCollaborative] = useState(false);
  const createPlaylist = useCreatePlaylist();

  return (
    <Modal
      open={open}
      title="Playlist erstellen"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="action-secondary" onClick={onClose}>
            Abbrechen
          </button>
          <button
            type="submit"
            form="library-playlist-form"
            className="action-primary"
            disabled={!name.trim() || createPlaylist.isPending}
          >
            {createPlaylist.isPending ? "Wird erstellt…" : "Playlist erstellen"}
          </button>
        </>
      }
    >
      <form
        id="library-playlist-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!name.trim() || createPlaylist.isPending) return;
          createPlaylist.mutate(
            {
              name: name.trim(),
              description: description.trim() || undefined,
              is_collaborative: isCollaborative,
            },
            {
              onSuccess: () => {
                setName("");
                setDescription("");
                setIsCollaborative(false);
                onClose();
              },
            },
          );
        }}
        className="flex flex-col gap-5"
      >
        <div className="flex flex-col gap-2">
          <label className="label-mono flex items-baseline justify-between gap-3" htmlFor="library-playlist-name">
            <span>Name</span>
            <span aria-hidden="true" className="tabular-nums">
              {name.length}/200
            </span>
          </label>
          <input
            id="library-playlist-name"
            className="field-input font-display text-lg font-bold tracking-tight placeholder:font-semibold"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Meine neue Playlist"
            maxLength={200}
            autoComplete="off"
            required
            data-dialog-autofocus
          />
        </div>
        <div className="flex flex-col gap-2">
          <label className="label-mono flex items-baseline justify-between gap-3" htmlFor="library-playlist-description">
            <span>Beschreibung</span>
            <span>Optional</span>
          </label>
          <textarea
            id="library-playlist-description"
            className="field-input min-h-24 resize-y text-sm leading-relaxed"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </div>
        <div className="flex items-center justify-between gap-4 rounded-[var(--radius-control)] border border-hairline bg-foreground/[0.03] px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-foreground">
              Gemeinsame Playlist
            </p>
            <p className="mt-0.5 text-xs leading-relaxed text-muted">
              Eingeladene Hörer können Titel hinzufügen. Einladen kannst du sie danach in der Playlist.
            </p>
          </div>
          <Switch label="Gemeinsame Playlist" checked={isCollaborative} disabled={createPlaylist.isPending} onChange={setIsCollaborative} />
        </div>
        {createPlaylist.isError && (
          <p role="alert" className="error-panel">
            Die Playlist konnte nicht erstellt werden:{" "}
            {userMessage(createPlaylist.error)}
          </p>
        )}
      </form>
    </Modal>
  );
}
