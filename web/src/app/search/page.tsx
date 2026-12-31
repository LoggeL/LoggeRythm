"use client";

import { useImperativeHandle, useMemo, useState, type MouseEvent } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { SEARCH_MIN_LENGTH, canSearch, peopleSearchOptions } from "@/lib/catalogQueries";
import { playLine, useLyricSearch } from "@/hooks/useLyricSearch";
import LyricResults from "./_components/LyricResults";
import { useCatalogSearch } from "@/hooks/useCatalogSearch";
import { searchFeedback } from "@/lib/searchFeedback";
import { usePlayerStore } from "@/store/player";
import { radioHref } from "@/lib/radioStation";
import { radioStationStrings } from "@/lib/radioStationStrings";
import type { Track } from "@/types";
import { useSearchNavigation } from "@/hooks/useSearchNavigation";
import { useRecentSearches } from "@/hooks/useRecentSearches";
import { useLibraryTracks } from "@/hooks/useLibraryTracks";
import { matchLibraryTracks, withoutTracks } from "@/lib/libraryMatch";
import { CardGridSkeleton, RowListSkeleton } from "@/components/Skeleton";
import ImportPanel from "@/components/ImportPanel";
import SearchFeedback from "@/components/SearchFeedback";
import EmptyState from "@/components/ui/EmptyState";
import { SearchIcon, ImportIcon, LibraryIcon, DownloadIcon, SpinnerIcon } from "@/components/icons";
import SearchFilters from "./_components/SearchFilters";
import SearchIdle from "./_components/SearchIdle";
import ResultSection from "./_components/ResultSection";
import type { ResultLayout } from "./_components/ResultCards";
import TopHit from "./_components/TopHit";
import TrackResults from "./_components/TrackResults";
import LibraryResults from "./_components/LibraryResults";
import ArtistResults from "./_components/ArtistResults";
import AlbumResults from "./_components/AlbumResults";
import PlaylistResults from "./_components/PlaylistResults";
import ProfileResults from "./_components/ProfileResults";
import { useStrings } from "@/hooks/useStrings";
import { searchStrings } from "./searchStrings";
import { pickTopHit, sortSearchTracks, type SearchTab } from "./results";

/** How many results of each type the combined view previews. */
const PREVIEW_TRACKS = 4;
const PREVIEW_CARDS = 12;
/** How many saved songs "In deiner Bibliothek" lists: combined view / songs filter. */
const PREVIEW_LIBRARY = 5;
const LIBRARY_TRACKS = 10;

