"use client";

import { use, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import AlbumCard from "@/components/AlbumCard";
import ArtistCard from "@/components/ArtistCard";
import { CARD_GRID } from "@/components/cardGrid";
import PopularTrackTable from "@/components/PopularTrackTable";
import ArtistSongSearch from "@/components/ArtistSongSearch";
import ArtistAbout from "@/components/ArtistAbout";
import SectionHeader from "@/components/ui/SectionHeader";
import Shelf from "@/components/browse/Shelf";
import { RowListSkeleton } from "@/components/Skeleton";
import CollectionPageState from "@/app/playlist/_components/CollectionPageState";
import { PlayCollectionButton, ShuffleCollectionButton } from "@/app/playlist/_components/CollectionActions";
import { formatCompact } from "@/lib/format";
import { useMe } from "@/hooks/useAuth";
import { useLikes } from "@/hooks/useLibrary";
import QueryError, { QueryErrors } from "@/components/ui/QueryError";
import { useMorphSeed } from "@/components/motion/Morph";
import { artistStrings } from "@/components/artistStrings";
import { uiStrings } from "@/components/ui/uiStrings";
import { useLocale, useStrings } from "@/hooks/useStrings";
import { localeTag } from "@/lib/i18n";
import ArtistHero, { ArtistEyebrowPlaceholder, ArtistNamePlaceholder, ArtistPortraitPlaceholder, type ArtistFigure } from "./ArtistHero";
import { FollowButton, FollowErrors } from "./FollowButton";
import LikedByArtist from "./LikedByArtist";
import styles from "./artist.module.css";

const POPULAR_LIMIT = 10;

export default function ArtistPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <ArtistView key={id} id={id} />;
}

