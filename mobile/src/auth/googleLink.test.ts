import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/error';
import type { User } from '../api/types';
import { strings } from '../localization';
import {
  getGoogleLinkStatus,
  handleGoogleLinkCallback,
  resetGoogleLinkStatus,
  startGoogleLinkFlow,
  subscribeGoogleLinkStatus,
} from './googleLink';
import { isGoogleCallbackHandled, PENDING_GOOGLE_OAUTH_KEY } from './googleOAuth';

const mocks = vi.hoisted(() => {
  const store = new Map<string, string>();
  return {
    store,
    secureStore: {
      getItemAsync: vi.fn(async (key: string) => store.get(key) ?? null),
      setItemAsync: vi.fn(async (key: string, value: string) => {
        store.set(key, value);
      }),
      deleteItemAsync: vi.fn(async (key: string) => {
        store.delete(key);
      }),
    },
  };
});

vi.mock('expo-secure-store', () => mocks.secureStore);

const SESSION = 'https://music.example.test';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=123&state=s';
const linkedUser: User = {
  id: 7,
  email: 'person@example.test',
  display_name: 'Person',
  is_admin: false,
  is_approved: true,
  avatar_url: null,
  google_linked: true,
};

function storePending(purpose: 'signin' | 'link', overrides: Record<string, unknown> = {}) {
  mocks.store.set(
    PENDING_GOOGLE_OAUTH_KEY,
    JSON.stringify({
      version: 2,
      purpose,
      serverUrl: SESSION,
      handoffSecret: `${purpose}-secret-1234567890`,
      expiresAt: 100_000,
      ...overrides,
    }),
  );
}

function callbackDeps(complete: (code: string, secret: string) => Promise<User> = async () => linkedUser) {
  return {
    completeGoogleLink: vi.fn(complete),
    sessionApiBase: () => `${SESSION}/`,
    now: () => 50_000,
  };
}

function conflict(detail: unknown): ApiError {
  return new ApiError(409, JSON.stringify({ detail }), 'POST link/exchange returned 409');
}

