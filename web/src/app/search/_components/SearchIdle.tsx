"use client";

import BrowseTile from "@/components/browse/BrowseTile";
import { BellIcon, CloseIcon, CompassIcon, HeartIcon, ImportIcon, RadioIcon, SearchIcon } from "@/components/icons";
import { useStrings } from "@/hooks/useStrings";
import { searchStrings } from "../searchStrings";

/** What the search page offers before a query: history, browsing, import. */
export default function SearchIdle({
  minLength,
  showMinLengthHint,
  recent,
  onOpen,
  onRemove,
  onClear,
  onImport,
}: {
  minLength: number;
  showMinLengthHint: boolean;
  recent: string[];
  onOpen: (term: string) => void;
  onRemove: (term: string) => void;
  onClear: () => void;
  onImport: () => void;
}) {
  const s = useStrings(searchStrings);
  return (
    <div className="flex flex-col gap-9">
      {showMinLengthHint && (
        <p role="status" className="text-sm text-muted">
          {s.idle.minLength(minLength)}
        </p>
      )}

      {recent.length > 0 && (
        <section aria-labelledby="search-history-heading">
          <div className="section-heading">
            <h2 id="search-history-heading">{s.idle.recent}</h2>
            <button type="button" onClick={onClear} className="section-link max-sm:min-h-11">
              {s.idle.clear}
            </button>
          </div>
          <ul className="flex flex-wrap gap-2">
            {recent.map((term) => (
              <li key={term} className="flex max-w-full items-center rounded-full bg-white/[0.07] transition-colors focus-within:bg-white/[0.12] hover:bg-white/[0.12]">
                <button type="button" className="inline-flex min-h-11 min-w-0 items-center gap-2 rounded-l-full py-2 pl-4 pr-1 text-sm font-semibold sm:min-h-9" onClick={() => onOpen(term)}>
                  <SearchIcon width={14} height={14} className="shrink-0 text-muted" />
                  <span className="truncate">{term}</span>
                </button>
                <button
                  type="button"
                  className="grid h-11 w-10 shrink-0 place-items-center rounded-r-full text-muted hover:text-foreground sm:h-9 sm:w-9"
                  aria-label={s.idle.remove(term)}
                  onClick={() => onRemove(term)}
                >
                  <CloseIcon width={14} height={14} />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="search-browse-heading">
        <div className="section-heading">
          <h2 id="search-browse-heading">{s.idle.browse}</h2>
        </div>
        <nav aria-label={s.discoverMusic} className="grid grid-cols-2 gap-2 sm:gap-3 md:grid-cols-3 xl:grid-cols-5">
          <BrowseTile href="/genre" title={s.idle.discover} hint={s.idle.discoverHint} icon={<CompassIcon width={72} height={72} />} tone={3} />
          <BrowseTile href="/genre#stimmungen" title={s.idle.moods} hint={s.idle.moodsHint} icon={<RadioIcon width={72} height={72} />} tone={4} />
          <BrowseTile href="/radar" title={s.idle.radar} hint={s.idle.radarHint} icon={<BellIcon width={72} height={72} />} tone={1} />
          <BrowseTile href="/library?tab=liked" title={s.likedSongs} icon={<HeartIcon width={72} height={72} />} tone={0} />
          <BrowseTile onClick={onImport} title={s.import} hint={s.idle.importHint} icon={<ImportIcon width={72} height={72} />} tone={5} />
        </nav>
      </section>
    </div>
  );
}
