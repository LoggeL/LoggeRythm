import { describe, expect, it, vi } from 'vitest';
import { wave2Strings } from '../../localization/wave2Strings';
import { byTestId, queryByTestId, textContent } from '../../test/render';
import {
  createWaveformResponder,
  isExpectedAudioMetaAbsence,
  sampleWaveformPeaks,
  unexpectedAudioMetaFailure,
  WaveformScrubberView,
} from './WaveformScrubber';

vi.mock('react', async (importOriginal) => ({
  ...await importOriginal<typeof import('react')>(),
  useEffect: vi.fn(),
  useRef: <T,>(initial: T) => ({ current: initial }),
  useState: <T,>(initial: T) => [initial, vi.fn()],
  useMemo: <T,>(factory: () => T) => factory(),
}));
vi.mock('react-native', () => ({
  PanResponder: { create: (config: unknown) => ({ panHandlers: config }) },
  StyleSheet: { create: <T,>(styles: T): T => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
}));
vi.mock('@tanstack/react-query', () => ({ useQuery: vi.fn() }));
vi.mock('../../hooks/useHaptics', () => ({ triggerHaptic: vi.fn() }));
vi.mock('../../data', () => ({ musicQueries: { audioMeta: vi.fn() } }));

describe('WaveformScrubber', () => {
  it('deterministically resamples 96 peaks without fabricating peaks for empty arrays', () => {
    expect(sampleWaveformPeaks([])).toEqual([]);
    const raw = Array.from({ length: 96 }, (_, i) => (i % 10) / 10);
    const sampled = sampleWaveformPeaks(raw, 32);
    expect(sampled).toHaveLength(32);
    expect(sampled.every((v) => v >= 0.08 && v <= 1)).toBe(true);
  });

  it('renders waveform bars and BPM/LUFS badges when real peaks exist, and returns null when empty', () => {
    const emptyTree = WaveformScrubberView({
      meta: {
        deezer_id: '42',
        peaks: [],
        loudness_lufs: null,
        loudness_gain_db: null,
        loudness_peak: null,
        bpm: null,
        duration_sec: 180,
        intro_end_sec: null,
        outro_start_sec: null,
        analyzed_at: '2026-11-25T00:00:00Z',
      },
      position: 30,
      duration: 180,
      onPositionChange: vi.fn(),
      onSeek: vi.fn(),
      onSeekCancel: vi.fn(),
    });
    expect(emptyTree).toBeNull();

    const tree = WaveformScrubberView({
      meta: {
        deezer_id: '42',
        peaks: [0.2, 0.5, 0.8, 1.0, 0.6, 0.3],
        loudness_lufs: -9.4,
        loudness_gain_db: -4.6,
        loudness_peak: 0.98,
        bpm: 124,
        duration_sec: 180,
        intro_end_sec: 12,
        outro_start_sec: 168,
        analyzed_at: '2026-11-25T00:00:00Z',
      },
      position: 90,
      duration: 180,
      onPositionChange: vi.fn(),
      onSeek: vi.fn(),
      onSeekCancel: vi.fn(),
    });
    expect(queryByTestId(tree, 'now-playing-waveform')).not.toBeNull();
    // The bars must never be the touch target: Android reports locationX
    // relative to the hit view, which would seek to the start of the song.
    expect(byTestId(tree, 'now-playing-waveform').props.pointerEvents).toBe('box-only');
    const metaText = textContent(byTestId(tree, 'now-playing-waveform-meta')).join(' ');
    expect(metaText).toContain('124 BPM');
    expect(metaText).toContain('-9,4 LUFS');
  });

  it('seeks on release, but not when the touch was a scroll of the page', () => {
    const params = { width: 200, duration: 100, onPreview: vi.fn(), onCommit: vi.fn(), onCancel: vi.fn() };
    const pan = createWaveformResponder(params).panHandlers as unknown as Record<
      'onPanResponderRelease' | 'onPanResponderTerminate',
      (event: unknown, gesture: unknown) => void
    >;
    const event = { nativeEvent: { locationX: 50 } };

    pan.onPanResponderRelease(event, { dx: 40, dy: 10 });
    expect(params.onCommit).toHaveBeenLastCalledWith(25);
    expect(params.onCancel).not.toHaveBeenCalled();

    pan.onPanResponderRelease(event, { dx: 5, dy: -60 });
    pan.onPanResponderTerminate(event, { dx: 0, dy: -20 });
    expect(params.onCancel).toHaveBeenCalledTimes(2);
    expect(params.onCommit).toHaveBeenCalledOnce();
  });

  it('seeks in 10 second steps for screen readers, clamped to the track', () => {
    const meta = {
      deezer_id: '42',
      peaks: [0.2, 0.5, 0.8],
      loudness_lufs: null,
      loudness_gain_db: null,
      loudness_peak: null,
      bpm: null,
      duration_sec: 180,
      intro_end_sec: null,
      outro_start_sec: null,
      analyzed_at: '2026-11-25T00:00:00Z',
    };
    const act = (position: number, actionName: string): number => {
      const onSeek = vi.fn();
      const tree = WaveformScrubberView({
        meta,
        position,
        duration: 180,
        onPositionChange: vi.fn(),
        onSeek,
        onSeekCancel: vi.fn(),
      });
      const waveform = byTestId(tree, 'now-playing-waveform');
      expect(waveform.props.accessibilityActions).toEqual([
        { name: 'increment' },
        { name: 'decrement' },
      ]);
      (waveform.props.onAccessibilityAction as (event: unknown) => void)({
        nativeEvent: { actionName },
      });
      return onSeek.mock.calls[0][0] as number;
    };

    expect(act(90, 'increment')).toBe(100);
    expect(act(90, 'decrement')).toBe(80);
    expect(act(175, 'increment')).toBe(180);
    expect(act(4, 'decrement')).toBe(0);
  });

  it('keeps 404/503 analysis absence quiet while surfacing unexpected 500/decode errors loudly', () => {
    expect(isExpectedAudioMetaAbsence({ status: 404 })).toBe(true);
    expect(isExpectedAudioMetaAbsence({ status: 503 })).toBe(true);
    expect(isExpectedAudioMetaAbsence({ status: 500 })).toBe(false);
    expect(isExpectedAudioMetaAbsence(new Error('Invalid audio meta shape'))).toBe(false);

    expect(unexpectedAudioMetaFailure({ status: 404 })).toBeNull();
    expect(unexpectedAudioMetaFailure({ status: 503 })).toBeNull();
    expect(unexpectedAudioMetaFailure({ status: 0 })).toEqual({
      message: wave2Strings.waveform.metaOffline,
    });
    expect(unexpectedAudioMetaFailure(new Error('HTTP 502 Bad Gateway'))).toEqual({
      message: wave2Strings.waveform.metaFailed,
      detail: 'HTTP 502 Bad Gateway',
    });
  });
});
