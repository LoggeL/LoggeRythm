import type { NowPlayingTab } from '../components/player/NowPlayingTabs';
import type { MediaItem } from '../player/player';
import { queueContextOf, queueIsRecommendationOf, type QueueContextType } from '../player/queueContract';

export type NowPlayingBody = 'loading' | 'empty' | 'content';
export type NowPlayingTabDirection = 'previous' | 'next';
export type NowPlayingBackAction = 'return-to-playing' | 'dismiss';

export const NOW_PLAYING_TAB_ORDER: readonly NowPlayingTab[] = [
  'playing',
  'lyrics',
  'similar',
  'queue',
];

/**
 * The authenticated navigator normally gates this screen on player readiness.
 * Keeping readiness explicit prevents a future deep-link/cold-start path from
 * misreporting an unhydrated native player as an actually empty queue.
 */
export function resolveNowPlayingBody(
  playerReady: boolean,
  hasActiveTrack: boolean,
): NowPlayingBody {
  if (!playerReady) return 'loading';
  return hasActiveTrack ? 'content' : 'empty';
}

export function adjacentNowPlayingTab(
  current: NowPlayingTab,
  direction: NowPlayingTabDirection,
): NowPlayingTab {
  const currentIndex = NOW_PLAYING_TAB_ORDER.indexOf(current);
  if (currentIndex < 0) return current;
  const offset = direction === 'next' ? 1 : -1;
  const nextIndex = currentIndex + offset;
  return NOW_PLAYING_TAB_ORDER[nextIndex] ?? current;
}

/**
 * Android Back steps secondary fullscreen surfaces (`lyrics`, `similar`, `queue`)
 * back to the `'playing'` stage before dismissing the player.
 */
export function resolveNowPlayingBackAction(tab: NowPlayingTab): NowPlayingBackAction {
  return tab === 'playing' ? 'dismiss' : 'return-to-playing';
}

/**
 * Resolve the human-readable playback source label ("Playing from ...") from
 * the active queue item's semantic context metadata. Throws loudly on corrupt
 * partial context metadata via `queueContextOf`.
 */
/**
 * The eyebrow above the context label: a Smart Shuffle suggestion says it is a
 * recommendation for the playlist instead of "playing from" it.
 */
export function resolveNowPlayingEyebrow(
  item: MediaItem | null,
  hasContextLabel: boolean,
  copy: { playingFrom: string; nowPlaying: string; recommendationFor: string },
): { text: string; recommended: boolean } {
  if (!hasContextLabel) return { text: copy.nowPlaying, recommended: false };
  if (item !== null && queueIsRecommendationOf(item)) {
    return { text: copy.recommendationFor, recommended: true };
  }
  return { text: copy.playingFrom, recommended: false };
}

export function resolveNowPlayingContextLabel(
  item: MediaItem | null,
  legacyLabel: (type: QueueContextType) => string,
): string | null {
  if (item === null) return null;
  const context = queueContextOf(item);
  if (context === null) return null;
  return context.label ?? legacyLabel(context.type);
}
