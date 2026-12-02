"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { invalidateSocial, useFriends } from "@/hooks/useSendToFriend";
import { toast } from "@/store/toast";
import { SpinnerIcon, UserCheckIcon, UserPlusIcon } from "@/components/icons";
import { socialErrorMessage } from "./socialErrors";

/**
 * Folgen / Gefolgt on someone else's profile. Following makes them a friend
 * you can send tracks, albums and playlists to (and vice versa). The state
 * comes from `/api/me/friends`, like on Android.
 */
export default function FollowUserButton({ userId, name }: { userId: number; name: string }) {
  const qc = useQueryClient();
  const friends = useFriends(true);
  const following = friends.data?.some((friend) => friend.id === userId && friend.following) ?? false;
  const followsYou = friends.data?.some((friend) => friend.id === userId && friend.follows_you) ?? false;

  const toggle = useMutation({
    mutationFn: (follow: boolean) => (follow ? api.followUser(userId) : api.unfollowUser(userId)),
    onSuccess: async (_result, follow) => {
      toast.success(follow ? `Du folgst jetzt ${name}.` : `Du folgst ${name} nicht mehr.`);
      await invalidateSocial(qc);
    },
    onError: (cause, follow) => {
      toast.error(socialErrorMessage(cause, follow ? "Folgen fehlgeschlagen." : "Entfolgen fehlgeschlagen."));
    },
  });

  if (friends.isError) {
    return (
      <p role="alert" className="text-sm text-danger">
        {socialErrorMessage(friends.error, "Folgen-Status konnte nicht geladen werden.")}{" "}
        <button type="button" onClick={() => void friends.refetch()} className="underline underline-offset-2">
          Erneut versuchen
        </button>
      </p>
    );
  }

  const busy = toggle.isPending || friends.isPending;
  const label = following ? `${name} entfolgen` : `${name} folgen`;
  return (
    <>
      <button
        type="button"
        disabled={busy}
        aria-pressed={following}
        aria-label={label}
        title={label}
        onClick={() => toggle.mutate(!following)}
        className={following ? "action-secondary" : "action-primary"}
      >
        {busy ? (
          <SpinnerIcon width={16} height={16} className="animate-spin" />
        ) : following ? (
          <UserCheckIcon width={18} height={18} />
        ) : (
          <UserPlusIcon width={18} height={18} />
        )}
        {following ? "Gefolgt" : followsYou ? "Zurückfolgen" : "Folgen"}
      </button>
      {followsYou && <span className="label-mono">Folgt dir</span>}
    </>
  );
}
