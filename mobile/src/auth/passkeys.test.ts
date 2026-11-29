import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/error';
import { strings } from '../localization';

const platform = vi.hoisted(() => ({
  OS: 'android',
  constants: { Model: 'Pixel 7' } as { Model?: unknown },
}));
const native = vi.hoisted(() => ({ module: undefined as unknown }));

vi.mock('react-native', () => ({
  Platform: platform,
  NativeModules: {
    get LoggeRythmPasskeys() {
      return native.module;
    },
  },
}));

const {
  createPasskeyCredential,
  defaultPasskeyName,
  getPasskeyCredential,
  isPasskeyCancellation,
  nativePasskeys,
  passkeyErrorMessage,
  PasskeyResponseError,
} = await import('./passkeys');

function nativeError(code: string) {
  return Object.assign(new Error(`native ${code}`), { code });
}

describe('passkey bridge', () => {
  beforeEach(() => {
    platform.OS = 'android';
    platform.constants = { Model: 'Pixel 7' };
    native.module = undefined;
    vi.restoreAllMocks();
  });

  it('fails loudly when the native module is missing or the platform is not Android', () => {
    expect(() => nativePasskeys()).toThrow(/not linked/);
    platform.OS = 'ios';
    expect(() => nativePasskeys()).toThrow(/Android only/);
  });

  it('hands Credential Manager the exact options JSON and parses its response', async () => {
    const port = {
      createPasskey: vi.fn(async () => JSON.stringify({ id: 'cred', response: { attestationObject: 'a' } })),
      getPasskey: vi.fn(async () => JSON.stringify({ id: 'cred', response: { signature: 's' } })),
    };
    const options = { challenge: 'abc', rp: { id: 'loggerythm.logge.top' } };
    await expect(createPasskeyCredential(options, port)).resolves.toEqual({
      id: 'cred',
      response: { attestationObject: 'a' },
    });
    expect(port.createPasskey).toHaveBeenCalledWith(JSON.stringify(options));
    await expect(getPasskeyCredential({ challenge: 'x' }, port)).resolves.toMatchObject({ id: 'cred' });
    expect(port.getPasskey).toHaveBeenCalledWith('{"challenge":"x"}');
  });

  it.each([
    ['not json', /not JSON/],
    ['[]', /JSON object/],
    ['{"response":{}}', /credential id/],
    ['{"id":"x"}', /response object/],
  ])('rejects a malformed Credential Manager response %s', async (raw, pattern) => {
    const port = { createPasskey: vi.fn(async () => raw), getPasskey: vi.fn() };
    const failure = createPasskeyCredential({ challenge: 'c' }, port);
    await expect(failure).rejects.toBeInstanceOf(PasskeyResponseError);
    await expect(createPasskeyCredential({ challenge: 'c' }, port)).rejects.toThrow(pattern);
  });

  it('maps native outcomes to specific localized causes', () => {
    expect(isPasskeyCancellation(nativeError('passkey-cancelled'))).toBe(true);
    expect(isPasskeyCancellation(new Error('x'))).toBe(false);
    const cases: [string, string][] = [
      ['passkey-none', strings.auth.passkeyNone],
      ['passkey-unsupported', strings.auth.passkeyUnsupported],
      ['passkey-rp-rejected', strings.auth.passkeyRpRejected],
      ['passkey-exists', strings.auth.passkeyExists],
      ['passkey-not-allowed', strings.auth.passkeyNotAllowed],
      ['passkey-busy', strings.auth.passkeyBusy],
      ['passkey-no-activity', strings.auth.passkeyNoActivity],
      ['passkey-unexpected-response', strings.auth.passkeyInvalidResponse],
    ];
    for (const [code, message] of cases) {
      expect(passkeyErrorMessage(nativeError(code), 'fallback')).toBe(message);
    }
  });

  it('logs unknown failures instead of showing raw diagnostics', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failure = nativeError('passkey-failed');
    expect(passkeyErrorMessage(failure, 'fallback')).toBe('fallback');
    expect(logged).toHaveBeenCalledWith('Passkey ceremony failed', failure);
    expect(passkeyErrorMessage(new PasskeyResponseError('bad'), 'fallback')).toBe(
      strings.auth.passkeyInvalidResponse,
    );
  });

  it('explains an unknown passkey only for sign-in 404s', () => {
    const unknown = new ApiError(404, '{"detail":"x"}', 'x');
    expect(passkeyErrorMessage(unknown, 'fallback', { signingIn: true })).toBe(
      strings.auth.passkeyUnknown,
    );
    expect(passkeyErrorMessage(unknown, 'fallback')).not.toBe(strings.auth.passkeyUnknown);
    // A failed check of a known passkey (wrong origin, bad signature) must not
    // tell the user to delete a passkey that is registered.
    const rejected = new ApiError(401, '{"detail":"x"}', 'x');
    expect(passkeyErrorMessage(rejected, 'fallback', { signingIn: true })).not.toBe(
      strings.auth.passkeyUnknown,
    );
  });

  it('names a new passkey after the device model', () => {
    expect(defaultPasskeyName()).toBe(strings.auth.passkeyDefaultName('Pixel 7'));
    platform.constants = {};
    expect(() => defaultPasskeyName()).toThrow(/Platform.constants.Model/);
  });
});
