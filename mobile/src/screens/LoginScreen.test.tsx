import { beforeEach, describe, expect, it, vi } from 'vitest';
import { strings } from '../localization';
import { byTestId, byType, elements, queryByTestId } from '../test/render';
import LoginScreen from './LoginScreen';

const mocks = vi.hoisted(() => ({
  createPasskeyCredential: vi.fn(),
  getPasskeyCredential: vi.fn(),
  announce: vi.fn(),
  linkingAddEventListener: vi.fn(),
  linkingGetInitialURL: vi.fn(),
  openGoogleAuthSession: vi.fn(),
  consumePendingGoogleOAuth: vi.fn(),
  savePendingGoogleOAuth: vi.fn(),
  clearPendingGoogleOAuth: vi.fn(),
  useAuth: vi.fn(),
  useEffect: vi.fn(),
  useRef: vi.fn(),
  useState: vi.fn(),
  tvEnv: { isTv: false, overscan: { top: 0, right: 0, bottom: 0, left: 0 } },
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    default: actual,
    useEffect: mocks.useEffect,
    useRef: mocks.useRef,
    useState: mocks.useState,
  };
});
vi.mock('react-native', () => ({
  AccessibilityInfo: { announceForAccessibility: mocks.announce },
  ActivityIndicator: 'ActivityIndicator',
  KeyboardAvoidingView: 'KeyboardAvoidingView',
  Linking: {
    addEventListener: mocks.linkingAddEventListener,
    getInitialURL: mocks.linkingGetInitialURL,
  },
  Platform: { OS: 'android' },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View',
}));
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 11, right: 13, bottom: 17, left: 19 }),
}));
vi.mock('expo-secure-store', () => ({
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn(),
  deleteItemAsync: vi.fn(),
}));
vi.mock('../auth/authBrowser', () => ({
  openGoogleAuthSession: mocks.openGoogleAuthSession,
}));
vi.mock('../auth/AuthContext', () => ({ useAuth: mocks.useAuth }));
vi.mock('../auth/googleOAuth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../auth/googleOAuth')>();
  return {
    ...actual,
    consumePendingGoogleOAuth: mocks.consumePendingGoogleOAuth,
    savePendingGoogleOAuth: mocks.savePendingGoogleOAuth,
    clearPendingGoogleOAuth: mocks.clearPendingGoogleOAuth,
  };
});
vi.mock('../auth/passkeys', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../auth/passkeys')>();
  return {
    ...actual,
    createPasskeyCredential: mocks.createPasskeyCredential,
    getPasskeyCredential: mocks.getPasskeyCredential,
    defaultPasskeyName: () => 'LoggeRythm-App auf Pixel 7',
  };
});
vi.mock('../components/BrandLockup', () => ({ default: 'BrandLockup' }));
// PasswordField owns the visibility state; string mocks keep every input prop.
vi.mock('../components/FormField', () => ({
  FormField: 'FormField',
  PasswordField: 'PasswordField',
}));
vi.mock('../components/GoogleAuthButton', () => ({
  GoogleAuthButton: 'GoogleAuthButton',
}));
vi.mock('../components/PasskeyAuthButton', () => ({
  PasskeyAuthButton: 'PasskeyAuthButton',
}));
vi.mock('../components/party/GuestJamEntry', () => ({
  GuestJamEntry: 'GuestJamEntry',
}));
vi.mock('../tv', () => ({ useTvEnvironment: () => mocks.tvEnv }));

interface RenderOptions {
  mode?: 'sign-in' | 'create-account';
  busy?: boolean;
  serverUrl?: string;
  displayName?: string;
  email?: string;
  password?: string;
  serverSwitchNotice?: string | null;
  error?: string | null;
}

function render({
  mode = 'sign-in',
  busy = false,
  serverUrl = 'https://loggerythm.logge.top',
  displayName,
  email = 'person@example.test',
  password = 'password123',
  serverSwitchNotice = null,
  error = null,
}: RenderOptions = {}) {
  const setters = Array.from({ length: 11 }, () => vi.fn());
  const values = mode === 'sign-in'
    ? [mode, serverUrl, '', email, password, '', '', busy, error, serverSwitchNotice, false]
    : [
      mode,
      serverUrl,
      displayName ?? 'Person',
      email,
      password,
      password,
      'invite',
      busy,
      error,
      serverSwitchNotice,
      false,
    ];
  values.forEach((value, index) => mocks.useState.mockReturnValueOnce([value, setters[index]]));
  const serverUrlRef = { current: serverUrl };
  const authRequestInFlightRef = { current: false };
  mocks.useRef
    .mockReturnValueOnce(serverUrlRef)
    .mockReturnValueOnce(authRequestInFlightRef);
  return {
    tree: LoginScreen(),
    authRequestInFlightRef,
    serverUrlRef,
    setDisplayName: setters[2],
    setEmail: setters[3],
    setPassword: setters[4],
    setConfirmPassword: setters[5],
    setInvite: setters[6],
    setServerUrl: setters[1],
    setBusy: setters[7],
    setError: setters[8],
    setServerSwitchNotice: setters[9],
    setPasskeyBusy: setters[10],
  };
}

