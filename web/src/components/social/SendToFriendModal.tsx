"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import {
  MAX_RECIPIENTS,
  MESSAGE_MAX_LENGTH,
  buildSendRequest,
  friendName,
  friendRelation,
  sendSubmitLabel,
  sentToast,
  shareTargetSummary,
} from "@/lib/sendToFriend";
import { invalidateSocial, useFriends } from "@/hooks/useSendToFriend";
import { useSendToFriendStore } from "@/store/sendToFriend";
import { toast } from "@/store/toast";
import Avatar from "@/components/Avatar";
import Modal from "@/components/Modal";
import QueryError from "@/components/ui/QueryError";
import { socialErrorMessage } from "./socialErrors";

const ROW =
  "group flex min-h-14 w-full min-w-0 cursor-pointer items-center gap-3 rounded-[var(--radius-control)] px-2 py-1.5 text-left transition-colors hover:bg-foreground/[0.06] has-[:focus-visible]:bg-foreground/[0.06] has-[:disabled]:cursor-default has-[:disabled]:opacity-50";

/**
 * "An Freund:in senden": pick friends (accounts you follow or that follow you),
 * add an optional message and send a track, album or playlist to their
 * "Gesendet an dich" inbox. Same API as the Android share sheet.
 */
export default function SendToFriendModal() {
  const target = useSendToFriendStore((s) => s.target);
  const session = useSendToFriendStore((s) => s.session);
  const close = useSendToFriendStore((s) => s.close);
  const qc = useQueryClient();
  const friends = useFriends(target !== null);
  const [selected, setSelected] = useState<number[]>([]);
  const [message, setMessage] = useState("");
  const [error, setError] = useState<string | null>(null);

  const [lastSession, setLastSession] = useState(session);
  if (session !== lastSession) {
    setLastSession(session);
    setSelected([]);
    setMessage("");
    setError(null);
  }

  const send = useMutation({
    mutationFn: (request: ReturnType<typeof buildSendRequest>) => api.sendToFriends(request),
    onMutate: () => setError(null),
    onSuccess: async (sent) => {
      toast.success(sentToast(sent));
      if (useSendToFriendStore.getState().session === session) close();
      await invalidateSocial(qc);
    },
    onError: (cause) => {
      if (useSendToFriendStore.getState().session === session) {
        setError(socialErrorMessage(cause, "Senden fehlgeschlagen."));
      }
    },
  });

  if (!target) return null;
  const summary = shareTargetSummary(target);
  const busy = send.isPending;

  function toggle(id: number) {
    setSelected((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || selected.length === 0) return;
    send.mutate(buildSendRequest(target!, selected, message));
  }

  const list = friends.data;
  const tooMany = selected.length > MAX_RECIPIENTS;

  return (
    <Modal
      open
      onClose={close}
      title="An Freund:in senden"
      description={
        <span className="block truncate">
          {[summary.title, summary.subtitle].filter(Boolean).join(" · ")}
        </span>
      }
      footer={
        list && list.length > 0 ? (
          <>
            <button type="button" onClick={close} disabled={busy} className="action-secondary">
              Abbrechen
            </button>
            <button
              type="submit"
              form="send-to-friend-form"
              disabled={busy || selected.length === 0 || tooMany}
              className="action-primary"
            >
              {busy ? "Wird gesendet…" : sendSubmitLabel(selected.length)}
            </button>
          </>
        ) : undefined
      }
    >
      <form id="send-to-friend-form" onSubmit={submit} aria-busy={busy} className="flex flex-col">
        {error && (
          <p role="alert" className="error-panel mb-3">
            {error}
          </p>
        )}
        <QueryError label="Deine Freund:innen" query={friends} />
        {friends.isPending && (
          <div role="status" aria-label="Freund:innen werden geladen" className="pt-1">
            {[0, 1, 2].map((row) => (
              <div key={row} className="flex items-center gap-3 py-2">
                <span className="skeleton h-10 w-10 shrink-0 rounded-full" />
                <span className="flex min-w-0 flex-1 flex-col gap-2">
                  <span className="skeleton h-3.5 w-1/2 rounded" />
                  <span className="skeleton h-3 w-1/4 rounded" />
                </span>
              </div>
            ))}
          </div>
        )}
        {list && list.length === 0 && (
          <div className="py-6 text-center">
            <p className="text-base font-semibold text-foreground">Noch keine Freund:innen</p>
            <p className="mx-auto mt-1.5 max-w-sm text-sm leading-relaxed text-muted">
              Folge Leuten auf ihrem Profil. Senden kannst du an alle, denen du folgst oder die dir folgen.
            </p>
          </div>
        )}
        {list && list.length > 0 && (
          <>
            <fieldset className="border-y border-hairline py-1">
              <legend className="label-mono flex w-full items-center justify-between pb-1">
                <span>Freund:innen</span>
                <span className="tabular-nums">
                  {selected.length > 0 ? `${selected.length} ausgewählt` : list.length}
                </span>
              </legend>
              {list.map((friend) => {
                const name = friendName(friend);
                return (
                  <label key={friend.id} className={ROW}>
                    <input
                      type="checkbox"
                      checked={selected.includes(friend.id)}
                      disabled={busy}
                      onChange={() => toggle(friend.id)}
                      className="h-4 w-4 shrink-0 cursor-pointer accent-[var(--accent)]"
                    />
                    <Avatar src={friend.avatar_url} name={name} size={40} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px] font-medium">{name}</span>
                      <span className="mt-0.5 block truncate text-xs text-muted">{friendRelation(friend)}</span>
                    </span>
                  </label>
                );
              })}
            </fieldset>
            {tooMany && (
              <p role="alert" className="mt-2 text-sm text-danger">
                Höchstens {MAX_RECIPIENTS} Empfänger:innen auf einmal.
              </p>
            )}
            <label htmlFor="send-to-friend-message" className="label-mono mt-4 pb-1.5">
              Nachricht (optional)
            </label>
            <textarea
              id="send-to-friend-message"
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              placeholder="Hör dir das an!"
              maxLength={MESSAGE_MAX_LENGTH}
              rows={3}
              disabled={busy}
              className="field-input min-h-20 resize-y py-2.5 text-sm"
            />
            <p className="mt-1 text-right font-mono text-[11px] tabular-nums text-subtle">
              {message.trim().length}/{MESSAGE_MAX_LENGTH}
            </p>
          </>
        )}
      </form>
    </Modal>
  );
}
