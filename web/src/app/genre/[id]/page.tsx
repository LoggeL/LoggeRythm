"use client";

import { use } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { usePlayerStore } from "@/store/player";
import TrackRow from "@/components/TrackRow";
import AlbumCard from "@/components/AlbumCard";
import ArtistCard from "@/components/ArtistCard";
import Cover from "@/components/ui/Cover";
import EmptyState from "@/components/ui/EmptyState";
import SectionHeader from "@/components/ui/SectionHeader";
import Shelf from "@/components/browse/Shelf";
import CollectionHero from "@/app/playlist/_components/CollectionHero";
import CollectionPageState from "@/app/playlist/_components/CollectionPageState";
import CollectionTracks from "@/app/playlist/_components/CollectionTracks";
import { PlayCollectionButton, ShuffleCollectionButton } from "@/app/playlist/_components/CollectionActions";
import QueryError, { QueryErrors } from "@/components/ui/QueryError";
import { RowListSkeleton } from "@/components/Skeleton";
import { useStrings } from "@/hooks/useStrings";
import { genreStrings } from "./genreStrings";

const TOP_TRACK_LIMIT = 10;

export default function GenrePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <GenreView key={id} id={id} />;
}

function Count({ value }: { value: number }) {
  return <span className="label-mono shrink-0 tabular-nums">{value}</span>;
}

function GenreView({ id }: { id: string }) {
  const s = useStrings(genreStrings);
  const profile = useQuery({ queryKey: ["genre", id, "profile"], queryFn: () => api.genreProfile(id) });
  const chart = useQuery({ queryKey: ["genre", id, "chart"], queryFn: () => api.genreChart(id) });
  const playQueue = usePlayerStore((state) => state.playQueue);
  const tracks = chart.data?.tracks ?? [];
  const albums = chart.data?.albums ?? [];
  const artists = chart.data?.artists ?? [];
  const topTracks = tracks.slice(0, TOP_TRACK_LIMIT);
  const metadata = [tracks.length > 0 ? s.topTrackCount(tracks.length) : "", artists.length > 0 ? s.artistCount(artists.length) : "", albums.length > 0 ? s.albumCount(albums.length) : ""]
    .filter(Boolean)
    .join(" · ");
  const empty = tracks.length === 0 && albums.length === 0 && artists.length === 0;

  // The whole page failed: one notice with both causes.
  if (profile.isError && !profile.data && chart.isError && !chart.data) {
    return (
      <QueryErrors pageTitle={s.genre} sources={[{ label: s.details, query: profile }, { label: s.charts, query: chart }]} />
    );
  }

  return (
    <>
      <CollectionPageState pageTitle={s.genre} query={profile} label={s.theDetails} missing={s.notFound} skeleton={<div className="skeleton h-32 rounded" />}>
        {(genre) => <CollectionHero
        eyebrow={s.genre}
        title={genre.name}
        coverUrl={genre.picture}
        artwork={<Cover src={genre.picture} eager />}
        metadata={metadata || undefined}
        actions={
          tracks.length > 0 && (
            <>
              <PlayCollectionButton tracks={tracks} context={genre.name} />
              <ShuffleCollectionButton tracks={tracks} context={genre.name} />
            </>
          )
        }
        />}
      </CollectionPageState>

      <QueryError query={chart} label={s.theCharts} />
      {chart.isPending && <RowListSkeleton />}
      {chart.data && empty && (
        <EmptyState
          title={s.emptyTitle}
          action={
            <Link href="/genre" className="action-secondary">
              {s.allGenres}
            </Link>
          }
        >
          {s.emptyBody}
        </EmptyState>
      )}

      <div className="flex flex-col gap-9 md:gap-11">
        {topTracks.length > 0 && (
          <CollectionTracks count={topTracks.length} title={s.topTracks}>
            {topTracks.map((track, index) => (
              <TrackRow key={track.id} track={track} index={index} onPlay={() => playQueue(tracks, index, profile.data?.name ?? s.genre)} />
            ))}
          </CollectionTracks>
        )}

        {artists.length > 0 && (
          <section aria-labelledby="genre-artists">
            <SectionHeader id="genre-artists" title={s.artists} action={<Count value={artists.length} />} />
            <Shelf label={s.artists}>
              {artists.map((artist) => (
                <ArtistCard key={String(artist.id)} artist={artist} />
              ))}
            </Shelf>
          </section>
        )}

        {albums.length > 0 && (
          <section aria-labelledby="genre-albums">
            <SectionHeader id="genre-albums" title={s.albums} action={<Count value={albums.length} />} />
            <Shelf label={s.albums}>
              {albums.map((album) => (
                <AlbumCard key={String(album.id)} album={album} />
              ))}
            </Shelf>
          </section>
        )}
      </div>
    </>
  );
}
