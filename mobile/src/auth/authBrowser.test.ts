import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GOOGLE_OAUTH_REDIRECT_SCHEME,
  nativeAuthBrowser,
  openGoogleAuthSession,
} from './authBrowser';

const mocks = vi.hoisted(() => ({
  os: 'android' as 'android' | 'ios',
  openURL: vi.fn(),
  nativeModules: {} as Record<string, unknown>,
}));

vi.mock('expo-secure-store', () => ({
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn(),
  deleteItemAsync: vi.fn(),
}));
vi.mock('react-native', () => ({
  Linking: { openURL: mocks.openURL },
  NativeModules: mocks.nativeModules,
  Platform: {
    get OS() {
      return mocks.os;
    },
  },
}));

const GOOGLE_URL = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=123&state=s';

describe('authBrowser bridge', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.os = 'android';
    delete mocks.nativeModules.LoggeRythmAuthBrowser;
    mocks.openURL.mockResolvedValue(undefined);
  });

  it('rejects non-Google authorization URLs before touching native modules', async () => {
    const openAuthSession = vi.fn();
    mocks.nativeModules.LoggeRythmAuthBrowser = { openAuthSession };

    await expect(openGoogleAuthSession('https://evil.example/o/oauth2/v2/auth'))
      .rejects.toThrow(/accounts\.google\.com/);
    expect(openAuthSession).not.toHaveBeenCalled();
  });

  it('fails loudly on Android when the native module is not linked', async () => {
    expect(() => nativeAuthBrowser()).toThrow(/not linked/);
    await expect(openGoogleAuthSession(GOOGLE_URL)).rejects.toThrow(/not linked/);
    expect(mocks.openURL).not.toHaveBeenCalled();
  });

  it('decodes every valid native Auth Tab / Custom Tab outcome on Android', async () => {
    const openAuthSession = vi.fn()
      .mockResolvedValueOnce({
        type: 'success',
        url: 'loggerythm://auth/google/callback?code=abc',
      })
      .mockResolvedValueOnce({ type: 'cancel' })
      .mockResolvedValueOnce({ type: 'opened-custom-tab' })
      .mockResolvedValueOnce({ type: 'opened-external' });
    mocks.nativeModules.LoggeRythmAuthBrowser = { openAuthSession };

    await expect(openGoogleAuthSession(GOOGLE_URL)).resolves.toEqual({
      type: 'success',
      url: 'loggerythm://auth/google/callback?code=abc',
    });
    await expect(openGoogleAuthSession(GOOGLE_URL)).resolves.toEqual({ type: 'cancel' });
    await expect(openGoogleAuthSession(GOOGLE_URL)).resolves.toEqual({ type: 'opened-custom-tab' });
    await expect(openGoogleAuthSession(GOOGLE_URL)).resolves.toEqual({ type: 'opened-external' });

    expect(openAuthSession).toHaveBeenCalledTimes(4);
    expect(openAuthSession).toHaveBeenCalledWith(GOOGLE_URL, GOOGLE_OAUTH_REDIRECT_SCHEME);
  });

  it('rejects malformed native outcomes loudly', async () => {
    const openAuthSession = vi.fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ type: 'success', url: '   ' })
      .mockResolvedValueOnce({ type: 'mystery' });
    mocks.nativeModules.LoggeRythmAuthBrowser = { openAuthSession };

    await expect(openGoogleAuthSession(GOOGLE_URL)).rejects.toThrow(/invalid outcome/);
    await expect(openGoogleAuthSession(GOOGLE_URL)).rejects.toThrow(/without a callback URL/);
    await expect(openGoogleAuthSession(GOOGLE_URL)).rejects.toThrow(/unknown outcome/);
  });

  it('opens the system browser via Linking on non-Android platforms', async () => {
    mocks.os = 'ios';
    expect(() => nativeAuthBrowser()).toThrow(/Android only/);

    await expect(openGoogleAuthSession(GOOGLE_URL)).resolves.toEqual({ type: 'opened-external' });
    expect(mocks.openURL).toHaveBeenCalledExactlyOnceWith(GOOGLE_URL);
  });
});
