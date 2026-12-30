"use client";

import { useRouter } from "next/navigation";
import { useLeavePlaylist } from "@/hooks/useLibrary";
import { useStrings } from "@/hooks/useStrings";
import Modal from "@/components/Modal";
import { userMessage } from "@/lib/userMessage";
import { playlistPageStrings } from "./playlistPageStrings";

/** Confirms leaving a shared/collaborative playlist, then returns to the library. */
export default function LeavePlaylistDialog({
  id,
  name,
  onClose,
  onLeft,
}: {
  id: string;
  name: string;
  onClose: () => void;
  /** Optional custom post-leave callback; defaults to navigating to `/library`. */
  onLeft?: () => void;
}) {
  const s = useStrings(playlistPageStrings);
  const router = useRouter();
  const leave = useLeavePlaylist();

  return (
    <Modal
      open
      size="sm"
      onClose={() => {
        if (!leave.isPending) onClose();
      }}
      title={s.leave.title}
      description={s.leave.body(name)}
      footer={
        <>
          <button
            type="button"
            data-dialog-autofocus
            onClick={onClose}
            disabled={leave.isPending}
            className="action-secondary"
          >
            {s.cancel}
          </button>
          <button
            type="button"
            onClick={() => {
              if (!leave.isPending) {
                leave.mutate(id, {
                  onSuccess: () => {
                    onClose();
                    if (onLeft) onLeft();
                    else router.push("/library");
                  },
                });
              }
            }}
            disabled={leave.isPending}
            className="action-secondary action-danger border-danger/40 hover:border-danger/70"
          >
            {leave.isPending ? s.leave.busy : s.leave.confirm}
          </button>
        </>
      }
    >
      {leave.isError ? (
        <p role="alert" className="error-panel">
          {s.leave.failed(userMessage(leave.error))}
        </p>
      ) : null}
    </Modal>
  );
}
