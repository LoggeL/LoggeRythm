import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SseStreamHandlers } from '../api/sseStream';
import { LIVE_STREAM_RETRY_DELAYS_MS, startLiveStream, useLiveStream } from './useLiveStream';

const harness = vi.hoisted(() => ({
  appActive: true,
  effects: [] as { run: () => (() => void) | void; deps?: unknown[] }[],
}));
vi.mock('react', () => ({
  useRef: <T,>(initial: T) => ({ current: initial }),
  useEffect: (run: () => (() => void) | void, deps?: unknown[]) => harness.effects.push({ run, deps }),
}));
vi.mock('./useAppIsActive', () => ({ useAppIsActive: () => harness.appActive }));

function fakeServer() {
  const connections: { handlers: SseStreamHandlers<string>; close: ReturnType<typeof vi.fn> }[] = [];
  const open = vi.fn(async (handlers: SseStreamHandlers<string>) => {
    const close = vi.fn();
    connections.push({ handlers, close });
    return close;
  });
  return { connections, open };
}

describe('startLiveStream', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    harness.effects.length = 0;
    harness.appActive = true;
  });
  afterEach(() => vi.useRealTimers());

  it('keeps retrying with growing pauses when the stream cannot even be opened', async () => {
    const open = vi.fn(async () => { throw new Error('no session'); });
    const onFailure = vi.fn(() => 'retry' as const);
    const stop = startLiveStream({ open, onMessage: vi.fn(), onFailure });

    for (const [attempt, delay] of [...LIVE_STREAM_RETRY_DELAYS_MS, 60_000].entries()) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(open).toHaveBeenCalledTimes(attempt + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(open).toHaveBeenCalledTimes(attempt + 2);
    }
    expect(onFailure).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'no session' }));

    stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(open).toHaveBeenCalledTimes(7);
  });

  it('starts over with the short pause once a message arrived', async () => {
    const { connections, open } = fakeServer();
    const onMessage = vi.fn();
    startLiveStream({ open, onMessage, onFailure: () => 'retry' });
    await vi.advanceTimersByTimeAsync(0);
    connections[0].handlers.onClosed(new Error('lost'));
    await vi.advanceTimersByTimeAsync(5_000);
    connections[1].handlers.onClosed(new Error('lost'));
    await vi.advanceTimersByTimeAsync(10_000);
    connections[2].handlers.onMessage('hello');
    connections[2].handlers.onClosed(new Error('lost'));
    await vi.advanceTimersByTimeAsync(5_000);

    expect(open).toHaveBeenCalledTimes(4);
    expect(onMessage).toHaveBeenCalledExactlyOnceWith('hello');
  });

  it('ends for good on a terminal failure and reconnects at once on a renewal', async () => {
    const { connections, open } = fakeServer();
    startLiveStream({ open, onMessage: vi.fn(), onFailure: () => 'stop' });
    await vi.advanceTimersByTimeAsync(0);
    connections[0].handlers.onRenew();
    expect(open).toHaveBeenCalledTimes(2);
    connections[1].handlers.onClosed(new Error('HTTP 403'));
    await vi.advanceTimersByTimeAsync(300_000);
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('closes a connection that opens only after it was stopped', async () => {
    const { connections, open } = fakeServer();
    const onMessage = vi.fn();
    startLiveStream({ open, onMessage, onFailure: () => 'retry' })();
    await vi.advanceTimersByTimeAsync(0);
    expect(connections[0].close).toHaveBeenCalledOnce();
    connections[0].handlers.onMessage('late');
    expect(onMessage).not.toHaveBeenCalled();
  });
});

describe('useLiveStream', () => {
  beforeEach(() => {
    harness.effects.length = 0;
  });

  it.each([
    [true, true, 1],
    [true, false, 0],
    [false, true, 0],
  ])('enabled %s, app in foreground %s: %i connection(s), closed on cleanup', async (enabled, appActive, count) => {
    harness.appActive = appActive;
    const { connections, open } = fakeServer();
    useLiveStream(enabled, 'friends', { open, onMessage: vi.fn(), onFailure: () => 'retry' });
    const cleanups = harness.effects.map(({ run }) => run());
    await Promise.resolve();
    expect(open).toHaveBeenCalledTimes(count);
    expect(harness.effects.at(-1)?.deps).toEqual([enabled && appActive, 'friends']);

    cleanups.forEach((cleanup) => cleanup?.());
    connections.forEach(({ close }) => expect(close).toHaveBeenCalledOnce());
  });
});
