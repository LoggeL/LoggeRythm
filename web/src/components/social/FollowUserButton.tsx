"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { invalidateSocial, useFriends } from "@/hooks/useSendToFriend";
import { toast } from "@/store/toast";
import { SpinnerIcon, UserCheckIcon, UserPlusIcon } from "@/components/icons";
import { uiStrings } from "@/components/ui/uiStrings";
import { useStrings } from "@/hooks/useStrings";
import { socialErrorMessage } from "./socialErrors";
import { socialStrings } from "./socialStrings";

/**
 * Folgen / Gefolgt on someone else's profile. The follow state comes from
 * `/api/me/friends`, like on Android.
 */
export default function FollowUserButton({ userId, name }: { userId: number; name: string }) {
  const s = useStrings(socialStrings);
  const ui = useStrings(uiStrings);
  const qc = useQueryClient();
  const friends = useFriends(true);
  const following = friends.data?.some((friend) => friend.id === userId && friend.following) ?? false;
  const followsYou = friends.data?.some((friend) => friend.id === userId && friend.follows_you) ?? false;

  const toggle = useMutation({
    mutationFn: (follow: boolean) => (follow ? api.followUser(userId) : api.unfollowUser(userId)),
    onSuccess: async (_result, follow) => {
      toast.success(follow ? socialStrings.followed(name) : socialStrings.unfollowed(name));
      await invalidateSocial(qc);
    },
    onError: (cause, follow) => {
      toast.error(socialErrorMessage(cause, follow ? socialStrings.followFailed : socialStrings.unfollowFailed));
    },
  });

  if (friends.isError) {
    return (
      <p role="alert" className="text-sm text-danger">
        {socialErrorMessage(friends.error, s.statusFailed)}{" "}
        <button type="button" onClick={() => void friends.refetch()} className="underline underline-offset-2">
          {ui.retry}
        </button>
      </p>
    );
  }

  const busy = toggle.isPending || friends.isPending;
  const label = following ? s.unfollowName(name) : s.followName(name);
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
        {following ? s.following : followsYou ? s.followBack : s.follow}
      </button>
      {followsYou && <span className="label-mono">{s.followsYou}</span>}
    </>
  );
}
