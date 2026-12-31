"use client";

import { useEffect, useRef, useState } from "react";
import { useHomeShelves } from "@/hooks/useHomeShelves";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { api } from "@/lib/api";
import { usePlayerStore } from "@/store/player";
import { useMe } from "@/hooks/useAuth";
import { useRecentTracks } from "@/hooks/useRecentTracks";
import { recentStrings } from "@/hooks/recentStrings";
import { useReleaseRadar, useReleaseRadarSeen } from "@/hooks/useReleaseRadar";
import { trackArtistLabel } from "@/lib/trackArtists";
import { CompassIcon, RadioIcon } from "@/components/icons";
import FriendsListeningPanel from "@/components/social/FriendsListeningPanel";
import ShelfCard from "@/components/ShelfCard";
import Shelf, { ShelfSkeleton } from "@/components/browse/Shelf";
import QuickTile from "@/components/browse/QuickTile";
import BrowseTile from "@/components/browse/BrowseTile";
import QueryState from "@/components/browse/QueryState";
import QueryError, { QueryErrors } from "@/components/ui/QueryError";
import EmptyState from "@/components/ui/EmptyState";
import SectionHeader from "@/components/ui/SectionHeader";
import { uiStrings } from "@/components/ui/uiStrings";
import { useStrings } from "@/hooks/useStrings";
import { homeStrings } from "./homeStrings";
import type { HomeShelf, Track } from "@/types";

const EMPTY_TRACKS: Track[] = [];
const QUICK_TILE_COUNT = 6;

function greeting(hour: number): keyof typeof homeStrings.greeting {
  if (hour < 5) return "night";
  if (hour < 11) return "morning";
  if (hour < 18) return "day";
  return "evening";
}

const mixHref = (shelf: HomeShelf) => `/mix/${encodeURIComponent(shelf.key)}`;

