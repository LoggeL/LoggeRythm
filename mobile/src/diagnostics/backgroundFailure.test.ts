import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  recordBackgroundDiagnostic: vi.fn(async () => true),
}));

vi.mock('../player/nativeAudioCraft', () => ({
  recordBackgroundDiagnostic: mocks.recordBackgroundDiagnostic,
}));

const {
  BACKGROUND_DIAGNOSTIC_MESSAGE_MAX,
  BACKGROUND_FAILURE_CODES,
  backgroundDiagnosticMessage,
  reportBackgroundFailure,
} = await import('./backgroundFailure');

let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  consoleError.mockRestore();
});

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

describe('backgroundDiagnosticMessage', () => {
  it('names the error class and message on one line', () => {
    expect(backgroundDiagnosticMessage(new TypeError('Daypart mix:\n  HTTP 502'))).toBe('TypeError: Daypart mix: HTTP 502');
    expect(backgroundDiagnosticMessage('boom')).toBe('Non-Error thrown: boom');
  });

  it('names the causes and native reason codes behind a generic error', () => {
    const native = Object.assign(new Error('decrypt'), { code: 'manifest-corrupt' });
    expect(backgroundDiagnosticMessage(new Error('Setup failed', { cause: native })))
      .toBe('Error: Setup failed <- Error [manifest-corrupt]: decrypt');
    expect(backgroundDiagnosticMessage({ code: 'player-session-not-ready' }))
      .toBe('Non-Error thrown: player-session-not-ready');
  });

  it('never lets URLs, cookies, tokens or catalog IDs out', () => {
    const message = backgroundDiagnosticMessage(new Error(
      'GET https://music.test/api/tracks/3135556/stream?sig=abc Cookie: sf_session=s3cret; refreshToken=t0p for 3135556',
      { cause: new Error('Authorization: Bearer hunter2') },
    ));
    expect(message).toContain('GET <url>');
    expect(message).not.toMatch(/music\.test|s3cret|t0p|3135556|hunter2/);
  });

  it('cuts long messages to the outbox limit', () => {
    const message = backgroundDiagnosticMessage(new Error('x'.repeat(400)));
    expect(message).toHaveLength(BACKGROUND_DIAGNOSTIC_MESSAGE_MAX);
    expect(message.endsWith('…')).toBe(true);
  });
});

describe('reportBackgroundFailure', () => {
  it('logs and records the failure in the diagnostics outbox (kind background)', async () => {
    reportBackgroundFailure(
      BACKGROUND_FAILURE_CODES.daypartBrowseRefresh,
      'Android Auto Tagesmix refresh',
      new Error('GET /api/home/daypart-mix returned 502'),
    );
    await settle();
    expect(mocks.recordBackgroundDiagnostic).toHaveBeenCalledWith(
      'auto-browse-daypart-refresh-failed',
      { message: 'Error: GET /api/home/daypart-mix returned 502' },
    );
    expect(consoleError).toHaveBeenCalledTimes(1);
  });

  it('logs loudly when the outbox refuses the record', async () => {
    const refused = new Error('diagnostics-outbox-failed');
    mocks.recordBackgroundDiagnostic.mockRejectedValueOnce(refused);
    reportBackgroundFailure(BACKGROUND_FAILURE_CODES.mixSyncBrowseRefresh, 'Mix refresh', new Error('offline'));
    await settle();
    expect(consoleError).toHaveBeenCalledTimes(2);
    expect(consoleError.mock.calls[1]?.[1]).toBe(refused);
  });

  it('logs loudly when the native method is missing (it throws synchronously)', async () => {
    mocks.recordBackgroundDiagnostic.mockImplementationOnce(() => {
      throw new Error('NativeModules.LoggeRythmPlayer.recordBackgroundDiagnostic is not available');
    });
    reportBackgroundFailure(BACKGROUND_FAILURE_CODES.hiddenBrowseRefresh, 'Hidden refresh', new Error('x'));
    await settle();
    expect(consoleError).toHaveBeenCalledTimes(2);
  });

  it('uses stable kebab-case codes the server accepts', () => {
    for (const code of Object.values(BACKGROUND_FAILURE_CODES)) {
      expect(code).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(code.length).toBeLessThanOrEqual(80);
    }
  });
});
