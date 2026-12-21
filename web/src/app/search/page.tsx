"use client";

import { useMemo, useState, type MouseEvent } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import {
  SEARCH_MIN_LENGTH,
  searchTracksOptions,
  searchAlbumsOptions,
  searchArtistsOptions,
  searchPlaylistsOptions,
  peopleSearchOptions,
} from "@/lib/catalogQueries";
import { usePlayerStore } from "@/store/player";
import type { Track } from "@/types";
import { useSearchNavigation } from "@/hooks/useSearchNavigation";
import { useRecentSearches } from "@/hooks/useRecentSearches";
import { useLibraryTracks } from "@/hooks/useLibraryTracks";
import { matchLibraryTracks, withoutTracks } from "@/lib/libraryMatch";
import { partitionRateLimitFailures } from "@/lib/rateLimit";
import { CardGridSkeleton, RowListSkeleton } from "@/components/Skeleton";
import ImportPanel from "@/components/ImportPanel";
import SearchRateLimitAlert from "@/components/SearchRateLimitAlert";
import EmptyState from "@/components/ui/EmptyState";
import QueryError from "@/components/ui/QueryError";
import { SearchIcon, ImportIcon } from "@/components/icons";
import SearchFilters from "./_components/SearchFilters";
import SearchIdle from "./_components/SearchIdle";
import ResultSection from "./_components/ResultSection";
import ResultCards, { type ResultLayout } from "./_components/ResultCards";
import TopHit from "./_components/TopHit";
import TrackResults from "./_components/TrackResults";
import LibraryResults from "./_components/LibraryResults";
import ArtistResults from "./_components/ArtistResults";
import AlbumResults from "./_components/AlbumResults";
import PlaylistResults from "./_components/PlaylistResults";
import ProfileResults from "./_components/ProfileResults";
import { pickTopHit, sortSearchTracks, type SearchTab } from "./results";

/** How many results of each type the combined view previews. */
const PREVIEW_TRACKS = 4;
const PREVIEW_CARDS = 12;
/** How many saved songs "In deiner Bibliothek" lists: combined view / songs filter. */
const PREVIEW_LIBRARY = 5;
const LIBRARY_TRACKS = 10;

