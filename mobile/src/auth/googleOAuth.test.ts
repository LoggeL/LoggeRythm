import { beforeEach, describe, expect, it, vi } from 'vitest';
import { strings } from '../localization';
import {
  beginGoogleSignInAttempt,
  clearPendingGoogleOAuth,
  consumePendingGoogleOAuth,
  endGoogleCallbackAttempt,
  googleLinkErrorMessage,
  googleOAuthErrorMessage,
  isGoogleCallbackHandled,
  markGoogleCallbackHandled,
  parseGoogleCallbackUrl,
  PENDING_GOOGLE_OAUTH_KEY,
  savePendingGoogleOAuth,
  tryBeginGoogleCallback,
  validateGoogleAuthUrl,
} from './googleOAuth';

const mocks = vi.hoisted(() => ({
  secureStore: {
    getItemAsync: vi.fn(),
    setItemAsync: vi.fn(),
    deleteItemAsync: vi.fn(),
  },
}));

vi.mock('expo-secure-store', () => mocks.secureStore);

describe('googleOAuth helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.secureStore.getItemAsync.mockResolvedValue(null);
    mocks.secureStore.setItemAsync.mockResolvedValue(undefined);
    mocks.secureStore.deleteItemAsync.mockResolvedValue(undefined);
  });

  it('keeps stale launch URLs and one-time codes blocked while accepting a new error delivery', () => {
    const error = 'loggerythm://auth/google/callback?error=access_denied';
    const code = 'loggerythm://auth/google/callback?code=already-claimed';
    markGoogleCallbackHandled(error);
    markGoogleCallbackHandled(code);
    beginGoogleSignInAttempt();
    expect(isGoogleCallbackHandled(error)).toBe(true);
    expect(tryBeginGoogleCallback(code)).toBe(false);
    expect(tryBeginGoogleCallback(error)).toBe(true);
    expect(tryBeginGoogleCallback(error)).toBe(false);
    markGoogleCallbackHandled(error);
    endGoogleCallbackAttempt(error);
    expect(tryBeginGoogleCallback(error)).toBe(false);
  });

  it('validates Google authorization URLs strictly', () => {
    expect(
      validateGoogleAuthUrl('https://accounts.google.com/o/oauth2/v2/auth?client_id=123'),
    ).toBe('https://accounts.google.com/o/oauth2/v2/auth?client_id=123');

    for (const bad of [
      'not-a-url',
      'http://accounts.google.com/o/oauth2/v2/auth',
      'https://evil.example/o/oauth2/v2/auth',
      'https://accounts.google.com.evil.example/o/oauth2/v2/auth',
      'https://user:pass@accounts.google.com/o/oauth2/v2/auth',
    ]) {
      expect(() => validateGoogleAuthUrl(bad)).toThrow();
    }
  });

  it('parses app-scheme callback URLs and ignores unrelated links', () => {
    expect(parseGoogleCallbackUrl('loggerythm://auth/google/callback?code=abc123')).toEqual({
      kind: 'code',
      code: 'abc123',
    });
    expect(parseGoogleCallbackUrl('loggerythm:///auth/google/callback?code=xyz')).toEqual({
      kind: 'code',
      code: 'xyz',
    });
    expect(
      parseGoogleCallbackUrl('loggerythm://auth/google/callback?error=access_denied'),
    ).toEqual({
      kind: 'error',
      error: 'access_denied',
    });
    expect(parseGoogleCallbackUrl('loggerythm://auth/google/callback')).toEqual({
      kind: 'error',
      error: 'google_auth_failed',
    });

    expect(parseGoogleCallbackUrl('loggerythm://register?invite=INV1')).toBeNull();
    expect(
      parseGoogleCallbackUrl('https://loggerythm.logge.top/auth/google/callback?code=abc'),
    ).toBeNull();
    expect(parseGoogleCallbackUrl('not-a-url')).toBeNull();
  });

  it('saves, consumes single-use, expires, and rejects corrupted SecureStore state', async () => {
    const stored = (overrides: Record<string, unknown> = {}) =>
      JSON.stringify({
        version: 2,
        purpose: 'signin',
        serverUrl: 'https://loggerythm.logge.top',
        handoffSecret: 'secret-value-1234567890',
        expiresAt: 10_000,
        ...overrides,
      });
    await savePendingGoogleOAuth({
      version: 2,
      purpose: 'signin',
      serverUrl: 'https://loggerythm.logge.top/',
      handoffSecret: 'secret-value-1234567890',
      expiresAt: 10_000,
    });
    expect(mocks.secureStore.setItemAsync).toHaveBeenCalledWith(PENDING_GOOGLE_OAUTH_KEY, stored());

    mocks.secureStore.getItemAsync.mockResolvedValueOnce(stored());
    await expect(consumePendingGoogleOAuth('signin', 5_000)).resolves.toEqual({
      kind: 'claimed',
      pending: {
        version: 2,
        purpose: 'signin',
        serverUrl: 'https://loggerythm.logge.top',
        handoffSecret: 'secret-value-1234567890',
        expiresAt: 10_000,
      },
    });
    expect(mocks.secureStore.deleteItemAsync).toHaveBeenCalledWith(PENDING_GOOGLE_OAUTH_KEY);

    // Nothing stored.
    await expect(consumePendingGoogleOAuth('signin', 5_000)).resolves.toEqual({ kind: 'none' });
    expect(mocks.secureStore.deleteItemAsync).toHaveBeenCalledTimes(1);

    // Expired entry is still deleted and reported as expired.
    mocks.secureStore.getItemAsync.mockResolvedValueOnce(stored());
    await expect(consumePendingGoogleOAuth('signin', 10_000)).resolves.toEqual({ kind: 'expired' });
    expect(mocks.secureStore.deleteItemAsync).toHaveBeenCalledTimes(2);

    // Corrupted JSON is deleted and fails loudly.
    mocks.secureStore.getItemAsync.mockResolvedValueOnce('{broken');
    await expect(consumePendingGoogleOAuth('signin', 5_000)).rejects.toThrow(/invalid JSON/);
    expect(mocks.secureStore.deleteItemAsync).toHaveBeenCalledTimes(3);

    // An unknown purpose is corrupted state too, for either flow.
    mocks.secureStore.getItemAsync.mockResolvedValueOnce(stored({ purpose: 'merge' }));
    await expect(consumePendingGoogleOAuth('link', 5_000)).rejects.toThrow(/unknown purpose/);
    expect(mocks.secureStore.deleteItemAsync).toHaveBeenCalledTimes(4);

    mocks.secureStore.getItemAsync.mockResolvedValueOnce(stored({ version: 3 }));
    await expect(consumePendingGoogleOAuth('signin', 5_000)).rejects.toThrow(/unsupported version/);
    expect(mocks.secureStore.deleteItemAsync).toHaveBeenCalledTimes(5);

    await clearPendingGoogleOAuth();
    expect(mocks.secureStore.deleteItemAsync).toHaveBeenCalledTimes(6);
  });

  it('keeps sign-in and link state apart: neither flow consumes the other one', async () => {
    const link = JSON.stringify({
      version: 2,
      purpose: 'link',
      serverUrl: 'https://music.example.test',
      handoffSecret: 'link-secret-1234567890',
      expiresAt: 10_000,
    });
    mocks.secureStore.getItemAsync.mockResolvedValueOnce(link);
    await expect(consumePendingGoogleOAuth('signin', 5_000)).resolves.toEqual({
      kind: 'other-purpose',
      purpose: 'link',
    });
    expect(mocks.secureStore.deleteItemAsync).not.toHaveBeenCalled();

    mocks.secureStore.getItemAsync.mockResolvedValueOnce(link);
    await expect(consumePendingGoogleOAuth('link', 5_000)).resolves.toMatchObject({
      kind: 'claimed',
      pending: { purpose: 'link', handoffSecret: 'link-secret-1234567890' },
    });
    expect(mocks.secureStore.deleteItemAsync).toHaveBeenCalledOnce();

    // An expired entry of the other flow is still not ours to delete.
    mocks.secureStore.getItemAsync.mockResolvedValueOnce(link);
    await expect(consumePendingGoogleOAuth('signin', 20_000)).resolves.toEqual({
      kind: 'other-purpose',
      purpose: 'link',
    });
    expect(mocks.secureStore.deleteItemAsync).toHaveBeenCalledOnce();

    await expect(
      savePendingGoogleOAuth({
        version: 2,
        purpose: 'merge' as never,
        serverUrl: 'https://music.example.test',
        handoffSecret: 'secret',
        expiresAt: 10_000,
      }),
    ).rejects.toThrow(/Unknown Google OAuth purpose/);
    expect(mocks.secureStore.setItemAsync).not.toHaveBeenCalled();
  });

  it('reads version-1 entries (written before the link flow) as sign-in state', async () => {
    const legacy = JSON.stringify({
      version: 1,
      serverUrl: 'https://loggerythm.logge.top',
      handoffSecret: 'secret-value-1234567890',
      expiresAt: 10_000,
    });
    mocks.secureStore.getItemAsync.mockResolvedValueOnce(legacy);
    await expect(consumePendingGoogleOAuth('link', 5_000)).resolves.toEqual({
      kind: 'other-purpose',
      purpose: 'signin',
    });
    mocks.secureStore.getItemAsync.mockResolvedValueOnce(legacy);
    await expect(consumePendingGoogleOAuth('signin', 5_000)).resolves.toEqual({
      kind: 'claimed',
      pending: {
        version: 2,
        purpose: 'signin',
        serverUrl: 'https://loggerythm.logge.top',
        handoffSecret: 'secret-value-1234567890',
        expiresAt: 10_000,
      },
    });

    mocks.secureStore.getItemAsync.mockResolvedValueOnce(
      JSON.stringify({ ...JSON.parse(legacy), purpose: 'link' }),
    );
    await expect(consumePendingGoogleOAuth('link', 5_000)).rejects.toThrow(
      /version 1 must not carry a purpose/,
    );
  });

  it('maps callback error codes to localized copy', () => {
    expect(googleOAuthErrorMessage('access_denied')).toBe(strings.auth.googleSignInCancelled);
    expect(googleOAuthErrorMessage('invalid_state')).toBe(strings.auth.googleSessionExpired);
    expect(googleOAuthErrorMessage('invalid_invite')).toBe(strings.auth.googleInvalidInvite);
    expect(googleOAuthErrorMessage('google_email_unverified')).toBe(
      strings.auth.googleEmailUnverified,
    );
    expect(googleOAuthErrorMessage('google_account_conflict')).toBe(
      strings.auth.googleAccountConflict,
    );
    expect(googleOAuthErrorMessage('google_link_required')).toBe(strings.auth.googleLinkRequired);
    expect(googleOAuthErrorMessage('not_configured')).toBe(strings.auth.googleNotConfigured);
    expect(googleOAuthErrorMessage('anything_else')).toBe(strings.auth.googleSignInFailed);
  });

  it('maps link callback error codes to link copy', () => {
    expect(googleLinkErrorMessage('access_denied')).toBe(strings.auth.googleLinkCancelled);
    expect(googleLinkErrorMessage('invalid_state')).toBe(strings.auth.googleLinkExpired);
    expect(googleLinkErrorMessage('google_email_unverified')).toBe(
      strings.auth.googleEmailUnverified,
    );
    expect(googleLinkErrorMessage('google_account_in_use')).toBe(strings.auth.googleAccountInUse);
    expect(googleLinkErrorMessage('google_already_linked')).toBe(strings.auth.googleAlreadyLinked);
    expect(googleLinkErrorMessage('not_configured')).toBe(strings.auth.googleNotConfigured);
    expect(googleLinkErrorMessage('google_exchange_failed')).toBe(strings.auth.googleLinkFailed);
  });
});
