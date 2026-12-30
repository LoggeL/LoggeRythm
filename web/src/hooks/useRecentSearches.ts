"use client";

import { useMe } from "@/hooks/useAuth";
import { accountStorageKey } from "@/lib/accountStorage";
import { useLocalJson } from "@/hooks/useLocalJson";
import { rememberSearch } from "@/app/search/history";
import { SEARCH_MIN_LENGTH } from "@/lib/catalogQueries";
import { recentStrings } from "./recentStrings";

const EMPTY: string[] = [];
export function useRecentSearches() {
  const { data: me } = useMe();
  const key = me ? accountStorageKey("sf_recent_searches", me.id) : null;
  const [recent, setRecent] = useLocalJson<string[]>(key, EMPTY);
  if (!Array.isArray(recent) || recent.some((term) => typeof term !== "string" || !term.trim()))
    throw new Error(recentStrings.invalidSearches("sf_recent_searches"));
  return {
    recent,
    remember: (value: string) => {
      if (value.trim().length >= SEARCH_MIN_LENGTH)
        setRecent((current) => rememberSearch(current, value));
    },
    remove: (value: string) => setRecent((current) => current.filter((term) => term !== value)),
    clear: () => setRecent([]),
  };
}
