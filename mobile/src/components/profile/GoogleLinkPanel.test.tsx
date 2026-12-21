import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from '../../api/types';
import type { GoogleLinkStatus } from '../../auth/googleLink';
import { strings } from '../../localization';
import { byTestId, queryByTestId } from '../../test/render';
import { GoogleLinkPanel, GoogleLinkSection } from './GoogleLinkPanel';

const mocks = vi.hoisted(() => ({
  useAuth: vi.fn(),
  useAuthProviderLookup: vi.fn(),
  status: { kind: 'idle' } as GoogleLinkStatus,
  startGoogleLinkFlow: vi.fn(),
  openGoogleAuthSession: vi.fn(),
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    default: actual,
    useSyncExternalStore: (_subscribe: unknown, getSnapshot: () => unknown) => getSnapshot(),
  };
});
vi.mock('react-native', () => ({
  StyleSheet: { create: <T,>(styles: T): T => styles },
  View: 'View',
}));
vi.mock('expo-secure-store', () => ({
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn(),
  deleteItemAsync: vi.fn(),
}));
vi.mock('../../auth/authBrowser', () => ({
  openGoogleAuthSession: mocks.openGoogleAuthSession,
}));
vi.mock('../../auth/AuthContext', () => ({ useAuth: mocks.useAuth }));
vi.mock('../useAuthProviderLookup', () => ({ useAuthProviderLookup: mocks.useAuthProviderLookup }));
vi.mock('../../auth/googleLink', () => ({
  getGoogleLinkStatus: () => mocks.status,
  subscribeGoogleLinkStatus: () => () => undefined,
  startGoogleLinkFlow: mocks.startGoogleLinkFlow,
}));
vi.mock('../ui', () => ({ ActionButton: 'ActionButton', AppText: 'AppText', Surface: 'Surface' }));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));

const user: User = {
  id: 7,
  email: 'person@example.test',
  display_name: 'Person',
  is_admin: false,
  is_approved: true,
  avatar_url: null,
};
const startGoogleLink = vi.fn();
const completeGoogleLink = vi.fn();

describe('GoogleLinkSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.status = { kind: 'idle' };
    mocks.useAuth.mockReturnValue({ user, startGoogleLink, completeGoogleLink });
    mocks.useAuthProviderLookup.mockReturnValue({ server: 'https://music.example.test', kind: 'ready' });
    mocks.startGoogleLinkFlow.mockResolvedValue(undefined);
    mocks.openGoogleAuthSession.mockResolvedValue({ type: 'opened-custom-tab' });
  });

  it('asks the session origin whether it offers Google and hides itself otherwise', () => {
    mocks.useAuthProviderLookup.mockReturnValueOnce(null);
    expect(GoogleLinkSection({ apiBase: 'https://music.example.test' })).toBeNull();
    mocks.useAuthProviderLookup.mockReturnValueOnce({ server: 'https://music.example.test', kind: 'hidden' });
    expect(GoogleLinkSection({ apiBase: 'https://music.example.test' })).toBeNull();
    expect(mocks.useAuthProviderLookup).toHaveBeenCalledWith(
      'https://music.example.test',
      'google',
      strings.auth.googleLinkProvidersFailed,
    );

    mocks.useAuthProviderLookup.mockReturnValueOnce({
      server: 'https://music.example.test',
      kind: 'error',
      message: 'Lookup failed',
    });
    const tree = GoogleLinkSection({ apiBase: 'https://music.example.test' });
    expect(byTestId(tree, 'google-link-provider-error').props.children).toBe('Lookup failed');
    expect(queryByTestId(tree, 'google-link-start')).toBeNull();
  });

  it('offers "Mit Google verknüpfen" to an unlinked account and starts the flow on the session origin', async () => {
    const tree = GoogleLinkSection({ apiBase: 'https://music.example.test' });
    const button = byTestId(tree, 'google-link-start');
    expect(button.props.label).toBe(strings.auth.googleLinkAction);
    expect(byTestId(tree, 'profile-google-link').props).toBeDefined();

    (button.props.onPress as () => void)();
    expect(mocks.startGoogleLinkFlow).toHaveBeenCalledOnce();
    const deps = mocks.startGoogleLinkFlow.mock.calls[0]?.[0] as {
      startGoogleLink: unknown;
      completeGoogleLink: unknown;
      sessionApiBase: () => string;
      openAuthSession: (url: string) => Promise<unknown>;
    };
    expect(deps.startGoogleLink).toBe(startGoogleLink);
    expect(deps.completeGoogleLink).toBe(completeGoogleLink);
    expect(deps.sessionApiBase()).toBe('https://music.example.test');
    await deps.openAuthSession('https://accounts.google.com/o/oauth2/v2/auth');
    expect(mocks.openGoogleAuthSession).toHaveBeenCalledExactlyOnceWith(
      'https://accounts.google.com/o/oauth2/v2/auth',
    );
  });

  it('shows the linked state without the action once google_linked is true', () => {
    mocks.useAuth.mockReturnValue({ user: { ...user, google_linked: true }, startGoogleLink });
    mocks.status = { kind: 'linked' };
    const tree = GoogleLinkSection({ apiBase: 'https://music.example.test' });
    expect(queryByTestId(tree, 'google-link-start')).toBeNull();
    expect(byTestId(tree, 'google-link-status').props.children).toBe(strings.auth.googleLinkSucceeded);
  });
});

describe('GoogleLinkPanel', () => {
  it('reflects every flow status', () => {
    const render = (status: GoogleLinkStatus, linked = false) =>
      GoogleLinkPanel({ linked, status, onLink: vi.fn() });

    let tree = render({ kind: 'starting' });
    expect(byTestId(tree, 'google-link-start').props).toMatchObject({
      label: strings.auth.googleLinkStarting,
      busy: true,
      disabled: true,
    });
    expect(queryByTestId(tree, 'google-link-status')).toBeNull();

    tree = render({ kind: 'browser' });
    expect(byTestId(tree, 'google-link-status').props.children).toBe(strings.auth.googleLinkWaiting);
    // The browser may have been closed without coming back: starting over stays possible.
    expect(byTestId(tree, 'google-link-start').props.disabled).toBe(false);

    tree = render({ kind: 'completing' });
    expect(byTestId(tree, 'google-link-status').props.children).toBe(strings.auth.googleLinkCompleting);
    expect(byTestId(tree, 'google-link-start').props.disabled).toBe(true);

    tree = render({ kind: 'error', message: strings.auth.googleAccountInUse });
    const error = byTestId(tree, 'google-link-error');
    expect(error.props.children).toBe(strings.auth.googleAccountInUse);
    expect(error.props.accessibilityRole).toBe('alert');
    expect(byTestId(tree, 'google-link-start').props.disabled).toBe(false);

    tree = render({ kind: 'idle' }, true);
    expect(queryByTestId(tree, 'google-link-start')).toBeNull();
    expect(queryByTestId(tree, 'google-link-status')).toBeNull();
  });
});
