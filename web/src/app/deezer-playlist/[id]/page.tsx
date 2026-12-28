"use client";

import { use, useMemo, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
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
import type { DeezerPlaylistDetail } from "@/types";

export default function DeezerPlaylistPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: rawId } = use(params);
  const id = decodeURIComponent(rawId);
  // Same key as the search card's play button, so opening a played playlist is instant.
  const playlist = useQuery<DeezerPlaylistDetail>({
    queryKey: ["deezer-playlist", id],
    queryFn: () => api.deezerPlaylist(id),
  });

  return (
    <CollectionPageState pageTitle="Playlist" query={playlist} label="Die Playlistdaten" missing="Playlist nicht gefunden">
      {(data) => <DeezerPlaylistView playlist={data} />}
    </CollectionPageState>
  );
}

function DeezerPlaylistView({ playlist }: { playlist: DeezerPlaylistDetail }) {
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
  const savePlaylist = useSaveAsPlaylistItem(playlist.name, tracks, "Von Deezer übernommen");

  return (
    <>
      <CollectionHero
        eyebrow="Playlist"
        title={playlist.name}
        coverUrl={playlist.cover}
        artwork={<Cover src={playlist.cover} alt={`Cover von ${playlist.name}`} eager />}
        metadata={<>Deezer · {tracksSummary(tracks)}</>}
        actions={
          <>
            <PlayCollectionButton tracks={tracks} context={playlist.name} />
            <ShuffleCollectionButton tracks={tracks} context={playlist.name} />
            {tracks.length > 0 && <CollectionMenu label="Weitere Optionen für diese Playlist" items={[queueAll, savePlaylist]} />}
          </>
        }
      />
      {tracks.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <ListFilter
            label="In dieser Playlist suchen"
            placeholder="Titel oder Interpret"
            value={filterTerm}
            onChange={setFilterTerm}
            className="flex-1 sm:max-w-72"
          />
        </div>
      )}
      <CollectionTracks key={playlist.id} count={displayedTracks.length}>
        {(visible) => tracks.length === 0 ? (
          <EmptyState
            title="Diese Playlist enthält keine Titel"
            action={
              <Link href="/search" className="action-secondary">
                Zur Suche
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
