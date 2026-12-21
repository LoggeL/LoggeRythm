import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  stored: { value: null as string | null },
  setItemAsync: vi.fn(),
  deleteItemAsync: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(async () => null), removeItem: vi.fn(async () => undefined) },
}));
vi.mock('expo-secure-store', () => ({
  getItemAsync: async () => mocks.stored.value,
  setItemAsync: mocks.setItemAsync,
  deleteItemAsync: mocks.deleteItemAsync,
}));
vi.mock('../config', async (importOriginal) => ({
  ...await importOriginal<typeof import('../config')>(),
  getApiBase: async () => 'https://music.example.test',
}));
vi.mock('./compatibility', () => ({
  ensureApiCompatibility: async () => undefined,
  resetApiCompatibilityCheck: vi.fn(),
}));

const URL_ME = 'https://music.example.test/api/me';
const user = {
  id: 7, email: 'ada@example.test', display_name: 'Ada', is_admin: false, is_approved: true, avatar_url: null,
};
const session = (token: string) => JSON.stringify({
  version: 1, token, origin: 'https://music.example.test', secure: true,
});

function answer(body: unknown, options: { status?: number; token?: string } = {}): Response {
  return new Response(JSON.stringify(body), {
    status: options.status ?? 200,
    headers: {
      'Content-Type': 'application/json',
      ...(options.token === undefined ? {} : {
        'Set-Cookie': `sf_session=${options.token}; HttpOnly; Secure; Path=/; SameSite=lax`,
      }),
    },
  });
}

/** Like the server: a password change ends the old cookie before its answer is on the way. */
function server() {
  let valid = 'old';
  let release!: () => void;
  const answered = new Promise<void>((resolve) => { release = resolve; });
  const seen: string[] = [];
  mocks.fetch.mockImplementation(async (url: string, init: RequestInit) => {
    const cookie = (init.headers as Record<string, string>).Cookie;
    seen.push(`${init.method} ${new URL(url).pathname} ${cookie}`);
    if (cookie !== `sf_session=${valid}`) return answer({ detail: 'Not authenticated' }, { status: 401 });
    if (init.method !== 'PATCH') return answer({ ok: true });
    valid = 'new';
    await answered;
    return answer(user, { token: 'new' });
  });
  return { seen, release };
}

