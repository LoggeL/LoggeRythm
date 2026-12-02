"use client";

import Link from "next/link";
import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { useCatalogSnapshot } from "@/hooks/useCatalogSnapshot";
import { useHomeShelves } from "@/hooks/useHomeShelves";
import { api } from "@/lib/api";
import { playlistPath } from "@/lib/slugs";
import { usePlaylists } from "@/hooks/useLibrary";
import AlbumCard from "@/components/AlbumCard";
import ShelfCard from "@/components/ShelfCard";
import Shelf, { ShelfSkeleton } from "@/components/browse/Shelf";
import cardStyles from "@/components/cards.module.css";
import QueryState from "@/components/browse/QueryState";
import Cover from "@/components/ui/Cover";
import EmptyState from "@/components/ui/EmptyState";
import SectionHeader from "@/components/ui/SectionHeader";
import { GenreStations, MoodStations, OnAirStatus, PersonalStations } from "@/components/radio/RadioStations";
import { useRadioStations } from "@/components/radio/useRadioStations";
import type { Genre, PlaylistSummary } from "@/types";
import { discoverPlaylistsQuery } from "./discoverPlaylists";

/**
 * Entdecken: the stations first (personal, then moods), then the catalog
 * (charts, new releases, playlists) and the genre radios last — the order of
 * the Android app, where Radio is part of Entdecken and not a tab of its own.
 */
