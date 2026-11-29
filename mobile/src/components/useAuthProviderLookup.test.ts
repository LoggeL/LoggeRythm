import { beforeEach, describe, expect, it, vi } from 'vitest';
import { lookupAuthProviders } from './useAuthProviderLookup';

const mocks = vi.hoisted(() => ({ getAuthProviders: vi.fn() }));

vi.mock('../api/endpoints', () => ({ getAuthProviders: mocks.getAuthProviders }));
vi.mock('../api/client', () => ({ ApiError: class ApiError extends Error {} }));
vi.mock('../config', () => ({ normalizeSignInApiBase: (url: string) => url }));
vi.mock('../auth/presentationError', () => ({ presentError: vi.fn() }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('lookupAuthProviders', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shares one request per server so every button sees the same answer', async () => {
    const pending = deferred<{ google: boolean; passkey: boolean }>();
    mocks.getAuthProviders.mockReturnValueOnce(pending.promise);
    const passkey = lookupAuthProviders('https://a.test', new AbortController().signal);
    const google = lookupAuthProviders('https://a.test', new AbortController().signal);
    expect(mocks.getAuthProviders).toHaveBeenCalledTimes(1);

    const failure = new Error('offline');
    pending.reject(failure);
    await expect(passkey).rejects.toBe(failure);
    await expect(google).rejects.toBe(failure);

    // A settled request is not reused: the next lookup asks again.
    mocks.getAuthProviders.mockResolvedValueOnce({ google: false, passkey: true });
    await expect(lookupAuthProviders('https://a.test', new AbortController().signal)).resolves.toEqual({
      google: false,
      passkey: true,
    });
    expect(mocks.getAuthProviders).toHaveBeenCalledTimes(2);
  });

  it('aborts the shared request only after every caller aborted', () => {
    const signals: AbortSignal[] = [];
    mocks.getAuthProviders.mockImplementation((_server: string, signal: AbortSignal) => {
      signals.push(signal);
      return new Promise(() => undefined);
    });
    const first = new AbortController();
    const second = new AbortController();
    void lookupAuthProviders('https://b.test', first.signal);
    void lookupAuthProviders('https://b.test', second.signal);
    first.abort();
    expect(signals[0]?.aborted).toBe(false);
    second.abort();
    expect(signals[0]?.aborted).toBe(true);

    // Once aborted, a new caller gets a fresh request instead of the dead one.
    void lookupAuthProviders('https://b.test', new AbortController().signal);
    expect(signals).toHaveLength(2);
    expect(signals[1]?.aborted).toBe(false);
  });

  it('keeps servers apart', () => {
    mocks.getAuthProviders.mockReturnValue(new Promise(() => undefined));
    void lookupAuthProviders('https://c.test', new AbortController().signal);
    void lookupAuthProviders('https://d.test', new AbortController().signal);
    expect(mocks.getAuthProviders).toHaveBeenCalledTimes(2);
  });
});
