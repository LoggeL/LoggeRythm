import type { Track } from '../../api/types';
import type { QueueContext } from '../../player/queueContract';

/** A fresh draw key for `GET /api/playlists/{id}/recommendations?seed=`. */
export function newRecommendationSeed(random: () => number = Math.random): string {
  const seed = Math.floor(random() * 2 ** 32).toString(36);
  if (seed.length === 0) throw new Error('Recommendation seed must not be empty');
  return seed;
}

/**
 * The suggestions still worth showing: a song that is (now) in the playlist —
 * added from this section, the quick-add sheet or another collaborator — drops
 * out, and each song shows once.
 */
export function visibleRecommendations(
  suggestions: readonly Track[],
  playlistTrackIds: ReadonlySet<string>,
): Track[] {
  const seen = new Set<string>();
  return suggestions.filter((track) => {
    if (playlistTrackIds.has(track.id) || seen.has(track.id)) return false;
    seen.add(track.id);
    return true;
  });
}

/** Queue source of a suggestion row; the suggestions themselves are the context. */
export function recommendationsQueueContext(playlistId: number, label: string): QueueContext {
  if (!Number.isInteger(playlistId) || playlistId < 1) {
    throw new Error(`Playlist recommendations need a positive playlist id, got ${playlistId}`);
  }
  return { type: 'discover', id: `playlist-recommendations:${playlistId}`, label };
}

/** A Smart Shuffle start that cannot happen for a reason the user can act on. */
export class SmartShuffleUnavailableError extends Error {
  constructor(readonly reason: 'no-suggestions' | 'remote-device') {
    super(
      reason === 'no-suggestions'
        ? 'Smart Shuffle got no suggestions that are not already in the playlist'
        : 'Smart Shuffle only runs on this device, not on a remote Connect device',
    );
    this.name = 'SmartShuffleUnavailableError';
  }
}

/**
 * The suggestions a Smart Shuffle start mixes in: only songs not already in
 * the playlist, each once. None left is a failure, never an unmarked shuffle.
 */
export function smartShuffleSuggestions(
  fetched: readonly Track[],
  playlistTracks: readonly Track[],
): Track[] {
  const suggestions = visibleRecommendations(
    fetched,
    new Set(playlistTracks.map((track) => track.id)),
  );
  if (suggestions.length === 0) throw new SmartShuffleUnavailableError('no-suggestions');
  return suggestions;
}
