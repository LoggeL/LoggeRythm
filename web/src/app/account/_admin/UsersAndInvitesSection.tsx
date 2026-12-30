"use client";

import { useState, useSyncExternalStore } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { toast } from "@/store/toast";
import Avatar from "@/components/Avatar";
import ConfirmDialog from "@/components/ConfirmDialog";
import EmptyState from "@/components/ui/EmptyState";
import { CopyIcon } from "@/components/feedbackIcons";
import { UserIcon } from "@/components/icons";
import type { AdminUser, InviteInfo } from "@/types";
import { Badge, formatCount, formatDay, RowsSkeleton, SectionError, SettingsCard, StatusBadge } from "@/app/account/presentation";
import { useStrings } from "@/hooks/useStrings";
import { userMessage } from "@/lib/userMessage";
import { usersAndInvitesStrings } from "./usersAndInvitesStrings";

const subscribeNever = () => () => undefined;

function UsersCard() {
  const s = useStrings(usersAndInvitesStrings).users;
  const qc = useQueryClient();
  const [pendingDelete, setPendingDelete] = useState<AdminUser | null>(null);
  const { data, isLoading, isFetching, error, refetch } = useQuery<AdminUser[]>({
    queryKey: ["admin-users"],
    queryFn: api.adminUsers,
  });

  const approve = useMutation({
    mutationFn: (id: string | number) => api.approveUser(id),
    onSuccess: () => {
      toast.success(usersAndInvitesStrings.users.approved);
      qc.invalidateQueries({ queryKey: ["admin-users"] });
      qc.invalidateQueries({ queryKey: ["admin-usage"] });
    },
    onError: (err) => toast.error(usersAndInvitesStrings.users.approveFailed(userMessage(err))),
  });

  const remove = useMutation({
    mutationFn: (id: string | number) => api.deleteUser(id),
    onSuccess: () => {
      toast.success(usersAndInvitesStrings.users.removed);
      setPendingDelete(null);
      qc.invalidateQueries({ queryKey: ["admin-users"] });
      qc.invalidateQueries({ queryKey: ["admin-usage"] });
      qc.invalidateQueries({ queryKey: ["admin-usage-user"] });
    },
    onError: (err) => toast.error(usersAndInvitesStrings.users.removeFailed(userMessage(err))),
  });

  const pendingCount = data?.filter((user) => !user.is_approved).length ?? 0;

  return (
    <SettingsCard
      title={s.title}
      description={s.description}
      icon={<UserIcon width={18} height={18} />}
      action={pendingCount > 0 ? <Badge tone="warning">{s.waiting(formatCount(pendingCount))}</Badge> : undefined}
    >
      <ConfirmDialog
        open={pendingDelete !== null}
        title={s.removeTitle}
        confirmLabel={s.removeConfirm}
        destructive
        busy={remove.isPending}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          if (!pendingDelete) throw new Error(s.nothingSelected);
          remove.mutate(pendingDelete.id);
        }}
      >
        {pendingDelete &&
          s.removeBody(pendingDelete.display_name || pendingDelete.email, pendingDelete.email)}
      </ConfirmDialog>

      {isLoading && <RowsSkeleton label={s.loading} />}
      {error && <SectionError label={s.list} error={error} retrying={isFetching} onRetry={() => void refetch()} />}
      {data && data.length === 0 && (
        <EmptyState icon={<UserIcon />} title={s.empty}>
          {s.emptyHint}
        </EmptyState>
      )}
      {data && data.length > 0 && (
        <ul className="flex flex-col">
          {data.map((user) => {
            const label = user.display_name || user.email;
            return (
              <li
                key={String(user.id)}
                className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-hairline py-3 first:border-t-0 first:pt-0 last:pb-0"
              >
                <Avatar src={user.avatar_url} name={label} size={40} />
                <div className="min-w-0 flex-1 basis-40">
                  <p className="flex items-center gap-2">
                    <span className="truncate text-sm font-semibold">{label}</span>
                    {user.is_admin && <Badge tone="accent">{s.admin}</Badge>}
                  </p>
                  <p className="mt-0.5 truncate text-xs text-muted">{user.email}</p>
                </div>
                <StatusBadge approved={user.is_approved} />
                <div className="flex gap-2 max-sm:w-full max-sm:pl-[3.25rem]">
                  {!user.is_approved && (
                    <button
                      type="button"
                      onClick={() => approve.mutate(user.id)}
                      disabled={approve.isPending}
                      aria-label={s.approveNamed(label)}
                      className="action-primary min-h-9 px-4 text-xs max-sm:min-h-11"
                    >
                      {s.approve}
                    </button>
                  )}
                  {!user.is_admin && (
                    <button
                      type="button"
                      onClick={() => setPendingDelete(user)}
                      disabled={remove.isPending}
                      aria-label={s.removeNamed(label)}
                      className="action-secondary action-danger min-h-9 px-4 text-xs max-sm:min-h-11"
                    >
                      {s.remove}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </SettingsCard>
  );
}

function InvitesCard() {
  const s = useStrings(usersAndInvitesStrings).invites;
  const qc = useQueryClient();
  const [lastCode, setLastCode] = useState<string | null>(null);
  // The origin only exists in the browser; links render once hydrated.
  const origin = useSyncExternalStore(subscribeNever, () => window.location.origin, () => null);
  const { data, isLoading, isFetching, error, refetch } = useQuery<InviteInfo[]>({
    queryKey: ["admin-invites"],
    queryFn: api.adminInvites,
  });

  const create = useMutation({
    mutationFn: () => api.adminCreateInvite(),
    onSuccess: (invite) => {
      setLastCode(invite.code);
      toast.success(usersAndInvitesStrings.invites.created);
      qc.invalidateQueries({ queryKey: ["admin-invites"] });
    },
    onError: (err) => toast.error(usersAndInvitesStrings.invites.createFailed(userMessage(err))),
  });

  function inviteUrl(code: string): string {
    if (origin === null) throw new Error(usersAndInvitesStrings.invites.browserOnly);
    return `${origin}/register?invite=${encodeURIComponent(code)}`;
  }

  async function copy(code: string) {
    try {
      await navigator.clipboard.writeText(inviteUrl(code));
      toast.success(usersAndInvitesStrings.invites.copied);
    } catch (err) {
      toast.error(usersAndInvitesStrings.invites.copyFailed(userMessage(err)));
    }
  }

  return (
    <SettingsCard
      title={s.title}
      description={s.description}
      icon={<UserIcon width={18} height={18} />}
      action={
        <button type="button" onClick={() => create.mutate()} disabled={create.isPending} className="action-primary">
          {create.isPending ? s.creating : s.create}
        </button>
      }
    >
      {lastCode && origin !== null && (
        <div role="status" className="mb-4 flex flex-wrap items-center gap-3 rounded-[var(--radius-card)] border border-accent/30 bg-accent/10 p-3">
          <div className="min-w-0 flex-1 basis-48">
            <p className="text-xs font-semibold text-accent-soft">{s.latest}</p>
            <code className="mt-1 block text-xs [overflow-wrap:anywhere]">{inviteUrl(lastCode)}</code>
          </div>
          <button type="button" onClick={() => void copy(lastCode)} className="action-secondary">
            <CopyIcon width={16} height={16} /> {s.copy}
          </button>
        </div>
      )}

      {isLoading && <RowsSkeleton label={s.loading} />}
      {error && <SectionError label={s.list} error={error} retrying={isFetching} onRetry={() => void refetch()} />}
      {data && data.length === 0 && (
        <EmptyState icon={<CopyIcon />} title={s.empty}>
          {s.emptyHint}
        </EmptyState>
      )}
      {data && data.length > 0 && (
        <ul className="flex flex-col">
          {data.map((invite) => (
            <li
              key={invite.code}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-hairline py-2.5 first:border-t-0 first:pt-0 last:pb-0"
            >
              <code className="min-w-0 flex-1 basis-32 text-xs [overflow-wrap:anywhere]">{invite.code}</code>
              {invite.used_by_name ? <Badge tone="neutral">{s.usedBy(invite.used_by_name)}</Badge> : <Badge tone="success">{s.unused}</Badge>}
              <time dateTime={invite.created_at} className="text-xs tabular-nums text-muted">
                {formatDay(invite.created_at)}
              </time>
              <button
                type="button"
                onClick={() => void copy(invite.code)}
                disabled={origin === null}
                aria-label={s.copyNamed(invite.code)}
                title={s.copyLink}
                className="action-icon h-10 min-h-10 w-10 max-sm:h-11 max-sm:w-11"
              >
                <CopyIcon width={16} height={16} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </SettingsCard>
  );
}

/** "Benutzer & Einladungen" admin section. */
export default function UsersAndInvitesSection() {
  return (
    <div className="grid gap-4">
      <UsersCard />
      <InvitesCard />
    </div>
  );
}
