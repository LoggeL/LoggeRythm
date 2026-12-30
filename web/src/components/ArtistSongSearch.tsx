"use client";

import { useQuery } from "@tanstack/react-query";
import { canSearch, SEARCH_MIN_LENGTH, searchTracksOptions } from "@/lib/catalogQueries";
import { searchFeedback } from "@/lib/searchFeedback";
import { useSearchInput } from "@/hooks/useSearchInput";
import SearchField from "@/components/SearchField";
import SearchFeedback from "@/components/SearchFeedback";
import PopularTrackTable from "@/components/PopularTrackTable";
import { RowListSkeleton } from "@/components/Skeleton";
import SectionHeader from "@/components/ui/SectionHeader";
import { useStrings } from "@/hooks/useStrings";
import { artistSongQuery, isArtistTrack } from "./artistSearchModel";
import { artistStrings } from "./artistStrings";

/** Search within one artist's songs; results only ever list that artist. */
export default function ArtistSongSearch({ artistId, artistName }: { artistId: string; artistName: string }) {
  const s = useStrings(artistStrings).songs;
  const search = useSearchInput("", artistId);
  const enabled = !search.preparing && search.query.length >= SEARCH_MIN_LENGTH;
  const scopedQuery = enabled ? artistSongQuery(artistName, search.query) : "";
  const result = useQuery({ ...searchTracksOptions(scopedQuery), enabled: enabled && canSearch });
  const feedback = searchFeedback(enabled ? [{ label: s.label, result }] : []);
  const results = enabled ? (result.data ?? []).filter((track) => isArtistTrack(track, artistId, artistName)) : [];
  const waiting = search.input.trim().length >= SEARCH_MIN_LENGTH && (search.preparing || (result.isLoading && results.length === 0));

  return (
    <section aria-label={s.region(artistName)}>
      <SectionHeader title={s.title} />
      <SearchField value={search.input} onValueChange={search.setInput} onSubmit={() => { feedback.retry(); search.submit(); }} onClear={search.clear} label={s.field(artistName)} placeholder={s.field(artistName)} className="mb-3 max-w-xl"
        inputProps={{
          onCompositionStart: () => search.setComposing(true),
          onCompositionEnd: () => search.setComposing(false),
        }}
      />
      <SearchFeedback feedback={feedback} className="mb-4" />
      {waiting ? <RowListSkeleton count={4} />
        : results.length > 0 ? <PopularTrackTable tracks={results} context={artistName} />
        : enabled && !feedback.hasIssue && result.isSuccess && !result.isFetching ? <p role="status" className="py-2 text-sm text-muted">{s.nothing(artistName, search.query)}</p>
        : null}
    </section>
  );
}
