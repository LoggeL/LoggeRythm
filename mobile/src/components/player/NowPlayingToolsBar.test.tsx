import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '../../api/types';
import { strings } from '../../localization';
import { mount, type MountedScreen } from '../../test/mount';
import { byTestId, byType, flatStyle, queryByTestId } from '../../test/render';
import { metrics } from '../../theme';
import { NowPlayingOutputPills } from './NowPlayingOutputPills';
import { NowPlayingToolsBar } from './NowPlayingToolsBar';

const mocks = vi.hoisted(() => ({
  timer: null as { type: 'time'; remainingSeconds: number; fadeOutSeconds: number } | { type: 'mediaItem'; index: number } | null,
  getMusicAlarm: vi.fn(),
  showTrackActions: vi.fn(),
  reportPlayerError: vi.fn(),
  hapticTrigger: vi.fn(),
}));

vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  View: 'View',
}));
vi.mock('../../hooks/useHaptics', () => ({
  triggerHaptic: mocks.hapticTrigger,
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
  getMusicAlarm: mocks.getMusicAlarm,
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
  createFocusRingController: () => ({ setFocused: vi.fn() }),
  FocusRingOverlay: 'FocusRingOverlay',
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
const noAlarm = { ...armedAlarm, enabled: false, nextTriggerAtMs: null };

let screen: MountedScreen;
async function open(props: Partial<React.ComponentProps<typeof NowPlayingToolsBar>> = {}) {
  screen = mount(<NowPlayingToolsBar track={track} {...props} />);
  await screen.settle();
}
const press = (testID: string) => (byTestId(screen.tree, testID).props.onPress as () => void)();
const isOpen = (testID: string) => byTestId(screen.tree, testID).props.visible;
const pill = () => byTestId(screen.tree, 'now-playing-sleep-timer').props;

describe('NowPlayingToolsBar', () => {
  beforeEach(() => {
    mocks.timer = null;
    mocks.getMusicAlarm.mockReset().mockResolvedValue(noAlarm);
    mocks.showTrackActions.mockReset();
  });
  afterEach(() => screen.unmount());

  it('opens the sleep timer sheet and the TrackActions overflow, which holds Share', async () => {
    await open();
    expect(pill().accessibilityLabel).toBe(strings.player.sleepTimer);
    expect(isOpen('now-playing-sleep-sheet')).toBe(false);
    press('now-playing-sleep-timer');
    expect(isOpen('now-playing-sleep-sheet')).toBe(true);

    expect(queryByTestId(screen.tree, 'now-playing-share')).toBeNull();
    press('now-playing-more');
    expect(mocks.showTrackActions).toHaveBeenCalledWith(track, expect.any(Function), {
      openVisualizer: expect.any(Function),
    });
  });

  it('is one row that starts with the output pills and names the timer only while it has a value', async () => {
    await open({
      children: (
        <NowPlayingOutputPills
          devices={{ icon: 'cellphone', label: 'Pixel', accessibilityLabel: 'Geräte', remote: false }}
          onOpenDevices={vi.fn()}
          party={null}
        />
      ),
    });
    const pills = byType(byTestId(screen.tree, 'now-playing-tools-bar'), 'Pressable');
    expect(pills.map((item) => item.props.testID)).toEqual(['now-playing-devices', 'now-playing-sleep-timer']);
    for (const item of pills) {
      expect(flatStyle(item.props.style)).toMatchObject({
        minHeight: metrics.minimumTouchTarget,
        minWidth: metrics.minimumTouchTarget,
        flexShrink: 1,
      });
    }
    expect(byType(pills[0], 'AppText')[0]?.props).toMatchObject({ children: 'Pixel', numberOfLines: 1 });
    expect(byType(pills[1], 'AppText')).toHaveLength(0);
  });

  it('names and opens only the sleep timer on a TV, with the first preset focused', async () => {
    await open({ tv: true });
    expect(pill().accessibilityLabel).toBe(strings.profile.sleepTitle);
    expect(byTestId(screen.tree, 'now-playing-sleep-sheet').props.title).toBeUndefined();
    expect(byType(screen.tree, 'SleepTimerPanel')[0]?.props.preferredFocus).toBe(true);
    expect(queryByTestId(screen.tree, 'now-playing-alarm-row')).toBeNull();
    expect(mocks.getMusicAlarm).not.toHaveBeenCalled();

    press('now-playing-more');
    expect(mocks.showTrackActions).toHaveBeenCalledWith(track, expect.any(Function), {});
  });

  it('opens the full-screen Visualizer from the ⋯ sheet instead of its own toolbar button', async () => {
    await open();
    expect(queryByTestId(screen.tree, 'now-playing-visualizer')).toBeNull();
    const visualizer = () => byType(screen.tree, 'NowPlayingVisualizerModal')[0].props;
    expect(visualizer()).toMatchObject({ track, visible: false });

    press('now-playing-more');
    (mocks.showTrackActions.mock.calls[0]?.[2] as { openVisualizer: () => void }).openVisualizer();
    expect(visualizer().visible).toBe(true);
    (visualizer().onClose as () => void)();
    expect(visualizer().visible).toBe(false);
  });

  it('shows the remaining time while a sleep timer runs, also over an armed alarm', async () => {
    mocks.timer = { type: 'time', remainingSeconds: 900, fadeOutSeconds: 0 };
    mocks.getMusicAlarm.mockResolvedValue(armedAlarm);
    await open();
    expect(pill().accessibilityState).toEqual({ selected: true });
    expect(pill().accessibilityLabel).toContain('15:00');
  });

  it('shows the armed alarm time on the pill when no sleep timer runs', async () => {
    mocks.getMusicAlarm.mockResolvedValue(armedAlarm);
    await open();
    expect(pill().accessibilityState).toEqual({ selected: true });
    expect(pill().accessibilityLabel).toBe(strings.player.sleepTimerAlarmSet('07:00'));
    expect(byType(screen.tree, 'AppText').some((node) => node.props.children === '07:00')).toBe(true);
  });

  it('collapses the alarm into one summary row that opens the alarm panel in its own sheet', async () => {
    mocks.getMusicAlarm.mockResolvedValue(armedAlarm);
    await open();
    press('now-playing-sleep-timer');
    const sleepSheet = byTestId(screen.tree, 'now-playing-sleep-sheet');
    expect(sleepSheet.props.title).toBe(strings.player.sleepTimer);
    expect(byType(sleepSheet, 'MusicAlarmPanel')).toHaveLength(0);
    expect(byTestId(screen.tree, 'now-playing-alarm-row').props.label)
      .toBe(strings.alarm.summaryOn('07:00', strings.alarm.weekdaysShort[0] + '–' + strings.alarm.weekdaysShort[4]));

    press('now-playing-alarm-row');
    expect(isOpen('now-playing-sleep-sheet')).toBe(false);
    expect(isOpen('now-playing-alarm-sheet')).toBe(true);
    expect(byType(byTestId(screen.tree, 'now-playing-alarm-sheet'), 'MusicAlarmPanel')).toHaveLength(1);

    // Back returns to the sheet it came from.
    (byTestId(screen.tree, 'now-playing-alarm-sheet').props.onBack as () => void)();
    expect(isOpen('now-playing-alarm-sheet')).toBe(false);
    expect(isOpen('now-playing-sleep-sheet')).toBe(true);
  });

  it('reads the alarm again when the sheet opens: it may have rung since', async () => {
    mocks.getMusicAlarm.mockResolvedValue(armedAlarm);
    await open();
    mocks.getMusicAlarm.mockResolvedValue(noAlarm);
    press('now-playing-sleep-timer');
    await screen.settle();
    expect(pill().accessibilityState).toEqual({ selected: false });
  });

  it('shows an alarm read failure in the summary row instead of hiding it', async () => {
    mocks.getMusicAlarm.mockRejectedValue(new Error('alarm store unreadable'));
    await open();
    expect(byTestId(screen.tree, 'now-playing-alarm-row').props)
      .toMatchObject({ label: strings.alarm.loadFailed, tone: 'danger' });
  });
});

describe('NowPlayingOutputPills', () => {
  it('shows a running Jam as the way back into it, without naming it twice', () => {
    const onOpen = vi.fn();
    const onOpenDevices = vi.fn();
    const render = (remote: boolean) => NowPlayingOutputPills({
      devices: { icon: 'cellphone', label: remote ? 'Küche' : 'Freitag', accessibilityLabel: 'Geräte', remote },
      onOpenDevices,
      party: { name: 'Freitag', onOpen },
    });
    const names = (node: React.ReactNode) => byType(node, 'AppText').map((text) => text.props.children);
    expect(names(render(false))).toEqual(['Freitag']);
    expect(names(render(true))).toEqual(['Küche', 'Freitag']);
    (byTestId(render(false), 'now-playing-jam').props.onPress as () => void)();
    expect(onOpen).toHaveBeenCalledOnce();
    (byTestId(render(false), 'now-playing-devices').props.onPress as () => void)();
    expect(onOpenDevices).toHaveBeenCalledOnce();
  });
});