export default function SearchPage() {
  const { input, query, tab, sort, preparing, setTab, setSort, openResults } = useSearchNavigation();
  const { recent, remember, remove, clear: clearRecent } = useRecentSearches();
  const [importing, setImporting] = useState(false);
  const playQueue = usePlayerStore((state) => state.playQueue);

  const enabled = query.length >= SEARCH_MIN_LENGTH && !importing && !preparing;
  const idle = !importing && !preparing && query.length < SEARCH_MIN_LENGTH;
  const combined = tab === "all";
  const layout: ResultLayout = combined ? "shelf" : "grid";

  /**
   * A search only enters the history once one of its results is used. Playback
   * reports itself (`playTrack`, `onPlayed`); this covers the remaining ways to
   * use a result: following its links and choosing an action from its menu.
   */
  function usesResult(event: MouseEvent<HTMLDivElement>): boolean {
    const target = event.target as Element;
    const activation = target.closest("a[href], button[role=menuitem]");
    return !!activation && (event.button === 0 || (event.button === 1 && activation.tagName === "A"));
  }
  function rememberResult(event: MouseEvent<HTMLDivElement>) {
    if (usesResult(event)) remember(query);
  }
  // Library matches belong to the typed text, which may be ahead of `query`.
  function rememberLibraryResult(event: MouseEvent<HTMLDivElement>) {
    if (usesResult(event)) remember(input);
  }

  const wantTracks = combined || tab === "track";
  const wantAlbums = combined || tab === "album";
  const wantArtists = combined || tab === "artist";
  const wantPlaylists = combined || tab === "playlist";
  const wantProfiles = combined || tab === "profile";
  // Pass `""` when disabled so TanStack Query detaches the observer from the
  // previous query key immediately (aborting superseded in-flight fetches on
  // resumed typing, tab switches, or Spotify-Import without cancelling shared observers).
  const tracksQ = useQuery({ ...searchTracksOptions(enabled && wantTracks ? query : ""), enabled: enabled && wantTracks });
  const albumsQ = useQuery({ ...searchAlbumsOptions(enabled && wantAlbums ? query : ""), enabled: enabled && wantAlbums });
  const artistsQ = useQuery({ ...searchArtistsOptions(enabled && wantArtists ? query : ""), enabled: enabled && wantArtists });
  const playlistsQ = useQuery({ ...searchPlaylistsOptions(enabled && wantPlaylists ? query : ""), enabled: enabled && wantPlaylists });
  const profilesQ = useQuery({ ...peopleSearchOptions(enabled && wantProfiles ? query : ""), enabled: enabled && wantProfiles });

  /**
   * Saved songs matching the typed text. They follow `input`, not the debounced
   * `query`, and need no request, so they show before, while and even if the
   * catalog search fails.
   */
  const { index: libraryIndex, likes } = useLibraryTracks();
  const libraryActive = !importing && wantTracks && input.trim().length >= SEARCH_MIN_LENGTH;
  const libraryMatches = useMemo(() => (libraryActive ? matchLibraryTracks(libraryIndex, input) : []), [libraryActive, libraryIndex, input]);
  const libraryShown = libraryMatches.slice(0, combined ? PREVIEW_LIBRARY : LIBRARY_TRACKS);

  // The combined view keeps relevance order: its first track is the top hit.
  const foundTracks = combined ? (tracksQ.data ?? []) : sortSearchTracks(tracksQ.data ?? [], sort);
  // A song listed under "In deiner Bibliothek" is not repeated in the list below it.
  const tracks = withoutTracks(foundTracks, libraryShown);
  const albums = albumsQ.data ?? [];
  const artists = artistsQ.data ?? [];
  const playlists = playlistsQ.data ?? [];
  const profiles = profilesQ.data ?? [];
  const activeQueries = [
    ...(wantTracks ? [{ label: "Titel", result: tracksQ }] : []),
    ...(wantAlbums ? [{ label: "Alben", result: albumsQ }] : []),
    ...(wantArtists ? [{ label: "Künstler", result: artistsQ }] : []),
    ...(wantPlaylists ? [{ label: "Playlists", result: playlistsQ }] : []),
    ...(wantProfiles ? [{ label: "Profile", result: profilesQ }] : []),
  ];
  const activeErrors = activeQueries.filter(({ result }) => result.isError);
  const { rateLimit: rateLimitFailure, other: otherFailures } = partitionRateLimitFailures(activeErrors);
  const nothing = enabled && libraryShown.length === 0 && activeQueries.every(({ result }) => result.isSuccess && result.data.length === 0);
  const fetching = activeQueries.some(({ result }) => result.isFetching);
  const loadedCount = activeQueries.reduce((count, { result }) => (result.isSuccess ? count + result.data.length : count), 0);

  const topHitLoading = tracksQ.isLoading || artistsQ.isLoading;
  const topHit = combined && enabled && !topHitLoading ? pickTopHit(query, foundTracks, artists) : null;
  // The featured artist is not repeated in the row right below it.
  const featuredArtist = topHit?.kind === "artist" ? topHit.artist : null;
  const listedArtists = combined ? artists.filter((artist) => artist !== featuredArtist).slice(0, PREVIEW_CARDS) : artists;
  const rememberQuery = () => remember(query);
  /**
   * A chosen result plays on its own and continues as its song radio; the
   * other results never become the queue. The seed starts at once and the
   * endless-radio top-up fetches similar tracks right away (it reports a
   * failure as a toast and stops the radio instead of starving silently).
   * Choosing the playing track again (the top-hit card) toggles it, like a row.
   */
  const playWithRadio = (list: Track[], index: number) => {
    const track = list[index];
    if (!track) throw new Error(`Search playback index ${index} is outside ${list.length} tracks`);
    const state = usePlayerStore.getState();
    if (state.queue[state.index]?.id === track.id) {
      state.toggle();
      return;
    }
    playQueue([track], 0, `Radio – ${track.title}`);
    usePlayerStore.getState().setRadioActive(true);
  };
  const playTrack = (index: number) => {
    playWithRadio(tracks, index);
    rememberQuery();
  };
  // The top hit is the best catalog match even when the library lists it too.
  const playTopHit = (index: number) => {
    playWithRadio(foundTracks, index);
    rememberQuery();
  };
  const playLibraryTrack = (index: number) => {
    playWithRadio(libraryMatches, index);
    remember(input);
  };
  const showAll = (next: SearchTab) => (combined ? () => setTab(next) : undefined);

  // Beside the result filters there is no room for its label on phones.
  const compactImport = !idle && !importing;

  return (
    <div className="flex flex-col gap-7 md:gap-9">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className={idle || importing ? "page-title mr-auto" : "sr-only"}>Suche</h1>
        {!idle && !importing && (
          <SearchFilters tab={tab} sort={sort} showSort={enabled && tab === "track"} onTab={setTab} onSort={setSort} />
        )}
        <button
          type="button"
          aria-label={compactImport ? "Spotify-Import" : undefined}
          title={compactImport ? "Spotify-Import" : undefined}
          className={`action-secondary shrink-0 ${compactImport ? "max-md:order-1 max-md:w-11 max-md:px-0" : ""}`}
          onClick={() => setImporting((current) => !current)}
          aria-expanded={importing}
          aria-controls="search-import"
        >
          <ImportIcon width={17} height={17} />
          <span className={compactImport ? "max-md:hidden" : undefined}>{importing ? "Import schließen" : "Spotify-Import"}</span>
        </button>
      </div>

      {importing && (
        <section id="search-import" aria-label="Spotify-Import">
          <ImportPanel />
        </section>
      )}

      {idle && (
        <SearchIdle
          minLength={SEARCH_MIN_LENGTH}
          showMinLengthHint={input.trim().length > 0}
          recent={recent}
          onOpen={openResults}
          onRemove={remove}
          onClear={clearRecent}
          onImport={() => setImporting(true)}
        />
      )}

      {libraryActive && <QueryError label="Lieblingssongs" query={likes} />}
      {libraryShown.length > 0 && (
        <ResultSection label="In deiner Bibliothek" heading>
          <LibraryResults tracks={libraryShown} onPlay={playLibraryTrack} onActivate={rememberLibraryResult} />
        </ResultSection>
      )}

      {!importing && preparing && (
        <div aria-busy="true" role="status">
          <span className="sr-only">Suche wird geladen…</span>
          {wantTracks ? <RowListSkeleton /> : <CardGridSkeleton count={10} />}
        </div>
      )}

      {enabled && (
        <div className="flex flex-col gap-9" aria-busy={fetching}>
          <p role="status" aria-live="polite" className="sr-only">
            {fetching
              ? "Suche wird geladen…"
              : activeQueries.every(({ result }) => result.isSuccess)
                ? `${loadedCount} ${loadedCount === 1 ? "Ergebnis" : "Ergebnisse"} geladen.`
                : ""}
          </p>
          {activeErrors.length > 0 && (
            <div className="flex flex-col gap-3">
              {rateLimitFailure && (
                <SearchRateLimitAlert
                  labels={rateLimitFailure.labels}
                  error={rateLimitFailure.error}
                  retryAfterSec={rateLimitFailure.retryAfterSec}
                  retryAfterAt={rateLimitFailure.retryAfterAt}
                  isFetching={rateLimitFailure.isFetching}
                  onRetry={rateLimitFailure.refetch}
                />
              )}
              {otherFailures.map(({ label, result }) => (
                <QueryError key={label} label={label} query={result} />
              ))}
            </div>
          )}
          {nothing && (
            <EmptyState
              icon={<SearchIcon width={24} height={24} />}
              title={`Keine Ergebnisse für „${query}“.`}
              action={
                combined ? (
                  <Link href="/genre" className="action-secondary">
                    Musik entdecken
                  </Link>
                ) : (
                  <button type="button" className="action-secondary" onClick={() => setTab("all")}>
                    In allen Bereichen suchen
                  </button>
                )
              }
            >
              Prüfe die Schreibweise oder versuche es mit weniger Wörtern.
            </EmptyState>
          )}

          {combined && (topHitLoading || topHit || tracks.length > 0) && (
            <div className="grid gap-9 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-6">
              {(topHitLoading || topHit) && (
                <ResultSection label="Top-Treffer" heading className="flex flex-col">
                  {topHit ? <TopHit hit={topHit} onPlay={playTopHit} onOpen={rememberQuery} /> : <div className="skeleton h-48 rounded-xl" />}
                </ResultSection>
              )}
              {(tracksQ.isLoading || tracks.length > 0) && (
                <ResultSection label="Titel" heading onShowAll={showAll("track")}>
                  {tracksQ.isLoading ? (
                    <RowListSkeleton count={PREVIEW_TRACKS} />
                  ) : (
                    <TrackResults tracks={tracks} limit={PREVIEW_TRACKS} onPlay={playTrack} onActivate={rememberResult} />
                  )}
                </ResultSection>
              )}
            </div>
          )}

          {tab === "track" && (tracksQ.isLoading || tracks.length > 0) && (
            <ResultSection label={libraryShown.length > 0 ? "Weitere Titel" : "Titel"} heading={libraryShown.length > 0}>
              {tracksQ.isLoading ? <RowListSkeleton /> : <TrackResults tracks={tracks} onPlay={playTrack} onActivate={rememberResult} />}
            </ResultSection>
          )}

          {wantArtists && (artistsQ.isLoading || listedArtists.length > 0) && (
            <ResultSection label="Künstler" heading={combined} onShowAll={showAll("artist")}>
              {artistsQ.isLoading ? (
                <ResultCards label="Künstler" layout={layout} loading round />
              ) : (
                <ArtistResults artists={listedArtists} layout={layout} onActivate={rememberResult} onPlayed={rememberQuery} />
              )}
            </ResultSection>
          )}

          {wantProfiles && (profilesQ.isLoading || profiles.length > 0) && (
            <ResultSection label="Profile" heading={combined} onShowAll={showAll("profile")}>
              {profilesQ.isLoading ? (
                <ResultCards label="Profile" layout={layout} loading round />
              ) : (
                <ProfileResults profiles={combined ? profiles.slice(0, PREVIEW_CARDS) : profiles} layout={layout} onActivate={rememberResult} />
              )}
            </ResultSection>
          )}

          {wantAlbums && (albumsQ.isLoading || albums.length > 0) && (
            <ResultSection label="Alben" heading={combined} onShowAll={showAll("album")}>
              {albumsQ.isLoading ? (
                <ResultCards label="Alben" layout={layout} loading />
              ) : (
                <AlbumResults albums={combined ? albums.slice(0, PREVIEW_CARDS) : albums} layout={layout} onActivate={rememberResult} onPlayed={rememberQuery} />
              )}
            </ResultSection>
          )}

          {wantPlaylists && (playlistsQ.isLoading || playlists.length > 0) && (
            <ResultSection label="Playlists" heading={combined} onShowAll={showAll("playlist")}>
              {playlistsQ.isLoading ? (
                <ResultCards label="Playlists" layout={layout} loading />
              ) : (
                <PlaylistResults playlists={combined ? playlists.slice(0, PREVIEW_CARDS) : playlists} layout={layout} onActivate={rememberResult} onPlayed={rememberQuery} />
              )}
            </ResultSection>
          )}
        </div>
      )}
    </div>
  );
}
