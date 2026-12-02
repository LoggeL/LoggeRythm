import type { Track } from '../../api/types';

/**
 * The tracks "Als Playlist speichern" stores: the current track and every
 * upcoming one, in queue order. Played history is left out. Without an active
 * item nothing has played yet, so the whole queue is upcoming.
 */
export function queueTracksToSave(
  rows: readonly { track: Track }[],
  activeIndex: number | null,
): Track[] {
  if (activeIndex !== null
    && (!Number.isInteger(activeIndex) || activeIndex < 0 || activeIndex >= rows.length)) {
    throw new Error(`Queue save: active index ${String(activeIndex)} is outside ${rows.length} rows`);
  }
  return rows.slice(activeIndex ?? 0).map((row) => row.track);
}

/** Tracks the server skipped (already present, or repeated within the request). */
export function skippedCount(sent: number, added: number): number {
  if (!Number.isInteger(added) || added < 0 || added > sent) {
    throw new Error(`Queue save: server reported ${String(added)} added of ${sent} sent tracks`);
  }
  return sent - added;
}