describe('LoginScreen action feedback', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.linkingGetInitialURL.mockResolvedValue(null);
    mocks.linkingAddEventListener.mockReturnValue({ remove: vi.fn() });
    mocks.openGoogleAuthSession.mockResolvedValue({ type: 'opened-custom-tab' });
    mocks.consumePendingGoogleOAuth.mockResolvedValue({ kind: 'none' });
    mocks.savePendingGoogleOAuth.mockResolvedValue(undefined);
    mocks.clearPendingGoogleOAuth.mockResolvedValue(undefined);
    mocks.tvEnv = { isTv: false, overscan: { top: 0, right: 0, bottom: 0, left: 0 } };
  });

  it('announces a successful sign-in and exposes its lifecycle state', async () => {
    const login = vi.fn(async () => undefined);
    mocks.useAuth.mockReturnValue({ login, register: vi.fn() });
    const rendered = render();

    await (byTestId(rendered.tree, 'login-submit').props.onPress as () => Promise<void>)();
    expect(login).toHaveBeenCalledExactlyOnceWith(
      'person@example.test',
      'password123',
      'https://loggerythm.logge.top',
    );
    expect(rendered.setBusy.mock.calls).toEqual([[true], [false]]);
    expect(rendered.setError).toHaveBeenCalledExactlyOnceWith(null);
    expect(mocks.announce).toHaveBeenCalledExactlyOnceWith(strings.auth.signedIn);
  });

  it('announces account creation through the distinct registration action', async () => {
    const register = vi.fn(async () => undefined);
    mocks.useAuth.mockReturnValue({ login: vi.fn(), register });
    const rendered = render({ mode: 'create-account' });

    await (byTestId(rendered.tree, 'register-submit').props.onPress as () => Promise<void>)();
    expect(register).toHaveBeenCalledWith(
      expect.any(Object),
      'https://loggerythm.logge.top',
    );
    expect(mocks.announce).toHaveBeenCalledExactlyOnceWith(strings.auth.accountCreated);
  });

  it.each([
    ['sign-in', 'login-submit', 'login-password'],
    ['create-account', 'register-submit', 'register-invite'],
  ] as const)('starts %s once across concurrent button and keyboard submissions', async (
    mode,
    submitId,
    keyboardId,
  ) => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const action = vi.fn(() => pending);
    mocks.useAuth.mockReturnValue({ login: action, register: action });
    const rendered = render({ mode });
    const submit = byTestId(rendered.tree, submitId).props.onPress as () => Promise<void>;
    const keyboardSubmit = byTestId(rendered.tree, keyboardId).props.onSubmitEditing as () => void;

    const firstSubmission = submit();
    keyboardSubmit();
    await submit();

    expect(action).toHaveBeenCalledOnce();
    expect(rendered.setBusy.mock.calls).toEqual([[true]]);
    expect(rendered.setError.mock.calls).toEqual([[null]]);
    expect(rendered.authRequestInFlightRef.current).toBe(true);

    finish();
    await firstSubmission;
    await submit();
    expect(action).toHaveBeenCalledOnce();
    expect(rendered.setBusy.mock.calls).toEqual([[true], [false]]);
    expect(mocks.announce).toHaveBeenCalledOnce();
  });

  it('allows another submission after an authentication failure', async () => {
    const login = vi.fn()
      .mockRejectedValueOnce(new Error('Authentication failed'))
      .mockResolvedValueOnce(undefined);
    mocks.useAuth.mockReturnValue({ login, register: vi.fn() });
    const rendered = render();
    const submit = byTestId(rendered.tree, 'login-submit').props.onPress as () => Promise<void>;

    await submit();
    expect(rendered.authRequestInFlightRef.current).toBe(false);
    await submit();

    expect(login).toHaveBeenCalledTimes(2);
    expect(rendered.setBusy.mock.calls).toEqual([[true], [false], [true], [false]]);
    expect(mocks.announce).toHaveBeenCalledExactlyOnceWith(strings.auth.signedIn);
  });

  it('hides transport details behind sign-in-specific recovery copy', async () => {
    const privateDetail =
      'POST https://prod.example.test/login leaked private@example.test and database host db.internal';
    const login = vi.fn(async () => { throw new Error(privateDetail); });
    mocks.useAuth.mockReturnValue({ login, register: vi.fn() });
    const rendered = render();

    await (byTestId(rendered.tree, 'login-submit').props.onPress as () => Promise<void>)();

    expect(rendered.setError.mock.calls).toEqual([[null], [strings.auth.signInFailed]]);
    expect(JSON.stringify(rendered.setError.mock.calls)).not.toContain(privateDetail);
    expect(rendered.authRequestInFlightRef.current).toBe(false);
  });

  it('rejects a syntactically invalid sign-in email locally before auth starts', async () => {
    const login = vi.fn(async () => undefined);
    mocks.useAuth.mockReturnValue({ login, register: vi.fn() });
    const rendered = render({ email: 'not-an-email' });

    await (byTestId(rendered.tree, 'login-submit').props.onPress as () => Promise<void>)();

    expect(login).not.toHaveBeenCalled();
    expect(rendered.setBusy).not.toHaveBeenCalled();
    expect(rendered.setError.mock.calls).toEqual([[null], [strings.auth.emailInvalid]]);
    expect(mocks.announce).not.toHaveBeenCalled();
  });

  it('rejects an unsafe custom server before auth starts', async () => {
    const login = vi.fn(async () => undefined);
    mocks.useAuth.mockReturnValue({ login, register: vi.fn() });
    const rendered = render({ serverUrl: 'http://music.example.test' });

    await (byTestId(rendered.tree, 'login-submit').props.onPress as () => Promise<void>)();

    expect(login).not.toHaveBeenCalled();
    expect(rendered.setBusy).not.toHaveBeenCalled();
    expect(rendered.setError.mock.calls).toEqual([[null], [strings.auth.serverInvalid]]);
  });

  it('clears credentials before a production registration link replaces a custom server', () => {
    mocks.useAuth.mockReturnValue({ login: vi.fn(), register: vi.fn() });
    const rendered = render({
      mode: 'create-account',
      serverUrl: 'https://custom.example.test',
    });
    const effect = mocks.useEffect.mock.calls[0]?.[0] as (() => (() => void) | void);
    const cleanup = effect();
    const listener = mocks.linkingAddEventListener.mock.calls[0]?.[1] as
      ((event: { url: string }) => void);

    listener({
      url: 'https://loggerythm.logge.top/register?invite=production-invite',
    });

    expect(rendered.setDisplayName).toHaveBeenCalledExactlyOnceWith('');
    expect(rendered.setEmail).toHaveBeenCalledExactlyOnceWith('');
    expect(rendered.setPassword).toHaveBeenCalledExactlyOnceWith('');
    expect(rendered.setConfirmPassword).toHaveBeenCalledExactlyOnceWith('');
    expect(rendered.setInvite.mock.calls).toEqual([[''], ['production-invite']]);
    expect(rendered.setServerUrl)
      .toHaveBeenCalledExactlyOnceWith('https://loggerythm.logge.top');
    expect(rendered.serverUrlRef.current).toBe('https://loggerythm.logge.top');
    expect(rendered.setServerSwitchNotice)
      .toHaveBeenCalledExactlyOnceWith(strings.auth.productionLinkServerChanged);
    expect(mocks.announce)
      .toHaveBeenCalledExactlyOnceWith(strings.auth.productionLinkServerChanged);

    if (typeof cleanup === 'function') cleanup();
  });

  it('does not carry a manually entered invite when a production link has no invite', () => {
    mocks.useAuth.mockReturnValue({ login: vi.fn(), register: vi.fn() });
    const rendered = render({
      mode: 'create-account',
      serverUrl: 'https://custom.example.test',
    });
    const effect = mocks.useEffect.mock.calls[0]?.[0] as (() => (() => void) | void);
    const cleanup = effect();
    const listener = mocks.linkingAddEventListener.mock.calls[0]?.[1] as
      ((event: { url: string }) => void);

    listener({ url: 'https://loggerythm.logge.top/register' });

    expect(rendered.setInvite).toHaveBeenCalledExactlyOnceWith('');
    if (typeof cleanup === 'function') cleanup();
  });

  it('keeps form credentials and the custom server for an originless app-scheme invite', () => {
    mocks.useAuth.mockReturnValue({ login: vi.fn(), register: vi.fn() });
    const rendered = render({
      mode: 'create-account',
      serverUrl: 'https://custom.example.test',
    });
    const effect = mocks.useEffect.mock.calls[0]?.[0] as (() => (() => void) | void);
    const cleanup = effect();
    const listener = mocks.linkingAddEventListener.mock.calls[0]?.[1] as
      ((event: { url: string }) => void);

    listener({ url: 'loggerythm://register?invite=custom-invite' });

    expect(rendered.setServerUrl).not.toHaveBeenCalled();
    expect(rendered.setDisplayName).not.toHaveBeenCalled();
    expect(rendered.setEmail).not.toHaveBeenCalled();
    expect(rendered.setPassword).not.toHaveBeenCalled();
    expect(rendered.setConfirmPassword).not.toHaveBeenCalled();
    expect(rendered.setInvite).toHaveBeenCalledExactlyOnceWith('custom-invite');
    expect(rendered.setServerSwitchNotice).not.toHaveBeenCalled();
    expect(mocks.announce).not.toHaveBeenCalled();

    if (typeof cleanup === 'function') cleanup();
  });

  it('does not visually rebind an in-flight custom-server login to a production link', async () => {
    let resolveLogin!: () => void;
    const login = vi.fn(
      () => new Promise<void>((resolve) => {
        resolveLogin = resolve;
      }),
    );
    mocks.useAuth.mockReturnValue({ login, register: vi.fn() });
    const rendered = render({ serverUrl: 'https://custom.example.test' });
    const effect = mocks.useEffect.mock.calls[0]?.[0] as (() => (() => void) | void);
    const cleanup = effect();
    const listener = mocks.linkingAddEventListener.mock.calls[0]?.[1] as
      ((event: { url: string }) => void);

    const submission = (
      byTestId(rendered.tree, 'login-submit').props.onPress as () => Promise<void>
    )();
    expect(login).toHaveBeenCalledExactlyOnceWith(
      'person@example.test',
      'password123',
      'https://custom.example.test',
    );
    expect(rendered.authRequestInFlightRef.current).toBe(true);

    listener({
      url: 'https://loggerythm.logge.top/register?invite=must-not-rebind',
    });

    expect(rendered.serverUrlRef.current).toBe('https://custom.example.test');
    expect(rendered.setServerUrl)
      .toHaveBeenCalledExactlyOnceWith('https://custom.example.test');
    expect(rendered.setServerUrl)
      .not.toHaveBeenCalledWith('https://loggerythm.logge.top');
    expect(rendered.setDisplayName).not.toHaveBeenCalled();
    expect(rendered.setEmail).not.toHaveBeenCalled();
    expect(rendered.setPassword).not.toHaveBeenCalled();
    expect(rendered.setConfirmPassword).not.toHaveBeenCalled();
    expect(rendered.setInvite).not.toHaveBeenCalled();
    expect(rendered.setServerSwitchNotice).not.toHaveBeenCalled();

    resolveLogin();
    await submission;
    expect(rendered.authRequestInFlightRef.current).toBe(true);
    if (typeof cleanup === 'function') cleanup();
  });

  it('still presents a specific local registration validation message', async () => {
    mocks.useAuth.mockReturnValue({ login: vi.fn(), register: vi.fn() });
    const rendered = render({ mode: 'create-account', displayName: '   ' });

    await (byTestId(rendered.tree, 'register-submit').props.onPress as () => Promise<void>)();

    expect(rendered.setError.mock.calls).toEqual([
      [null],
      [strings.auth.displayNameRequired],
    ]);
  });

  it('renders a labeled polite progress state and busy submit control', () => {
    mocks.useAuth.mockReturnValue({ login: vi.fn(), register: vi.fn() });
    const tree = render({ busy: true }).tree;
    const progress = byTestId(tree, 'auth-submit-progress');
    const submit = byTestId(tree, 'login-submit');

    expect(progress.props.accessibilityRole).toBe('progressbar');
    expect(progress.props.accessibilityLabel).toBe(strings.auth.signingIn);
    expect(progress.props.accessibilityLiveRegion).toBe('polite');
    expect(submit.props.accessibilityLabel).toBe(strings.auth.signingIn);
    expect(submit.props.accessibilityState).toEqual({ disabled: true, busy: true });
    expect(byTestId(tree, 'login-server').props.editable).toBe(false);
    expect(byTestId(tree, 'login-email').props.editable).toBe(false);
    expect(byTestId(tree, 'login-password').props.editable).toBe(false);
  });

  it.each([
    ['sign-in', 'login-submit'],
    ['create-account', 'register-submit'],
  ] as const)('keeps the complete %s form in a safe-area-aware scroll surface', (mode, submitID) => {
    mocks.useAuth.mockReturnValue({ login: vi.fn(), register: vi.fn() });
    const tree = render({ mode }).tree;
    const scroll = byTestId(tree, 'auth-scroll');
    const card = byTestId(tree, 'auth-card');

    expect(scroll.props.contentContainerStyle).toEqual([
      expect.objectContaining({
        flexGrow: 1,
        justifyContent: 'center',
        alignItems: 'center',
      }),
      {
        paddingTop: 35,
        paddingRight: 37,
        paddingBottom: 41,
        paddingLeft: 43,
      },
    ]);
    expect(scroll.props.contentInsetAdjustmentBehavior).toBe('never');
    expect(scroll.props.scrollIndicatorInsets).toEqual({
      top: 11,
      right: 13,
      bottom: 17,
      left: 19,
    });
    expect(scroll.props.keyboardDismissMode).toBe('on-drag');
    expect(scroll.props.keyboardShouldPersistTaps).toBe('handled');
    expect(card.props.style).toEqual(expect.objectContaining({ width: '100%' }));
    const cardStyle = card.props.style as { maxWidth: number };
    expect(cardStyle.maxWidth).toBeGreaterThanOrEqual(320);
    expect(cardStyle.maxWidth).toBeLessThanOrEqual(520);
    expect(byTestId(card, 'login-server').props).toMatchObject({
      accessibilityLabel: strings.auth.server,
      keyboardType: 'url',
      autoCapitalize: 'none',
      autoCorrect: false,
    });
    expect(byTestId(card, 'login-server-hint').props.children)
      .toBe(strings.auth.serverCredentialNotice);
    expect(byTestId(card, submitID)).toBeDefined();
    expect(byTestId(card, 'auth-mode-toggle')).toBeDefined();
  });

  it('renders the localized server-switch notice visibly', () => {
    mocks.useAuth.mockReturnValue({ login: vi.fn(), register: vi.fn() });
    const tree = render({
      serverSwitchNotice: strings.auth.productionLinkServerChanged,
    }).tree;

    expect(byTestId(tree, 'login-server-switch-notice').props.children)
      .toBe(strings.auth.productionLinkServerChanged);
  });

  it('shows a local validation message under its field instead of the form alert', () => {
    mocks.useAuth.mockReturnValue({ login: vi.fn(), register: vi.fn() });
    const tree = render({ error: strings.auth.emailInvalid }).tree;

    expect(byTestId(tree, 'login-email').props.error).toBe(strings.auth.emailInvalid);
    expect(byTestId(tree, 'login-password').props.error).toBeNull();
    expect(byTestId(tree, 'login-server').props.error).toBeNull();
    expect(queryByTestId(tree, 'auth-error')).toBeNull();
  });

  it('announces a request failure once as the assertive form alert', () => {
    mocks.useAuth.mockReturnValue({ login: vi.fn(), register: vi.fn() });
    const tree = render({ error: strings.auth.signInFailed }).tree;
    const alert = byTestId(tree, 'auth-error');

    expect(alert.props.accessibilityRole).toBe('alert');
    expect(alert.props.accessibilityLiveRegion).toBe('assertive');
    expect(byTestId(tree, 'login-email').props.error).toBeNull();
  });

  it('masks both password inputs through the shared password field', () => {
    mocks.useAuth.mockReturnValue({ login: vi.fn(), register: vi.fn() });
    const tree = render({ mode: 'create-account' }).tree;

    expect(byTestId(tree, 'login-password').type).toBe('PasswordField');
    expect(byTestId(tree, 'register-confirm-password').type).toBe('PasswordField');
    expect(byTestId(tree, 'login-password').props.autoComplete).toBe('new-password');
  });

  it('starts Google sign-in, persists handoff state, and opens the validated auth URL', async () => {
    const startGoogleLogin = vi.fn(async () => ({
      auth_url: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=123',
      handoff_secret: 'handoff-secret-1234567890',
      expires_in_sec: 600,
    }));
    mocks.useAuth.mockReturnValue({
      login: vi.fn(),
      register: vi.fn(),
      startGoogleLogin,
      completeGoogleLogin: vi.fn(),
    });
    const rendered = render({ mode: 'create-account' });
    const [googleButton] = byType(rendered.tree, 'GoogleAuthButton');
    expect(googleButton).toBeDefined();

    (googleButton.props.onPress as () => void)();

    await vi.waitFor(() =>
      expect(mocks.openGoogleAuthSession).toHaveBeenCalledExactlyOnceWith(
        'https://accounts.google.com/o/oauth2/v2/auth?client_id=123',
      ),
    );
    expect(startGoogleLogin).toHaveBeenCalledExactlyOnceWith(
      'invite',
      'https://loggerythm.logge.top',
    );
    expect(mocks.savePendingGoogleOAuth).toHaveBeenCalledWith({
      version: 2,
      purpose: 'signin',
      serverUrl: 'https://loggerythm.logge.top',
      handoffSecret: 'handoff-secret-1234567890',
      expiresAt: expect.any(Number),
    });
    expect(rendered.authRequestInFlightRef.current).toBe(false);
    expect(rendered.setBusy.mock.calls).toEqual([[true], [false]]);
  });

  it('completes Google sign-in immediately when Auth Tab returns the callback URL', async () => {
    const startGoogleLogin = vi.fn(async () => ({
      auth_url: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=123',
      handoff_secret: 'handoff-secret-1234567890',
      expires_in_sec: 600,
    }));
    const completeGoogleLogin = vi.fn(async () => undefined);
    mocks.openGoogleAuthSession.mockResolvedValueOnce({
      type: 'success',
      url: 'loggerythm://auth/google/callback?code=auth-tab-code-12345',
    });
    mocks.consumePendingGoogleOAuth.mockResolvedValueOnce({
      kind: 'claimed',
      pending: {
        version: 2,
        purpose: 'signin',
        serverUrl: 'https://loggerythm.logge.top',
        handoffSecret: 'handoff-secret-1234567890',
        expiresAt: Date.now() + 60_000,
      },
    });
    mocks.useAuth.mockReturnValue({
      login: vi.fn(),
      register: vi.fn(),
      startGoogleLogin,
      completeGoogleLogin,
    });
    const rendered = render();
    const [googleButton] = byType(rendered.tree, 'GoogleAuthButton');

    (googleButton.props.onPress as () => void)();

    await vi.waitFor(() => expect(completeGoogleLogin).toHaveBeenCalledOnce());
    expect(completeGoogleLogin).toHaveBeenCalledWith(
      'auth-tab-code-12345',
      'handoff-secret-1234567890',
      'https://loggerythm.logge.top',
    );
    expect(mocks.announce).toHaveBeenCalledExactlyOnceWith(strings.auth.signedIn);
    expect(rendered.authRequestInFlightRef.current).toBe(true);
    expect(rendered.setBusy.mock.calls).toEqual([[true], [false]]);
  });

  it('clears pending state when Auth Tab is cancelled or returns an unexpected URI', async () => {
    const startGoogleLogin = vi.fn(async () => ({
      auth_url: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=123',
      handoff_secret: 'handoff-secret-1234567890',
      expires_in_sec: 600,
    }));
    mocks.useAuth.mockReturnValue({
      login: vi.fn(),
      register: vi.fn(),
      startGoogleLogin,
      completeGoogleLogin: vi.fn(),
    });

    mocks.openGoogleAuthSession.mockResolvedValueOnce({ type: 'cancel' });
    const cancelled = render();
    (byType(cancelled.tree, 'GoogleAuthButton')[0].props.onPress as () => void)();
    await vi.waitFor(() =>
      expect(cancelled.setError).toHaveBeenCalledWith(strings.auth.googleSignInCancelled),
    );
    expect(mocks.clearPendingGoogleOAuth).toHaveBeenCalledOnce();
    expect(cancelled.authRequestInFlightRef.current).toBe(false);

    mocks.clearPendingGoogleOAuth.mockClear();
    mocks.openGoogleAuthSession.mockResolvedValueOnce({
      type: 'success',
      url: 'loggerythm://unexpected-route',
    });
    const badUri = render();
    (byType(badUri.tree, 'GoogleAuthButton')[0].props.onPress as () => void)();
    await vi.waitFor(() =>
      expect(badUri.setError).toHaveBeenCalledWith(strings.auth.googleSignInFailed),
    );
    expect(mocks.clearPendingGoogleOAuth).toHaveBeenCalledOnce();
    expect(badUri.authRequestInFlightRef.current).toBe(false);
  });

  it('ignores a Google launch callback that a flow already took (sign-out after a cold start)', async () => {
    const { markGoogleCallbackHandled } = await import('../auth/googleOAuth');
    const url = 'loggerythm://auth/google/callback?code=already-linked-1234567890';
    markGoogleCallbackHandled(url);
    mocks.linkingGetInitialURL.mockResolvedValueOnce(url);
    mocks.useAuth.mockReturnValue({
      login: vi.fn(),
      register: vi.fn(),
      startGoogleLogin: vi.fn(),
      completeGoogleLogin: vi.fn(),
    });
    const rendered = render();
    const effect = mocks.useEffect.mock.calls[0]?.[0] as (() => (() => void) | void);
    const cleanup = effect();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(mocks.consumePendingGoogleOAuth).not.toHaveBeenCalled();
    expect(rendered.setError).not.toHaveBeenCalled();
    if (typeof cleanup === 'function') cleanup();
  });

  it('handles Google OAuth callbacks for success, cancellation, and expired state', async () => {
    const completeGoogleLogin = vi.fn(async () => undefined);
    mocks.useAuth.mockReturnValue({
      login: vi.fn(),
      register: vi.fn(),
      startGoogleLogin: vi.fn(),
      completeGoogleLogin,
    });
    const rendered = render();
    const effect = mocks.useEffect.mock.calls[0]?.[0] as (() => (() => void) | void);
    const cleanup = effect();
    const listener = mocks.linkingAddEventListener.mock.calls[0]?.[1] as
      ((event: { url: string }) => void);

    mocks.consumePendingGoogleOAuth.mockResolvedValueOnce({
      kind: 'claimed',
      pending: {
        version: 2,
        purpose: 'signin',
        serverUrl: 'https://loggerythm.logge.top',
        handoffSecret: 'handoff-secret-1234567890',
        expiresAt: Date.now() + 60_000,
      },
    });
    listener({ url: 'loggerythm://auth/google/callback?code=exchange-code-1234567890' });
    await vi.waitFor(() => expect(completeGoogleLogin).toHaveBeenCalledOnce());
    expect(completeGoogleLogin).toHaveBeenCalledWith(
      'exchange-code-1234567890',
      'handoff-secret-1234567890',
      'https://loggerythm.logge.top',
    );
    expect(mocks.announce).toHaveBeenCalledExactlyOnceWith(strings.auth.signedIn);

    rendered.authRequestInFlightRef.current = false;
    rendered.setError.mockClear();
    mocks.consumePendingGoogleOAuth.mockResolvedValueOnce({
      kind: 'claimed',
      pending: {
        version: 2,
        purpose: 'signin',
        serverUrl: 'https://loggerythm.logge.top',
        handoffSecret: 'handoff-secret-1234567890',
        expiresAt: Date.now() + 60_000,
      },
    });
    listener({ url: 'loggerythm://auth/google/callback?error=access_denied' });
    await vi.waitFor(() =>
      expect(rendered.setError).toHaveBeenCalledWith(strings.auth.googleSignInCancelled),
    );

    rendered.setError.mockClear();
    mocks.consumePendingGoogleOAuth.mockResolvedValueOnce({ kind: 'none' });
    listener({ url: 'loggerythm://auth/google/callback?code=stale' });
    await vi.waitFor(() =>
      expect(rendered.setError).toHaveBeenCalledWith(strings.auth.googleSessionExpired),
    );

    rendered.setError.mockClear();
    mocks.consumePendingGoogleOAuth.mockResolvedValueOnce({ kind: 'expired' });
    listener({ url: 'loggerythm://auth/google/callback?code=late' });
    await vi.waitFor(() =>
      expect(rendered.setError).toHaveBeenCalledWith(strings.auth.googleSessionExpired),
    );

    // The server refuses a Google sign-in for an existing unlinked account.
    rendered.setError.mockClear();
    mocks.consumePendingGoogleOAuth.mockResolvedValueOnce({
      kind: 'claimed',
      pending: {
        version: 2,
        purpose: 'signin',
        serverUrl: 'https://loggerythm.logge.top',
        handoffSecret: 'handoff-secret-1234567890',
        expiresAt: Date.now() + 60_000,
      },
    });
    listener({ url: 'loggerythm://auth/google/callback?error=google_link_required' });
    await vi.waitFor(() =>
      expect(rendered.setError).toHaveBeenCalledWith(strings.auth.googleLinkRequired),
    );
    expect(mocks.consumePendingGoogleOAuth.mock.calls.every(([purpose]) => purpose === 'signin'))
      .toBe(true);

    if (typeof cleanup === 'function') cleanup();
  });

  it.each([
    ['access_denied', strings.auth.googleSignInCancelled],
    ['google_link_required', strings.auth.googleLinkRequired],
  ])('reports %s once per Google handoff despite repeated callback URLs', async (error, message) => {
    const url = `loggerythm://auth/google/callback?error=${error}`;
    const startGoogleLogin = vi.fn(async () => ({
      auth_url: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=123',
      handoff_secret: 'handoff-secret-1234567890',
      expires_in_sec: 600,
    }));
    const completeGoogleLogin = vi.fn();
    mocks.useAuth.mockReturnValue({
      login: vi.fn(), register: vi.fn(), startGoogleLogin, completeGoogleLogin,
    });
    const rendered = render();
    const cleanup = (mocks.useEffect.mock.calls[0][0] as () => () => void)();
    const listener = mocks.linkingAddEventListener.mock.calls[0][1] as (event: { url: string }) => void;
    const [googleButton] = byType(rendered.tree, 'GoogleAuthButton');
    for (let attempt = 1; attempt <= 2; attempt++) {
      rendered.setError.mockClear();
      mocks.openGoogleAuthSession.mockResolvedValueOnce({ type: 'success', url });
      mocks.consumePendingGoogleOAuth.mockResolvedValueOnce({
        kind: 'claimed',
        pending: {
          version: 2, purpose: 'signin', serverUrl: 'https://loggerythm.logge.top',
          handoffSecret: `handoff-secret-${attempt}`, expiresAt: Date.now() + 60_000,
        },
      });
      (googleButton.props.onPress as () => void)();
      await vi.waitFor(() => expect(rendered.authRequestInFlightRef.current).toBe(false));
      listener({ url }); // Android also delivers the Auth Tab result via Linking.
      await Promise.resolve();
      expect(rendered.setError.mock.calls).toEqual([[null], [message]]);
      expect(mocks.consumePendingGoogleOAuth).toHaveBeenCalledTimes(attempt);
    }
    expect(completeGoogleLogin).not.toHaveBeenCalled();
    cleanup();
  });

  it('reports a profile link callback that arrives after sign-out instead of dropping it', async () => {
    const completeGoogleLogin = vi.fn(async () => undefined);
    mocks.useAuth.mockReturnValue({
      login: vi.fn(),
      register: vi.fn(),
      startGoogleLogin: vi.fn(),
      completeGoogleLogin,
    });
    const rendered = render();
    const effect = mocks.useEffect.mock.calls[0]?.[0] as (() => (() => void) | void);
    const cleanup = effect();
    const listener = mocks.linkingAddEventListener.mock.calls[0]?.[1] as
      ((event: { url: string }) => void);

    mocks.consumePendingGoogleOAuth.mockResolvedValueOnce({ kind: 'other-purpose', purpose: 'link' });
    listener({ url: 'loggerythm://auth/google/callback?code=link-code-1234567890' });
    await vi.waitFor(() =>
      expect(mocks.consumePendingGoogleOAuth).toHaveBeenCalledExactlyOnceWith('signin'),
    );
    // The session ended while the browser was open: the link cannot finish,
    // so its state is dropped and the user is told instead of a silent no-op.
    await vi.waitFor(() =>
      expect(rendered.setError).toHaveBeenCalledWith(strings.auth.googleLinkSignedOut),
    );
    expect(mocks.clearPendingGoogleOAuth).toHaveBeenCalledOnce();
    expect(completeGoogleLogin).not.toHaveBeenCalled();
    expect(rendered.setBusy).not.toHaveBeenCalled();
    const { isGoogleCallbackHandled } = await import('../auth/googleOAuth');
    expect(isGoogleCallbackHandled('loggerythm://auth/google/callback?code=link-code-1234567890')).toBe(true);

    if (typeof cleanup === 'function') cleanup();
  });

  it('signs in with a passkey: options, Credential Manager, then the session commit', async () => {
    const options = { challenge: 'c1', rpId: 'loggerythm.logge.top' };
    const credential = { id: 'cred', response: {} };
    const startPasskeyLogin = vi.fn(async () => ({
      challenge_id: 'token-1', options, expires_in_sec: 600,
    }));
    const completePasskeyLogin = vi.fn(async () => undefined);
    mocks.getPasskeyCredential.mockResolvedValue(credential);
    mocks.useAuth.mockReturnValue({ startPasskeyLogin, completePasskeyLogin });
    const rendered = render();
    const [passkeyButton] = byType(rendered.tree, 'PasskeyAuthButton');
    expect(passkeyButton.props.creatingAccount).toBe(false);

    (passkeyButton.props.onPress as () => void)();

    await vi.waitFor(() =>
      expect(completePasskeyLogin).toHaveBeenCalledExactlyOnceWith(
        'token-1', credential, 'https://loggerythm.logge.top',
      ),
    );
    expect(startPasskeyLogin).toHaveBeenCalledExactlyOnceWith('https://loggerythm.logge.top');
    expect(mocks.getPasskeyCredential).toHaveBeenCalledExactlyOnceWith(options);
    expect(mocks.announce).toHaveBeenCalledWith(strings.auth.signedIn);
    expect(rendered.setPasskeyBusy.mock.calls).toEqual([[true], [false]]);
    expect(rendered.authRequestInFlightRef.current).toBe(true);
  });

  it('creates a passwordless account with the form identity and a device-named passkey', async () => {
    const options = { challenge: 'c2' };
    const credential = { id: 'new', response: {} };
    const startPasskeySignup = vi.fn(async () => ({
      challenge_id: 'token-2', options, expires_in_sec: 600,
    }));
    const completePasskeySignup = vi.fn(async () => undefined);
    mocks.createPasskeyCredential.mockResolvedValue(credential);
    mocks.useAuth.mockReturnValue({ startPasskeySignup, completePasskeySignup });
    const rendered = render({ mode: 'create-account', email: ' Person@Example.test ' });
    const [passkeyButton] = byType(rendered.tree, 'PasskeyAuthButton');

    (passkeyButton.props.onPress as () => void)();

    await vi.waitFor(() => expect(completePasskeySignup).toHaveBeenCalled());
    expect(startPasskeySignup).toHaveBeenCalledExactlyOnceWith(
      { email: 'person@example.test', display_name: 'Person', invite: 'invite' },
      'https://loggerythm.logge.top',
    );
    expect(completePasskeySignup).toHaveBeenCalledExactlyOnceWith(
      'token-2', credential, 'LoggeRythm-App auf Pixel 7', 'https://loggerythm.logge.top',
    );
    expect(mocks.announce).toHaveBeenCalledWith(strings.auth.accountCreated);
  });

  it('validates the passwordless identity locally and maps Credential Manager outcomes', async () => {
    const startPasskeySignup = vi.fn();
    mocks.useAuth.mockReturnValue({ startPasskeySignup });
    const invalid = render({ mode: 'create-account', displayName: '   ' });
    (byType(invalid.tree, 'PasskeyAuthButton')[0].props.onPress as () => void)();
    expect(invalid.setError).toHaveBeenLastCalledWith(strings.auth.displayNameRequired);
    expect(startPasskeySignup).not.toHaveBeenCalled();

    const startPasskeyLogin = vi.fn(async () => ({
      challenge_id: 'token-3', options: { challenge: 'c3' }, expires_in_sec: 600,
    }));
    const completePasskeyLogin = vi.fn();
    mocks.useAuth.mockReturnValue({ startPasskeyLogin, completePasskeyLogin });
    for (const [code, message] of [
      ['passkey-cancelled', strings.auth.passkeyCancelled],
      ['passkey-none', strings.auth.passkeyNone],
      ['passkey-rp-rejected', strings.auth.passkeyRpRejected],
    ] as const) {
      mocks.getPasskeyCredential.mockRejectedValueOnce(
        Object.assign(new Error('native detail'), { code }),
      );
      const rendered = render();
      (byType(rendered.tree, 'PasskeyAuthButton')[0].props.onPress as () => void)();
      await vi.waitFor(() => expect(rendered.setError).toHaveBeenLastCalledWith(message));
      expect(rendered.authRequestInFlightRef.current).toBe(false);
    }
    expect(completePasskeyLogin).not.toHaveBeenCalled();
  });

  it('starts on the first field on TV, puts submit before the server field and drops typing extras', () => {
    mocks.useAuth.mockReturnValue({});
    mocks.tvEnv = { isTv: true, overscan: { top: 27, right: 48, bottom: 27, left: 48 } };
    const { tree } = render();

    const order = elements(tree)
      .map((element) => element.props.testID)
      .filter((testID): testID is string => typeof testID === 'string' && testID.startsWith('login-'));
    expect([...new Set(order)]).toEqual([
      'login-email', 'login-password', 'login-submit', 'login-server', 'login-server-hint',
    ]);
    expect(byTestId(tree, 'login-email').props.autoFocus).toBe(true);
    expect(byTestId(tree, 'login-email').props.tvFocusRing).toBe(true);
    expect(byType(tree, 'BrandLockup')[0].props.accessible).toBe(false);
    expect(byType(tree, 'GuestJamEntry')).toHaveLength(0);
    expect(queryByTestId(tree, 'auth-mode-toggle')).toBeNull();
  });

  it('keeps the way back to sign-in on a TV that an invite link switched to registration', () => {
    mocks.useAuth.mockReturnValue({});
    mocks.tvEnv = { isTv: true, overscan: { top: 27, right: 48, bottom: 27, left: 48 } };
    const { tree } = render({ mode: 'create-account' });

    expect(byTestId(tree, 'register-display-name').props.autoFocus).toBe(true);
    expect(byTestId(tree, 'login-email').props.autoFocus).toBeUndefined();
    expect(byTestId(tree, 'auth-mode-toggle')).toBeDefined();
  });

  it('shows a server field error by the submit button on TV, where the field is below the fold', () => {
    mocks.useAuth.mockReturnValue({});
    mocks.tvEnv = { isTv: true, overscan: { top: 27, right: 48, bottom: 27, left: 48 } };
    const { tree } = render({ error: strings.auth.serverInvalid });

    expect(byTestId(tree, 'auth-error')).toBeDefined();
    expect(byTestId(tree, 'login-server').props.error).toBeNull();
  });
});
