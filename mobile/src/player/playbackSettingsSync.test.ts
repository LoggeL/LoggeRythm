import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlaybackSettings } from '../api/types';
import {
  applyNativeDiagnosticsConsent,
  hydrateAccountPlaybackSettings,
  resetNativePlaybackSettings,
  syncNativePlaybackSettings,
} from './playbackSettingsSync';
import {
  getAudioQualityPreference,
  resetAudioQualityPreference,
} from './qualityPreference';

const mocks = vi.hoisted(() => ({
  fetchQuery: vi.fn(),
  isNativeMethodAvailable: vi.fn(),
  setCrossfadeConfig: vi.fn(),
  setDjTransitionsEnabled: vi.fn(),
  setGaplessAlbumsEnabled: vi.fn(),
  setDiagnosticsConsent: vi.fn(),
  requestDiagnosticsUpload: vi.fn(),
  playerIsSetup: vi.fn(),
  playerAutoRadio: true,
  setAutoRadioEnabled: vi.fn(),
  isAutoRadioEnabled: vi.fn(),
  playerFlush: vi.fn(),
}));

vi.mock('../data', () => ({
  musicQueryClient: { fetchQuery: mocks.fetchQuery },
  musicQueries: {
    playbackSettings: (scope: string) => ({ queryKey: ['profile', 'settings', scope] }),
  },
}));
vi.mock('./nativeAudioCraft', () => ({
  isNativeMethodAvailable: mocks.isNativeMethodAvailable,
  setCrossfadeConfig: mocks.setCrossfadeConfig,
  setDjTransitionsEnabled: mocks.setDjTransitionsEnabled,
  setGaplessAlbumsEnabled: mocks.setGaplessAlbumsEnabled,
  setDiagnosticsConsent: mocks.setDiagnosticsConsent,
}));
vi.mock('../diagnostics/diagnosticsRuntime', () => ({
  requestDiagnosticsUpload: mocks.requestDiagnosticsUpload,
}));
vi.mock('./player', () => ({
  default: {
    getSnapshot: () => ({ isSetup: mocks.playerIsSetup() }),
    setAutoRadioEnabled: mocks.setAutoRadioEnabled,
    isAutoRadioEnabled: mocks.isAutoRadioEnabled,
    flush: mocks.playerFlush,
  },
}));

const sampleSettings: PlaybackSettings = {
  crossfade_enabled: true,
  crossfade_duration_sec: 6,
  preferred_quality: 'lossless',
  share_listening_activity: true,
  dj_transitions_enabled: true,
};

