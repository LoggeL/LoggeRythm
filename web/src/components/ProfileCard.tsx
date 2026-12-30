"use client";

import Link from "next/link";
import Cover from "@/components/ui/Cover";
import { useStrings } from "@/hooks/useStrings";
import type { UserSearchResult } from "@/types";
import { cardStrings } from "./cardStrings";
import styles from "./cards.module.css";

/** Follow state under a profile card, or the plain type when neither follows the other. */
function followLabel({ following, follows_you }: Pick<UserSearchResult, "following" | "follows_you">, labels: typeof cardStrings.profile): string {
  if (following && follows_you) return labels.mutual;
  if (following) return labels.following;
  if (follows_you) return labels.followsYou;
  return labels.none;
}

/** Listener tile: round avatar, name and follow state; opens the public profile. */
export default function ProfileCard({ profile }: { profile: UserSearchResult }) {
  const s = useStrings(cardStrings);
  return (
    <article className={`music-card group ${styles.tile}`}>
      <div className={`${styles.art} ${styles.roundArt}`}>
        <Cover src={profile.avatar_url} className="rounded-full transition-transform duration-300 group-hover:scale-[1.03]" />
      </div>
      <Link href={`/users/${encodeURIComponent(String(profile.id))}`} className={`${styles.link} ${styles.title} block`}>
        {profile.display_name}
      </Link>
      <p className={styles.subtitle}>{followLabel(profile, s.profile)}</p>
    </article>
  );
}
