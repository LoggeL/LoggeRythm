import type { Track } from "@/types";

/**
 * Smart Shuffle (parity with the Android app): the playlist shuffled, with one
 * fitting suggestion from `GET /api/playlists/{id}/recommendations` mixed in
 * after every third playlist song. Suggestions carry `recommended_for` so the
 * queue and the now-playing header can mark them.
 */
export const SMART_SHUFFLE_PLAYLIST_RUN = 3;
/** Server cap of `limit` on the recommendations endpoint. */
export const SMART_SHUFFLE_MAX_RECOMMENDATIONS = 30;

export type SmartShuffleSlot = { kind: "playlist" | "recommendation"; index: number };

/** A fresh draw key for `GET /api/playlists/{id}/recommendations?seed=`. */
export function newRecommendationSeed(random: () => number = Math.random): string {
  return Math.floor(random() * 2 ** 32).toString(36);
}

/** A Smart Shuffle start that cannot happen for a reason the user can act on. */
export class SmartShuffleUnavailableError extends Error {
  readonly reason: "no-suggestions" | "remote-device";

  constructor(reason: "no-suggestions" | "remote-device") {
    super(
      reason === "no-suggestions"
        ? "Keine passenden Titel gefunden"
        : "Smart Shuffle läuft nur auf diesem Gerät, nicht auf einem verbundenen Connect-Gerät",
    );
    this.name = "SmartShuffleUnavailableError";
    this.reason = reason;
  }
}

/** Suggestions needed to fill every gap of a playlist this long (at least one). */
export function smartShuffleRecommendationTarget(playlistCount: number): number {
  if (!Number.isInteger(playlistCount) || playlistCount < 1) {
    throw new Error(`Smart Shuffle braucht mindestens einen Playlist-Titel, erhalten: ${playlistCount}`);
  }
  return Math.min(
    SMART_SHUFFLE_MAX_RECOMMENDATIONS,
    Math.max(1, Math.floor(playlistCount / SMART_SHUFFLE_PLAYLIST_RUN)),
  );
}

/**
 * The suggestions a Smart Shuffle start mixes in: only songs not already in
 * the playlist, each once. None left is a failure, never an unmarked shuffle.
 */
export function smartShuffleSuggestions(fetched: readonly Track[], playlistTracks: readonly Track[]): Track[] {
  const inPlaylist = new Set(playlistTracks.map((track) => String(track.id)));
  const seen = new Set<string>();
  const suggestions = fetched.filter((track) => {
    const id = String(track.id);
    if (inPlaylist.has(id) || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  if (suggestions.length === 0) throw new SmartShuffleUnavailableError("no-suggestions");
  return suggestions;
}

/**
 * Play order: the playlist in a Fisher–Yates order, one suggestion after every
 * `SMART_SHUFFLE_PLAYLIST_RUN` playlist songs while suggestions last. A
 * playlist shorter than one run ends with a single suggestion.
 */
export function smartShuffleOrder(
  playlistCount: number,
  recommendationCount: number,
  random: () => number,
): SmartShuffleSlot[] {
  if (!Number.isInteger(playlistCount) || playlistCount < 1) {
    throw new Error(`Smart Shuffle braucht mindestens einen Playlist-Titel, erhalten: ${playlistCount}`);
  }
  if (!Number.isInteger(recommendationCount) || recommendationCount < 1) {
    throw new Error(`Smart Shuffle braucht mindestens einen Vorschlag, erhalten: ${recommendationCount}`);
  }
  const shuffled = Array.from({ length: playlistCount }, (_, index) => index);
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const sample = random();
    if (!Number.isFinite(sample) || sample < 0 || sample >= 1) {
      throw new Error(`Smart-Shuffle-Zufallsquelle lieferte ${String(sample)}`);
    }
    const swapIndex = Math.floor(sample * (index + 1));
    [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
  }
  const slots: SmartShuffleSlot[] = [];
  let nextRecommendation = 0;
  shuffled.forEach((playlistIndex, position) => {
    slots.push({ kind: "playlist", index: playlistIndex });
    if ((position + 1) % SMART_SHUFFLE_PLAYLIST_RUN === 0 && nextRecommendation < recommendationCount) {
      slots.push({ kind: "recommendation", index: nextRecommendation });
      nextRecommendation += 1;
    }
  });
  if (nextRecommendation === 0) slots.push({ kind: "recommendation", index: 0 });
  return slots;
}

export interface SmartShuffleQueue {
  /** Play order: shuffled playlist with marked suggestions interleaved. */
  queue: Track[];
  /** Canonical order (playlist, then the used suggestions) — same objects as `queue`. */
  originalQueue: Track[];
}

/**
 * Build the Smart Shuffle queue for `playlistTracks`. Every suggestion is a
 * copy marked `recommended_for: label`; `queue` and `originalQueue` share
 * object identity so turning shuffle off restores the canonical order.
 */
export function buildSmartShuffleQueue(
  playlistTracks: readonly Track[],
  recommendations: readonly Track[],
  label: string,
  random: () => number = Math.random,
): SmartShuffleQueue {
  if (label.trim() === "") throw new Error("Smart Shuffle braucht den Namen der Playlist.");
  const slots = smartShuffleOrder(playlistTracks.length, recommendations.length, random);
  const used = slots.filter((slot) => slot.kind === "recommendation").length;
  const playlist = playlistTracks.map((track) => {
    // A playlist song never carries a stale marker from an earlier queue.
    const copy: Track = { ...track };
    delete copy.recommended_for;
    return copy;
  });
  const marked = recommendations.slice(0, used).map((track) => ({ ...track, recommended_for: label }));
  const queue = slots.map((slot) => (slot.kind === "playlist" ? playlist[slot.index] : marked[slot.index]));
  return { queue, originalQueue: [...playlist, ...marked] };
}

/** True when the queue entry is a Smart Shuffle suggestion. */
export function isSmartShuffleSuggestion(track: Track | null | undefined): boolean {
  return typeof track?.recommended_for === "string" && track.recommended_for !== "";
}
