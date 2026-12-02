"use client";

import Link from "next/link";
import Cover from "@/components/ui/Cover";
import type { UserSearchResult } from "@/types";
import styles from "./cards.module.css";

/** Follow state under a profile card, or the plain type when neither follows the other. */
export function profileFollowLabel({ following, follows_you }: Pick<UserSearchResult, "following" | "follows_you">): string {
  if (following && follows_you) return "Ihr folgt euch";
  if (following) return "Gefolgt";
  if (follows_you) return "Folgt dir";
  return "Profil";
}

/** Listener tile: round avatar, name and follow state; opens the public profile. */
export default function ProfileCard({ profile }: { profile: UserSearchResult }) {
  return (
    <article className={`music-card group ${styles.tile}`}>
      <div className={`${styles.art} ${styles.roundArt}`}>
        <Cover src={profile.avatar_url} className="rounded-full transition-transform duration-300 group-hover:scale-[1.03]" />
      </div>
      <Link href={`/users/${encodeURIComponent(String(profile.id))}`} className={`${styles.link} ${styles.title} block`}>
        {profile.display_name}
      </Link>
      <p className={styles.subtitle}>{profileFollowLabel(profile)}</p>
    </article>
  );
}
