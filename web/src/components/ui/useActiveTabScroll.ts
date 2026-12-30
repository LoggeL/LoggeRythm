import { useCallback } from "react";
import { uiStrings } from "@/components/ui/uiStrings";

/**
 * Scrolls a horizontally scrolling tab strip so the tab with `data-tab={key}` is
 * centred. Only the strip moves, never the page (`scrollIntoView` would do both).
 */
export function scrollTabIntoStrip(strip: HTMLElement, key: string): void {
  const tab = strip.querySelector<HTMLElement>(`[data-tab="${key}"]`);
  if (!tab) throw new Error(uiStrings.tabMissing(key, strip.getAttribute("aria-label")));
  const stripRect = strip.getBoundingClientRect();
  const tabRect = tab.getBoundingClientRect();
  strip.scrollTo({
    left: strip.scrollLeft + tabRect.left - stripRect.left - (stripRect.width - tabRect.width) / 2,
  });
}

/**
 * Ref for a tab strip: brings the active tab into view when the strip mounts
 * (deep links) and whenever `activeKey` changes. `null` means no tab is active.
 */
export function useActiveTabScroll(activeKey: string | null) {
  return useCallback(
    (strip: HTMLElement | null) => {
      if (strip && activeKey !== null) scrollTabIntoStrip(strip, activeKey);
    },
    [activeKey],
  );
}