export default function HomePage() {
  const s = useStrings(homeStrings);
  const ui = useStrings(uiStrings);
  const meQuery = useMe();
  const { data: me } = meQuery;
  const playQueue = usePlayerStore((state) => state.playQueue);
  const recent = useRecentTracks();
  const userId = me ? String(me.id) : null;
  const mixes = useHomeShelves("mixes", userId);
  const personalMixes = useQuery<HomeShelf[]>({
    queryKey: ["home-personal-mixes", userId],
    queryFn: () => api.homePersonalMixes(),
    enabled: userId !== null,
  });
  const discoveryArea = useRef<HTMLDivElement>(null);
  const [nearDiscovery, setNearDiscovery] = useState(false);
  useEffect(() => {
    if (!discoveryArea.current || nearDiscovery) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setNearDiscovery(true);
        observer.disconnect();
      }
    }, { rootMargin: "400px" });
    observer.observe(discoveryArea.current);
    return () => observer.disconnect();
  }, [nearDiscovery]);
  const becauseYouListened = useHomeShelves("because", userId, nearDiscovery);
  const radar = useReleaseRadar(me);
  const radarTracks = radar.data ?? EMPTY_TRACKS;
  const { unseenCount } = useReleaseRadarSeen(me?.id, radarTracks);
  const mixShelves = mixes.data ?? [];
  const hasPersonal = mixShelves.length > 0 || radarTracks.length > 0;
  const personalLoading = (mixes.isLoading || radar.isLoading) && !hasPersonal;
  const personalEmpty = mixes.isSuccess && radar.isSuccess && !hasPersonal;

  return (
    <div className="flex flex-col gap-9 md:gap-11">
      <header>
        {/* The hour differs between the server render and the visitor's clock. */}
        <h1 className="page-title" suppressHydrationWarning>
          {s.greeting[greeting(new Date().getHours())]}
          {me?.display_name ? `, ${me.display_name}` : ""}
        </h1>
        <QueryError label={ui.accountData} query={meQuery} className="mt-5" />
      </header>

      {recent.length > 0 ? (
        <section aria-labelledby="resume-heading">
          <SectionHeader id="resume-heading" title={s.resume} href="/library?tab=recent" linkLabel={s.openHistory} />
          <div className="grid grid-cols-1 gap-2 min-[360px]:grid-cols-2 sm:gap-3 lg:grid-cols-3">
            {recent.slice(0, QUICK_TILE_COUNT).map((track, index) => (
              <QuickTile
                key={`${track.id}-${index}`}
                trackId={track.id}
                title={track.title}
                subtitle={trackArtistLabel(track)}
                cover={track.cover}
                onPlay={() => playQueue(recent, index, recentStrings.tracks)}
              />
            ))}
          </div>
        </section>
      ) : (
        <section aria-labelledby="start-heading" className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <h2 id="start-heading" className="text-xl font-bold tracking-tight">
              {s.start.title}
            </h2>
            <p className="mt-1 text-sm text-muted">{s.start.body}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href="/search" className="action-primary">
              {s.start.search}
            </Link>
            <Link href="/library" className="action-secondary">
              {s.start.library}
            </Link>
          </div>
        </section>
      )}

      {me && <FriendsListeningPanel />}

      {me && (personalMixes.isLoading || personalMixes.isError || (personalMixes.data?.length ?? 0) > 0) && (
        <section aria-labelledby="personal-mixes-heading" aria-busy={personalMixes.isLoading}>
          <SectionHeader
            id="personal-mixes-heading"
            title={s.personalMixes.title}
            href="/account?tab=stats"
            linkLabel={s.personalMixes.link}
          />
          <QueryState query={personalMixes} label={s.personalMixes.label} skeleton={<ShelfSkeleton />} empty={null}>
            {(shelves) => (
              <Shelf label={s.personalMixes.title}>
                {shelves.map((shelf, index) => (
                  <ShelfCard key={shelf.key} href={mixHref(shelf)} shelf={shelf} index={index} />
                ))}
              </Shelf>
            )}
          </QueryState>
        </section>
      )}

      {me && (
        <section aria-labelledby="personal-heading" aria-busy={personalLoading}>
          <SectionHeader
            id="personal-heading"
            title={s.personal.title}
            href="/radar"
            linkLabel={s.personal.radarLink}
          />
          <QueryErrors
            className="mb-4"
            sources={[
              { label: s.personal.mixes, query: mixes },
              { label: s.personal.radar, query: radar },
            ]}
          />
          {personalLoading ? (
            <div role="status" aria-label={s.personal.loading}>
              <ShelfSkeleton />
            </div>
          ) : personalEmpty ? (
            <EmptyState
              icon={<CompassIcon width={24} height={24} />}
              title={s.personal.emptyTitle}
              action={
                <Link href="/genre" className="action-secondary">
                  {s.personal.discover}
                </Link>
              }
            >
              {s.personal.emptyBody}
            </EmptyState>
          ) : (
            hasPersonal && (
              <Shelf label={s.personal.title}>
                {radarTracks.length > 0 && (
                  <ShelfCard
                    key="release-radar"
                    href="/radar"
                    highlighted={unseenCount > 0}
                    statusBadge={unseenCount > 0 ? s.personal.newCount(unseenCount) : undefined}
                    shelf={{
                      key: "release-radar",
                      title: s.personal.radar,
                      subtitle: s.personal.radarSubtitle,
                      cover: radarTracks.find((track) => track.cover)?.cover,
                      tracks: radarTracks,
                    }}
                  />
                )}
                {mixShelves.map((shelf, index) => (
                  <ShelfCard key={shelf.key} href={mixHref(shelf)} shelf={shelf} index={index} />
                ))}
              </Shelf>
            )
          )}
        </section>
      )}

      <div ref={discoveryArea} className="flex flex-col gap-9 md:gap-11">
        {me && (becauseYouListened.isLoading || becauseYouListened.isError || (becauseYouListened.data?.length ?? 0) > 0) && (
          <section aria-labelledby="listened-heading" aria-busy={becauseYouListened.isLoading}>
            <SectionHeader id="listened-heading" title={s.because.title} href="/genre#fuer-dich" linkLabel={s.because.link} />
            <QueryState query={becauseYouListened} label={s.because.label} skeleton={<ShelfSkeleton />} empty={null}>
              {(shelves) => (
                <Shelf label={s.because.title}>
                  {shelves.map((shelf, index) => (
                    <ShelfCard key={shelf.key} href={mixHref(shelf)} shelf={shelf} index={index + 1} />
                  ))}
                </Shelf>
              )}
            </QueryState>
          </section>
        )}

        <section aria-labelledby="more-heading">
          <SectionHeader id="more-heading" title={s.more.title} />
          <div className="grid gap-2 sm:grid-cols-2 sm:gap-3">
            <BrowseTile
              href="/genre"
              title={s.more.discover}
              hint={s.more.discoverHint}
              icon={<CompassIcon width={88} height={88} />}
              tone={3}
            />
            <BrowseTile
              href="/genre#stimmungen"
              title={s.more.moods}
              hint={s.more.moodsHint}
              icon={<RadioIcon width={88} height={88} />}
              tone={4}
            />
          </div>
        </section>
      </div>
    </div>
  );
}
