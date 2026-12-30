"use client";

import SearchField from "@/components/SearchField";
import SearchFeedback from "@/components/SearchFeedback";
import EmptyState from "@/components/ui/EmptyState";
import { NextIcon, PlusIcon, SearchIcon } from "@/components/icons";
import { useStrings } from "@/hooks/useStrings";
import { trackArtistLabel } from "@/lib/trackArtists";
import type { Track } from "@/types";
import { partyQueueStrings } from "./partyQueueStrings";
import PartyTrackRow, { PartyTrackRowsSkeleton } from "./PartyTrackRow";
import type { PartySearch as PartySearchState } from "./usePartySearch";

/** Search the catalogue and add hits to the shared Jam queue. */
export default function PartySearch({
  search,
  disabled,
  isGuest = false,
  guestCachedIds,
  cacheError = null,
  onRetryCache,
  onAdd,
  onAddNext,
}: {
  search: PartySearchState;
  /** Blocks adding while another queue change is still being saved. */
  disabled: boolean;
  isGuest?: boolean;
  guestCachedIds?: ReadonlySet<string>;
  cacheError?: string | null;
  onRetryCache?: () => void | Promise<void>;
  onAdd: (track: Track) => void | Promise<void>;
  onAddNext?: (track: Track) => void | Promise<void>;
}) {
  const s = useStrings(partyQueueStrings);
  const { query, results, searching, searchedTerm, feedback } = search;
  return (
    <section id="party-search" aria-labelledby="party-search-title" className="min-w-0 scroll-mt-24">
      <h2 id="party-search-title" className="mb-3 font-display text-[1.625rem] font-bold leading-tight tracking-tight">
        {s.searchTitle}
      </h2>
      <SearchField
        value={query}
        onValueChange={search.change}
        onSubmit={search.run}
        onClear={search.clear}
        label={s.searchLabel}
        placeholder={s.searchPlaceholder}
        className="min-h-14! pr-2!"
        inputProps={{ "aria-busy": searching, enterKeyHint: "search" }}
        trailing={
          <button type="submit" disabled={!search.canSubmit} className="action-primary min-h-10 shrink-0 px-4">
            {searching ? s.searching : s.search}
          </button>
        }
      />

      <div className="mt-4 empty:hidden">
        {searching && !results.length && <PartyTrackRowsSkeleton label={s.searchLoading} />}
        <SearchFeedback feedback={feedback} />
        {results.length === 0 && searchedTerm && !searching && (
          <EmptyState icon={<SearchIcon width={22} height={22} />} title={s.noResults(searchedTerm)}>
            {s.noResultsHint}
          </EmptyState>
        )}
        {results.length > 0 && (
          <>
            <p className="label-mono mb-2 tabular-nums">
              {s.results(results.length)}
              {searchedTerm && <span className="normal-case tracking-normal">{s.resultsFor(searchedTerm)}</span>}
            </p>
            <ul aria-label={s.resultsLabel} className="-mx-2 flex flex-col gap-0.5 sm:-mx-3">
              {results.map((track) => (
                <PartyTrackRow
                  key={track.id}
                  trackId={track.id}
                  cover={track.cover}
                  title={track.title}
                  subtitle={trackArtistLabel(track)}
                  serverStored={guestCachedIds?.has(String(track.id)) ?? false}
                  isGuest={isGuest}
                  cacheError={cacheError}
                  onRetryCache={onRetryCache}
                >
                  <div className="flex shrink-0 items-center gap-1.5">
                    {onAddNext && (
                      <button
                        type="button"
                        onClick={() => onAddNext(track)}
                        disabled={disabled}
                        title={s.playNext}
                        aria-label={s.playNextLabel(track.title)}
                        className="action-secondary min-h-11 min-w-11 shrink-0 px-2.5 sm:min-h-9 sm:px-3 sm:text-xs"
                      >
                        <NextIcon width={15} height={15} aria-hidden="true" />
                        <span className="hidden md:inline">{s.playNextShort}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onAdd(track)}
                      disabled={disabled}
                      aria-label={s.addLabel(track.title)}
                      className="action-secondary min-h-11 min-w-11 shrink-0 px-3 sm:min-h-9 sm:px-4 sm:text-xs"
                    >
                      <PlusIcon width={16} height={16} aria-hidden="true" />
                      <span className="hidden sm:inline">{s.add}</span>
                    </button>
                  </div>
                </PartyTrackRow>
              ))}
            </ul>
          </>
        )}
      </div>
    </section>
  );
}
