"use client";

import type { SearchSort, SearchTab } from "../results";

const TABS: { key: SearchTab; label: string }[] = [
  { key: "all", label: "Alle" },
  { key: "track", label: "Titel" },
  { key: "artist", label: "Künstler" },
  { key: "album", label: "Alben" },
  { key: "playlist", label: "Playlists" },
  { key: "profile", label: "Profile" },
];
const SORTS: { key: SearchSort; label: string }[] = [
  { key: "relevance", label: "Relevanz" },
  { key: "title", label: "Titel A bis Z" },
  { key: "dur-asc", label: "Kürzeste zuerst" },
  { key: "dur-desc", label: "Längste zuerst" },
];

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
  return (
    <>
      <nav aria-label="Suchbereiche" className="grid min-w-0 flex-1 grid-cols-3 gap-1.5 py-1 @[32rem]/search:flex @[32rem]/search:gap-2">
        {TABS.map((item) => (
          <button
            key={item.key}
            data-tab={item.key}
            type="button"
            onClick={() => onTab(item.key)}
            aria-pressed={tab === item.key}
            className="filter-chip min-w-0 @max-[32rem]/search:min-h-11 @max-[35rem]/search:px-1.5 @max-[35rem]/search:text-xs"
          >
            {item.label}
          </button>
        ))}
      </nav>
      {showSort && (
          <select
            aria-label="Titel sortieren"
            value={sort}
            onChange={(event) => onSort(event.target.value as SearchSort)}
            className="field-input w-auto shrink-0 rounded-full py-2 pl-4 pr-3 text-xs font-semibold sm:min-h-9 @max-[55rem]/search:order-last @max-[55rem]/search:basis-full"
          >
            {SORTS.map((item) => (
              <option key={item.key} value={item.key}>
                {item.label}
              </option>
            ))}
          </select>
      )}
    </>
  );
}