/** Loading placeholder with the geometry of `ArtistHero` and the track table below it. */
function ArtistSkeleton() {
  const ui = useStrings(uiStrings);
  return (
    <div>
      <div role="status" aria-label={ui.loading} className={styles.hero}>
        <div className={styles.layout}>
          <ArtistPortraitPlaceholder />
          <div className={styles.info}>
            <ArtistEyebrowPlaceholder />
            <ArtistNamePlaceholder />
            <div className={styles.meta}>
              <div className="skeleton h-4 w-44 rounded" />
            </div>
            <div className={styles.actions}>
              <div className="skeleton h-14 w-14 rounded-full" />
              <div className="skeleton h-11 w-11 rounded-[var(--radius-control)]" />
              <div className="skeleton h-[42px] w-[7.75rem] rounded-[var(--radius-control)]" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function Count({ children }: { children: string }) {
  return <span className="label-mono shrink-0 tabular-nums">{children}</span>;
}

type DiscographySort = "newest" | "oldest" | "title";
const DISCOGRAPHY_SORTS: DiscographySort[] = ["newest", "oldest", "title"];

function ArtistView({ id }: { id: string }) {
  const s = useStrings(artistStrings);
  const locale = useLocale();
  const profile = useQuery({ queryKey: ["artist", id, "profile"], queryFn: () => api.artistProfile(id) });
  const top = useQuery({ queryKey: ["artist", id, "top"], queryFn: () => api.artistTop(id) });
  const discography = useQuery({ queryKey: ["artist", id, "albums"], queryFn: () => api.artistAlbums(id) });
  const similar = useQuery({ queryKey: ["artist", id, "related"], queryFn: () => api.artistRelated(id) });
  useLikes(!!useMe().data);
  const seed = useMorphSeed();
  const identity = profile.data ?? (seed?.title ? { id, name: seed.title, picture: seed.cover ?? "" } : undefined);
  const name = identity?.name;
  const [discographySort, setDiscographySort] = useState<DiscographySort>("newest");
  const [showAllAlbums, setShowAllAlbums] = useState(false);
  const tracks = top.data ?? [];
  const related = similar.data ?? [];
  const fans = profile.data?.fans ?? 0;
  const popular = tracks.slice(0, POPULAR_LIMIT);
  const sortedAlbums = useMemo(() => {
    const list = [...(discography.data ?? [])];
    if (discographySort === "title") {
      return list.sort((a, b) => a.title.localeCompare(b.title, localeTag(locale)));
    }
    if (discographySort === "oldest") {
      return list.sort((a, b) => (a.release_date || "9999").localeCompare(b.release_date || "9999"));
    }
    return list.sort((a, b) => (b.release_date || "").localeCompare(a.release_date || ""));
  }, [discography.data, discographySort, locale]);
  const figures: ArtistFigure[] = [];
  if (fans > 0) figures.push({ value: formatCompact(fans), label: s.fans(fans) });
  if (profile.data?.albums_count) figures.push({ value: String(profile.data.albums_count), label: s.releases(profile.data.albums_count) });

  // Without the artist there is no page to place the section errors in: name them all at once.
  if (!identity && profile.isError && [top, discography, similar].every((query) => query.data === undefined)) {
    return (
      <QueryErrors
        pageTitle={s.artist}
        sources={[
          { label: s.details, query: profile },
          { label: s.topTracks, query: top },
          { label: s.albums, query: discography },
          { label: s.related, query: similar },
        ]}
      />
    );
  }

  return (
    <>
      <CollectionPageState pageTitle={s.artist} query={{ ...profile, data: identity, isLoading: !identity && profile.isLoading }} label={s.theDetails} missing={s.notFound} skeleton={<ArtistSkeleton />}>
        {(artist) => <ArtistHero
        name={artist.name}
        picture={artist.picture}
        figures={figures}
        actions={
          <>
            <PlayCollectionButton tracks={tracks} context={artist.name} />
            <ShuffleCollectionButton tracks={tracks} context={artist.name} />
            <FollowButton artist={{ id: artist.id, name: artist.name, picture: artist.picture }} />
          </>
        }
        />}
      </CollectionPageState>
      <FollowErrors />

      <div className="flex flex-col gap-9 md:gap-11">
        {name && <LikedByArtist artistId={id} artistName={name} />}

        <QueryError label={s.theTopTracks} query={top} />
        {top.isPending && !top.isError && <RowListSkeleton count={POPULAR_LIMIT} />}
        {popular.length > 0 && (
          <section aria-labelledby="artist-popular">
            <SectionHeader id="artist-popular" title={s.popular} action={<Count>{s.popularCount(popular.length)}</Count>} />
            <PopularTrackTable tracks={popular} context={name ?? s.popular} showPlays />
          </section>
        )}

        {name && <ArtistSongSearch artistId={id} artistName={name} />}

        <QueryError label={s.theAlbums} query={discography} />
        {discography.isPending && <div role="status" aria-label={s.discographyLoading} className="skeleton h-28 rounded" />}
        {sortedAlbums.length > 0 && (
          <section aria-labelledby="artist-discography">
            <SectionHeader
              id="artist-discography"
              title={s.discography}
              action={
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label={s.discographySort}
                    value={discographySort}
                    onChange={(event) => setDiscographySort(event.target.value as DiscographySort)}
                    className="field-input min-h-8 w-auto rounded-full py-1 pl-3 pr-2 text-xs font-semibold"
                  >
                    {DISCOGRAPHY_SORTS.map((sort) => <option key={sort} value={sort}>{s.sorts[sort]}</option>)}
                  </select>
                  {sortedAlbums.length > 6 && (
                    <button
                      type="button"
                      onClick={() => setShowAllAlbums((v) => !v)}
                      aria-expanded={showAllAlbums}
                      className="filter-chip min-h-8 px-3 text-xs"
                    >
                      {showAllAlbums ? s.compact : s.showAll(sortedAlbums.length)}
                    </button>
                  )}
                </div>
              }
            />
            {showAllAlbums ? (
              <div className={CARD_GRID}>
                {sortedAlbums.map((album) => (
                  <AlbumCard key={String(album.id)} album={album} />
                ))}
              </div>
            ) : (
              <Shelf label={name ? s.discographyOf(name) : s.discography}>
                {sortedAlbums.map((album) => (
                  <AlbumCard key={String(album.id)} album={album} />
                ))}
              </Shelf>
            )}
          </section>
        )}

        <QueryError label={s.related} query={similar} />
        {similar.isPending && <div role="status" aria-label={s.relatedLoading} className="skeleton h-28 rounded" />}
        {related.length > 0 && (
          <section aria-labelledby="artist-related">
            <SectionHeader id="artist-related" title={s.related} />
            <Shelf label={name ? s.relatedTo(name) : s.related}>
              {related.map((other) => (
                <ArtistCard key={String(other.id)} artist={other} />
              ))}
            </Shelf>
          </section>
        )}

        {name && <ArtistAbout name={name} albumsCount={profile.data?.albums_count} />}
      </div>
    </>
  );
}
