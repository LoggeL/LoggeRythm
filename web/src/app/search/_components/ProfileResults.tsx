"use client";

import type { MouseEvent } from "react";
import ProfileCard from "@/components/ProfileCard";
import type { UserSearchResult } from "@/types";
import ResultCards, { type ResultLayout } from "./ResultCards";

/** Listeners on this server; a card opens their public profile. */
export default function ProfileResults({
  profiles,
  layout,
  onActivate,
}: {
  profiles: UserSearchResult[];
  layout: ResultLayout;
  onActivate: (event: MouseEvent<HTMLDivElement>) => void;
}) {
  return (
    <ResultCards label="Profile" layout={layout}>
      {profiles.map((profile) => (
        <div key={profile.id} onClickCapture={onActivate} onAuxClickCapture={onActivate}>
          <ProfileCard profile={profile} />
        </div>
      ))}
    </ResultCards>
  );
}