export default function DiscoverPage() {
  // First hook: the station start lock and failure live with the page.
  const radio = useRadioStations();
  // A link to a shelf (/genre#stimmungen, or the old /radio) lands on it. The
  // app scrolls its own main column and resets it on every page change, so the
  // browser's fragment scroll alone never reaches the section. An unknown
  // fragment stays at the top, as it would in the browser. The section ids are
  // plain ASCII, so the raw fragment is looked up as it is: decoding it would
  // throw on a malformed escape such as #% and take the whole page down.
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (id) document.getElementById(id)?.scrollIntoView({ block: "start" });
  }, []);
  const collections = useHomeShelves("charts", null);
  const genres = useQuery<Genre[]>({ queryKey: ["genres"], queryFn: () => api.genres() });
  const releases = useCatalogSnapshot(["new-releases-state"], api.releasesState);
  const community = useQuery<PlaylistSummary[]>({ queryKey: ["public-playlists"], queryFn: () => api.publicPlaylists() });
  const playlists = discoverPlaylistsQuery(usePlaylists(), community);

  return (
    <div className={`flex flex-col gap-9 md:gap-11 ${cardStyles.singleLineCaptions}`}>
      <header>
        <h1 className="page-title">Entdecken</h1>
        <OnAirStatus radio={radio} />
        <nav aria-label="Bereiche auf dieser Seite" className="no-scrollbar -mx-4 mt-6 flex gap-2 overflow-x-auto px-4 py-1 sm:mx-0 sm:flex-wrap sm:px-0">
          <a href="#fuer-dich" className="filter-chip shrink-0 max-sm:min-h-11">Für dich</a>
          <a href="#stimmungen" className="filter-chip shrink-0 max-sm:min-h-11">Stimmungen</a>
          <a href="#charts" className="filter-chip shrink-0 max-sm:min-h-11">Charts</a>
          <a href="#new-releases" className="filter-chip shrink-0 max-sm:min-h-11">Neuerscheinungen</a>
          <a href="#playlists" className="filter-chip shrink-0 max-sm:min-h-11">Playlists</a>
          <a href="#genre-radios" className="filter-chip shrink-0 max-sm:min-h-11">Genre-Radios</a>
        </nav>
      </header>

      <div className="sr-only" role="status" aria-live="polite">
        {radio.startingKey !== null ? "Radio wird gestartet. Bitte einen Moment warten." : ""}
      </div>

      <PersonalStations radio={radio} />
      <MoodStations radio={radio} />

      <section id="charts" aria-labelledby="charts-title" aria-busy={collections.isLoading} className="scroll-mt-20">
        <SectionHeader id="charts-title" title="Charts" />
        <QueryState
          query={collections}
          label="Charts"
          skeleton={<ShelfSkeleton />}
          empty={
            <EmptyState title="Zurzeit sind keine Charts verfügbar." action={<a href="#stimmungen" className="action-secondary">Zu den Stimmungs-Radios</a>}>
              Ein Radio spielt dir in der Zwischenzeit passende Musik.
            </EmptyState>
          }
        >
          {(shelves) => (
            <Shelf label="Charts">
              {shelves.map((shelf, index) => (
                <ShelfCard key={shelf.key} shelf={shelf} index={index} variant="collection" />
              ))}
            </Shelf>
          )}
        </QueryState>
      </section>

      <section id="new-releases" aria-labelledby="releases-title" aria-busy={releases.isLoading} className="scroll-mt-20">
        <SectionHeader id="releases-title" title="Neuerscheinungen" />
        {(releases.updatedAt || releases.running) && (
          <p role="status" className="label-mono mb-2">
            {releases.updatedAt && `Stand ${new Date(releases.updatedAt).toLocaleString("de-DE")}`}
            {releases.running && `${releases.updatedAt ? " · " : ""}Wird aktualisiert${releases.total ? ` (${releases.completed}/${releases.total})` : "…"}`}
          </p>
        )}
        <QueryState
          query={releases}
          label="Neuerscheinungen"
          skeleton={<ShelfSkeleton />}
          empty={
            <EmptyState title="Zurzeit sind keine Neuerscheinungen verfügbar." action={<Link href="/radar" className="action-secondary">Release Radar öffnen</Link>}>
              Neue Titel deiner Künstler findest du im Release Radar.
            </EmptyState>
          }
        >
          {(albums) => (
            <Shelf label="Neuerscheinungen">
              {albums.map((album) => (
                <AlbumCard key={String(album.id)} album={album} />
              ))}
            </Shelf>
          )}
        </QueryState>
      </section>

      <section id="playlists" aria-labelledby="playlists-title" aria-busy={playlists.isLoading} className="scroll-mt-20">
        <SectionHeader id="playlists-title" title="Playlists" />
        <QueryState
          query={playlists}
          label="Playlists"
          skeleton={<ShelfSkeleton />}
          empty={
            <EmptyState title="Hier gibt es noch keine Playlists." action={<Link href="/library" className="action-secondary">Playlist erstellen</Link>}>
              Lege in deiner Bibliothek eine Playlist an, dann erscheint sie hier.
            </EmptyState>
          }
        >
          {(entries) => (
            <Shelf label="Playlists">
              {entries.map(({ playlist, own }) => (
                <Link key={String(playlist.id)} href={playlistPath(playlist)} title={playlist.name} className="music-card group block min-w-0 p-1.5 sm:p-2">
                  <div className="mb-3 aspect-square overflow-hidden rounded-art bg-panel shadow-[0_10px_26px_rgb(0_0_0/0.4),0_0_0_1px_rgb(244_240_230/0.05)] transition-transform duration-[250ms] ease-out group-hover:-translate-y-1 group-focus-visible:-translate-y-1 motion-reduce:transition-none motion-reduce:group-hover:translate-y-0 motion-reduce:group-focus-visible:translate-y-0">
                    <Cover src={playlist.cover_url} className="h-full w-full" />
                  </div>
                  <div className="truncate text-[0.9375rem] font-[650] leading-[1.35] tracking-[-0.01em]">{playlist.name}</div>
                  <div className="mt-[0.2rem] truncate text-[0.8125rem] leading-[1.35] text-muted">
                    {own
                      ? playlist.is_collaborative
                        ? "Gemeinsam · Von dir"
                        : "Von dir"
                      : playlist.is_collaborative
                        ? playlist.owner_name
                          ? `Gemeinsam · von ${playlist.owner_name}`
                          : "Gemeinsam"
                        : playlist.owner_name
                          ? `von ${playlist.owner_name}`
                          : "Playlist"}{" "}
                    · {playlist.track_count} Titel
                  </div>
                </Link>
              ))}
            </Shelf>
          )}
        </QueryState>
      </section>

      <GenreStations radio={radio} genres={genres} />
    </div>
  );
}
