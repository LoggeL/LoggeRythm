import type React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from '../api/types';
import { ApiError } from '../api/client';
import { AuthProvider } from './AuthContext';
import type { AuthRepository, RegisterRequest } from './repository';

const mocks = vi.hoisted(() => ({
  clearSession: vi.fn(async () => undefined),
  hasSession: vi.fn(async () => true),
  onSessionInvalidated: vi.fn(() => () => undefined),
  pendingInvalidationAuthority: vi.fn((): object | null => null),
  retryInvalidatedSessionCleanup: vi.fn(async () => undefined),
  runWithSessionInvalidationAuthority: vi.fn(
    async (_authority: unknown, operation: () => Promise<void>) => operation(),
  ),
  clearAccountQueryState: vi.fn(),
  clearAccountQueryStateBoundary: vi.fn(async () => undefined),
  clearAccountScopedStorage: vi.fn(async () => undefined),
  clearPlayerSession: vi.fn(async () => undefined),
  clearOfflineDownloads: vi.fn(async () => undefined),
  clearOfflineIdentity: vi.fn(async () => undefined),
  clearPendingGoogleOAuth: vi.fn(async () => undefined),
  persistOfflineIdentity: vi.fn(async () => undefined),
  readOfflineIdentity: vi.fn(async (): Promise<User | null> => null),
  getApiBase: vi.fn(async () => 'https://loggerythm.logge.top'),
  getCurrentApiBase: vi.fn(() => 'https://loggerythm.logge.top'),
  useEffect: vi.fn(),
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    default: actual,
    useCallback: <T,>(callback: T): T => callback,
    useEffect: mocks.useEffect,
    useMemo: <T,>(factory: () => T): T => factory(),
    useRef: <T,>(value: T): { current: T } => ({ current: value }),
    useState: <T,>(value: T | (() => T)): [T, ReturnType<typeof vi.fn>] => [
      typeof value === 'function' ? (value as () => T)() : value,
      vi.fn(),
    ],
  };
});

vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({}) }));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getAllKeys: vi.fn(async () => []),
    removeItem: vi.fn(async () => undefined),
  },
}));
vi.mock('../api/client', () => ({
  ApiError: class ApiError extends Error {
    status = 500;
  },
  clearSession: mocks.clearSession,
  hasSession: mocks.hasSession,
  onSessionInvalidated: mocks.onSessionInvalidated,
  pendingInvalidationAuthority: mocks.pendingInvalidationAuthority,
  retryInvalidatedSessionCleanup: mocks.retryInvalidatedSessionCleanup,
  runWithSessionInvalidationAuthority: mocks.runWithSessionInvalidationAuthority,
}));
vi.mock('../config', () => ({
  getApiBase: mocks.getApiBase,
  getCurrentApiBase: mocks.getCurrentApiBase,
}));
vi.mock('../data', () => ({
  clearAccountQueryState: mocks.clearAccountQueryState,
  clearAccountQueryStateBoundary: mocks.clearAccountQueryStateBoundary,
  clearAccountScopedStorage: mocks.clearAccountScopedStorage,
  musicCacheScope: (_origin: string, userId: number) => `account:${userId}`,
}));
vi.mock('../data/queryCacheDiagnostics', () => ({ queryCachePersistenceReporter: () => ({}) }));
vi.mock('../player/setup', () => ({ clearPlayerSession: mocks.clearPlayerSession }));
vi.mock('../offline/runtime', () => ({
  clearOfflineDownloads: mocks.clearOfflineDownloads,
}));
vi.mock('./offlineIdentity', () => ({
  clearOfflineIdentity: mocks.clearOfflineIdentity,
  persistOfflineIdentity: mocks.persistOfflineIdentity,
  readOfflineIdentity: mocks.readOfflineIdentity,
}));
vi.mock('./googleOAuth', () => ({
  clearPendingGoogleOAuth: mocks.clearPendingGoogleOAuth,
}));

const user: User = {
  id: 17,
  email: 'person@example.test',
  display_name: 'Person',
  is_admin: false,
  is_approved: true,
  avatar_url: null,
};

const registration: RegisterRequest = {
  email: 'new@example.test',
  password: 'password123',
  display_name: 'New Person',
  invite: null,
};