describe('playbackSettingsSync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAudioQualityPreference();
    mocks.isNativeMethodAvailable.mockReturnValue(true);
    mocks.setCrossfadeConfig.mockResolvedValue({ enabled: true, durationSec: 6 });
    mocks.setDjTransitionsEnabled.mockImplementation((enabled: boolean) => Promise.resolve(enabled));
    mocks.setGaplessAlbumsEnabled.mockImplementation((enabled: boolean) => Promise.resolve(enabled));
    mocks.setDiagnosticsConsent.mockImplementation((consent: unknown) => Promise.resolve(consent));
    mocks.playerIsSetup.mockReturnValue(true);
    mocks.playerAutoRadio = true;
    mocks.setAutoRadioEnabled.mockImplementation((enabled: boolean) => {
      mocks.playerAutoRadio = enabled;
    });
    mocks.isAutoRadioEnabled.mockImplementation(() => mocks.playerAutoRadio);
    mocks.playerFlush.mockResolvedValue(undefined);
  });

  it('pushes the account diagnostics consent to native and uploads when any is on', async () => {
    await syncNativePlaybackSettings({
      ...sampleSettings,
      privacy: {
        share_listening_activity: true,
        diagnostics_transitions: false,
        diagnostics_audio_performance: true,
        diagnostics_include_tracks: true,
      },
    });
    expect(mocks.setDiagnosticsConsent).toHaveBeenCalledExactlyOnceWith({
      transitions: false,
      audioPerformance: true,
      includeTracks: true,
    });
    expect(mocks.requestDiagnosticsUpload).toHaveBeenCalledExactlyOnceWith('settings-sync');
  });

  it('treats a server without privacy as diagnostics unsupported: all off, no upload', async () => {
    await syncNativePlaybackSettings(sampleSettings);
    expect(mocks.setDiagnosticsConsent).toHaveBeenCalledExactlyOnceWith({
      transitions: false,
      audioPerformance: false,
      includeTracks: false,
    });
    expect(mocks.requestDiagnosticsUpload).not.toHaveBeenCalled();
  });

  it('applies the diagnostics consent even when the engine settings fail (no media service)', async () => {
    mocks.setCrossfadeConfig.mockRejectedValueOnce(new Error('player-service-unavailable'));
    await expect(
      syncNativePlaybackSettings({
        ...sampleSettings,
        privacy: {
          share_listening_activity: true,
          diagnostics_transitions: true,
          diagnostics_audio_performance: false,
          diagnostics_include_tracks: false,
        },
      }),
    ).rejects.toThrow('crossfade: player-service-unavailable');
    expect(mocks.setDiagnosticsConsent).toHaveBeenCalledOnce();
    expect(mocks.setDjTransitionsEnabled).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('applies crossfade and DJ transitions even when the diagnostics consent fails', async () => {
    mocks.setDiagnosticsConsent.mockRejectedValueOnce(new Error('consent.json cannot be written'));
    await expect(syncNativePlaybackSettings(sampleSettings)).rejects.toThrow(
      'Failed to apply native playback settings (diagnostics consent: consent.json cannot be written)',
    );
    expect(mocks.setCrossfadeConfig).toHaveBeenCalledExactlyOnceWith(true, 6);
    expect(mocks.setDjTransitionsEnabled).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('names every part that failed', async () => {
    mocks.setDiagnosticsConsent.mockRejectedValueOnce(new Error('consent broken'));
    mocks.setDjTransitionsEnabled.mockRejectedValueOnce(new Error('dj broken'));
    await expect(syncNativePlaybackSettings(sampleSettings)).rejects.toThrow(
      'diagnostics consent: consent broken; DJ transitions: dj broken',
    );
    expect(mocks.setCrossfadeConfig).toHaveBeenCalledOnce();
  });

  it('applies nothing when the account left before the settings arrived', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await syncNativePlaybackSettings(sampleSettings, () => false);
    expect(getAudioQualityPreference()).toBe('high');
    expect(mocks.setDiagnosticsConsent).not.toHaveBeenCalled();
    expect(mocks.setCrossfadeConfig).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('signed out or changed'));
  });

  it('pushes only the diagnostics consent for a privacy change and propagates its failure', async () => {
    const privacy = {
      share_listening_activity: false,
      diagnostics_transitions: true,
      diagnostics_audio_performance: false,
      diagnostics_include_tracks: false,
    };
    await applyNativeDiagnosticsConsent({ ...sampleSettings, privacy });
    expect(mocks.setDiagnosticsConsent).toHaveBeenCalledExactlyOnceWith({
      transitions: true,
      audioPerformance: false,
      includeTracks: false,
    });
    expect(mocks.requestDiagnosticsUpload).toHaveBeenCalledExactlyOnceWith('settings-sync');
    expect(mocks.setCrossfadeConfig).not.toHaveBeenCalled();

    mocks.setDiagnosticsConsent.mockRejectedValueOnce(new Error('consent.json cannot be written'));
    await expect(applyNativeDiagnosticsConsent({ ...sampleSettings, privacy })).rejects.toThrow(
      'consent.json cannot be written',
    );
  });

  it('does not push a departed account\'s consent', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await applyNativeDiagnosticsConsent(sampleSettings, () => false);
    expect(mocks.setDiagnosticsConsent).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('diagnostics consent'));
  });

  it('hydrates preferred_quality and native crossfade once per approved session', async () => {
    mocks.fetchQuery.mockResolvedValueOnce(sampleSettings);

    await hydrateAccountPlaybackSettings('https://music.test::user:7');

    expect(mocks.fetchQuery).toHaveBeenCalledWith({
      queryKey: ['profile', 'settings', 'https://music.test::user:7'],
    });
    expect(getAudioQualityPreference()).toBe('lossless');
    expect(mocks.setCrossfadeConfig).toHaveBeenCalledExactlyOnceWith(true, 6);
    expect(mocks.setDjTransitionsEnabled).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('treats a server without the DJ field as DJ transitions off', async () => {
    await syncNativePlaybackSettings({ crossfade_enabled: false, crossfade_duration_sec: 0 });
    expect(mocks.setDjTransitionsEnabled).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('pushes the gapless albums setting, its default (on) when the server predates it', async () => {
    await syncNativePlaybackSettings({ ...sampleSettings, gapless_albums_enabled: false });
    expect(mocks.setGaplessAlbumsEnabled).toHaveBeenCalledExactlyOnceWith(false);
    mocks.setGaplessAlbumsEnabled.mockClear();
    await syncNativePlaybackSettings({ crossfade_enabled: false, crossfade_duration_sec: 0 });
    expect(mocks.setGaplessAlbumsEnabled).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('names a failed gapless albums push', async () => {
    mocks.setGaplessAlbumsEnabled.mockRejectedValueOnce(new Error('no service'));
    await expect(syncNativePlaybackSettings(sampleSettings)).rejects.toThrow(/gapless albums: no service/);
    expect(mocks.setCrossfadeConfig).toHaveBeenCalledExactlyOnceWith(true, 6);
  });

  it('pushes auto_radio_enabled to the native player, defaulting to on when absent', async () => {
    await syncNativePlaybackSettings({ ...sampleSettings, auto_radio_enabled: false });
    expect(mocks.setAutoRadioEnabled).toHaveBeenCalledExactlyOnceWith(false);
    expect(mocks.playerFlush).toHaveBeenCalledOnce();

    mocks.setAutoRadioEnabled.mockClear();
    mocks.playerFlush.mockClear();
    await syncNativePlaybackSettings({ crossfade_enabled: false, crossfade_duration_sec: 0 });
    expect(mocks.setAutoRadioEnabled).toHaveBeenCalledExactlyOnceWith(true);
    expect(mocks.playerFlush).toHaveBeenCalledOnce();
  });

  it('names a failed auto radio push', async () => {
    mocks.playerFlush.mockRejectedValueOnce(new Error('player flush failed'));
    await expect(syncNativePlaybackSettings(sampleSettings)).rejects.toThrow(
      /auto radio: player flush failed/,
    );
  });

  it('skips applying hydrated settings if the session is no longer current', async () => {
    mocks.fetchQuery.mockResolvedValueOnce(sampleSettings);

    await hydrateAccountPlaybackSettings('https://music.test::user:7', () => false);

    expect(getAudioQualityPreference()).toBe('high');
    expect(mocks.setCrossfadeConfig).not.toHaveBeenCalled();
  });

  it('resets both quality preference and native crossfade config on sign-out', async () => {
    await syncNativePlaybackSettings(sampleSettings);
    expect(getAudioQualityPreference()).toBe('lossless');
    mocks.setCrossfadeConfig.mockClear();
    mocks.setDjTransitionsEnabled.mockClear();
    mocks.setGaplessAlbumsEnabled.mockClear();
    mocks.setAutoRadioEnabled.mockClear();

    resetNativePlaybackSettings();
    mocks.setDiagnosticsConsent.mockClear();
    await vi.waitFor(() => {
      expect(mocks.setCrossfadeConfig).toHaveBeenCalledExactlyOnceWith(false, 0);
      expect(mocks.setDjTransitionsEnabled).toHaveBeenCalledExactlyOnceWith(false);
      expect(mocks.setGaplessAlbumsEnabled).toHaveBeenCalledExactlyOnceWith(true);
      expect(mocks.setAutoRadioEnabled).toHaveBeenCalledExactlyOnceWith(true);
      expect(mocks.setDiagnosticsConsent).toHaveBeenCalledExactlyOnceWith({
        transitions: false,
        audioPerformance: false,
        includeTracks: false,
      });
    });
    expect(getAudioQualityPreference()).toBe('high');
  });
});

describe('playbackSettingsSync sign-out without a media service', () => {
  it('still resets the diagnostics consent when the crossfade reset fails', async () => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.isNativeMethodAvailable.mockReturnValue(true);
    mocks.setCrossfadeConfig.mockRejectedValueOnce(new Error('player-service-unavailable'));
    mocks.setDiagnosticsConsent.mockResolvedValue({});
    resetNativePlaybackSettings();
    await vi.waitFor(() => {
      expect(mocks.setDiagnosticsConsent).toHaveBeenCalledExactlyOnceWith({
        transitions: false,
        audioPerformance: false,
        includeTracks: false,
      });
    });
  });
});
