import { beforeEach, describe, expect, it, vi } from 'vitest';
import { wave2Strings } from '../../localization/wave2Strings';
import type { HookRuntime } from '../../test/hookRuntime';
import { byTestId, elements, flatStyle, pressSwitch, queryByTestId, switchState } from '../../test/render';
import { metrics } from '../../theme';
import { AudioEffectsSheet } from './AudioEffectsSheet';

const mocks = vi.hoisted(() => ({
  runtime: null as unknown,
  available: true,
  getEqualizerState: vi.fn(),
  setEqualizerEnabled: vi.fn(),
  setEqualizerBandLevel: vi.fn(),
  setBassBoost: vi.fn(),
  setSoundProfilePerDevice: vi.fn(),
  routeError: null as string | null,
}));
const runtime = () => mocks.runtime as HookRuntime;
const copy = wave2Strings.audioEffects;

vi.mock('react', async (original) => {
  const { createHookRuntime } = await import('../../test/hookRuntime');
  const created = createHookRuntime();
  mocks.runtime = created;
  return created.mockReact(await original<typeof import('react')>());
});
vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Switch: 'Switch',
  Text: 'Text',
  View: 'View',
}));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../library/InlineNotice', () => ({ InlineNotice: 'InlineNotice' }));
vi.mock('@tanstack/react-query', () => ({
  useMutation: () => ({ isPending: false, mutate: vi.fn() }),
  useQueryClient: () => ({ setQueryData: vi.fn() }),
}));
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('../../config', () => ({ getCurrentApiBase: () => 'https://music.example.test' }));
vi.mock('../../data', () => ({ musicCacheScope: vi.fn(), musicRepository: {}, queryKeys: {} }));
vi.mock('../../hooks/useHaptics', () => ({
  triggerHaptic: vi.fn(),
  useHaptics: () => ({ trigger: vi.fn() }),
}));
vi.mock('../../hooks/useReducedMotion', () => ({
  getReducedMotionSnapshot: () => false,
  useReducedMotion: () => false,
}));
vi.mock('../../player/qualityPreference', () => ({
  setAudioQualityPreference: vi.fn(),
  useAudioQualityPreference: () => 'high',
}));
vi.mock('../../player/soundRoute', () => ({ soundRouteLabel: () => 'Kabelkopfhörer' }));
vi.mock('../../player/nativeAudioCraft', () => ({
  EQUALIZER_PRESET_NAMES: ['flat'],
  LOUDNESS_PRESETS: ['normal'],
  isNativeAudioCraftAvailable: () => mocks.available,
  getEqualizerState: mocks.getEqualizerState,
  getBassBoostState: async () => ({ supported: true, enabled: false, strength: 0 }),
  getLoudnessConfig: async () => ({ enabled: false, preset: 'normal' }),
  getSoundRouteState: async () => ({ perDevice: false, error: mocks.routeError }),
  setBassBoost: mocks.setBassBoost,
  setEqualizerBandLevel: mocks.setEqualizerBandLevel,
  setEqualizerEnabled: mocks.setEqualizerEnabled,
  setEqualizerPreset: vi.fn(),
  setLoudnessConfig: vi.fn(),
  setSoundProfilePerDevice: mocks.setSoundProfilePerDevice,
  subscribeSoundRouteEvents: () => () => undefined,
}));

const equalizer = (levelMb: number) => ({
  supported: true,
  enabled: true,
  preset: 'flat',
  minBandLevelMb: -1500,
  maxBandLevelMb: 1500,
  bands: [{ index: 0, centerFreqHz: 60, levelMb }],
});

async function open(onClose?: () => void) {
  const sheet = () => AudioEffectsSheet({ onClose });
  runtime().render(sheet);
  await runtime().settle();
  return { tree: runtime().render(sheet), again: () => runtime().render(sheet) };
}

