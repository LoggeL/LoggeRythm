"use client";

import Link from "next/link";
import { useMe } from "@/hooks/useAuth";
import { useFollowing, useToggleFollow } from "@/hooks/useFollows";
import { CheckIcon, PlusIcon } from "@/components/icons";
import QueryError from "@/components/ui/QueryError";
import { artistStrings } from "@/components/artistStrings";
import { uiStrings } from "@/components/ui/uiStrings";
import { useStrings } from "@/hooks/useStrings";
import type { ArtistSummary } from "@/types";

const BUTTON = "action-secondary min-w-[7.75rem] px-4";
const FOLLOWING = "border-foreground/30 bg-foreground/[0.08]";

/**
 * Follow / unfollow button for an artist. Signed-out visitors are sent to the
 * login; while the account or the follow list is unknown the button stays
 * disabled instead of guessing a state.
 */
export function FollowButton({ artist }: { artist: ArtistSummary }) {
  const s = useStrings(artistStrings).follow;
  const account = useMe();
  const me = account.data;
  const follows = useFollowing(!!me);
  const toggleFollow = useToggleFollow();
  const idle = (
    <>
      <PlusIcon aria-hidden="true" width={16} height={16} />
      {s.follow}
    </>
  );

  if (account.isLoading) {
    return (
      <button type="button" disabled className={BUTTON}>
        {idle}
      </button>
    );
  }
  if (!me) {
    return account.isError ? (
      <button type="button" disabled className={BUTTON} title={s.accountFailed}>
        {idle}
      </button>
    ) : (
      <Link href="/login" className={BUTTON} title={s.signIn}>
        {idle}
      </Link>
    );
  }

  const following = follows.data?.some((followed) => String(followed.id) === String(artist.id)) ?? false;
  const unknown = follows.isLoading || follows.isError;
  return (
    <button
      type="button"
      onClick={() => toggleFollow.mutate({ artist, following })}
      disabled={unknown || toggleFollow.isPending}
      aria-pressed={following}
      aria-busy={follows.isLoading || toggleFollow.isPending}
      title={follows.isError ? s.unknown : following ? s.unfollow : undefined}
      className={`${BUTTON} ${following ? FOLLOWING : ""}`}
    >
      {following ? (
        <>
          <CheckIcon aria-hidden="true" width={16} height={16} />
          {s.following}
        </>
      ) : (
        idle
      )}
    </button>
  );
}

/** Reports account / follow-list failures that leave the follow state unknown. */
export function FollowErrors() {
  const s = useStrings(artistStrings).follow;
  const ui = useStrings(uiStrings);
  const account = useMe();
  const follows = useFollowing(!!account.data);
  return (
    <>
      <QueryError label={ui.accountData} query={account} className="mb-4" />
      {account.data && <QueryError label={s.followedArtists} query={follows} className="mb-4" />}
    </>
  );
}
