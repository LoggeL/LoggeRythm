import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  recordBackgroundDiagnostic: vi.fn(async () => true),
  reportPlayerNotice: vi.fn(),
}));

vi.mock('./nativeAudioCraft', () => ({ recordBackgroundDiagnostic: mocks.recordBackgroundDiagnostic }));
vi.mock('./notices', () => ({ reportPlayerNotice: mocks.reportPlayerNotice }));

const {
  delayUntilNextDaypartCheck,
  reportDaypartBrowseRefreshFailure,
  startDaypartBrowseRefresh,
} = await import('./daypartBrowseRefresh');

const MINUTE = 60_000;

function setup(zone = { value: 'Europe/Berlin' }) {
  let foreground: (() => void) | undefined;
  const unsubscribe = vi.fn();
  const refresh = vi.fn(async () => undefined);
  const onError = vi.fn();
  const stop = startDaypartBrowseRefresh({
    refresh,
    onError,
    timeZone: () => zone.value,
    subscribeForeground: (listener) => {
      foreground = listener;
      return unsubscribe;
    },
  });
  return { refresh, onError, stop, unsubscribe, foreground: () => foreground?.(), zone };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('daypart browse refresh', () => {
  it('waits until just after the next quarter hour', () => {
    expect(delayUntilNextDaypartCheck(Date.parse('2026-12-04T15:50:00Z'))).toBe(10 * MINUTE + 1_000);
    expect(delayUntilNextDaypartCheck(Date.parse('2026-12-04T16:00:00.500Z'))).toBe(15 * MINUTE + 500);
  });

  it('republishes the mixes once when the local daypart boundary passes', async () => {
    // 16:50 in Berlin (afternoon); the evening starts at 17:00 local = 16:00Z.
    vi.setSystemTime(new Date('2026-12-04T15:50:00Z'));
    const { refresh, onError, stop } = setup();

    await vi.advanceTimersByTimeAsync(9 * MINUTE);
    expect(refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1 * MINUTE + 1_000);
    expect(refresh).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(refresh).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
    stop();
  });

  it('finds half-hour zone boundaries', async () => {
    // 16:50 in Kolkata (UTC+5:30) is 11:20Z; the evening starts at 11:30Z.
    vi.setSystemTime(new Date('2026-12-04T11:20:00Z'));
    const { refresh, stop } = setup({ value: 'Asia/Kolkata' });
    await vi.advanceTimersByTimeAsync(10 * MINUTE + 1_000);
    expect(refresh).toHaveBeenCalledOnce();
    stop();
  });

  it('checks on foreground and follows a time zone change', async () => {
    vi.setSystemTime(new Date('2026-12-04T10:00:00Z'));
    const { refresh, foreground, zone, stop } = setup();

    foreground();
    expect(refresh).not.toHaveBeenCalled();
    // The clock moved on while the timers were throttled in the background.
    vi.setSystemTime(new Date('2026-12-04T16:30:00Z'));
    foreground();
    expect(refresh).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(0);

    zone.value = 'America/New_York';
    foreground();
    expect(refresh).toHaveBeenCalledTimes(2);
    stop();
  });

  it('retries a failed refresh at the next check within the same daypart, until one succeeds', async () => {
    vi.setSystemTime(new Date('2026-12-04T15:59:00Z'));
    const { refresh, onError, stop } = setup();
    refresh.mockRejectedValueOnce(new Error('503'));

    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    expect(onError).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(15 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(2);
    stop();
  });

  it('never runs two refreshes at once and rechecks after the running one settled', async () => {
    vi.setSystemTime(new Date('2026-12-04T10:00:00Z'));
    const { refresh, foreground, zone, stop } = setup();
    let finish: () => void = () => undefined;
    refresh.mockImplementationOnce(() => new Promise<undefined>((resolve) => {
      finish = () => resolve(undefined);
    }));

    zone.value = 'America/New_York';
    foreground();
    foreground();
    zone.value = 'Asia/Kolkata';
    foreground();
    expect(refresh).toHaveBeenCalledOnce();

    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(refresh).toHaveBeenCalledTimes(2);
    stop();
  });

  it('reports a failed refresh and keeps checking the next boundaries', async () => {
    vi.setSystemTime(new Date('2026-12-04T15:59:00Z'));
    const { refresh, onError, stop } = setup();
    const failure = new Error('Android Auto library refresh incomplete: Daypart mix: 503');
    refresh.mockRejectedValueOnce(failure);

    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    expect(onError).toHaveBeenCalledExactlyOnceWith(failure);

    // Night starts at 22:00 Berlin = 21:00Z.
    vi.setSystemTime(new Date('2026-12-04T20:59:00Z'));
    await vi.advanceTimersByTimeAsync(15 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(2);
    stop();
  });

  it('reports an unreadable time zone instead of skipping the check', async () => {
    vi.setSystemTime(new Date('2026-12-04T15:50:00Z'));
    const { onError, zone, stop } = setup();
    zone.value = 'Not/AZone';
    await vi.advanceTimersByTimeAsync(10 * MINUTE + 1_000);
    expect(onError).toHaveBeenCalledOnce();
    expect(onError.mock.calls[0][0]).toBeInstanceOf(RangeError);
    stop();
  });

  it('records a failed boundary refresh in the diagnostics outbox, never as a listener notice', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      reportDaypartBrowseRefreshFailure(new Error('Android Auto library refresh incomplete: Daypart mix: HTTP 502'));
      await vi.advanceTimersByTimeAsync(0);
      expect(mocks.recordBackgroundDiagnostic).toHaveBeenCalledExactlyOnceWith(
        'auto-browse-daypart-refresh-failed',
        { message: 'Error: Android Auto library refresh incomplete: Daypart mix: HTTP 502' },
      );
      expect(mocks.reportPlayerNotice).not.toHaveBeenCalled();
      expect(consoleError).toHaveBeenCalledOnce();
    } finally {
      consoleError.mockRestore();
    }
  });

  it('throws at start when the device zone cannot be read', () => {
    expect(() => setup({ value: 'Not/AZone' })).toThrow(RangeError);
  });

  it('clears its timer and foreground listener on stop', async () => {
    vi.setSystemTime(new Date('2026-12-04T15:50:00Z'));
    const { refresh, stop, unsubscribe, foreground } = setup();
    expect(vi.getTimerCount()).toBe(1);
    stop();
    expect(vi.getTimerCount()).toBe(0);
    expect(unsubscribe).toHaveBeenCalledOnce();

    vi.setSystemTime(new Date('2026-12-04T16:30:00Z'));
    foreground();
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(refresh).not.toHaveBeenCalled();
  });
});
