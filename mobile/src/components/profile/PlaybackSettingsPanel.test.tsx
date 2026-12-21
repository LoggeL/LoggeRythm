import { describe, expect, it, vi } from 'vitest';
import type { PlaybackSettingsUpdate } from '../../api/endpoints';
import type { PlaybackSettings } from '../../api/types';
import { strings } from '../../localization';
import { byTestId, pressSwitch, queryByTestId, switchState, textContent } from '../../test/render';
import PlaybackSettingsPanel, {
  crossfadeSecondsFromSettings,
  PlaybackSettingsPanelView,
} from './PlaybackSettingsPanel';

const mocks = vi.hoisted(() => ({
  useState: vi.fn(),
  useEffect: vi.fn(),
  useMutation: vi.fn(),
  useQuery: vi.fn(),
  setQueryData: vi.fn(),
  captureSessionGuard: vi.fn(),
  updatePlaybackSettings: vi.fn(),
  syncNativePlaybackSettings: vi.fn(),
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return { ...actual, default: actual, useState: mocks.useState, useEffect: mocks.useEffect };
});
vi.mock('../../api/client', () => ({ captureSessionGuard: mocks.captureSessionGuard }));
vi.mock('../../tv', () => ({
  TvFocusable: 'TvFocusable',
  useTvEnvironment: () => ({ isTv: false }),
}));
vi.mock('../../player/playbackSettingsSync', () => ({
  syncNativePlaybackSettings: mocks.syncNativePlaybackSettings,
}));

vi.mock('react-native', () => ({
  AccessibilityInfo: { announceForAccessibility: vi.fn() },
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Switch: 'Switch',
  Text: 'Text',
  View: 'View',
}));
vi.mock('@tanstack/react-query', () => ({
  useMutation: mocks.useMutation,
  useQuery: mocks.useQuery,
  useQueryClient: () => ({ setQueryData: mocks.setQueryData }),
}));
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 7 } }) }));
vi.mock('../../config', () => ({ getCurrentApiBase: () => 'https://music.example.test' }));
vi.mock('../../data', () => ({
  musicCacheScope: (origin: string, userId: number) => `${origin}#${userId}`,
  musicQueries: { playbackSettings: (scope: string) => ({ queryKey: ['settings', scope] }) },
  musicRepository: { updatePlaybackSettings: mocks.updatePlaybackSettings },
  queryKeys: { profile: { settings: (scope: string) => ['settings', scope] } },
}));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../ui', async (original) => ({
  ...(await original<typeof import('../ui')>()),
  Skeleton: 'Skeleton',
}));

