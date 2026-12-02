import { beforeEach, describe, expect, it, vi } from 'vitest';

const nativeModule: Record<string, unknown> = {};

vi.mock('react-native', () => ({
  NativeModules: {
    get LoggeRythmPlayer() {
      return nativeModule;
    },
  },
  NativeEventEmitter: class {},
}));

function resetNative(methods: Record<string, unknown>) {
  for (const key of Object.keys(nativeModule)) delete nativeModule[key];
  Object.assign(nativeModule, methods);
}

describe('auto-resume on headphones bridge', () => {
  beforeEach(() => resetNative({}));

  it('reads and writes the device-local switch through the native module', async () => {
    const getAutoResumeOnHeadphones = vi.fn().mockResolvedValue(false);
    const setAutoResumeOnHeadphones = vi.fn().mockResolvedValue(true);
    resetNative({ getAutoResumeOnHeadphones, setAutoResumeOnHeadphones });
    const craft = await import('./nativeAudioCraft');
    expect(craft.isAutoResumeOnHeadphonesAvailable()).toBe(true);
    await expect(craft.getAutoResumeOnHeadphones()).resolves.toBe(false);
    await expect(craft.setAutoResumeOnHeadphones(true)).resolves.toBe(true);
    expect(setAutoResumeOnHeadphones).toHaveBeenCalledWith(true);
  });

  it('fails loudly when the native module is missing or answers wrongly', async () => {
    const craft = await import('./nativeAudioCraft');
    expect(craft.isAutoResumeOnHeadphonesAvailable()).toBe(false);
    await expect(craft.getAutoResumeOnHeadphones()).rejects.toThrow(
      'NativeModules.LoggeRythmPlayer.getAutoResumeOnHeadphones is not available',
    );
    resetNative({
      getAutoResumeOnHeadphones: vi.fn().mockResolvedValue('yes'),
      setAutoResumeOnHeadphones: vi.fn().mockResolvedValue(false),
    });
    await expect(craft.getAutoResumeOnHeadphones()).rejects.toThrow(/instead of a boolean/);
    await expect(craft.setAutoResumeOnHeadphones(true)).rejects.toThrow(/kept auto-resume on headphones off/);
  });

  it('pushes the playback context and checks what native stored', async () => {
    const setAutoResumePlaybackContext = vi.fn(
      (remoteConnect: boolean, partyGuest: boolean, privateSession: boolean) =>
        Promise.resolve({ remoteConnect, partyGuest, privateSession }),
    );
    resetNative({ setAutoResumePlaybackContext });
    const craft = await import('./nativeAudioCraft');
    const context = { remoteConnect: true, partyGuest: false, privateSession: true };
    await expect(craft.setAutoResumePlaybackContext(context)).resolves.toEqual(context);
    expect(setAutoResumePlaybackContext).toHaveBeenCalledWith(true, false, true);
    resetNative({ setAutoResumePlaybackContext: vi.fn().mockResolvedValue(null) });
    await expect(craft.setAutoResumePlaybackContext(context)).rejects.toThrow(/context mismatch/);
  });
});