export default function SearchPage() {
  const s = useStrings(searchStrings);
  const { input, query, tab, sort, preparing, setTab, setSort, openResults, retryRef } = useSearchNavigation();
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
  const { tracks: tracksQ, artists: artistsQ, albums: albumsQ, playlists: playlistsQ, sources } =
    useCatalogSearch(enabled ? query : "", tab);
  const wantProfiles = enabled && (combined || tab === "profile");
  const profilesQ = useQuery({ ...peopleSearchOptions(wantProfiles ? query : ""), enabled: wantProfiles && canSearch });

  /**
   * Saved songs matching the typed text. They follow `input`, not the debounced
   * `query`, and need no request, so they show before, while and even if the
   * catalog search fails.
   */
  const { index: libraryIndex, likes, hasDownloads } = useLibraryTracks();
  const lyricMode = tab === "lyrics";
  const { wantLyrics, lyricQ, singleWord, tooLong, lines } = useLyricSearch(query, enabled && (combined || lyricMode));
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
  const activeQueries = [...sources, ...(wantProfiles ? [{ label: s.tabs.profile, result: profilesQ }] : []),
    ...(wantLyrics ? [{ label: s.tabs.lyrics, result: lyricQ }] : [])];
  const feedback = searchFeedback([
    ...activeQueries,
    ...(libraryActive ? [{ label: s.likedSongs, result: likes }] : []),
  ]);
  useImperativeHandle(retryRef, () => feedback.retry, [feedback.retry]);
  const fetching = activeQueries.some(({ result }) => result.isFetching) || (libraryActive && likes.isFetching);
  const loadedCount = lines.length + libraryShown.length + tracks.length + albums.length + artists.length + playlists.length + profiles.length;
  const hasResults = loadedCount > 0;
  const showNotice = feedback.hasIssue && (hasResults || !fetching || feedback.paused);
  const nothing = enabled && (!lyricMode || wantLyrics) && !hasResults && !feedback.hasIssue && !fetching && activeQueries.every(({ result }) => result.isSuccess);
  // A slow section must never mask a usable result in another section.
  const topHit = combined && enabled ? pickTopHit(query, foundTracks, artists) : null;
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
    playQueue([track], 0, radioStationStrings.from(track.title), { station: radioHref("song", track.id) });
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

  // Keep the main catalog match above a one-word lyric preview.
  const lyricPreview = combined && singleWord ? 1 : 3;
  const lyricSection = lines.length > 0 && (
    <ResultSection label={s.tabs.lyrics} heading onShowAll={lines.length > lyricPreview ? showAll("lyrics") : undefined}>
      <LyricResults hits={combined ? lines.slice(0, lyricPreview) : lines} play={playLine} />
    </ResultSection>
  );
  const belowTopHit = singleWord && combined && topHit !== null;
  // The queue and library can leave a narrow column even on desktop.
  const compactImport = (!idle || lyricMode) && !importing;

  return (
    <div className="@container/search flex flex-col gap-7 md:gap-9">
      <div className={compactImport
        ? "grid grid-cols-4 items-center gap-1.5 @[32rem]/search:flex @[32rem]/search:flex-wrap @[32rem]/search:gap-x-3"
        : "flex flex-wrap items-center gap-x-3 gap-y-2"}>
        <h1 className={idle || importing ? "page-title mr-auto" : "sr-only"}>{s.title}</h1>
        {idle && !importing && !lyricMode && (
          <button type="button" className="filter-chip min-h-11" onClick={() => setTab("lyrics")}>{s.tabs.lyrics}</button>
        )}
        {(!idle || lyricMode) && !importing && (
          <SearchFilters tab={tab} sort={sort} showSort={enabled && tab === "track"} onTab={setTab} onSort={setSort} />
        )}
        <button
          type="button"
          aria-label={compactImport ? s.import : undefined}
          title={compactImport ? s.import : undefined}
          className={`action-secondary shrink-0 ${compactImport ? "@max-[43rem]/search:min-h-11 @max-[43rem]/search:px-0 @[32rem]/search:@max-[43rem]/search:w-11" : ""}`}
          onClick={() => setImporting((current) => !current)}
          aria-expanded={importing}
          aria-controls="search-import"
        >
          <ImportIcon width={17} height={17} />
          <span className={compactImport ? "@max-[43rem]/search:hidden" : undefined}>{importing ? s.closeImport : s.import}</span>
        </button>
      </div>

      {importing && (
        <section id="search-import" aria-label={s.import}>
          <ImportPanel />
        </section>
      )}

      {lyricMode && !importing && !preparing && !wantLyrics && (
        <p role="status" className="text-sm text-muted">{tooLong ? s.longLine : s.lineHint}</p>
      )}

      {idle && !lyricMode && (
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

      {libraryShown.length > 0 && (
        <ResultSection label={s.inLibrary} heading>
          <LibraryResults tracks={libraryShown} onPlay={playLibraryTrack} onActivate={rememberLibraryResult} />
        </ResultSection>
      )}

      {!belowTopHit && lyricSection}

      {enabled && showNotice && (
        <SearchFeedback
          feedback={feedback}
          standalone={!hasResults && !fetching}
          alternative={hasDownloads ? (
            <Link href="/library?tab=downloads" className="action-secondary min-h-11">
              <DownloadIcon width={16} height={16} /> {s.downloads}
            </Link>
          ) : (
            <Link href="/library?tab=liked" className="action-secondary min-h-11">
              <LibraryIcon width={16} height={16} /> {s.toLibrary}
            </Link>
          )}
        />
      )}

      {!importing && (preparing || (enabled && fetching)) && (
        <div aria-busy="true" className="flex flex-col gap-3">
          <p role="status" className="flex items-center gap-2 text-sm text-muted">
            <SpinnerIcon aria-hidden="true" className="motion-safe:animate-spin" width={16} height={16} />
            {hasResults ? s.searchingMore : s.searching}
          </p>
          {!preparing && !hasResults && !showNotice && (
            <div aria-hidden="true">
              {wantTracks ? <RowListSkeleton count={4} /> : <CardGridSkeleton count={4} />}
            </div>
          )}
        </div>
      )}

      {enabled && (hasResults || nothing) && (
        <div className="flex flex-col gap-9">
          {!fetching && !feedback.hasIssue && (
            <p role="status" aria-live="polite" className="sr-only">
              {s.loaded(loadedCount)}
            </p>
          )}
          {nothing && (
            <EmptyState
              icon={<SearchIcon width={24} height={24} />}
              title={s.nothing(query)}
              action={
                combined ? (
                  <Link href="/genre" className="action-secondary">
                    {s.discoverMusic}
                  </Link>
                ) : (
                  <button type="button" className="action-secondary" onClick={() => setTab("all")}>
                    {s.searchEverywhere}
                  </button>
                )
              }
            >
              {s.nothingHint}
            </EmptyState>
          )}

          {combined && topHit && (
            <div className={tracks.length > 0 ? "grid gap-9 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-6" : "max-w-xl"}>
              <ResultSection label={s.topHit} heading className="flex flex-col">
                <TopHit hit={topHit} onPlay={playTopHit} onOpen={rememberQuery} />
              </ResultSection>
              {tracks.length > 0 && (
                <ResultSection label={s.tabs.track} heading onShowAll={showAll("track")}>
                  <TrackResults tracks={tracks} limit={PREVIEW_TRACKS} onPlay={playTrack} onActivate={rememberResult} />
                </ResultSection>
              )}
            </div>
          )}

          {belowTopHit && lyricSection}

          {tab === "track" && tracks.length > 0 && (
            <ResultSection label={libraryShown.length > 0 ? s.moreTracks : s.tabs.track} heading={libraryShown.length > 0}>
              <TrackResults tracks={tracks} onPlay={playTrack} onActivate={rememberResult} />
            </ResultSection>
          )}

          {(combined || tab === "artist") && listedArtists.length > 0 && (
            <ResultSection label={s.tabs.artist} heading={combined} onShowAll={showAll("artist")}>
              <ArtistResults artists={listedArtists} layout={layout} onActivate={rememberResult} onPlayed={rememberQuery} />
            </ResultSection>
          )}

          {wantProfiles && profiles.length > 0 && (
            <ResultSection label={s.tabs.profile} heading={combined} onShowAll={showAll("profile")}>
              <ProfileResults profiles={combined ? profiles.slice(0, PREVIEW_CARDS) : profiles} layout={layout} onActivate={rememberResult} />
            </ResultSection>
          )}

          {(combined || tab === "album") && albums.length > 0 && (
            <ResultSection label={s.tabs.album} heading={combined} onShowAll={showAll("album")}>
              <AlbumResults albums={combined ? albums.slice(0, PREVIEW_CARDS) : albums} layout={layout} onActivate={rememberResult} onPlayed={rememberQuery} />
            </ResultSection>
          )}

          {(combined || tab === "playlist") && playlists.length > 0 && (
            <ResultSection label={s.tabs.playlist} heading={combined} onShowAll={showAll("playlist")}>
              <PlaylistResults playlists={combined ? playlists.slice(0, PREVIEW_CARDS) : playlists} layout={layout} onActivate={rememberResult} onPlayed={rememberQuery} />
            </ResultSection>
          )}
        </div>
      )}
    </div>
  );
}
