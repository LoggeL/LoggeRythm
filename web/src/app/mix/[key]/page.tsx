"use client";

import { use } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { shelfOptions } from "@/hooks/useHomeShelves";
import { api } from "@/lib/api";
import { useMe } from "@/hooks/useAuth";
import { usePlayerStore } from "@/store/player";
import TrackRow from "@/components/TrackRow";
import Cover from "@/components/ui/Cover";
import EmptyState from "@/components/ui/EmptyState";
import QueryError from "@/components/ui/QueryError";
import CollectionHero from "@/app/playlist/_components/CollectionHero";
import CollectionTracks from "@/app/playlist/_components/CollectionTracks";
import { CollectionSkeleton, useLoadingPlaceholder } from "@/app/playlist/_components/CollectionPageState";
import { CollectionMenu, PlayCollectionButton, ShuffleCollectionButton, useQueueAllItem, useSaveAsPlaylistItem } from "@/app/playlist/_components/CollectionActions";
import { tracksSummary } from "@/app/playlist/_components/collectionMeta";
import { uiStrings } from "@/components/ui/uiStrings";
import { useLocale, useStrings } from "@/hooks/useStrings";
import { serverText, serverTextIn } from "@/lib/serverStrings";
import type { HomeShelf } from "@/types";
import { mixStrings } from "./mixStrings";

// Home links to mixes from three feeds:
// - `byl-*` ("because you listened")
// - `on-repeat`, `forgotten-favorites`, `unheard-cuts` (personal mixes from play history)
// - all other keys belong to the Deezer-backed home mixes.
const BECAUSE_YOU_LISTENED_PREFIX = "byl-";
const PERSONAL_MIX_KEYS = new Set(["on-repeat", "forgotten-favorites", "unheard-cuts"]);

function mixSource(key: string, userId: string | null) {
  if (key.startsWith(BECAUSE_YOU_LISTENED_PREFIX)) {
    return { ...shelfOptions("because", key, userId), feed: "because" as const };
  }
  if (PERSONAL_MIX_KEYS.has(key)) {
    return { queryKey: ["home-personal-mixes", userId], queryFn: () => api.homePersonalMixes(), feed: "personal" as const };
  }
  return { ...shelfOptions("mixes", key, userId), feed: "mixes" as const };
}

export default function MixPage({ params }: { params: Promise<{ key: string }> }) {
  const s = useStrings(mixStrings);
  const ui = useStrings(uiStrings);
  const { key: rawKey } = use(params);
  const key = decodeURIComponent(rawKey);
  const account = useMe();
  const me = account.data;
  const userId = me ? String(me.id) : null;
  const { feed, ...source } = mixSource(key, userId);
  const mixes = useQuery<HomeShelf[]>({
    ...source,
    enabled: userId !== null,
  });

  const loading = useLoadingPlaceholder(account.isLoading || mixes.isLoading);
  if (loading) return <CollectionSkeleton pageTitle={s.mix} />;

  if ((!me && account.isPaused) || (me && mixes.isPaused && mixes.data === undefined)) {
    return (
      <EmptyState heading title={ui.noConnection}>
        {s.offline}
      </EmptyState>
    );
  }
  if (!me) {
    // A failed account lookup is not the same as being signed out.
    if (account.isError) return <QueryError pageTitle={s.mix} label={ui.accountData} query={account} />;
    return (
      <EmptyState heading
        title={s.signInTitle}
        action={
          <Link href="/login" className="action-primary">
            {ui.signIn}
          </Link>
        }
      >
        {s.signInBody}
      </EmptyState>
    );
  }

  if (mixes.data === undefined) return <QueryError pageTitle={s.mix} label={s.feeds[feed]} query={mixes} />;

  const mix = mixes.data.find((candidate) => candidate.key === key);
  if (!mix) {
    return (
      <EmptyState heading
        title={s.notFound}
        action={
          <Link href="/" className="action-secondary">
            {s.toHome}
          </Link>
        }
      >
        {s.notFoundBody}
      </EmptyState>
    );
  }

  return (
    <div>
      <QueryError label={ui.accountData} query={account} className="mb-4" />
      <QueryError label={s.feeds[feed]} query={mixes} className="mb-4" />
      <MixView mix={mix} />
    </div>
  );
}

function MixView({ mix }: { mix: HomeShelf }) {
  const s = useStrings(mixStrings);
  const locale = useLocale();
  const playQueue = usePlayerStore((state) => state.playQueue);
  const title = serverText(mix.title);
  const subtitle = mix.subtitle && serverText(mix.subtitle);
  const tracks = mix.tracks;
  const cover = mix.cover || tracks.find((track) => track.cover)?.cover;
  const queueAll = useQueueAllItem(tracks);
  const savePlaylist = useSaveAsPlaylistItem(title, tracks, subtitle);

  return (
    <>
      <CollectionHero
        eyebrow={s.eyebrow}
        title={title}
        description={subtitle}
        metadata={tracksSummary(tracks)}
        coverUrl={cover}
        artwork={<Cover src={cover} eager />}
        actions={
          <>
            <PlayCollectionButton tracks={tracks} context={title} otherContext={serverTextIn(locale === "de" ? "en" : "de", mix.title)} />
            <ShuffleCollectionButton tracks={tracks} context={title} />
            {tracks.length > 0 && <CollectionMenu label={s.moreOptions} items={[queueAll, savePlaylist]} />}
          </>
        }
      />
      <CollectionTracks count={tracks.length}>
        {tracks.length === 0 ? (
          <EmptyState
            title={s.empty}
            action={
              <Link href="/search" className="action-secondary">
                {s.discoverMusic}
              </Link>
            }
          >
            {s.emptyBody}
          </EmptyState>
        ) : (
          tracks.map((track, index) => <TrackRow key={track.id} track={track} index={index} onPlay={() => playQueue(tracks, index, title)} />)
        )}
      </CollectionTracks>
    </>
  );
}
