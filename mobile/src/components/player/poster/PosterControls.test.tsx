import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { posterTheme } from '../../../screens/posterModel';
import { byTestId, byType, flatStyle } from '../../../test/render';
import { PosterButton } from './PosterButton';
import { PosterSkyline, type PosterSkylineProps } from './PosterSkyline';

const mocks = vi.hoisted(() => ({
  progress: { position: 30, duration: 200 },
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  const hooks = {
    useEffect: () => {},
    useRef: <T,>(initial: T) => ({ current: initial }),
    useState: (initial: unknown) => [initial, vi.fn()],
  };
  return { ...actual, ...hooks, default: { ...actual, ...hooks } };
});
vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  View: 'View',
}));
vi.mock('@react-native-community/slider', () => ({ default: 'Slider' }));
vi.mock('../../../connect/effectivePlaybackState', () => ({
  useEffectiveProgress: () => mocks.progress,
}));
vi.mock('../../../hooks/useHaptics', () => ({ triggerHaptic: vi.fn() }));
vi.mock('../../../localization', () => ({
  strings: { player: { playbackPosition: 'Wiedergabeposition' } },
}));
vi.mock('../../../tv', () => ({ TvFocusable: 'TvFocusable' }));
vi.mock('../../AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../WaveformScrubber', () => ({
  sampleWaveformPeaks: () => [],
  unexpectedAudioMetaErrorMessage: () => null,
  useTrackAudioMeta: () => ({ data: undefined, error: null }),
}));
vi.mock('./PosterType', () => ({ POSTER_FONT: {} }));

const theme = posterTheme({ paper: [240, 160, 75], ink: [28, 18, 8] }, false);

describe('PosterSkyline seeking with the D-pad', () => {
  const skyline = (props: PosterSkylineProps) =>
    (PosterSkyline as unknown as { type: (p: PosterSkylineProps) => React.ReactNode }).type(props);

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('seeks once, to the last chosen spot, after the presses stop', () => {
    const onSeek = vi.fn();
    const slider = byTestId(skyline({ trackId: '1', theme, onSeek }), 'poster-seek');
    const press = slider.props.onValueChange as (seconds: number) => void;

    expect(slider.props.step).toBe(5);
    press(35);
    vi.advanceTimersByTime(400);
    press(40);
    vi.advanceTimersByTime(599);
    expect(onSeek).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onSeek).toHaveBeenCalledExactlyOnceWith(40);
  });
});

describe('PosterButton focus', () => {
  const face = (focused: boolean) => {
    const button = PosterButton({ theme, accessibilityLabel: 'Zurück', onPress: vi.fn() });
    const render = button.props.children as (state: { focused: boolean }) => React.ReactNode;
    return { ring: button.props.style({ focused }), views: byType(render({ focused }), 'View') };
  };

  it('draws a ring and mounts a round fill only while focused', () => {
    const idle = face(false);
    expect(idle.views).toHaveLength(1);
    expect(flatStyle(idle.ring).borderColor).toBe('transparent');

    const focused = face(true);
    expect(focused.views).toHaveLength(2);
    expect(flatStyle(focused.views[1].props.style)).toMatchObject({
      backgroundColor: theme.fg,
      borderRadius: 999,
    });
    expect(flatStyle(focused.ring).borderColor).toBe(theme.fg);
  });
});
