"use client";

import type { MouseEvent } from "react";
import ProfileCard from "@/components/ProfileCard";
import type { UserSearchResult } from "@/types";
import { useStrings } from "@/hooks/useStrings";
import { searchStrings } from "../searchStrings";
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
  const s = useStrings(searchStrings);
  return (
    <ResultCards label={s.tabs.profile} layout={layout}>
      {profiles.map((profile) => (
        <div key={profile.id} onClickCapture={onActivate} onAuxClickCapture={onActivate}>
          <ProfileCard profile={profile} />
        </div>
      ))}
    </ResultCards>
  );
}
