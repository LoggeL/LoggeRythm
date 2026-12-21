import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import {
  ServerCompatibilityCheckError,
  UnsupportedServerError,
} from '../api/compatibility';
import { colors } from '../theme';
import { mount } from '../test/mount';
import { byType, flatStyle, queryByTestId as byTestID, textContent } from '../test/render';
import ConnectivityBanner, {
  ConnectivityBannerView,
  isTransientOfflineError,
  OFFLINE_RECHECK_MS,
} from './ConnectivityBanner';

const mocks = vi.hoisted(() => ({
  offlineMode: false,
  refreshUser: vi.fn(async () => ({ id: 1 })),
  connectivity: { status: 'unknown' as 'unknown' | 'online' | 'offline', showRecovery: false },
  reducedMotion: false,
  appIsActive: true,
  refetchQueries: vi.fn(async (_filters: { type: string; predicate: (query: unknown) => boolean }) => undefined),
  setValue: vi.fn(),
  timing: vi.fn((_value: unknown, _config: unknown) => ({
    start: vi.fn((cb?: (result: { finished: boolean }) => void) => cb?.({ finished: true })),
    stop: vi.fn(),
  })),
}));

vi.mock('expo-secure-store', () => ({
  getItemAsync: vi.fn(async () => null),
  setItemAsync: vi.fn(async () => undefined),
  deleteItemAsync: vi.fn(async () => undefined),
}));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => undefined),
    removeItem: vi.fn(async () => undefined),
  },
}));
vi.mock('react-native', () => ({
  Animated: {
    Value: class {
      setValue = mocks.setValue;
      interpolate(config: unknown) {
        return { interpolate: config };
      }
    },
    View: 'Animated.View',
    timing: mocks.timing,
  },
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  View: 'View',
}));
vi.mock('../connectivity/store', () => ({
  getConnectivitySnapshot: () => mocks.connectivity,
  subscribeConnectivity: () => () => undefined,
}));
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 24, right: 0, bottom: 0, left: 0 }),
}));
vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({ offlineMode: mocks.offlineMode, refreshUser: mocks.refreshUser }),
}));
vi.mock('@tanstack/react-query', () => {
  const client = { refetchQueries: mocks.refetchQueries };
  return { useQueryClient: () => client };
});
vi.mock('../hooks/useAppIsActive', () => ({ useAppIsActive: () => mocks.appIsActive }));
vi.mock('../hooks/useReducedMotion', () => ({
  useReducedMotion: () => mocks.reducedMotion,
}));
vi.mock('../localization', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../localization')>()),
  strings: {
    common: {
      retrying: 'Retrying…',
    },
    shell: {
      offlineTitle: 'Offline',
      offlineBody: 'Only downloads are available.',
      backOnlineTitle: 'Back online',
      backOnlineBody: 'Online content is available again.',
      revalidationFailedTitle: 'Could not verify session',
      revalidationFailedBody: 'Your online session could not be verified. Please try again.',
      revalidationRetry: 'Check again',
    },
  },
}));

beforeEach(() => {
  mocks.offlineMode = false;
  mocks.refreshUser = vi.fn(async () => ({ id: 1 }));
  mocks.connectivity = { status: 'unknown', showRecovery: false };
  mocks.reducedMotion = false;
  mocks.appIsActive = true;
  vi.clearAllMocks();
});

describe('ConnectivityBannerView', () => {
  it('announces the persistent offline state assertively without private diagnostics', () => {
    const rendered = ConnectivityBannerView({ kind: 'offline', topInset: 24 });
    expect(byTestID(rendered, 'connectivity-offline')?.props).toMatchObject({
      accessibilityRole: 'alert',
      accessibilityLiveRegion: 'assertive',
      accessibilityLabel: 'Offline. Only downloads are available.',
    });
    expect(JSON.stringify(rendered)).not.toContain('https://');
    expect(textContent(rendered)).toEqual(
      expect.arrayContaining(['Offline', 'Only downloads are available.']),
    );
  });

  it('uses the status tokens and keeps clear of the status bar', () => {
    const offline = byTestID(ConnectivityBannerView({ kind: 'offline', topInset: 24 }), 'connectivity-offline');
    const restored = byTestID(ConnectivityBannerView({ kind: 'restored' }), 'connectivity-restored');

    expect(flatStyle(offline?.props.style)).toMatchObject({
      backgroundColor: colors.warningSubtle,
      paddingTop: 24,
    });
    expect(flatStyle(restored?.props.style)).toMatchObject({
      backgroundColor: colors.successSubtle,
      paddingTop: 8,
    });
  });

  it('announces restored connectivity politely as a transient status', () => {
    const rendered = ConnectivityBannerView({ kind: 'restored' });
    expect(byTestID(rendered, 'connectivity-restored')?.props).toMatchObject({
      accessibilityRole: 'text',
      accessibilityLiveRegion: 'polite',
      accessibilityLabel: 'Back online. Online content is available again.',
    });
  });

  it('renders a distinct loud error alert with a Retry action when session revalidation fails', () => {
    const onRetry = vi.fn();
    const rendered = ConnectivityBannerView({
      kind: 'error',
      topInset: 24,
      message: 'Server version is unsupported.',
      onRetry,
    });
    const alert = byTestID(rendered, 'connectivity-revalidation-error');
    expect(alert?.props).toMatchObject({
      accessibilityRole: 'alert',
      accessibilityLiveRegion: 'assertive',
    });
    expect(flatStyle(alert?.props.style).backgroundColor).toBe(colors.dangerSubtle);
    const retry = byTestID(rendered, 'connectivity-revalidation-retry');
    expect(retry?.props.accessibilityRole).toBe('button');
    (retry?.props.onPress as () => void)();
    expect(onRetry).toHaveBeenCalledOnce();
  });
});

