import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ record: vi.fn(async (_code: string, _detail: unknown) => true) }));
vi.mock('./nativeAudioCraft', () => ({ recordBackgroundDiagnostic: mocks.record }));

const { reportPlayerFault } = await import('./playerFaults');

describe('reportPlayerFault', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.record.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('records the cause once per minute although a broken tick returns every second', async () => {
    const fault = { source: 'progress', error: new TypeError('Native progress has invalid fields') } as const;
    for (let second = 0; second < 90; second += 1) {
      reportPlayerFault(fault);
      vi.advanceTimersByTime(1_000);
    }
    reportPlayerFault({ source: 'snapshot', error: new Error('other cause') });

    await vi.waitFor(() => expect(mocks.record).toHaveBeenCalledTimes(3));
    expect(mocks.record.mock.calls).toEqual([
      ['player-contract-invalid', { message: 'progress: TypeError: Native progress has invalid fields' }],
      ['player-contract-invalid', { message: 'progress: TypeError: Native progress has invalid fields' }],
      ['player-contract-invalid', { message: 'snapshot: Error: other cause' }],
    ]);
    expect(console.error).toHaveBeenCalledTimes(3);
  });

  it('keeps signed URLs and cookies out of the log and the record', async () => {
    reportPlayerFault({
      source: 'background-handler',
      error: new Error('https://music.test/s?sig=abc failed, Cookie: sf_session=s3cret'),
    });
    await vi.waitFor(() => expect(mocks.record).toHaveBeenCalledOnce());
    expect(mocks.record.mock.calls[0][0]).toBe('player-background-event-failed');
    const written = JSON.stringify([mocks.record.mock.calls, vi.mocked(console.error).mock.calls]);
    expect(written).not.toMatch(/music\.test|sig=|s3cret/);
  });
});
