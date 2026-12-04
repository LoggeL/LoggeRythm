/*
 * The like celebration is the logo's step sequencer, programmed to a heart: a
 * small app-icon tile opens over the button, a playhead sweeps its 7 × 7 grid,
 * set steps hit as rounded squares and empty ones stay dots, plus one off-beat
 * hit — the same vocabulary as public/Logo.svg. The Android button
 * (mobile/src/components/TrackLikeButton.tsx) plays the same pattern.
 */
export const LIKE_BURST_DURATION = 780;
/** Edge length of the square tile; LikeButton.module.css draws it at this size. */
export const LIKE_TILE_SIZE = 84;
/** Room for the tile's thump, which grows and tilts past its own edge. */
const VIEWPORT_MARGIN = 9;

const PATTERN = [
  "......o",
  ".##.##.",
  "#######",
  "#######",
  ".#####.",
  "..###..",
  "...#...",
] as const;

export type LikeStep = { column: number; row: number; kind: "rest" | "hit" | "offbeat" };
export const LIKE_STEPS: readonly LikeStep[] = PATTERN.flatMap((line, row) =>
  Array.from(line, (mark, column): LikeStep => ({
    column,
    row,
    kind: mark === "#" ? "hit" : mark === "o" ? "offbeat" : "rest",
  })),
);

export type LikeBurstGeometry = {
  /** Centre of the tile in the viewport of the button's own window. */
  x: number;
  y: number;
  /** From the tile's centre back to the button's, where the tile collapses to. */
  homeX: number;
  homeY: number;
};

export function getLikeBurstGeometry(
  button: Pick<HTMLButtonElement, "getBoundingClientRect">,
  viewportWidth: number,
  viewportHeight: number,
): LikeBurstGeometry {
  if (!Number.isFinite(viewportWidth) || !Number.isFinite(viewportHeight) || viewportWidth <= 0 || viewportHeight <= 0) {
    throw new Error("Like animation requires a positive, finite viewport size.");
  }
  const rect = button.getBoundingClientRect();
  const buttonX = rect.left + rect.width / 2;
  const buttonY = rect.top + rect.height / 2;
  const reach = LIKE_TILE_SIZE / 2 + VIEWPORT_MARGIN;
  // Keep the whole tile on screen, e.g. over the player bar at the bottom of a
  // phone or the like button at the right edge of the mini-player window.
  const x = Math.max(reach, Math.min(viewportWidth - reach, buttonX));
  const y = Math.max(reach, Math.min(viewportHeight - reach, buttonY));
  return { x, y, homeX: buttonX - x, homeY: buttonY - y };
}
