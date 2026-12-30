"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { canSearch, normalizeCatalogQuery, searchTracksOptions } from "@/lib/catalogQueries";
import { useStrings } from "@/hooks/useStrings";
import { searchFeedback } from "@/lib/searchFeedback";
import { partyQueueStrings } from "./partyQueueStrings";

/**
 * Explicit-submit track search for the party, backed by the shared catalog
 * query cache for instant cache reuse and in-flight deduplication across
 * surfaces. Editing or clearing the field detaches the query observer
 * immediately, aborting unshared in-flight requests and hiding stale results.
 */
export function usePartySearch() {
  const s = useStrings(partyQueueStrings);
  const [query, setQuery] = useState("");
  const [submittedTerm, setSubmittedTerm] = useState<string | null>(null);

  const searchQuery = useQuery({
    ...searchTracksOptions(submittedTerm ?? ""),
    enabled: submittedTerm !== null && canSearch,
  });
  const active = submittedTerm !== null;
  const feedback = searchFeedback(active ? [{ label: s.searchSource, result: searchQuery }] : []);

  const change = (value: string) => {
    setQuery(value);
    setSubmittedTerm(null);
  };

  const run = () => {
    const term = normalizeCatalogQuery(query);
    if (!term) return;
    if (submittedTerm === term) {
      if (feedback.hasIssue) feedback.retry();
      else void searchQuery.refetch({ cancelRefetch: false });
    } else {
      setSubmittedTerm(term);
    }
  };

  const searching = active && searchQuery.isFetching;
  const results = active ? searchQuery.data ?? [] : [];
  const searchedTerm = active && searchQuery.isSuccess && !searching && !feedback.hasIssue ? submittedTerm : null;

  return {
    query,
    results,
    searching,
    searchedTerm,
    feedback,
    canSubmit: !searching && !feedback.hasIssue && normalizeCatalogQuery(query).length > 0,
    change,
    clear: () => change(""),
    run,
  };
}

export type PartySearch = ReturnType<typeof usePartySearch>;