describe('Google link flow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.store.clear();
    resetGoogleLinkStatus();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('starts: stores pending link state for the session origin, then opens Google', async () => {
    const startGoogleLink = vi.fn(async () => ({
      auth_url: AUTH_URL,
      handoff_secret: 'link-secret-1234567890',
      expires_in_sec: 600,
    }));
    const openAuthSession = vi.fn(async () => {
      // The pending state is written before the browser can come back.
      expect(mocks.store.has(PENDING_GOOGLE_OAUTH_KEY)).toBe(true);
      expect(getGoogleLinkStatus()).toEqual({ kind: 'starting' });
      return { type: 'opened-custom-tab' as const };
    });
    const completeGoogleLink = vi.fn(async () => linkedUser);
    const listener = vi.fn();
    const unsubscribe = subscribeGoogleLinkStatus(listener);

    await startGoogleLinkFlow({
      startGoogleLink,
      completeGoogleLink,
      sessionApiBase: () => `${SESSION}/`,
      openAuthSession,
      now: () => 1_000,
    });

    expect(openAuthSession).toHaveBeenCalledExactlyOnceWith(AUTH_URL);
    expect(completeGoogleLink).not.toHaveBeenCalled();
    expect(JSON.parse(mocks.store.get(PENDING_GOOGLE_OAUTH_KEY)!)).toEqual({
      version: 2,
      purpose: 'link',
      serverUrl: SESSION,
      handoffSecret: 'link-secret-1234567890',
      expiresAt: 601_000,
    });
    expect(getGoogleLinkStatus()).toEqual({ kind: 'browser' });
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it('completes directly when Auth Tab returns the callback URL, and handles cancel or unexpected URIs', async () => {
    const startGoogleLink = vi.fn(async () => ({
      auth_url: AUTH_URL,
      handoff_secret: 'link-secret-1234567890',
      expires_in_sec: 600,
    }));
    const completeGoogleLink = vi.fn(async () => linkedUser);

    await startGoogleLinkFlow({
      startGoogleLink,
      completeGoogleLink,
      sessionApiBase: () => SESSION,
      openAuthSession: async () => ({
        type: 'success',
        url: 'loggerythm://auth/google/callback?code=auth-tab-link-code',
      }),
      now: () => 1_000,
    });
    expect(completeGoogleLink).toHaveBeenCalledExactlyOnceWith(
      'auth-tab-link-code',
      'link-secret-1234567890',
    );
    expect(getGoogleLinkStatus()).toEqual({ kind: 'linked' });
    expect(mocks.store.has(PENDING_GOOGLE_OAUTH_KEY)).toBe(false);

    resetGoogleLinkStatus();
    await startGoogleLinkFlow({
      startGoogleLink,
      completeGoogleLink,
      sessionApiBase: () => SESSION,
      openAuthSession: async () => ({ type: 'cancel' }),
      now: () => 1_000,
    });
    expect(getGoogleLinkStatus()).toEqual({ kind: 'error', message: strings.auth.googleLinkCancelled });
    expect(mocks.store.has(PENDING_GOOGLE_OAUTH_KEY)).toBe(false);

    resetGoogleLinkStatus();
    await startGoogleLinkFlow({
      startGoogleLink,
      completeGoogleLink,
      sessionApiBase: () => SESSION,
      openAuthSession: async () => ({ type: 'success', url: 'loggerythm://not-a-callback' }),
      now: () => 1_000,
    });
    expect(getGoogleLinkStatus()).toEqual({ kind: 'error', message: strings.auth.googleLinkFailed });
    expect(mocks.store.has(PENDING_GOOGLE_OAUTH_KEY)).toBe(false);
  });

  it('fails the start visibly and leaves no pending state behind', async () => {
    const openAuthSession = vi.fn(async () => ({ type: 'opened-custom-tab' as const }));
    const completeGoogleLink = vi.fn(async () => linkedUser);
    await startGoogleLinkFlow({
      startGoogleLink: async () => ({
        auth_url: 'https://evil.example/o/oauth2/v2/auth',
        handoff_secret: 'link-secret',
        expires_in_sec: 600,
      }),
      completeGoogleLink,
      sessionApiBase: () => SESSION,
      openAuthSession,
    });
    expect(openAuthSession).not.toHaveBeenCalled();
    expect(getGoogleLinkStatus()).toEqual({ kind: 'error', message: strings.auth.googleLinkFailed });
    expect(mocks.secureStore.deleteItemAsync).toHaveBeenCalledWith(PENDING_GOOGLE_OAUTH_KEY);

    await startGoogleLinkFlow({
      startGoogleLink: async () => {
        throw new ApiError(503, '{"detail":"nicht eingerichtet"}', 'POST link/start returned 503');
      },
      completeGoogleLink,
      sessionApiBase: () => SESSION,
      openAuthSession,
    });
    expect(getGoogleLinkStatus()).toEqual({ kind: 'error', message: strings.auth.googleNotConfigured });

    await startGoogleLinkFlow({
      startGoogleLink: async () => ({ auth_url: AUTH_URL, handoff_secret: 's', expires_in_sec: 600 }),
      completeGoogleLink,
      sessionApiBase: () => SESSION,
      openAuthSession: async () => {
        throw new Error('No activity found to handle Intent');
      },
    });
    expect(getGoogleLinkStatus()).toEqual({ kind: 'error', message: strings.auth.googleLinkFailed });
    expect(mocks.store.has(PENDING_GOOGLE_OAUTH_KEY)).toBe(false);
  });

  it('completes a link callback with the stored handoff secret', async () => {
    storePending('link');
    const deps = callbackDeps();

    await expect(
      handleGoogleLinkCallback('loggerythm://auth/google/callback?code=link-code', deps),
    ).resolves.toBe('handled');

    expect(deps.completeGoogleLink).toHaveBeenCalledExactlyOnceWith(
      'link-code',
      'link-secret-1234567890',
    );
    expect(getGoogleLinkStatus()).toEqual({ kind: 'linked' });
    expect(mocks.store.has(PENDING_GOOGLE_OAUTH_KEY)).toBe(false);
    // Remembered, so the launch link read again by a later mount is ignored.
    expect(isGoogleCallbackHandled('loggerythm://auth/google/callback?code=link-code')).toBe(true);
  });

  it('never treats a sign-in callback or a replayed launch link as a link', async () => {
    const deps = callbackDeps();
    storePending('signin');
    await expect(
      handleGoogleLinkCallback('loggerythm://auth/google/callback?code=signin-code', deps),
    ).resolves.toBe('not-linking');
    expect(mocks.store.has(PENDING_GOOGLE_OAUTH_KEY)).toBe(true);

    mocks.store.clear();
    await expect(
      handleGoogleLinkCallback('loggerythm://auth/google/callback?code=already-used', deps),
    ).resolves.toBe('not-linking');

    await expect(handleGoogleLinkCallback('loggerythm://party/ABC123', deps))
      .resolves.toBe('not-a-callback');

    expect(deps.completeGoogleLink).not.toHaveBeenCalled();
    expect(getGoogleLinkStatus()).toEqual({ kind: 'idle' });
  });

  it('shows cancellation, expiry and callback errors without exchanging', async () => {
    const deps = callbackDeps();
    storePending('link');
    await handleGoogleLinkCallback('loggerythm://auth/google/callback?error=access_denied', deps);
    expect(getGoogleLinkStatus()).toEqual({ kind: 'error', message: strings.auth.googleLinkCancelled });

    storePending('link', { expiresAt: 10_000 });
    await handleGoogleLinkCallback('loggerythm://auth/google/callback?code=late', deps);
    expect(getGoogleLinkStatus()).toEqual({ kind: 'error', message: strings.auth.googleLinkExpired });
    expect(mocks.store.has(PENDING_GOOGLE_OAUTH_KEY)).toBe(false);

    storePending('link', { serverUrl: 'https://other.example.test' });
    await handleGoogleLinkCallback('loggerythm://auth/google/callback?code=elsewhere', deps);
    expect(getGoogleLinkStatus()).toEqual({ kind: 'error', message: strings.auth.googleLinkFailed });

    mocks.store.set(PENDING_GOOGLE_OAUTH_KEY, '{broken');
    await expect(
      handleGoogleLinkCallback('loggerythm://auth/google/callback?code=broken', deps),
    ).resolves.toBe('handled');
    expect(getGoogleLinkStatus()).toEqual({ kind: 'error', message: strings.auth.googleLinkFailed });

    expect(deps.completeGoogleLink).not.toHaveBeenCalled();
  });

  it('maps exchange failures: 409 conflicts, 400 expired code, anything else', async () => {
    const cases: [unknown, string][] = [
      [conflict('Dieses Google-Konto ist schon mit einem anderen Konto verknüpft.'), strings.auth.googleAccountInUse],
      [conflict('Dein Konto ist schon mit einem anderen Google-Konto verknüpft.'), strings.auth.googleAlreadyLinked],
      [conflict('Ein neuer Konflikt.'), 'Ein neuer Konflikt.'],
      [new ApiError(409, '<html>', 'proxy'), strings.auth.googleLinkFailed],
      [new ApiError(400, '{"detail":"ungültig"}', 'bad code'), strings.auth.googleLinkExpired],
      [new Error('google_linked missing'), strings.auth.googleLinkFailed],
    ];
    for (const [failure, message] of cases) {
      storePending('link');
      const deps = callbackDeps(async () => {
        expect(getGoogleLinkStatus()).toEqual({ kind: 'completing' });
        throw failure;
      });
      await handleGoogleLinkCallback('loggerythm://auth/google/callback?code=c', deps);
      expect(getGoogleLinkStatus()).toEqual({ kind: 'error', message });
    }
  });

  it('claims the pending state once when the launch link and a url event race', async () => {
    storePending('link');
    const deps = callbackDeps();
    const url = 'loggerythm://auth/google/callback?code=link-code';

    const outcomes = await Promise.all([
      handleGoogleLinkCallback(url, deps),
      handleGoogleLinkCallback(url, deps),
    ]);

    expect(outcomes).toEqual(['handled', 'not-linking']);
    expect(deps.completeGoogleLink).toHaveBeenCalledOnce();
    expect(getGoogleLinkStatus()).toEqual({ kind: 'linked' });
  });

  it('drops the late result of a flow that was reset (account left meanwhile)', async () => {
    storePending('link');
    let finish: (user: User) => void = () => undefined;
    const deps = callbackDeps(() => new Promise<User>((resolve) => {
      finish = resolve;
    }));
    const handled = handleGoogleLinkCallback('loggerythm://auth/google/callback?code=c', deps);
    await vi.waitFor(() => expect(deps.completeGoogleLink).toHaveBeenCalledOnce());
    expect(getGoogleLinkStatus()).toEqual({ kind: 'completing' });

    resetGoogleLinkStatus();
    finish(linkedUser);
    await handled;
    expect(getGoogleLinkStatus()).toEqual({ kind: 'idle' });
  });
});
