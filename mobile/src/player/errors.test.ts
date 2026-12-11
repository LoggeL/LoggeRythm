import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/error';
import { PlayerNativeCommandError } from './nativePlayerPort';

const mocks = vi.hoisted(() => ({
  recordBackgroundDiagnostic: vi.fn(async () => true),
}));

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useSyncExternalStore: <T,>(_subscribe: unknown, snapshot: () => T): T => snapshot(),
}));
vi.mock('react-native', () => ({ NativeEventEmitter: vi.fn(), NativeModules: {} }));
vi.mock('./nativeAudioCraft', () => ({
  recordBackgroundDiagnostic: mocks.recordBackgroundDiagnostic,
}));

const {
  playerFailureMessage,
  reportPlayerError,
  // Not a hook call here: the store subscription is mocked to a plain read.
  usePlayerError: readShownError,
  UserFacingPlayerError,
} = await import('./errors');

describe('player error presentation', () => {
  it('hides native and transport diagnostics behind action-specific copy', () => {
    const privateDetail = 'MediaCodec failed; cookie=private; host=db.internal.example';

    expect(playerFailureMessage('Playback failed', new Error(privateDetail)))
      .toBe('Playback failed');
    expect(playerFailureMessage('Playback failed', privateDetail))
      .toBe('Playback failed');
  });

  it('renders only explicitly marked, already-localized recovery detail', () => {
    expect(playerFailureMessage(
      'Playback stopped',
      new UserFacingPlayerError('The track remained unavailable after three attempts.'),
    )).toBe('Playback stopped: The track remained unavailable after three attempts.');
  });
});

describe('shown player errors', () => {
  let consoleError: ReturnType<typeof vi.spyOn>;
  // Each test starts an hour later, outside the previous test's one-minute record window.
  let now = Date.parse('2026-12-11T10:00:00Z');

  beforeEach(() => {
    now += 60 * 60_000;
    vi.useFakeTimers({ now });
    vi.clearAllMocks();
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    consoleError.mockRestore();
    vi.useRealTimers();
  });

  const shown = (headline: string, error: unknown) => {
    reportPlayerError(headline, error);
    return readShownError();
  };
  const settle = () => vi.advanceTimersByTimeAsync(0);

  it.each([
    ['native playback', new UserFacingPlayerError('Long.', { facts: { errorCode: 2004, status: 404 } }), 'P2004'],
    ['API', new ApiError(502, 'body', 'GET https://host.test/x returned 502'), 'HTTP 502'],
    ['unreachable API', new ApiError(0, '', 'timed out'), 'NETWORK'],
    ['rejected command', new PlayerNativeCommandError('play', 'native-rejected', { code: 'player-operation-failed' }), 'player-operation-failed'],
    ['command without a native code', new PlayerNativeCommandError('play', 'source-unavailable'), 'source-unavailable'],
    ['recovery category', new UserFacingPlayerError('Long.', { facts: { category: 'source' } }), 'REC-SOURCE'],
    ['wrapped API error', new UserFacingPlayerError('Long.', { cause: new ApiError(500, '', 'x') }), 'HTTP 500'],
    ['anything else', new TypeError('secret detail'), 'TypeError'],
    ['non-error', 'secret detail', 'NonError'],
  ])('derives the code of a %s failure', (_label, error, code) => {
    expect(shown('Failed', error)?.code).toBe(code);
  });

  it('keeps the long text and native names for the expanded view', () => {
    expect(shown('Stopped', new UserFacingPlayerError('The long sentence.', {
      facts: { errorCode: 2004, errorName: 'ERROR_CODE_IO_BAD_HTTP_STATUS', status: 404 },
    }))).toMatchObject({
      headline: 'Stopped',
      detail: 'The long sentence.',
      technical: 'ERROR_CODE_IO_BAD_HTTP_STATUS · HTTP 404',
    });
    expect(shown('Play failed', new PlayerNativeCommandError('play', 'native-rejected'))?.detail)
      .toBe('play: native-rejected');
    expect(shown('Failed', new Error('private'))).toMatchObject({ detail: null, technical: null });
  });

  it('records what was shown without error messages or URLs', async () => {
    shown(
      'Transfer to https://host.test/x?token=secret failed',
      new ApiError(502, 'secret body', 'GET https://host.test/y?token=secret returned 502'),
    );
    await settle();
    expect(mocks.recordBackgroundDiagnostic).toHaveBeenCalledExactlyOnceWith('player-error-shown', {
      shown_code: 'HTTP 502',
      headline: 'Transfer to failed',
      error_class: 'ApiError',
      http_status: 502,
    });

    vi.clearAllMocks();
    shown('Command failed', new PlayerNativeCommandError('play', 'native-rejected', {
      code: 'player-operation-failed',
      message: 'Cookie: secret',
    }));
    await settle();
    expect(mocks.recordBackgroundDiagnostic).toHaveBeenCalledExactlyOnceWith('player-error-shown', {
      shown_code: 'player-operation-failed',
      headline: 'Command failed',
      error_class: 'PlayerNativeCommandError',
      native_code: 'player-operation-failed',
    });
  });

  it('records the same code and headline at most once per minute', async () => {
    const error = new ApiError(503, '', 'x');
    shown('Repeated', error);
    shown('Repeated', error);
    vi.setSystemTime(Date.now() + 59_000);
    shown('Repeated', error);
    shown('Other headline', error);
    await settle();
    expect(mocks.recordBackgroundDiagnostic).toHaveBeenCalledTimes(2);

    vi.setSystemTime(Date.now() + 1_000);
    shown('Repeated', error);
    await settle();
    expect(mocks.recordBackgroundDiagnostic).toHaveBeenCalledTimes(3);
  });

  it('still shows the error and logs loudly when recording fails', async () => {
    const refused = new Error('diagnostics-outbox-failed');
    mocks.recordBackgroundDiagnostic.mockRejectedValueOnce(refused);
    expect(shown('Refused', new Error('x'))?.headline).toBe('Refused');
    await settle();
    expect(consoleError.mock.calls.at(-1)?.[1]).toBe(refused);

    mocks.recordBackgroundDiagnostic.mockImplementationOnce(() => {
      throw new Error('not available');
    });
    expect(shown('Missing method', new Error('x'))?.headline).toBe('Missing method');
    await settle();
    expect(consoleError.mock.calls.at(-1)?.[0]).toContain('player-error-shown');
  });
});