interface AuthValue {
  login(email: string, password: string, apiBase: string): Promise<void>;
  register(request: RegisterRequest, apiBase: string): Promise<void>;
  startGoogleLogin(invite: string | null, apiBase: string): Promise<unknown>;
  completeGoogleLogin(code: string, handoffSecret: string, apiBase: string): Promise<void>;
  startGoogleLink(): Promise<unknown>;
  completeGoogleLink(code: string, handoffSecret: string): Promise<User>;
  logout(): Promise<void>;
  forgetSession(): Promise<void>;
  deleteAccount(): Promise<void>;
  refreshUser(): Promise<User>;
  retryBootstrap(): Promise<void>;
}

function injectedRepository(): AuthRepository & {
  me: ReturnType<typeof vi.fn>;
  login: ReturnType<typeof vi.fn>;
  register: ReturnType<typeof vi.fn>;
  getAuthProviders: ReturnType<typeof vi.fn>;
  startGoogleMobileAuth: ReturnType<typeof vi.fn>;
  exchangeGoogleMobileAuth: ReturnType<typeof vi.fn>;
  startGoogleMobileLink: ReturnType<typeof vi.fn>;
  exchangeGoogleMobileLink: ReturnType<typeof vi.fn>;
  startPasskeyLogin: ReturnType<typeof vi.fn>;
  finishPasskeyLogin: ReturnType<typeof vi.fn>;
  startPasskeySignup: ReturnType<typeof vi.fn>;
  finishPasskeySignup: ReturnType<typeof vi.fn>;
  logout: ReturnType<typeof vi.fn>;
  deleteMe: ReturnType<typeof vi.fn>;
} {
  return {
    me: vi.fn(async () => user),
    login: vi.fn(async () => user),
    register: vi.fn(async () => user),
    getAuthProviders: vi.fn(async () => ({ google: true, passkey: true })),
    startGoogleMobileAuth: vi.fn(async () => ({
      auth_url: 'https://accounts.google.com/o/oauth2/v2/auth',
      handoff_secret: 'secret',
      expires_in_sec: 600,
    })),
    exchangeGoogleMobileAuth: vi.fn(async () => user),
    startGoogleMobileLink: vi.fn(async () => ({
      auth_url: 'https://accounts.google.com/o/oauth2/v2/auth?link=1',
      handoff_secret: 'link-secret',
      expires_in_sec: 600,
    })),
    exchangeGoogleMobileLink: vi.fn(async () => ({ ...user, google_linked: true })),
    startPasskeyLogin: vi.fn(async () => ({
      challenge_id: 'challenge-token-for-tests',
      options: { challenge: 'abc', rpId: 'loggerythm.logge.top' },
      expires_in_sec: 600,
    })),
    finishPasskeyLogin: vi.fn(async () => user),
    startPasskeySignup: vi.fn(async () => ({
      challenge_id: 'challenge-token-for-tests',
      options: { challenge: 'abc' },
      expires_in_sec: 600,
    })),
    finishPasskeySignup: vi.fn(async () => user),
    logout: vi.fn(async () => ({ ok: true })),
    deleteMe: vi.fn(async () => undefined),
  };
}

function renderProvider(repository?: AuthRepository): AuthValue {
  const element = AuthProvider({ children: null, repository }) as unknown as React.ReactElement<{
    value: AuthValue;
  }>;
  return element.props.value;
}

