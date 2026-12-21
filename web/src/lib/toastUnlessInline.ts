import { toast } from "@/store/toast";

/** Time for the player store's error to reach the page. */
const RENDER_WAIT_MS = 50;

function isUncovered(element: Element): boolean {
  const { left, top, width, height } = element.getBoundingClientRect();
  if (width === 0 || height === 0) return false;
  const hit = document.elementFromPoint(left + width / 2, top + height / 2);
  return hit !== null && element.contains(hit);
}

/**
 * Playback errors stand in the player bar or the fullscreen player, marked with
 * `data-player-error`. They get a toast on top only when that line cannot be
 * seen, for example behind the karaoke stage or an open dialog.
 */
export function toastUnlessInline(message: string): void {
  window.setTimeout(() => {
    const shown = Array.from(document.querySelectorAll("[data-player-error]")).some(
      (element) => element.textContent?.includes(message) && isUncovered(element),
    );
    if (!shown) toast.error(message);
  }, RENDER_WAIT_MS);
}
