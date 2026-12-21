import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlaybackSettings } from '../../api/types';
import { changeAutoplay } from './AutoplayPanel';

const mocks = vi.hoisted(() => ({
  captureSessionGuard: vi.fn(),
  updatePlaybackSettings: vi.fn(),
  setQueryData: vi.fn(),
  setQueriesData: vi.fn(),
  ensurePlayer: vi.fn(),
  setAutoRadioEnabled: vi.fn(),
  pruneUpcomingAutoRadioItems: vi.fn(),
  flush: vi.fn(),
  nativeAutoRadio: true,
}));

vi.mock('react-native', () => ({
  AccessibilityInfo: { announceForAccessibility: vi.fn() },
  Switch: 'Switch',
}));
vi.mock('../../api/client', () => ({
  captureSessionGuard: mocks.captureSessionGuard,
}));
vi.mock('../../auth/AuthContext', () => ({
  useAuth: () => ({ user: { id: 7 } }),
}));
vi.mock('../../config', () => ({
  getCurrentApiBase: () => 'https://music.example.test',
}));
vi.mock('../../data', () => ({
  musicCacheScope: (origin: string, userId: number) => `${origin}#${userId}`,
  musicQueryClient: {
    setQueryData: mocks.setQueryData,
    setQueriesData: mocks.setQueriesData,
  },
  musicRepository: {
    updatePlaybackSettings: mocks.updatePlaybackSettings,
  },
  queryKeys: {
    profile: { settings: (scope: string) => ['profile', 'settings', scope] },
  },
}));
vi.mock('../../localization', () => ({
  strings: {
    profile: {
      autoplayTitle: 'Autoplay',
      autoplaySubtitle: 'Subtitle',
      autoplayToggle: 'Toggle',
      autoplayEnabled: 'Enabled',
      autoplayDisabled: 'Disabled',
      autoplayFailed: 'Failed',
    },
  },
}));
vi.mock('../../player/controller', () => ({
  setAutoRadioEnabled: mocks.setAutoRadioEnabled,
  pruneUpcomingAutoRadioItems: mocks.pruneUpcomingAutoRadioItems,
}));
vi.mock('../../player/player', () => ({
  default: {
    flush: mocks.flush,
    isAutoRadioEnabled: () => mocks.nativeAutoRadio,
  },
  useAutoRadioEnabled: () => mocks.nativeAutoRadio,
  usePlayerIsSetup: () => true,
}));
vi.mock('../../player/setup', () => ({
  ensurePlayer: mocks.ensurePlayer,
}));
vi.mock('../../tv', () => ({
  useTvEnvironment: () => ({ isTv: false }),
}));
vi.mock('../ui', () => ({
  Surface: 'Surface',
}));
vi.mock('../library/InlineNotice', () => ({ InlineNotice: 'InlineNotice' }));
vi.mock('./ProfileGroup', () => ({ ProfileGroup: 'ProfileGroup' }));
vi.mock('./TvSettingsRow', () => ({ TvToggleRow: 'TvToggleRow' }));

const savedSettings = (autoRadio: boolean): PlaybackSettings => ({
  crossfade_enabled: false,
  crossfade_duration_sec: 5,
  auto_radio_enabled: autoRadio,
});

describe('changeAutoplay (account-synced)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.nativeAutoRadio = true;
    mocks.captureSessionGuard.mockResolvedValue(() => true);
    mocks.ensurePlayer.mockResolvedValue(undefined);
    mocks.flush.mockResolvedValue(undefined);
    mocks.pruneUpcomingAutoRadioItems.mockResolvedValue(0);
    mocks.setAutoRadioEnabled.mockImplementation((enabled: boolean) => {
      mocks.nativeAutoRadio = enabled;
    });
  });

  it('persists to /api/me/settings, updates cache, pushes to native, and prunes unplayed Auto-Radio items when disabled', async () => {
    const saved = savedSettings(false);
    mocks.updatePlaybackSettings.mockResolvedValueOnce(saved);

    await changeAutoplay(false, { scope: 'https://music.example.test#7' });

    expect(mocks.updatePlaybackSettings).toHaveBeenCalledExactlyOnceWith({ auto_radio_enabled: false });
    expect(mocks.setQueryData).toHaveBeenCalledExactlyOnceWith(
      ['profile', 'settings', 'https://music.example.test#7'],
      saved,
    );
    expect(mocks.ensurePlayer).toHaveBeenCalledOnce();
    expect(mocks.setAutoRadioEnabled).toHaveBeenCalledExactlyOnceWith(false);
    expect(mocks.flush).toHaveBeenCalledOnce();
    expect(mocks.pruneUpcomingAutoRadioItems).toHaveBeenCalledOnce();
  });

  it('does not prune when enabling Autoplay and updates cached settings queries when no explicit scope is passed', async () => {
    mocks.nativeAutoRadio = false;
    const saved = savedSettings(true);
    mocks.updatePlaybackSettings.mockResolvedValueOnce(saved);

    await changeAutoplay(true);

    expect(mocks.updatePlaybackSettings).toHaveBeenCalledExactlyOnceWith({ auto_radio_enabled: true });
    expect(mocks.setQueriesData).toHaveBeenCalledOnce();
    expect(mocks.setAutoRadioEnabled).toHaveBeenCalledExactlyOnceWith(true);
    expect(mocks.pruneUpcomingAutoRadioItems).not.toHaveBeenCalled();
  });

  it('fails loudly when the server rejects the update without mutating the native player', async () => {
    mocks.updatePlaybackSettings.mockRejectedValueOnce(new Error('HTTP 503'));

    await expect(changeAutoplay(false)).rejects.toThrow('HTTP 503');
    expect(mocks.setAutoRadioEnabled).not.toHaveBeenCalled();
    expect(mocks.pruneUpcomingAutoRadioItems).not.toHaveBeenCalled();
  });

  it('never applies a stale answer after the account signed out or switched', async () => {
    let stillCurrent = true;
    mocks.captureSessionGuard.mockResolvedValueOnce(() => stillCurrent);
    mocks.updatePlaybackSettings.mockImplementationOnce(async () => {
      stillCurrent = false;
      return savedSettings(false);
    });

    await expect(changeAutoplay(false)).rejects.toThrow(/signed out or changed/);
    expect(mocks.setQueryData).not.toHaveBeenCalled();
    expect(mocks.setAutoRadioEnabled).not.toHaveBeenCalled();
  });
});
