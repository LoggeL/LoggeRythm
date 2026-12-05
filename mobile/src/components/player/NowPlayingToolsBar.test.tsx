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
  alarmSheetOpen: false,
  setAlarmSheetOpen: vi.fn(),
  alarm: { kind: 'loading' } as unknown,
  setAlarm: vi.fn(),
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
    useCallback: <T,>(fn: T): T => fn,
    useState: () => {
      const slot = stateCall++ % 6;
      if (slot === 0) return [mocks.sleepSheetOpen, mocks.setSleepSheetOpen];
      if (slot === 1) return [mocks.timer, mocks.setTimer];
      if (slot === 2) return [mocks.visualizerOpen, mocks.setVisualizerOpen];
      if (slot === 3) return [mocks.alarmSheetOpen, mocks.setAlarmSheetOpen];
      if (slot === 4) return [mocks.alarm, mocks.setAlarm];
      return [false, vi.fn()];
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
vi.mock('../library/SheetActionRow', () => ({ SheetActionRow: 'SheetActionRow' }));
vi.mock('../../player/musicAlarm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../player/musicAlarm')>()),
  getMusicAlarm: vi.fn(),
}));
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
    mocks.alarmSheetOpen = false;
    mocks.alarm = { kind: 'loading' };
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

  it('names and opens only the sleep timer on a TV, with the first preset focused', () => {
    const tree = NowPlayingToolsBar({ track, tv: true });
    expect(byTestId(tree, 'now-playing-sleep-timer').props.accessibilityLabel)
      .toBe(strings.profile.sleepTitle);
    expect(byTestId(tree, 'now-playing-sleep-sheet').props.title).toBeUndefined();
    expect(byType(tree, 'SleepTimerPanel')[0]?.props.preferredFocus).toBe(true);
    expect(queryByTestId(tree, 'now-playing-alarm-row')).toBeNull();

    (byTestId(tree, 'now-playing-more').props.onPress as () => void)();
    expect(mocks.showTrackActions).toHaveBeenCalledWith(track, expect.any(Function), {});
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

  it('shows the armed alarm time on the pill when no sleep timer runs', () => {
    mocks.alarm = { kind: 'ready', status: armedAlarm, readAtMs: Date.now() };
    const tree = NowPlayingToolsBar({ track });
    const sleepBtn = byTestId(tree, 'now-playing-sleep-timer');
    expect(sleepBtn.props.accessibilityState).toEqual({ selected: true });
    expect(sleepBtn.props.accessibilityLabel).toBe(strings.player.sleepTimerAlarmSet('07:00'));
    expect(byType(tree, 'AppText').some((node) => node.props.children === '07:00')).toBe(true);
  });

  it('lets a running sleep timer win the pill over an armed alarm', () => {
    mocks.alarm = { kind: 'ready', status: armedAlarm, readAtMs: Date.now() };
    mocks.timer = { type: 'time', remainingSeconds: 900, fadeOutSeconds: 0 };
    const tree = NowPlayingToolsBar({ track });
    expect(byTestId(tree, 'now-playing-sleep-timer').props.accessibilityLabel).toContain('15:00');
  });

  it('collapses the alarm into one summary row that opens the alarm panel in its own sheet', () => {
    mocks.alarm = { kind: 'ready', status: armedAlarm, readAtMs: Date.now() };
    const tree = NowPlayingToolsBar({ track });
    const sleepSheet = byTestId(tree, 'now-playing-sleep-sheet');
    expect(sleepSheet.props.title).toBe(strings.player.sleepTimer);
    expect(byType(sleepSheet, 'MusicAlarmPanel')).toHaveLength(0);

    const row = byTestId(tree, 'now-playing-alarm-row');
    expect(row.props.label).toBe(strings.alarm.summaryOn('07:00', strings.alarm.weekdaysShort[0] + '–' + strings.alarm.weekdaysShort[4]));
    (row.props.onPress as () => void)();
    expect(mocks.setSleepSheetOpen).toHaveBeenCalledWith(false);
    expect(mocks.setAlarmSheetOpen).toHaveBeenCalledWith(true);

    const alarmSheet = byTestId(tree, 'now-playing-alarm-sheet');
    expect(byType(alarmSheet, 'MusicAlarmPanel')).toHaveLength(1);
  });

  it('shows an alarm read failure in the summary row instead of hiding it', () => {
    mocks.alarm = { kind: 'failed', message: 'Wecker kaputt' };
    const tree = NowPlayingToolsBar({ track });
    const row = byTestId(tree, 'now-playing-alarm-row');
    expect(row.props).toMatchObject({ label: 'Wecker kaputt', tone: 'danger' });
  });
});

const armedAlarm = {
  config: {
    hour: 7,
    minute: 0,
    weekdays: [1, 2, 3, 4, 5],
    sourceId: 'library:liked',
    sourceTitle: 'Lieblingstitel',
    offlineFallback: false,
  },
  enabled: true,
  nextTriggerAtMs: Date.now() + 3_600_000,
  snoozeUntilMs: null,
  notificationsEnabled: true,
};