describe('isTransientOfflineError', () => {
  it('treats transport/5xx/compatibility-check errors as transient offline and surfaces real errors loudly', () => {
    expect(isTransientOfflineError(new ApiError(0, '', 'Network failed'))).toBe(true);
    expect(isTransientOfflineError(new ApiError(503, '', 'Unavailable'))).toBe(true);
    expect(isTransientOfflineError(new ServerCompatibilityCheckError('Server unreachable', 0))).toBe(true);

    expect(isTransientOfflineError(new UnsupportedServerError(['v1']))).toBe(false);
    expect(isTransientOfflineError(new ApiError(403, '', 'Forbidden'))).toBe(false);
    expect(isTransientOfflineError(new Error('Account drift'))).toBe(false);
  });
});

describe('ConnectivityBanner overlay & loud revalidation failures', () => {
  it('takes its own space while offline, so no title or back button is covered', () => {
    mocks.connectivity = { status: 'offline', showRecovery: false };
    const screen = mount(<ConnectivityBanner />);
    expect(byTestID(screen.tree, 'connectivity-offline')).not.toBeNull();
    expect(flatStyle(byType(screen.tree, 'Animated.View')[0].props.style).position).toBeUndefined();
  });

  it('floats the brief recovery notice over the page so the layout never jumps', () => {
    mocks.connectivity = { status: 'online', showRecovery: true };
    const screen = mount(<ConnectivityBanner />);
    expect(byTestID(screen.tree, 'connectivity-restored')).not.toBeNull();
    expect(flatStyle(byType(screen.tree, 'Animated.View')[0].props.style)).toMatchObject({
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
    });
    expect(mocks.timing).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ toValue: 1, useNativeDriver: true }),
    );
  });

  it('reports a failed session check loudly instead of swallowing it, and checks again on request', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failure = new UnsupportedServerError(['v1']);
    mocks.offlineMode = true;
    mocks.connectivity = { status: 'online', showRecovery: false };
    mocks.refreshUser.mockRejectedValueOnce(failure);

    const screen = mount(<ConnectivityBanner />);
    await screen.settle();
    expect(errorSpy).toHaveBeenCalledWith(
      '[LoggeRythm] offline-mode session revalidation failed:',
      failure,
    );
    expect(textContent(byTestID(screen.tree, 'connectivity-revalidation-error'))).toContain(failure.message);

    (byTestID(screen.tree, 'connectivity-revalidation-retry')?.props.onPress as () => void)();
    await screen.settle();
    expect(mocks.refreshUser).toHaveBeenCalledTimes(2);
    expect(byTestID(screen.tree, 'connectivity-revalidation-error')).toBeNull();
    errorSpy.mockRestore();
  });

  it('stays offline without an error while the server is still unreachable', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mocks.offlineMode = true;
    mocks.connectivity = { status: 'online', showRecovery: false };
    mocks.refreshUser.mockRejectedValueOnce(new ApiError(503, '', 'Unavailable'));
    const screen = mount(<ConnectivityBanner />);
    await screen.settle();
    expect(byTestID(screen.tree, 'connectivity-offline')).not.toBeNull();
    expect(byTestID(screen.tree, 'connectivity-revalidation-error')).toBeNull();
    expect(warnSpy).toHaveBeenCalledOnce();
    warnSpy.mockRestore();
  });

  it('keeps asking for a server that was away at the start, then reloads what had failed', async () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      mocks.offlineMode = true;
      mocks.connectivity = { status: 'online', showRecovery: false };
      mocks.refreshUser.mockRejectedValueOnce(new ApiError(503, '', 'Unavailable'));
      const screen = mount(<ConnectivityBanner />);
      await vi.advanceTimersByTimeAsync(0);
      expect(mocks.refreshUser).toHaveBeenCalledTimes(1);
      expect(mocks.refetchQueries).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(OFFLINE_RECHECK_MS);
      expect(mocks.refreshUser).toHaveBeenCalledTimes(2);
      expect(mocks.refetchQueries).toHaveBeenCalledOnce();
      const { type, predicate } = mocks.refetchQueries.mock.calls[0][0];
      expect(type).toBe('active');
      expect(predicate({ state: { error: new Error('offline') } })).toBe(true);
      expect(predicate({ state: { error: null } })).toBe(false);
      screen.unmount();
    } finally {
      warnSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('does not ask in the background', async () => {
    vi.useFakeTimers();
    try {
      mocks.offlineMode = true;
      mocks.appIsActive = false;
      mocks.connectivity = { status: 'online', showRecovery: false };
      const screen = mount(<ConnectivityBanner />);
      await vi.advanceTimersByTimeAsync(OFFLINE_RECHECK_MS * 3);
      expect(mocks.refreshUser).not.toHaveBeenCalled();
      screen.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reloads failed sections when the phone itself is back online', () => {
    mocks.connectivity = { status: 'online', showRecovery: true };
    mount(<ConnectivityBanner />);
    expect(mocks.refetchQueries).toHaveBeenCalledOnce();
  });
});
