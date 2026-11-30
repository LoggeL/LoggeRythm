import { beforeEach, describe, expect, it, vi } from 'vitest';
import GoogleLinkCallbackHost, { revealAccountSettings } from './GoogleLinkCallbackHost';

const mocks = vi.hoisted(() => ({
  useEffect: vi.fn(),
  getInitialURL: vi.fn(),
  addEventListener: vi.fn(),
  removeSubscription: vi.fn(),
  handleGoogleLinkCallback: vi.fn(),
  resetGoogleLinkStatus: vi.fn(),
  completeGoogleLink: vi.fn(),
  isGoogleCallbackHandled: vi.fn(),
  navigation: {
    isReady: vi.fn(),
    getCurrentRoute: vi.fn(),
    navigate: vi.fn(),
    addListener: vi.fn(),
  },
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return { ...actual, default: actual, useEffect: mocks.useEffect };
});
vi.mock('react-native', () => ({
  Linking: { getInitialURL: mocks.getInitialURL, addEventListener: mocks.addEventListener },
}));
vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({ completeGoogleLink: mocks.completeGoogleLink }),
}));
vi.mock('../auth/googleLink', () => ({
  handleGoogleLinkCallback: mocks.handleGoogleLinkCallback,
  resetGoogleLinkStatus: mocks.resetGoogleLinkStatus,
}));
vi.mock('../auth/googleOAuth', () => ({
  isGoogleCallbackHandled: mocks.isGoogleCallbackHandled,
}));
vi.mock('../config', () => ({ getCurrentApiBase: () => 'https://music.example.test' }));
vi.mock('../navigation/rootNavigation', () => ({ rootNavigation: mocks.navigation }));

function flush() {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function mount() {
  expect(GoogleLinkCallbackHost()).toBeNull();
  const [callbackEffect, resetEffect] = mocks.useEffect.mock.calls.map(
    (call) => call[0] as () => (() => void) | void,
  );
  const cleanup = callbackEffect();
  const listener = mocks.addEventListener.mock.calls[0]?.[1] as (event: { url: string }) => void;
  return { cleanup, listener, resetCleanup: resetEffect() };
}

describe('GoogleLinkCallbackHost', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getInitialURL.mockResolvedValue(null);
    mocks.isGoogleCallbackHandled.mockReturnValue(false);
    mocks.addEventListener.mockReturnValue({ remove: mocks.removeSubscription });
    mocks.handleGoogleLinkCallback.mockResolvedValue('not-linking');
    mocks.navigation.isReady.mockReturnValue(true);
    mocks.navigation.getCurrentRoute.mockReturnValue({ name: 'Home' });
    mocks.navigation.addListener.mockReturnValue(vi.fn());
  });

  it('handles the launch link (app restarted during the browser) and later url events', async () => {
    mocks.getInitialURL.mockResolvedValueOnce('loggerythm://auth/google/callback?code=cold');
    mocks.handleGoogleLinkCallback.mockResolvedValueOnce('handled');
    const { cleanup, listener } = mount();
    await flush();

    expect(mocks.handleGoogleLinkCallback).toHaveBeenCalledExactlyOnceWith(
      'loggerythm://auth/google/callback?code=cold',
      expect.objectContaining({ completeGoogleLink: mocks.completeGoogleLink }),
    );
    const deps = mocks.handleGoogleLinkCallback.mock.calls[0]?.[1] as { sessionApiBase: () => string };
    expect(deps.sessionApiBase()).toBe('https://music.example.test');
    // The result is shown where the link was started.
    expect(mocks.navigation.navigate).toHaveBeenCalledExactlyOnceWith('AccountAppSettings');

    listener({ url: 'loggerythm://auth/google/callback?code=warm' });
    await flush();
    expect(mocks.handleGoogleLinkCallback).toHaveBeenLastCalledWith(
      'loggerythm://auth/google/callback?code=warm',
      expect.anything(),
    );
    // not-linking (e.g. a sign-in callback) never navigates.
    expect(mocks.navigation.navigate).toHaveBeenCalledOnce();

    if (typeof cleanup === 'function') cleanup();
    expect(mocks.removeSubscription).toHaveBeenCalledOnce();
  });

  it('ignores a launch callback an earlier mount already handled', async () => {
    mocks.getInitialURL.mockResolvedValueOnce('loggerythm://auth/google/callback?code=cold');
    mocks.isGoogleCallbackHandled.mockReturnValueOnce(true);
    mount();
    await flush();
    expect(mocks.isGoogleCallbackHandled).toHaveBeenCalledWith(
      'loggerythm://auth/google/callback?code=cold',
    );
    expect(mocks.handleGoogleLinkCallback).not.toHaveBeenCalled();
    expect(mocks.navigation.navigate).not.toHaveBeenCalled();
  });

  it('resets the shown link result when the signed-in app unmounts', () => {
    const { resetCleanup } = mount();
    expect(mocks.resetGoogleLinkStatus).not.toHaveBeenCalled();
    if (typeof resetCleanup === 'function') resetCleanup();
    expect(mocks.resetGoogleLinkStatus).toHaveBeenCalledOnce();
  });

  it('logs a launch-link read failure instead of hiding it', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.getInitialURL.mockRejectedValueOnce(new Error('intent unavailable'));
    mount();
    await flush();
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('launch link'),
      expect.any(Error),
    );
    expect(mocks.handleGoogleLinkCallback).not.toHaveBeenCalled();
    error.mockRestore();
  });
});

describe('revealAccountSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('navigates now, stays put when already there, or waits for the navigator', () => {
    mocks.navigation.isReady.mockReturnValue(true);
    mocks.navigation.getCurrentRoute.mockReturnValue({ name: 'AccountAppSettings' });
    revealAccountSettings();
    expect(mocks.navigation.navigate).not.toHaveBeenCalled();

    mocks.navigation.isReady.mockReturnValue(false);
    const unsubscribe = vi.fn();
    mocks.navigation.addListener.mockReturnValue(unsubscribe);
    mocks.navigation.getCurrentRoute.mockReturnValue({ name: 'Home' });
    expect(revealAccountSettings()).toBe(unsubscribe);
    expect(mocks.navigation.navigate).not.toHaveBeenCalled();
    const [event, onReady] = mocks.navigation.addListener.mock.calls[0] as [string, () => void];
    expect(event).toBe('ready');
    onReady();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(mocks.navigation.navigate).toHaveBeenCalledExactlyOnceWith('AccountAppSettings');
  });
});
