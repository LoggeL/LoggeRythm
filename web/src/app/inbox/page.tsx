"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { formatRelativeDate } from "@/lib/format";
import {
  friendName,
  inboxEntryHref,
  inboxKindLabel,
  newestInboxId,
  unreadLabel,
  type InboxEntry,
} from "@/lib/sendToFriend";
import { invalidateSocial, socialKeys, useCanUseSocial, useInbox } from "@/hooks/useSendToFriend";
import { useMe } from "@/hooks/useAuth";
import { usePlayerStore } from "@/store/player";
import { toast } from "@/store/toast";
import Avatar from "@/components/Avatar";
import Cover from "@/components/ui/Cover";
import EmptyState from "@/components/ui/EmptyState";
import QueryError from "@/components/ui/QueryError";
import { RowListSkeleton } from "@/components/Skeleton";
import { CheckIcon, ChevronRightIcon, InboxIcon, PlayIcon } from "@/components/icons";
import { socialErrorMessage } from "@/components/social/socialErrors";

/** "Gesendet an dich": what friends sent, newest first; a click plays or opens it. */
export default function InboxPage() {
  const account = useMe();
  const allowed = useCanUseSocial();
  const inbox = useInbox();
  const qc = useQueryClient();
  const router = useRouter();
  const playQueue = usePlayerStore((s) => s.playQueue);
  const [busyId, setBusyId] = useState<number | "all" | null>(null);

  const items = inbox.data?.items ?? [];
  const unread = inbox.data?.unread_count ?? 0;

  async function markRead(ids: number[] | { upToId: number }): Promise<boolean> {
    try {
      const unreadLeft = Array.isArray(ids)
        ? await api.markInboxRead(ids)
        : await api.markInboxReadAll(ids.upToId);
      qc.setQueryData(socialKeys.unread, unreadLeft);
    } catch (cause) {
      toast.error(socialErrorMessage(cause, "Konnte nicht als gelesen markiert werden."));
      return false;
    }
    await invalidateSocial(qc);
    return true;
  }

  async function open(entry: InboxEntry) {
    if (busyId !== null) return;
    setBusyId(entry.id);
    try {
      if (!entry.read && !(await markRead([entry.id]))) return;
      if (entry.item_type === "track") {
        if (!entry.track) throw new Error(`Eintrag ${entry.id} ist ein Titel ohne Titeldaten`);
        playQueue([entry.track], 0, entry.title);
        return;
      }
      const href = inboxEntryHref(entry);
      if (href === null) throw new Error(`Eintrag ${entry.id} hat kein Ziel`);
      router.push(href);
    } catch (cause) {
      toast.error(socialErrorMessage(cause, "Konnte nicht geöffnet werden."));
    } finally {
      setBusyId(null);
    }
  }

  async function markAllRead() {
    if (busyId !== null) return;
    // Up to the newest listed item, so unread items older than the listed page are cleared too.
    const upToId = newestInboxId(items);
    if (upToId === null) {
      throw new Error(`Gesendet an dich zeigt ${unread} ungelesene Einträge, aber keinen Eintrag`);
    }
    setBusyId("all");
    try {
      await markRead({ upToId });
    } finally {
      setBusyId(null);
    }
  }

  if (account.isSuccess && !allowed) {
    return (
      <EmptyState
        icon={<InboxIcon width={24} height={24} />}
        title="Gesendet an dich"
        action={
          <Link href="/account" className="action-secondary">
            Zum Konto
          </Link>
        }
      >
        Sobald dein Konto freigeschaltet ist, siehst du hier, was dir Freund:innen senden.
      </EmptyState>
    );
  }

  return (
    <div>
      <header className="flex flex-wrap items-end justify-between gap-4 pb-7 pt-2">
        <div className="min-w-0">
          <p className="page-eyebrow">Posteingang</p>
          <h1 className="page-title">Gesendet an dich</h1>
          <p className="mt-2 text-sm text-muted">
            {unread > 0 ? unreadLabel(unread) : "Titel, Alben und Playlists von Freund:innen"}
          </p>
        </div>
        {unread > 0 && (
          <button
            type="button"
            onClick={() => void markAllRead()}
            disabled={busyId !== null}
            className="action-secondary"
          >
            <CheckIcon width={16} height={16} />
            {busyId === "all" ? "Wird markiert…" : "Alle als gelesen markieren"}
          </button>
        )}
      </header>

      <QueryError label="Deine Empfehlungen" query={inbox} className="mb-4" />
      {inbox.isPending && allowed && <RowListSkeleton count={5} />}
      {inbox.isSuccess && items.length === 0 && (
        <EmptyState icon={<InboxIcon width={24} height={24} />} title="Noch nichts erhalten">
          Wenn dir jemand Musik sendet, erscheint sie hier. Senden können dir alle, denen du folgst oder die dir folgen.
        </EmptyState>
      )}
      {items.length > 0 && (
        <ul className="flex flex-col gap-1" aria-busy={busyId !== null}>
          {items.map((entry) => (
            <li key={entry.id}>
              <InboxRow entry={entry} disabled={busyId !== null} onOpen={() => void open(entry)} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function InboxRow({ entry, disabled, onOpen }: { entry: InboxEntry; disabled: boolean; onOpen: () => void }) {
  const sender = friendName(entry.sender);
  const isTrack = entry.item_type === "track";
  const action = isTrack ? `${entry.title} abspielen` : `${entry.title} öffnen`;
  const when = formatRelativeDate(entry.created_at);
  return (
    <button
      type="button"
      onClick={onOpen}
      disabled={disabled}
      aria-label={`${entry.read ? "" : "Neu: "}${action}, gesendet von ${sender}`}
      className="group flex w-full min-w-0 items-center gap-3 rounded-[var(--radius-control)] px-2 py-2 text-left transition-colors hover:bg-foreground/[0.06] focus-visible:bg-foreground/[0.06] disabled:opacity-60 sm:px-3"
    >
      <Cover src={entry.cover_url} className="h-14 w-14 rounded-art" />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          {!entry.read && <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-accent" />}
          <span className={`truncate text-[15px] ${entry.read ? "font-medium" : "font-bold"}`}>{entry.title}</span>
        </span>
        <span className="mt-0.5 block truncate text-xs text-muted">
          {[inboxKindLabel(entry.item_type), entry.subtitle].filter((part) => part.length > 0).join(" · ")}
        </span>
        <span className="mt-1 flex min-w-0 items-center gap-1.5 text-xs text-muted">
          <Avatar src={entry.sender.avatar_url} name={sender} size={16} />
          <span className="truncate">
            von <span className="font-semibold text-foreground">{sender}</span>
            {when && ` · ${when}`}
          </span>
        </span>
        {entry.message && (
          <span className="mt-1.5 block text-sm leading-snug text-foreground [overflow-wrap:anywhere]">
            „{entry.message}“
          </span>
        )}
      </span>
      <span aria-hidden="true" className="grid h-10 w-10 shrink-0 place-items-center text-muted group-hover:text-foreground">
        {isTrack ? <PlayIcon width={18} height={18} /> : <ChevronRightIcon width={18} height={18} />}
      </span>
    </button>
  );
}
