import type { Track } from "@/types";
import type { RepeatMode } from "@/store/player";

/**
 * Start topping up Auto-Radio as soon as at most this many tracks remain after
 * the currently playing track, so suggestions appear at the bottom of the queue
 * ahead of time and crossfade/preloading never hits an empty tail.
 */
export const AUTO_RADIO_LOW_WATERMARK = 2;

/** Number of fresh similar tracks appended per Auto-Radio batch. */
export const AUTO_RADIO_BATCH_SIZE = 5;

export interface AutoRadioEligibilityInput {
  index: number;
  queueLength: number;
  radioActive: boolean;
  autoRadioEnabled: boolean;
  repeat: RepeatMode;
  sleepAfterTrack: boolean;
  suppressLocalAudio: boolean;
  partyActive: boolean;
  remoteActive: boolean;
  offlineOnly: boolean;
}

export type QueueTailMode = "radio" | "auto-radio" | "off";

export interface ContextQueueRun<T> {
  kind: "context" | "auto-radio";
  seedLabel: string | null;
  entries: T[];
}

/** True when `track` was appended automatically by Auto-Radio. */
export function isAutoRadioTrack(track: Pick<Track, "auto_radio_for">): boolean {
  return typeof track.auto_radio_for === "string" && track.auto_radio_for.trim().length > 0;
}

/**
 * Whether local playback may extend the queue with similar tracks:
 * - An explicit song/genre radio (`radioActive`) always extends itself.
 * - Any other queue extends when Auto-Radio is enabled and repeat is off
 *   (a repeating queue never ends).
 * - Never runs in offline mode, remote Connect control, Jam/party mode, or when
 *   the listener explicitly armed "sleep after this track".
 */
export function isAutoRadioEligible(input: AutoRadioEligibilityInput): boolean {
  if (
    input.offlineOnly ||
    input.suppressLocalAudio ||
    input.partyActive ||
    input.remoteActive ||
    input.sleepAfterTrack ||
    input.index < 0 ||
    input.index >= input.queueLength
  ) {
    return false;
  }
  if (input.radioActive) return true;
  return input.autoRadioEnabled && input.repeat === "off";
}

/** True when Auto-Radio (or explicit radio) should fetch more tracks right now. */
export function shouldFetchAutoRadio(
  input: AutoRadioEligibilityInput & { awaitingAutoRadio: boolean },
): boolean {
  if (!isAutoRadioEligible(input)) return false;
  if (input.awaitingAutoRadio) return true;
  const remainingAfterCurrent = input.queueLength - 1 - input.index;
  return remainingAfterCurrent <= AUTO_RADIO_LOW_WATERMARK;
}

/**
 * Pick the seed track for the next radio batch. Explicit radio continues from
 * the currently playing track; Auto-Radio seeds from the tail of the queue so
 * the transition flows naturally out of the last queued song.
 */
export function selectAutoRadioSeed(
  queue: readonly Track[],
  index: number,
  radioActive: boolean,
): Track | null {
  if (index < 0 || index >= queue.length) return null;
  return radioActive ? queue[index] : queue[queue.length - 1];
}

/**
 * Select up to `count` distinct tracks from `candidates` that are not already
 * present in `existingQueue`.
 */
export function pickAutoRadioBatch(
  candidates: readonly Track[],
  existingQueue: readonly Track[],
  count = AUTO_RADIO_BATCH_SIZE,
): Track[] {
  const seen = new Set(existingQueue.map((track) => String(track.id)));
  const picked: Track[] = [];
  for (const candidate of candidates) {
    const id = String(candidate.id);
    if (seen.has(id)) continue;
    seen.add(id);
    picked.push(candidate);
    if (picked.length >= count) break;
  }
  return picked;
}

/** Mark tracks as Auto-Radio suggestions so queue surfaces group them cleanly. */
export function stampAutoRadioTracks(tracks: readonly Track[], seedTitle: string): Track[] {
  const label = seedTitle.trim() || "Auto-Radio";
  return tracks.map((track) => ({ ...track, auto_radio_for: label }));
}

/**
 * Group consecutive upcoming context entries into contiguous regular vs
 * Auto-Radio runs while strictly preserving canonical queue index order.
 */
export function groupUpcomingContextRuns<T extends { track: Track }>(
  entries: readonly T[],
): ContextQueueRun<T>[] {
  const runs: ContextQueueRun<T>[] = [];
  for (const entry of entries) {
    const kind: ContextQueueRun<T>["kind"] = isAutoRadioTrack(entry.track) ? "auto-radio" : "context";
    const seedLabel = kind === "auto-radio" ? entry.track.auto_radio_for?.trim() || null : null;
    const prev = runs[runs.length - 1];
    if (prev && prev.kind === kind) {
      prev.entries.push(entry);
      if (kind === "auto-radio" && prev.seedLabel !== seedLabel) {
        prev.seedLabel = null;
      }
    } else {
      runs.push({ kind, seedLabel, entries: [entry] });
    }
  }
  return runs;
}

/**
 * What happens after the last queued track, used by queue footers:
 * - `"radio"`: explicit song/mood radio keeps extending itself.
 * - `"auto-radio"`: Auto-Radio appends similar tracks automatically.
 * - `"off"`: listener disabled Auto-Radio — silence after the last track.
 * - `null`: nothing ends (no track, repeat on, sleep after track) or local
 *   Auto-Radio does not apply (offline, party, remote Connect).
 */
export function resolveQueueTailMode(input: {
  hasCurrentTrack: boolean;
  radioActive: boolean;
  autoRadioEnabled: boolean;
  repeat: RepeatMode;
  sleepAfterTrack: boolean;
  suppressLocalAudio: boolean;
  partyActive: boolean;
  remoteActive: boolean;
  offlineOnly: boolean;
}): QueueTailMode | null {
  if (
    !input.hasCurrentTrack ||
    input.offlineOnly ||
    input.suppressLocalAudio ||
    input.partyActive ||
    input.remoteActive ||
    input.repeat !== "off" ||
    input.sleepAfterTrack
  ) {
    return null;
  }
  if (input.radioActive) return "radio";
  return input.autoRadioEnabled ? "auto-radio" : "off";
}
