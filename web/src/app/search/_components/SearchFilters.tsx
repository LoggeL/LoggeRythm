"use client";

import { useStrings } from "@/hooks/useStrings";
import type { SearchSort, SearchTab } from "../results";
import { searchStrings } from "../searchStrings";

const TABS: SearchTab[] = ["all", "track", "artist", "album", "playlist", "lyrics", "profile"];
const SORTS: SearchSort[] = ["relevance", "title", "dur-asc", "dur-desc"];

/** Result type chips, plus the track sort order while only tracks are listed. */
export default function SearchFilters({
  tab,
  sort,
  showSort,
  onTab,
  onSort,
}: {
  tab: SearchTab;
  sort: SearchSort;
  showSort: boolean;
  onTab: (tab: SearchTab) => void;
  onSort: (sort: SearchSort) => void;
}) {
  const s = useStrings(searchStrings);
  return (
    <>
      <nav aria-label={s.tabsLabel} className="contents min-w-0 flex-1 gap-1.5 py-1 @[32rem]/search:flex @[32rem]/search:flex-wrap @[32rem]/search:gap-2">
        {TABS.map((key) => (
          <button
            key={key}
            data-tab={key}
            type="button"
            onClick={() => onTab(key)}
            aria-pressed={tab === key}
            className="filter-chip min-w-0 @max-[32rem]/search:min-h-11 @max-[35rem]/search:px-1 @max-[35rem]/search:text-xs @max-[19rem]/search:px-0 @max-[19rem]/search:text-[11px]"
          >
            {s.tabs[key]}
          </button>
        ))}
      </nav>
      {showSort && (
          <select
            aria-label={s.sortLabel}
            value={sort}
            onChange={(event) => onSort(event.target.value as SearchSort)}
            className="field-input w-auto shrink-0 rounded-full py-2 pl-4 pr-3 text-xs font-semibold sm:min-h-9 @max-[55rem]/search:order-last @max-[55rem]/search:basis-full @max-[32rem]/search:col-span-4"
          >
            {SORTS.map((key) => (
              <option key={key} value={key}>
                {s.sorts[key]}
              </option>
            ))}
          </select>
      )}
    </>
  );
}
