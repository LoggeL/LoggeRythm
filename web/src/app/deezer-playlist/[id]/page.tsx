"use client";

import { use, useMemo, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useStrings } from "@/hooks/useStrings";
import { usePlayerStore } from "@/store/player";
import TrackRow from "@/components/TrackRow";
import Cover from "@/components/ui/Cover";
import EmptyState from "@/components/ui/EmptyState";
import ListFilter, { NoFilterMatch } from "@/app/library/_tabs/ListFilter";
import { matchesTrackFilter } from "@/app/library/_tabs/filter";
import CollectionHero from "@/app/playlist/_components/CollectionHero";
import CollectionPageState from "@/app/playlist/_components/CollectionPageState";
import CollectionTracks from "@/app/playlist/_components/CollectionTracks";
import { CollectionMenu, PlayCollectionButton, ShuffleCollectionButton, useQueueAllItem, useSaveAsPlaylistItem } from "@/app/playlist/_components/CollectionActions";
import { tracksSummary } from "@/app/playlist/_components/collectionMeta";
import { collectionStrings } from "@/app/playlist/_components/collectionStrings";
import { playlistPageStrings } from "@/app/playlist/_components/playlistPageStrings";
import type { DeezerPlaylistDetail } from "@/types";

export default function DeezerPlaylistPage({ params }: { params: Promise<{ id: string }> }) {
  const s = useStrings(playlistPageStrings);
  const { id: rawId } = use(params);
  const id = decodeURIComponent(rawId);
  // Same key as the search card's play button, so opening a played playlist is instant.
  const playlist = useQuery<DeezerPlaylistDetail>({
    queryKey: ["deezer-playlist", id],
    queryFn: () => api.deezerPlaylist(id),
  });

  return (
    <CollectionPageState pageTitle={s.playlist} query={playlist} label={s.deezerDataLabel} missing={s.notFound}>
      {(data) => <DeezerPlaylistView playlist={data} />}
    </CollectionPageState>
  );
}

function DeezerPlaylistView({ playlist }: { playlist: DeezerPlaylistDetail }) {
  const s = useStrings(playlistPageStrings);
  const shared = useStrings(collectionStrings);
  const playQueue = usePlayerStore((state) => state.playQueue);
  const tracks = playlist.tracks;
  const [filterTerm, setFilterTerm] = useState("");
  const displayedTracks = useMemo(
    () =>
      filterTerm.trim()
        ? tracks.filter((track) => matchesTrackFilter(filterTerm, track))
        : tracks,
    [tracks, filterTerm],
  );
  const queueAll = useQueueAllItem(tracks);
  const savePlaylist = useSaveAsPlaylistItem(playlist.name, tracks, s.savedFromDeezer);

  return (
    <>
      <CollectionHero
        eyebrow={s.playlist}
        title={playlist.name}
        coverUrl={playlist.cover}
        artwork={<Cover src={playlist.cover} alt={s.coverOf(playlist.name)} eager />}
        metadata={<>Deezer · {tracksSummary(tracks)}</>}
        actions={
          <>
            <PlayCollectionButton tracks={tracks} context={playlist.name} />
            <ShuffleCollectionButton tracks={tracks} context={playlist.name} />
            {tracks.length > 0 && <CollectionMenu label={shared.morePlaylistOptions} items={[queueAll, savePlaylist]} />}
          </>
        }
      />
      {tracks.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <ListFilter
            label={s.search}
            placeholder={s.filterTracksOrArtists}
            value={filterTerm}
            onChange={setFilterTerm}
            className="flex-1 sm:max-w-72"
          />
        </div>
      )}
      <CollectionTracks key={playlist.id} count={displayedTracks.length}>
        {(visible) => tracks.length === 0 ? (
          <EmptyState
            title={s.deezerEmpty}
            action={
              <Link href="/search" className="action-secondary">
                {s.toSearch}
              </Link>
            }
          />
        ) : displayedTracks.length === 0 ? (
          <NoFilterMatch term={filterTerm} onReset={() => setFilterTerm("")} />
        ) : (
          displayedTracks.slice(0, visible).map((track, index) => <TrackRow key={`${track.id}:${index}`} track={track} index={index} onPlay={() => playQueue(displayedTracks, index, playlist.name)} />)
        )}
      </CollectionTracks>
    </>
  );
}
