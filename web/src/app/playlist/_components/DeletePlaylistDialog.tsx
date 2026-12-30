"use client";

import { useRouter } from "next/navigation";
import { useDeletePlaylist } from "@/hooks/useLibrary";
import { useStrings } from "@/hooks/useStrings";
import Modal from "@/components/Modal";
import { userMessage } from "@/lib/userMessage";
import { playlistPageStrings } from "./playlistPageStrings";

/** Confirms deleting a playlist, then returns to the library. */
export default function DeletePlaylistDialog({ id, name, onClose }: { id: string; name: string; onClose: () => void }) {
  const s = useStrings(playlistPageStrings);
  const router = useRouter();
  const remove = useDeletePlaylist();

  return (
    <Modal
      open
      size="sm"
      onClose={() => {
        if (!remove.isPending) onClose();
      }}
      title={s.delete.title}
      description={s.delete.body(name)}
      footer={
        <>
          <button type="button" data-dialog-autofocus onClick={onClose} disabled={remove.isPending} className="action-secondary">
            {s.cancel}
          </button>
          <button
            type="button"
            onClick={() => {
              if (!remove.isPending) remove.mutate(id, { onSuccess: () => router.push("/library") });
            }}
            disabled={remove.isPending}
            className="action-secondary action-danger border-danger/40 hover:border-danger/70"
          >
            {remove.isPending ? s.delete.busy : s.delete.confirm}
          </button>
        </>
      }
    >
      {remove.isError ? (
        <p role="alert" className="error-panel">
          {s.delete.failed(userMessage(remove.error))}
        </p>
      ) : null}
    </Modal>
  );
}