describe('PlaybackSettingsPanelView', () => {
  const chipSelected = (tree: ReturnType<typeof PlaybackSettingsPanelView>, testID: string) =>
    (byTestId(tree, testID).props.accessibilityState as { selected: boolean }).selected;

  const viewProps = {
    isPending: false,
    isError: false,
    saving: false,
    savedNotice: false,
    saveError: null,
    onRetry: vi.fn(),
  };

  it('controls crossfade through the duration chips alone, 0 meaning off', () => {
    const onUpdate = vi.fn();
    const tree = PlaybackSettingsPanelView({
      ...viewProps,
      settings: { crossfade_enabled: true, crossfade_duration_sec: 6 },
      onUpdate,
    });

    expect(queryByTestId(tree, 'profile-crossfade-toggle')).toBeNull();
    expect(textContent(tree)).toContain(strings.profile.crossfadeTitle);
    expect(chipSelected(tree, 'profile-crossfade-6')).toBe(true);
    expect(chipSelected(tree, 'profile-crossfade-0')).toBe(false);

    (byTestId(tree, 'profile-crossfade-8').props.onPress as () => void)();
    expect(onUpdate).toHaveBeenCalledWith({ crossfade_enabled: true, crossfade_duration_sec: 8 });

    (byTestId(tree, 'profile-crossfade-0').props.onPress as () => void)();
    expect(onUpdate).toHaveBeenCalledWith({ crossfade_enabled: false, crossfade_duration_sec: 0 });
  });

  it('reads a setting saved with the old switch off as 0 seconds, whatever duration was left over', () => {
    const legacy = { crossfade_enabled: false, crossfade_duration_sec: 4 };
    expect(crossfadeSecondsFromSettings(legacy)).toBe(0);
    expect(crossfadeSecondsFromSettings({ crossfade_enabled: true, crossfade_duration_sec: 4 })).toBe(4);

    const tree = PlaybackSettingsPanelView({ ...viewProps, settings: legacy, onUpdate: vi.fn() });
    expect(chipSelected(tree, 'profile-crossfade-0')).toBe(true);
    expect(chipSelected(tree, 'profile-crossfade-4')).toBe(false);
  });

  it('fails loudly when the query has neither data, an error nor a pending load', () => {
    expect(() =>
      PlaybackSettingsPanelView({ ...viewProps, settings: undefined, onUpdate: vi.fn() }),
    ).toThrow(/neither loaded, failed nor is pending/);
  });

  it('uses switch rows without hint paragraphs on TV and keeps controls focusable while saving', () => {
    const onUpdate = vi.fn();
    const settings = { crossfade_enabled: true, crossfade_duration_sec: 4 };
    const tree = PlaybackSettingsPanelView({
      ...viewProps, settings, onUpdate, isTv: true, hideHeader: true,
    });

    expect(textContent(tree)).not.toContain(strings.profile.crossfadeHint);
    expect(textContent(tree)).not.toContain(strings.profile.djTransitionsHint);
    expect(byTestId(tree, 'profile-crossfade-0').props.hasTVPreferredFocus).toBe(true);
    expect(byTestId(tree, 'profile-crossfade-4').props.hasTVPreferredFocus).toBeUndefined();
    (byTestId(tree, 'profile-dj-transitions-toggle').props.onPress as () => void)();
    expect(onUpdate).toHaveBeenLastCalledWith({ dj_transitions_enabled: true });
    (byTestId(tree, 'profile-gapless-albums-toggle').props.onPress as () => void)();
    expect(onUpdate).toHaveBeenLastCalledWith({ gapless_albums_enabled: false });

    onUpdate.mockClear();
    const saving = PlaybackSettingsPanelView({
      ...viewProps, settings, onUpdate, isTv: true, saving: true,
    });
    expect(byTestId(saving, 'profile-crossfade-8').props.disabled).toBe(false);
    (byTestId(saving, 'profile-crossfade-8').props.onPress as () => void)();
    (byTestId(saving, 'profile-dj-transitions-toggle').props.onPress as () => void)();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('shows DJ transitions off by default and saves the toggle', () => {
    const onUpdate = vi.fn();
    const tree = PlaybackSettingsPanelView({
      settings: { crossfade_enabled: false, crossfade_duration_sec: 0 },
      isPending: false,
      isError: false,
      saving: false,
      savedNotice: false,
      saveError: null,
      onRetry: vi.fn(),
      onUpdate,
    });
    const toggle = byTestId(tree, 'profile-dj-transitions-toggle');
    expect(switchState(tree, 'profile-dj-transitions-toggle').checked).toBe(false);
    expect(toggle.props.accessibilityLabel).toBe(strings.profile.djTransitionsEnabled);
    pressSwitch(tree, 'profile-dj-transitions-toggle');
    expect(onUpdate).toHaveBeenCalledWith({ dj_transitions_enabled: true });
  });

  it('shows the gapless albums toggle on by default and saves its change', () => {
    const onUpdate = vi.fn();
    const props = {
      isPending: false,
      isError: false,
      saving: false,
      savedNotice: false,
      saveError: null,
      onRetry: vi.fn(),
      onUpdate,
    };
    const tree = PlaybackSettingsPanelView({
      ...props,
      settings: { crossfade_enabled: true, crossfade_duration_sec: 4 },
    });
    const toggle = byTestId(tree, 'profile-gapless-albums-toggle');
    expect(switchState(tree, 'profile-gapless-albums-toggle').checked).toBe(true);
    expect(toggle.props.accessibilityLabel).toBe(strings.profile.gaplessAlbumsEnabled);
    pressSwitch(tree, 'profile-gapless-albums-toggle');
    expect(onUpdate).toHaveBeenCalledWith({ gapless_albums_enabled: false });

    const offTree = PlaybackSettingsPanelView({
      ...props,
      settings: { crossfade_enabled: true, crossfade_duration_sec: 4, gapless_albums_enabled: false },
    });
    expect(switchState(offTree, 'profile-gapless-albums-toggle').checked).toBe(false);
  });

  it('shows retryable load error and assertive save errors', () => {
    const onRetry = vi.fn();
    const errTree = PlaybackSettingsPanelView({
      settings: undefined,
      isPending: false,
      isError: true,
      saving: false,
      savedNotice: false,
      saveError: null,
      onRetry,
      onUpdate: vi.fn(),
    });
    (byTestId(errTree, 'profile-playback-retry').props.onPress as () => void)();
    expect(onRetry).toHaveBeenCalledOnce();

    const saveErrTree = PlaybackSettingsPanelView({
      settings: { crossfade_enabled: true, crossfade_duration_sec: 6 },
      isPending: false,
      isError: false,
      saving: false,
      savedNotice: false,
      saveError: strings.profile.crossfadeSaveFailed,
      onRetry: vi.fn(),
      onUpdate: vi.fn(),
    });
    expect(byTestId(saveErrTree, 'profile-crossfade-save-error').props.accessibilityRole).toBe('alert');
  });

  it('omits the duplicate Playback group heading when hideHeader is enabled while keeping its controls', () => {
    const tree = PlaybackSettingsPanelView({
      settings: { crossfade_enabled: true, crossfade_duration_sec: 4, preferred_quality: 'high' },
      isPending: false,
      isError: false,
      saving: false,
      savedNotice: false,
      saveError: null,
      onRetry: vi.fn(),
      onUpdate: vi.fn(),
      hideHeader: true,
    });

    expect(byTestId(tree, 'profile-playback')).toBeDefined();
    expect(textContent(tree)).not.toContain(strings.profile.playbackTitle);
    expect(byTestId(tree, 'profile-crossfade-4')).toBeDefined();
    expect(byTestId(tree, 'profile-dj-transitions-toggle')).toBeDefined();
    // Audio quality is chosen only in the player's Klang sheet (the quality pill opens it).
    expect(queryByTestId(tree, 'profile-quality-high')).toBeNull();
    // listening activity moved to the Privacy section of Account & App
    expect(queryByTestId(tree, 'profile-share-activity-toggle')).toBeNull();
    // Equalizer & Effects lives in the Now Playing player (Klang pill), not in settings.
    expect(queryByTestId(tree, 'profile-open-audio-effects')).toBeNull();
  });
});

describe('PlaybackSettingsPanel (container)', () => {
  interface SaveOptions {
    mutationFn: (patch: PlaybackSettingsUpdate) => Promise<{ saved: PlaybackSettings; isStillCurrent: () => boolean }>;
    onSuccess: (result: { saved: PlaybackSettings; isStillCurrent: () => boolean }) => void;
  }

  function renderContainer(): SaveOptions {
    vi.clearAllMocks();
    mocks.useState.mockImplementation((initial: unknown) => [initial, vi.fn()]);
    mocks.useEffect.mockImplementation(() => undefined);
    let options: SaveOptions | undefined;
    mocks.useMutation.mockImplementation((value: SaveOptions) => {
      options = value;
      return { isPending: false, mutate: vi.fn() };
    });
    mocks.useQuery.mockReturnValue({ data: undefined, isPending: true, isError: false, refetch: vi.fn() });
    mocks.syncNativePlaybackSettings.mockResolvedValue(undefined);
    PlaybackSettingsPanel();
    return options!;
  }

  const saved: PlaybackSettings = { crossfade_enabled: true, crossfade_duration_sec: 6 };

  it('captures the session before the PATCH and applies the answer while it is current', async () => {
    const save = renderContainer();
    const isStillCurrent = () => true;
    mocks.captureSessionGuard.mockResolvedValueOnce(isStillCurrent);
    mocks.updatePlaybackSettings.mockResolvedValueOnce(saved);
    const result = await save.mutationFn({ crossfade_enabled: true });
    expect(result).toEqual({ saved, isStillCurrent });
    save.onSuccess(result);
    expect(mocks.setQueryData).toHaveBeenCalledExactlyOnceWith(['settings', 'https://music.example.test#7'], saved);
    expect(mocks.syncNativePlaybackSettings).toHaveBeenCalledExactlyOnceWith(saved, isStillCurrent);
  });

  it('never applies an answer that arrives after the account signed out or changed', () => {
    const save = renderContainer();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    save.onSuccess({ saved, isStillCurrent: () => false });
    expect(mocks.setQueryData).not.toHaveBeenCalled();
    expect(mocks.syncNativePlaybackSettings).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('signed out or changed'));
  });
});
