import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useActiveConnectSelector } from '../connect/activeConnect';
import type { ConnectSessionSnapshot } from '../connect/connectModel';
import { useHasEffectiveActiveTrack } from '../connect/effectivePlaybackState';
import { selectPartyFollowing, useActivePartySelector } from '../party/activeParty';
import { layout } from '../theme';
import { useTvEnvironment } from '../tv/tvEnvironment';

/** Extra height occupied by the MiniPlayer output strip (remote Connect or active Jam). */
export const MINI_PLAYER_OUTPUT_STRIP_HEIGHT = 32;

export interface BottomInsetInput {
  /** Bottom safe-area inset in dp; on TV the overscan margin. */
  safeAreaBottom: number;
  /** The screen sits inside the bottom tabs (which already absorb the safe area). */
  hasTabBar: boolean;
  /** The floating mini player is on screen. */
  miniPlayerVisible: boolean;
  /** Android TV has neither bottom tabs nor a mini player: the left rail shows playback. */
  isTv?: boolean;
  /** Additional space, e.g. for a screen-specific floating button. */
  extra?: number;
}

/** Pure inset maths, exported for tests and for non-hook callers. */
export function bottomInset({
  safeAreaBottom,
  hasTabBar,
  miniPlayerVisible,
  isTv = false,
  extra = 0,
}: BottomInsetInput): number {
  if (isTv) return safeAreaBottom + layout.scrollEndGap + extra;
  return (
    (hasTabBar ? 0 : safeAreaBottom) +
    (miniPlayerVisible ? layout.miniPlayerHeight : 0) +
    layout.scrollEndGap +
    extra
  );
}

export interface UseBottomInsetOptions {
  /** false for screens outside the tab navigator (Profile, modals). Default true. */
  hasTabBar?: boolean;
  extra?: number;
}

function selectControllingRemote(snapshot: ConnectSessionSnapshot): boolean {
  return snapshot.isControllingRemote;
}

/**
 * Height of the mini player's second row ("Wiedergabe auf …" / Jam), or 0
 * while it is not shown. Everything that sits above the mini player has to
 * add it, or it lands on top of the bar while that row is visible.
 */
export function useMiniPlayerOutputStripHeight(): number {
  const { isTv } = useTvEnvironment();
  const miniPlayerVisible = useHasEffectiveActiveTrack() && !isTv;
  // Primitive selections: Connect and Jam publish a new snapshot every few
  // seconds, and every screen that pads its list calls this hook.
  const controllingRemote = useActiveConnectSelector(selectControllingRemote);
  const partyFollowing = useActivePartySelector(selectPartyFollowing);
  const hasOutputStrip = miniPlayerVisible && (controllingRemote || partyFollowing);
  return hasOutputStrip ? MINI_PLAYER_OUTPUT_STRIP_HEIGHT : 0;
}

/**
 * The `paddingBottom` a scroll view's content container needs so its last
 * item clears the floating mini player (only while a track is loaded; Android
 * TV has none) and, outside the phone tabs, the bottom safe area.
 */
export function useBottomInset({ hasTabBar = true, extra = 0 }: UseBottomInsetOptions = {}): number {
  const insets = useSafeAreaInsets();
  const miniPlayerVisible = useHasEffectiveActiveTrack();
  const outputStripHeight = useMiniPlayerOutputStripHeight();
  const { isTv, overscan } = useTvEnvironment();
  return bottomInset({
    safeAreaBottom: isTv ? overscan.bottom : insets.bottom,
    hasTabBar,
    miniPlayerVisible,
    isTv,
    extra: extra + outputStripHeight,
  });
}
