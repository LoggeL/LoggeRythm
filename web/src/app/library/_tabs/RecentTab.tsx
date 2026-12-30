"use client";

import Link from "next/link";
import EmptyState from "@/components/ui/EmptyState";
import { ClockIcon } from "@/components/icons";
import { useRecentTracks } from "@/hooks/useRecentTracks";
import { useStrings } from "@/hooks/useStrings";
import { libraryStrings } from "../libraryStrings";
import TabHeader from "./TabHeader";
import TrackCollection from "./TrackCollection";

/** The listening history kept on this device; it needs no request. */
export default function RecentTab() {
  const s = useStrings(libraryStrings).recent;
  const recent = useRecentTracks();
  return (
    <section aria-labelledby="recent-heading">
      <TabHeader id="recent-heading" title={s.title} meta={s.onDevice(recent.length)} />
      {recent.length === 0 ? (
        <EmptyState
          icon={<ClockIcon width={24} height={24} />}
          title={s.empty}
          action={
            <Link href="/genre" className="action-secondary">
              {s.discover}
            </Link>
          }
        >
          {s.emptyBody}
        </EmptyState>
      ) : (
        <TrackCollection tracks={recent} context={s.title} filterLabel={s.search} />
      )}
    </section>
  );
}