describe('AudioEffectsSheet', () => {
  beforeEach(() => {
    runtime().reset();
    vi.clearAllMocks();
    mocks.available = true;
    mocks.routeError = null;
    mocks.getEqualizerState.mockResolvedValue(equalizer(300));
  });

  it('closes with the round close button of the other sheets', async () => {
    const onClose = vi.fn();
    const { tree } = await open(onClose);
    const close = byTestId(tree, 'audio-effects-close');
    expect(close.props.accessibilityLabel).toBe(copy.closeButton);
    expect(elements(close).some((el) => el.type === 'AppIcon' && el.props.name === 'close')).toBe(true);
    (close.props.onPress as () => void)();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('changes a band in 1 dB steps with full-size, named buttons', async () => {
    mocks.setEqualizerBandLevel.mockResolvedValue(equalizer(400));
    const { tree, again } = await open();
    const plus = byTestId(tree, 'audio-eq-band-0-plus');
    const minus = byTestId(tree, 'audio-eq-band-0-minus');
    for (const [button, label] of [[plus, copy.increase('60 Hz')], [minus, copy.decrease('60 Hz')]] as const) {
      expect(button.props.accessibilityLabel).toBe(label);
      expect(flatStyle(button.props.style)).toMatchObject({
        width: metrics.minimumTouchTarget,
        height: metrics.minimumTouchTarget,
      });
    }
    (plus.props.onPress as () => void)();
    expect(mocks.setEqualizerBandLevel).toHaveBeenCalledExactlyOnceWith(0, 400);
    await runtime().settle();
    (byTestId(again(), 'audio-eq-band-0-minus').props.onPress as () => void)();
    expect(mocks.setEqualizerBandLevel).toHaveBeenLastCalledWith(0, 300);
  });

  it('stops at the end of the range', async () => {
    mocks.getEqualizerState.mockResolvedValue(equalizer(1500));
    const { tree } = await open();
    expect(byTestId(tree, 'audio-eq-band-0-plus').props.disabled).toBe(true);
    expect(byTestId(tree, 'audio-eq-band-0-minus').props.disabled).toBe(false);
  });

  it('switches the equalizer and the per-device profile from their whole rows', async () => {
    mocks.setEqualizerEnabled.mockResolvedValue({ ...equalizer(300), enabled: false });
    mocks.setSoundProfilePerDevice.mockResolvedValue({ perDevice: true, error: null });
    const { tree, again } = await open();
    expect(switchState(tree, 'audio-eq-toggle')).toMatchObject({ checked: true });
    pressSwitch(tree, 'audio-eq-toggle');
    pressSwitch(tree, 'audio-sound-route-shared-toggle');
    expect(mocks.setEqualizerEnabled).toHaveBeenCalledExactlyOnceWith(false);
    expect(mocks.setSoundProfilePerDevice).toHaveBeenCalledExactlyOnceWith(true);
    await runtime().settle();
    expect(switchState(again(), 'audio-eq-toggle')).toMatchObject({ checked: false });
  });

  it('says in plain words what failed and keeps the native cause as detail', async () => {
    mocks.setBassBoost.mockRejectedValue(new Error('AudioEffect: -38'));
    mocks.routeError = 'profile store unreadable';
    const { tree, again } = await open();
    expect(byTestId(tree, 'audio-sound-route-error').props).toMatchObject({
      message: copy.routeFailed,
      detail: 'profile store unreadable',
    });
    expect(queryByTestId(tree, 'audio-effects-error')).toBeNull();
    pressSwitch(tree, 'audio-bass-toggle');
    await runtime().settle();
    expect(byTestId(again(), 'audio-effects-error').props).toMatchObject({
      tone: 'danger',
      message: copy.updateFailed,
      detail: 'AudioEffect: -38',
    });
  });

  it('reports a failed load instead of silent empty controls', async () => {
    mocks.getEqualizerState.mockRejectedValue(new Error('player service is gone'));
    const { tree } = await open();
    expect(byTestId(tree, 'audio-effects-error').props).toMatchObject({
      message: copy.loadFailed,
      detail: 'player service is gone',
    });
    expect(switchState(tree, 'audio-eq-toggle').disabled).toBe(true);
  });
});