describe('session replacement by a password change', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    mocks.stored.value = session('old');
    mocks.setItemAsync.mockReset().mockImplementation(async (_key: string, value: string) => {
      mocks.stored.value = value;
    });
    mocks.deleteItemAsync.mockReset().mockImplementation(async () => { mocks.stored.value = null; });
    mocks.fetch.mockReset();
    vi.stubGlobal('fetch', mocks.fetch);
  });

  it('takes over the new session: stored, handed on, and valid for guards taken before', async () => {
    const client = await import('./client');
    const { updateMe } = await import('./endpoints');
    const guard = await client.captureAuthenticatedRequestAuthority();
    const invalidated = vi.fn();
    const replaced = vi.fn();
    client.onSessionInvalidated(invalidated);
    client.onSessionCredentialReplaced(replaced);
    server().release();

    await expect(updateMe({ password: 'new-password' })).resolves.toMatchObject({ id: 7 });

    expect(mocks.stored.value).toBe(session('new'));
    expect(replaced).toHaveBeenCalledExactlyOnceWith({
      origin: 'https://music.example.test',
      headers: { Cookie: 'sf_session=new' },
    });
    await expect(client.authenticatedHeadersFor(URL_ME, guard))
      .resolves.toEqual({ Cookie: 'sf_session=new' });
    await expect(client.apiRequest('/api/me/plays', { authenticatedRequestAuthority: guard }))
      .resolves.toEqual({ ok: true });
    expect(invalidated).not.toHaveBeenCalled();
    expect(mocks.deleteItemAsync).not.toHaveBeenCalled();
  });

  it('keeps the session of a profile update without a password', async () => {
    const client = await import('./client');
    const { updateMe } = await import('./endpoints');
    const replaced = vi.fn();
    client.onSessionCredentialReplaced(replaced);
    mocks.fetch.mockImplementation(async () => answer(user));

    await expect(updateMe({ display_name: 'Ada' })).resolves.toMatchObject({ id: 7 });

    expect(replaced).not.toHaveBeenCalled();
    expect(mocks.setItemAsync).not.toHaveBeenCalled();
    await expect(client.currentSessionCredential())
      .resolves.toMatchObject({ headers: { Cookie: 'sf_session=old' } });
  });

  it('fails loudly when a password change brings no new session', async () => {
    const client = await import('./client');
    const { updateMe } = await import('./endpoints');
    mocks.fetch.mockImplementation(async () => answer(user));

    await expect(updateMe({ password: 'new-password' })).rejects.toBeInstanceOf(
      client.SessionReplacementError,
    );
    expect(mocks.setItemAsync).not.toHaveBeenCalled();
  });

  it('takes over the new session even if the profile in the answer is unreadable', async () => {
    const client = await import('./client');
    const { updateMe } = await import('./endpoints');
    mocks.fetch.mockImplementation(async () => answer({ id: 'broken' }, { token: 'new' }));

    await expect(updateMe({ password: 'new-password' })).rejects.toThrow('invalid response shape');
    await expect(client.currentSessionCredential())
      .resolves.toMatchObject({ headers: { Cookie: 'sf_session=new' } });
  });

  it('repeats a parallel request refused with the old cookie instead of signing out', async () => {
    const client = await import('./client');
    const { updateMe } = await import('./endpoints');
    const invalidated = vi.fn();
    client.onSessionInvalidated(invalidated);
    const api = server();

    const change = updateMe({ password: 'new-password' });
    await vi.waitFor(() => expect(api.seen).toHaveLength(1));
    const parallel = client.apiRequest('/api/library');
    await vi.waitFor(() => expect(api.seen).toHaveLength(2));
    // Whoever asks for a cookie now gets the new one, not the one that already ended.
    const headers = client.authenticatedHeadersFor(URL_ME);
    api.release();

    await expect(change).resolves.toMatchObject({ id: 7 });
    await expect(parallel).resolves.toEqual({ ok: true });
    await expect(headers).resolves.toEqual({ Cookie: 'sf_session=new' });
    expect(api.seen).toEqual([
      'PATCH /api/me sf_session=old',
      'GET /api/library sf_session=old',
      'GET /api/library sf_session=new',
    ]);
    expect(invalidated).not.toHaveBeenCalled();
    expect(mocks.deleteItemAsync).not.toHaveBeenCalled();
  });

  it('still signs out when the session ended for another reason', async () => {
    const client = await import('./client');
    const invalidated = vi.fn();
    client.onSessionInvalidated(invalidated);
    mocks.fetch.mockImplementation(async () => answer({ detail: 'Not authenticated' }, { status: 401 }));

    await expect(client.apiRequest('/api/library')).rejects.toMatchObject({ status: 401 });

    expect(mocks.fetch).toHaveBeenCalledOnce();
    expect(invalidated).toHaveBeenCalledOnce();
  });

  it('stays signed in and names the problem when the new session cannot be stored', async () => {
    const client = await import('./client');
    const { updateMe } = await import('./endpoints');
    const replaced = vi.fn();
    client.onSessionCredentialReplaced(replaced);
    mocks.setItemAsync.mockRejectedValue(new Error('keystore'));
    server().release();

    await expect(updateMe({ password: 'new-password' })).rejects.toMatchObject({
      name: 'SessionReplacementError',
      message: expect.stringContaining('could not be stored'),
    });
    expect(replaced).toHaveBeenCalledOnce();
    await expect(client.apiRequest('/api/library')).resolves.toEqual({ ok: true });
  });

  it('does not bring a session back that was signed out during the change', async () => {
    const client = await import('./client');
    const { updateMe } = await import('./endpoints');
    const replaced = vi.fn();
    client.onSessionCredentialReplaced(replaced);
    const api = server();
    const change = updateMe({ password: 'new-password' });
    await vi.waitFor(() => expect(api.seen).toHaveLength(1));

    await client.clearSession();
    api.release();

    await expect(change).rejects.toThrow('signed out');
    expect(replaced).not.toHaveBeenCalled();
    expect(mocks.stored.value).toBeNull();
    await expect(client.hasSession()).resolves.toBe(false);
  });
});
