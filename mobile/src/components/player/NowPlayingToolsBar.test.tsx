import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '../../api/types';
import { strings } from '../../localization';
import { byTestId, byType, queryByTestId } from '../../test/render';
import { NowPlayingToolsBar } from './NowPlayingToolsBar';

const mocks = vi.hoisted(() => ({
  sleepSheetOpen: false,
  setSleepSheetOpen: vi.fn(),
  timer: null as { type: 'time'; remainingSeconds: number; fadeOutSeconds: number } | { type: 'mediaItem'; index: number } | null,
  setTimer: vi.fn(),
  visualizerOpen: false,
  setVisualizerOpen: vi.fn(),
  showTrackActions: vi.fn(),
  reportPlayerError: vi.fn(),
  hapticTrigger: vi.fn(),
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  let stateCall = 0;
  return {
    ...actual,
    default: actual,
    useEffect: vi.fn(),
    useState: () => {
      const slot = stateCall++ % 3;
      if (slot === 0) return [mocks.sleepSheetOpen, mocks.setSleepSheetOpen];
      if (slot === 1) return [mocks.timer, mocks.setTimer];
      return [mocks.visualizerOpen, mocks.setVisualizerOpen];
    },
  };
});

vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  View: 'View',
}));
vi.mock('../../hooks/useHaptics', () => ({
  useHaptics: () => ({ trigger: mocks.hapticTrigger }),
}));
vi.mock('../../player/errors', () => ({
  reportPlayerError: mocks.reportPlayerError,
}));
vi.mock('../../player/setup', () => ({
  isPlayerReady: () => true,
}));
vi.mock('../../screens/profileSleepTimer', () => ({
  nativeSleepTimerGateway: { read: () => mocks.timer },
}));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../profile/SleepTimerPanel', () => ({ SleepTimerPanel: 'SleepTimerPanel' }));
vi.mock('./NowPlayingAudioTools', () => ({
  NowPlayingAudioTools: 'NowPlayingAudioTools',
  NowPlayingVisualizerModal: 'NowPlayingVisualizerModal',
}));
vi.mock('./MusicAlarmPanel', () => ({ MusicAlarmPanel: 'MusicAlarmPanel' }));
vi.mock('../trackActions', () => ({ showTrackActions: mocks.showTrackActions }));
vi.mock('../ui', () => ({
  AppText: 'AppText',
  BottomSheet: 'BottomSheet',
  IconButton: 'IconButton',
}));

const track: Track = {
  id: '3135556',
  title: 'Instant Crush',
  artist: 'Daft Punk',
  artist_id: '27',
  artists: [{ id: '27', name: 'Daft Punk' }],
  album: 'Random Access Memories',
  album_id: '6575789',
  cover: '',
  duration_sec: 337,
  preview_url: null,
  rank: 1,
  release_date: '2013-05-17',
};

describe('NowPlayingToolsBar', () => {
  beforeEach(() => {
    mocks.sleepSheetOpen = false;
    mocks.timer = null;
    mocks.visualizerOpen = false;
    vi.clearAllMocks();
  });

  it('opens the sleep timer sheet and the TrackActions overflow, which holds Share', () => {
    const tree = NowPlayingToolsBar({ track });
    const sleepBtn = byTestId(tree, 'now-playing-sleep-timer');
    expect(sleepBtn.props.accessibilityLabel).toBe(strings.player.sleepTimer);
    (sleepBtn.props.onPress as () => void)();
    expect(mocks.setSleepSheetOpen).toHaveBeenCalledExactlyOnceWith(true);

    expect(queryByTestId(tree, 'now-playing-share')).toBeNull();

    const moreBtn = byTestId(tree, 'now-playing-more');
    (moreBtn.props.onPress as () => void)();
    expect(mocks.showTrackActions).toHaveBeenCalledWith(track, expect.any(Function), {
      openVisualizer: expect.any(Function),
    });
  });

  it('opens the full-screen Visualizer from the ⋯ sheet instead of its own toolbar button', () => {
    const tree = NowPlayingToolsBar({ track });
    expect(queryByTestId(tree, 'now-playing-visualizer')).toBeNull();

    (byTestId(tree, 'now-playing-more').props.onPress as () => void)();
    const options = mocks.showTrackActions.mock.calls[0]?.[2] as { openVisualizer: () => void };
    options.openVisualizer();
    expect(mocks.setVisualizerOpen).toHaveBeenCalledExactlyOnceWith(true);

    mocks.visualizerOpen = true;
    const openTree = NowPlayingToolsBar({ track });
    const modal = byType(openTree, 'NowPlayingVisualizerModal');
    expect(modal).toHaveLength(1);
    expect(modal[0]?.props).toMatchObject({ track, visible: true });
    (modal[0]?.props.onClose as () => void)();
    expect(mocks.setVisualizerOpen).toHaveBeenLastCalledWith(false);
  });

  it('renders an active remaining-time badge when a sleep timer is running', () => {
    mocks.timer = { type: 'time', remainingSeconds: 900, fadeOutSeconds: 0 };
    const tree = NowPlayingToolsBar({ track });
    const sleepBtn = byTestId(tree, 'now-playing-sleep-timer');
    expect(sleepBtn.props.accessibilityState).toEqual({ selected: true });
    expect(sleepBtn.props.accessibilityLabel).toContain('15:00');
  });
});
