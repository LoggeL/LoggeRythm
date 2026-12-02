import { playlistEntryId, type DeezerId, type PlaylistEntryId, type Track } from '../../api/types';

/**
 * Pure state of the playlist / Lieblingstitel selection mode ("Mehrfachauswahl").
 *
 * A selection key names one occurrence: the stable playlist entry id on a
 * playlist (so two copies of the same song are selected independently) and
 * the track id on the liked list (which cannot hold a song twice).
 */
export type SelectionKind = 'playlist' | 'liked';
export type SelectionKey = string;
export type Selection = ReadonlySet<SelectionKey>;

export const EMPTY_SELECTION: Selection = new Set<SelectionKey>();

/** Server limit of one atomic remove request. */
export const SELECTION_REMOVE_LIMIT = 500;

export function selectionKey(kind: SelectionKind, track: Track): SelectionKey {
  return kind === 'playlist'
    ? `entry:${String(playlistEntryId(track))}`
    : `track:${String(track.id)}`;
}

export function toggleSelection(selection: Selection, key: SelectionKey): Selection {
  const next = new Set(selection);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

/** "Alle auswählen": adds every visible (filtered) row, keeps earlier picks. */
export function selectAllVisible(selection: Selection, visibleKeys: readonly SelectionKey[]): Selection {
  return new Set([...selection, ...visibleKeys]);
}

/** Whether every visible row is selected (switches the header to "Auswahl aufheben"). */
export function allVisibleSelected(
  selection: Selection,
  visibleKeys: readonly SelectionKey[],
): boolean {
  return visibleKeys.length > 0 && visibleKeys.every((key) => selection.has(key));
}

/**
 * Drops keys whose rows are gone (removed elsewhere, live sync). Returns the
 * same set when nothing changed so callers can compare by identity.
 */
export function pruneSelection(selection: Selection, availableKeys: readonly SelectionKey[]): Selection {
  const available = new Set(availableKeys);
  if ([...selection].every((key) => available.has(key))) return selection;
  return new Set([...selection].filter((key) => available.has(key)));
}

/**
 * The selected tracks in list order. `orderedTracks` is the list in its
 * current sort order (unfiltered, so a selected row hidden by a later filter
 * still counts); the result is what "Als Nächstes" / "Zur Warteschlange" /
 * "Zu Playlist hinzufügen" act on.
 */
export function selectedTracksInOrder(
  kind: SelectionKind,
  orderedTracks: readonly Track[],
  selection: Selection,
): Track[] {
  const picked = orderedTracks.filter((track) => selection.has(selectionKey(kind, track)));
  if (picked.length !== selection.size) {
    throw new Error(
      `Selection names ${selection.size} rows, but only ${picked.length} are in the list`,
    );
  }
  return picked;
}

export type SelectionRemoval =
  | { kind: 'playlist'; entryIds: PlaylistEntryId[] }
  | { kind: 'liked'; deezerIds: DeezerId[] };

/** The ids the atomic remove endpoint of `kind` takes for the selected tracks. */
export function selectionRemoval(kind: SelectionKind, selectedTracks: readonly Track[]): SelectionRemoval {
  if (selectedTracks.length === 0) throw new Error('Nothing selected to remove');
  if (selectedTracks.length > SELECTION_REMOVE_LIMIT) {
    throw new Error(
      `At most ${SELECTION_REMOVE_LIMIT} tracks can be removed at once, got ${selectedTracks.length}`,
    );
  }
  return kind === 'playlist'
    ? { kind, entryIds: selectedTracks.map((track) => playlistEntryId(track)) }
    : { kind, deezerIds: selectedTracks.map((track) => track.id) };
}

export type QueueBatchMode = 'next' | 'append';

export interface QueueBatchDeps {
  /** Inserts one track right after the current item (starts it when the queue is idle). */
  playNext: (track: Track) => Promise<void>;
  /** Appends one track behind the manual queue items (starts it when idle). */
  addToQueue: (track: Track) => Promise<void>;
  /**
   * Local queue only: true while nothing is loaded, so the first call starts
   * playback. Null for a Jam / Connect target (see `queueBatchRoute` in
   * trackActions), whose queue the local idle state says nothing about.
   */
  queueIdle: (() => boolean) | null;
}

/** A queue batch stopped part-way; `done` tracks are already in the queue. */
export class QueueBatchError extends Error {
  constructor(
    readonly done: number,
    readonly total: number,
    readonly cause: unknown,
  ) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(`Queued ${done} of ${total} tracks before failing: ${detail}`);
    this.name = 'QueueBatchError';
  }
}

/**
 * The order of single-track queue calls that leaves `tracks` in list order:
 * each "next" insert lands right after the current item, so they go in
 * reverse — except that on an idle queue the first track has to start
 * playback and the rest then follow it.
 */
export function queueBatchPlan(
  mode: QueueBatchMode,
  tracks: readonly Track[],
  queueIdle: boolean,
): Track[] {
  if (mode === 'append') return [...tracks];
  if (queueIdle && tracks.length > 0) return [tracks[0], ...tracks.slice(1).reverse()];
  return [...tracks].reverse();
}

/** Runs the plan one call at a time through the single-track queue calls of one target. */
export async function runQueueBatch(
  mode: QueueBatchMode,
  tracks: readonly Track[],
  deps: QueueBatchDeps,
): Promise<number> {
  if (tracks.length === 0) throw new Error('Nothing selected to queue');
  // A Jam / Connect "next" insert also lands right after the current item, so
  // it goes in reverse; only the local queue has an idle state to consult.
  const plan =
    deps.queueIdle === null
      ? mode === 'next'
        ? [...tracks].reverse()
        : [...tracks]
      : queueBatchPlan(mode, tracks, deps.queueIdle());
  const call = mode === 'next' ? deps.playNext : deps.addToQueue;
  let done = 0;
  for (const track of plan) {
    try {
      await call(track);
    } catch (cause) {
      throw new QueueBatchError(done, plan.length, cause);
    }
    done += 1;
  }
  return done;
}
