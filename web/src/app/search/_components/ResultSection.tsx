"use client";

import type { ReactNode } from "react";
import { useStrings } from "@/hooks/useStrings";
import { searchStrings } from "../searchStrings";

/**
 * One result type. The heading (and the jump to that type's full list) only
 * shows in the combined view; a single-type view is already named by its chip.
 */
export default function ResultSection({
  label,
  heading,
  onShowAll,
  className = "",
  children,
}: {
  label: string;
  heading: boolean;
  onShowAll?: () => void;
  className?: string;
  children: ReactNode;
}) {
  const s = useStrings(searchStrings);
  return (
    <section aria-label={label} className={`min-w-0 ${className}`}>
      {heading && (
        <div className="section-heading">
          <h2>{label}</h2>
          {onShowAll && (
            <button type="button" className="section-link max-sm:min-h-11" aria-label={s.showAllOf(label)} onClick={onShowAll}>
              {s.showAll}
            </button>
          )}
        </div>
      )}
      {children}
    </section>
  );
}