describe('AuthProvider repository injection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.hasSession.mockResolvedValue(true);
    mocks.getApiBase.mockResolvedValue('https://loggerythm.logge.top');
    mocks.getCurrentApiBase.mockReturnValue('https://loggerythm.logge.top');
    mocks.readOfflineIdentity.mockResolvedValue(null);
    mocks.pendingInvalidationAuthority.mockReturnValue(null);
  });

  it('preserves the public no-repository provider usage', () => {
    expect(() => renderProvider()).not.toThrow();
  });

  it('routes login and registration through the injected repository', async () => {
    const loginRepository = injectedRepository();
    await renderProvider(loginRepository).login(
      'person@example.test',
      'password123',
      'https://music.example.test',
    );
    expect(loginRepository.login).toHaveBeenCalledExactlyOnceWith(
      'person@example.test',
      'password123',
      'https://music.example.test',
    );

    const registerRepository = injectedRepository();
    await renderProvider(registerRepository).register(
      registration,
      'https://music.example.test',
    );
    expect(registerRepository.register).toHaveBeenCalledExactlyOnceWith(
      registration,
      'https://music.example.test',
    );

    const googleRepository = injectedRepository();
    const googleAuth = renderProvider(googleRepository);
    await expect(googleAuth.startGoogleLogin('INV1', 'https://music.example.test'))
      .resolves.toMatchObject({ handoff_secret: 'secret' });
    expect(googleRepository.startGoogleMobileAuth).toHaveBeenCalledExactlyOnceWith(
      'INV1',
      'https://music.example.test',
    );
    await googleAuth.completeGoogleLogin('code-1', 'secret', 'https://music.example.test');
    expect(googleRepository.exchangeGoogleMobileAuth).toHaveBeenCalledExactlyOnceWith(
      'code-1',
      'secret',
      'https://music.example.test',
    );
  });

  it('links Google with the current session and commits the linked account without replacing it', async () => {
    const repository = injectedRepository();
    const auth = renderProvider(repository);

    await expect(auth.startGoogleLink()).resolves.toMatchObject({ handoff_secret: 'link-secret' });
    expect(repository.startGoogleMobileLink).toHaveBeenCalledExactlyOnceWith();

    await expect(auth.completeGoogleLink('link-code', 'link-secret')).resolves.toEqual({
      ...user,
      google_linked: true,
    });
    expect(repository.exchangeGoogleMobileLink).toHaveBeenCalledExactlyOnceWith(
      'link-code',
      'link-secret',
    );
    expect(mocks.persistOfflineIdentity).toHaveBeenCalledExactlyOnceWith(
      { ...user, google_linked: true },
      'https://loggerythm.logge.top',
    );
    // No account switch: the session is neither cleared nor exchanged.
    expect(mocks.clearSession).not.toHaveBeenCalled();
    expect(mocks.clearPlayerSession).not.toHaveBeenCalled();
    expect(repository.exchangeGoogleMobileAuth).not.toHaveBeenCalled();
  });

  it('refuses a link exchange whose account does not come back google_linked', async () => {
    const repository = injectedRepository();
    repository.exchangeGoogleMobileLink.mockResolvedValueOnce({ ...user, google_linked: false });

    await expect(renderProvider(repository).completeGoogleLink('link-code', 'link-secret'))
      .rejects.toThrow(/not google_linked/);
    expect(mocks.persistOfflineIdentity).not.toHaveBeenCalled();
  });

  it('joins a pending authoritative cleanup before replacement login', async () => {
    const authority = Object.freeze({});
    mocks.pendingInvalidationAuthority.mockReturnValueOnce(authority);
    const repository = injectedRepository();

    await renderProvider(repository).login(
      'person@example.test',
      'password123',
      'https://music.example.test',
    );

    expect(mocks.runWithSessionInvalidationAuthority)
      .toHaveBeenCalledWith(authority, expect.any(Function));
    expect(mocks.clearPlayerSession).toHaveBeenCalledOnce();
    expect(mocks.clearOfflineIdentity).toHaveBeenCalledOnce();
    expect(mocks.retryInvalidatedSessionCleanup).toHaveBeenCalledOnce();
    expect(repository.login).toHaveBeenCalledOnce();
  });

  it('uses injected me for both bootstrap retry and approval refresh', async () => {
    const repository = injectedRepository();
    const auth = renderProvider(repository);

    await auth.retryBootstrap();
    await expect(auth.refreshUser()).resolves.toBe(user);

    expect(repository.me).toHaveBeenCalledTimes(2);
    expect(mocks.persistOfflineIdentity).toHaveBeenCalledTimes(2);
    expect(mocks.persistOfflineIdentity).toHaveBeenCalledWith(
      user,
      'https://loggerythm.logge.top',
    );
  });

  it('falls back to the encrypted approved identity only after a transient bootstrap failure', async () => {
    const repository = injectedRepository();
    repository.me.mockRejectedValueOnce(new ApiError(500, '', 'transient server failure'));
    mocks.readOfflineIdentity.mockResolvedValueOnce(user);

    await renderProvider(repository).retryBootstrap();

    expect(mocks.readOfflineIdentity).toHaveBeenCalledExactlyOnceWith(
      'https://loggerythm.logge.top',
    );
    expect(mocks.persistOfflineIdentity).not.toHaveBeenCalled();
  });

  it('keeps a Google sign-in that was open when Android ended the signed-out app', async () => {
    mocks.hasSession.mockResolvedValue(false);
    await renderProvider(injectedRepository()).retryBootstrap();
    expect(mocks.clearOfflineDownloads).toHaveBeenCalledOnce();
    expect(mocks.clearPendingGoogleOAuth).not.toHaveBeenCalled();
  });

  it('drops a pending Google handoff together with a rejected session', async () => {
    const repository = injectedRepository();
    const unauthorized = new ApiError(401, '', 'signed out');
    unauthorized.status = 401;
    repository.me.mockRejectedValueOnce(unauthorized);
    await renderProvider(repository).retryBootstrap();
    expect(mocks.clearPendingGoogleOAuth).toHaveBeenCalledOnce();
  });

  it('routes logout and remote account deletion through distinct repository methods', async () => {
    const logoutRepository = injectedRepository();
    await renderProvider(logoutRepository).logout();
    expect(logoutRepository.logout).toHaveBeenCalledExactlyOnceWith(
      'https://loggerythm.logge.top',
    );
    expect(logoutRepository.deleteMe).not.toHaveBeenCalled();
    expect(mocks.clearOfflineIdentity).toHaveBeenCalledOnce();
    expect(mocks.clearPendingGoogleOAuth).toHaveBeenCalledOnce();
    expect(mocks.clearOfflineDownloads).toHaveBeenCalledOnce();

    const forgottenRepository = injectedRepository();
    await renderProvider(forgottenRepository).forgetSession();
    expect(forgottenRepository.logout).not.toHaveBeenCalled();

    const deletionRepository = injectedRepository();
    await renderProvider(deletionRepository).deleteAccount();
    expect(deletionRepository.deleteMe).toHaveBeenCalledOnce();
    expect(deletionRepository.logout).not.toHaveBeenCalled();
  });

  it('fails account cleanup closed when native offline audio cannot be erased', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mocks.clearOfflineDownloads.mockRejectedValueOnce(new Error('native erase failed'));
    const repository = injectedRepository();

    await expect(renderProvider(repository).logout()).rejects.toThrow('offline audio');
    expect(mocks.clearOfflineIdentity).toHaveBeenCalledOnce();
    expect(mocks.clearAccountScopedStorage).toHaveBeenCalledOnce();
    expect(warning).toHaveBeenCalledWith(
      '[LoggeRythm] account storage cleanup failed: offline-audio',
    );
    warning.mockRestore();
  });

  it('cannot commit a late approval refresh after logout completed', async () => {
    let resolveRefresh!: (value: User) => void;
    const refreshResult = new Promise<User>((resolve) => { resolveRefresh = resolve; });
    const repository = injectedRepository();
    repository.me.mockImplementationOnce(() => refreshResult);
    const auth = renderProvider(repository);

    const refresh = auth.refreshUser();
    await vi.waitFor(() => expect(repository.me).toHaveBeenCalledOnce());
    await auth.logout();
    resolveRefresh(user);

    await expect(refresh).rejects.toThrow(
      'Authentication result was invalidated by account cleanup',
    );
    expect(mocks.persistOfflineIdentity).not.toHaveBeenCalled();
  });

  it('requires a failed query boundary to succeed before replacement authentication', async () => {
    mocks.clearAccountQueryStateBoundary.mockRejectedValueOnce(
      new Error('mutation boundary still active'),
    );
    const repository = injectedRepository();
    const auth = renderProvider(repository);

    await expect(auth.logout()).rejects.toThrow('mutation boundary still active');
    expect(repository.login).not.toHaveBeenCalled();

    await expect(auth.login(
      'person@example.test',
      'password123',
      'https://music.example.test',
    )).resolves.toBeUndefined();
    expect(mocks.clearAccountQueryStateBoundary).toHaveBeenCalledTimes(2);
    expect(repository.login).toHaveBeenCalledExactlyOnceWith(
      'person@example.test',
      'password123',
      'https://music.example.test',
    );
  });
});
