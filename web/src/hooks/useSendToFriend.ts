"use client";

import { useQuery, type QueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useMe } from "@/hooks/useAuth";

/** Not in PERSISTED_QUERY_ROOTS: friends and inbox are always fetched fresh. */
export const SOCIAL_QUERY_ROOT = "social-friends-inbox";
export const socialKeys = {
  root: [SOCIAL_QUERY_ROOT] as const,
  friends: [SOCIAL_QUERY_ROOT, "friends"] as const,
  inbox: [SOCIAL_QUERY_ROOT, "inbox"] as const,
  unread: [SOCIAL_QUERY_ROOT, "inbox-unread"] as const,
};

const UNREAD_POLL_MS = 60_000;

/** Signed in and allowed to use social features (same gate as Blend/activity). */
export function useCanUseSocial(): boolean {
  const { data: me } = useMe();
  return Boolean(me && (me.is_approved || me.is_admin));
}

export function useFriends(enabled: boolean) {
  const allowed = useCanUseSocial();
  return useQuery({
    queryKey: socialKeys.friends,
    queryFn: ({ signal }) => api.friends(signal),
    enabled: enabled && allowed,
  });
}

export function useInbox(enabled = true) {
  const allowed = useCanUseSocial();
  return useQuery({
    queryKey: socialKeys.inbox,
    queryFn: ({ signal }) => api.inbox(signal),
    enabled: enabled && allowed,
  });
}

/** Unread "Gesendet an dich" count for the avatar badge; polls while mounted. */
export function useInboxUnreadCount() {
  const allowed = useCanUseSocial();
  return useQuery({
    queryKey: socialKeys.unread,
    queryFn: ({ signal }) => api.inboxUnreadCount(signal),
    enabled: allowed,
    refetchInterval: UNREAD_POLL_MS,
  });
}

export async function invalidateSocial(qc: QueryClient): Promise<void> {
  await qc.invalidateQueries({ queryKey: socialKeys.root });
}
