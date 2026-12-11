import { beforeEach, describe, expect, it, vi } from 'vitest';
import { byTestId, flatStyle } from '../test/render';
import { spacing } from '../theme';
import { computeTvEnvironment, type TvEnvironment } from '../tv/tvEnvironment';
import {
  PlayerErrorBanner,
  PlayerNoticeWithoutMiniPlayer,
  playerOverlayBottomOffset,
} from './playerOverlays';

const mocks = vi.hoisted(() => ({
  error: null as null | {
    id: number;
    headline: string;
    code: string;
    detail: string | null;
    technical: string | null;
  },
  hasActiveTrack: false,
  bottomInset: 0,
  outputStripHeight: 0,
  tvEnv: null as unknown as TvEnvironment,
  clearPlayerError: vi.fn(),
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    default: actual,
    useState: <T,>(initial: T | (() => T)) => [
      typeof initial === 'function' ? (initial as () => T)() : initial,
      vi.fn(),
    ],
  };
});

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  View: 'View',
}));
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: mocks.bottomInset, left: 0 }),
}));
vi.mock('../components/MiniPlayer', () => ({
  MINI_PLAYER_HEIGHT: 72,
  TAB_BAR_HEIGHT: 64,
}));
vi.mock('../hooks/useBottomInset', () => ({
  useMiniPlayerOutputStripHeight: () => mocks.outputStripHeight,
}));
vi.mock('../components/PlayerNoticeBanner', () => ({ default: 'PlayerNoticeBanner' }));
vi.mock('../components/AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../player/errors', () => ({
  usePlayerError: () => mocks.error,
  clearPlayerError: mocks.clearPlayerError,
}));
vi.mock('../player/player', () => ({
  useHasActiveTrack: () => mocks.hasActiveTrack,
}));
vi.mock('../connect/activeConnect', async (importOriginal) => ({
  ...await importOriginal<typeof import('../connect/activeConnect')>(),
  useActiveConnectSelector: <T,>(select: (snapshot: never) => T): T => select({
    isControllingRemote: false,
    state: null,
  } as never),
  useActiveConnectSnapshot: () => ({
    phase: 'idle',
    enabled: true,
    selfDeviceId: null,
    selfDeviceName: '',
    selfDeviceType: 'mobile',
    state: null,
    activeDevice: null,
    isSelfActive: false,
    isControllingRemote: false,
    transferringToDeviceId: null,
    error: null,
  }),
}));
vi.mock('../tv', () => ({
  useTvEnvironment: () => mocks.tvEnv,
}));

describe('playerOverlays TV & phone clearance', () => {
  beforeEach(() => {
    mocks.error = null;
    mocks.hasActiveTrack = false;
    mocks.bottomInset = 0;
    mocks.outputStripHeight = 0;
    mocks.tvEnv = computeTvEnvironment({ width: 390, height: 844 }, false);
    mocks.clearPlayerError.mockClear();
  });

  it('computes phone offsets with/without tab bar and TV offsets without tab bar or MiniPlayer', () => {
    // Phone with tab bar: 64 + 12 + 72 + 8 = 156
    expect(
      playerOverlayBottomOffset({
        hasTabBar: true,
        bottomInset: 12,
        isTv: false,
        aboveMiniPlayer: true,
      }),
    ).toBe(64 + 12 + 72 + spacing.xs);

    // Phone without tab bar & without MiniPlayer: 12 + 8 = 20
    expect(
      playerOverlayBottomOffset({
        hasTabBar: false,
        bottomInset: 12,
        isTv: false,
        aboveMiniPlayer: false,
      }),
    ).toBe(12 + spacing.xs);

    // Android TV has neither phone tab bar nor MiniPlayer: overlays sit at the bottom edge.
    for (const aboveMiniPlayer of [true, false]) {
      expect(
        playerOverlayBottomOffset({
          hasTabBar: true,
          bottomInset: 0,
          isTv: true,
          aboveMiniPlayer,
        }),
      ).toBe(spacing.md);
    }
  });

  it('lifts the error banner above the mini player output strip instead of covering the bar', () => {
    mocks.error = { id: 1, headline: 'Playback failed', code: 'P2004', detail: null, technical: null };
    mocks.bottomInset = 12;
    const bottomOf = () =>
      flatStyle(byTestId(PlayerErrorBanner({ hasTabBar: true }), 'player-error-banner').props.style)
        .bottom;

    expect(bottomOf()).toBe(64 + 12 + 72 + spacing.xs);
    // "Wiedergabe auf …" / Jam row: the bar is 32dp taller, so is the offset.
    mocks.outputStripHeight = 32;
    expect(bottomOf()).toBe(64 + 12 + 72 + 32 + spacing.xs);
  });

  it('positions PlayerErrorBanner and PlayerNoticeWithoutMiniPlayer cleanly on Android TV', () => {
    mocks.tvEnv = computeTvEnvironment({ width: 960, height: 540 }, true);
    mocks.error = { id: 1, headline: 'Playback failed', code: 'P2004', detail: null, technical: null };

    // The shell has no bottom padding on TV, so overlays keep the overscan margin themselves.
    const clearance = mocks.tvEnv.overscan.bottom + spacing.xs;
    const banner = PlayerErrorBanner({ hasTabBar: true });
    expect(flatStyle(byTestId(banner, 'player-error-banner').props.style).bottom).toBe(clearance);
    const dismiss = byTestId(banner, 'player-error-banner-dismiss');
    expect(byTestId(banner, 'player-error-banner-toggle').props.focusable).toBe(true);
    expect(dismiss.props.focusable).toBe(true);
    (dismiss.props.onPress as () => void)();
    expect(mocks.clearPlayerError).toHaveBeenCalledOnce();

    mocks.hasActiveTrack = false;
    const notice = PlayerNoticeWithoutMiniPlayer({ hasTabBar: true });
    expect(notice?.props.bottom).toBe(clearance);

    // There is no TV MiniPlayer to host notices, so they stay here while a track plays.
    mocks.hasActiveTrack = true;
    expect(PlayerNoticeWithoutMiniPlayer({ hasTabBar: false })?.props.bottom).toBe(clearance);
  });
});
