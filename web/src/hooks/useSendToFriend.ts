"use client";

import { useQuery, type QueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useMe } from "@/hooks/useAuth";
import { socialKeys } from "@/lib/sendToFriend";

export { SOCIAL_QUERY_ROOT, socialKeys } from "@/lib/sendToFriend";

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

export async function invalidateSocial(qc: QueryClient): Promise<void> {
  await qc.invalidateQueries({ queryKey: socialKeys.root });
}
