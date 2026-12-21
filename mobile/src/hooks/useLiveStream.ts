import { useEffect, useRef } from 'react';
import type { SseStreamHandlers } from '../api/sseStream';
import { useAppIsActive } from './useAppIsActive';

/** Wait before each reconnect; the last value repeats until a message arrives. */
export const LIVE_STREAM_RETRY_DELAYS_MS: readonly number[] = [5_000, 10_000, 20_000, 40_000, 60_000];

export interface LiveStream<T> {
  /** Opens one connection, e.g. `openSocialActivityStream`. */
  open: (handlers: SseStreamHandlers<T>) => Promise<() => void>;
  onMessage: (payload: T) => void;
  /** Every failure, whether the stream never opened or broke later. `'stop'` ends the retries. */
  onFailure: (error: Error) => 'retry' | 'stop';
}

/** Keeps a live stream connected until the returned function is called. */
export function startLiveStream<T>({ open, onMessage, onFailure }: LiveStream<T>): () => void {
  let stopped = false;
  let failures = 0;
  let close: (() => void) | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const stop = () => {
    stopped = true;
    close?.();
    close = null;
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = null;
  };

  const connect = () => {
    let ended = false;
    const fail = (error: Error) => {
      if (stopped || ended) return;
      ended = true;
      close = null;
      if (onFailure(error) === 'stop') {
        stop();
        return;
      }
      const delay = LIVE_STREAM_RETRY_DELAYS_MS[Math.min(failures, LIVE_STREAM_RETRY_DELAYS_MS.length - 1)];
      failures += 1;
      retryTimer = setTimeout(connect, delay);
    };
    open({
      onMessage: (payload) => {
        if (stopped || ended) return;
        failures = 0;
        onMessage(payload);
      },
      onRenew: () => {
        if (stopped || ended) return;
        ended = true;
        close = null;
        connect();
      },
      onClosed: fail,
    }).then(
      (closeStream) => {
        if (stopped) closeStream();
        else if (!ended) close = closeStream;
      },
      (error: unknown) => fail(error instanceof Error ? error : new Error(String(error))),
    );
  };

  connect();
  return stop;
}

/**
 * A live stream for as long as `enabled` and the app is in the foreground: nobody sees its updates
 * with the screen off, and an open connection keeps the radio awake. A new `streamKey` reconnects;
 * the callbacks may change on every render.
 */
export function useLiveStream<T>(enabled: boolean, streamKey: string, stream: LiveStream<T>): void {
  const appActive = useAppIsActive();
  const latest = useRef(stream);
  useEffect(() => {
    latest.current = stream;
  });
  const active = enabled && appActive;
  useEffect(() => {
    if (!active) return undefined;
    return startLiveStream<T>({
      open: (handlers) => latest.current.open(handlers),
      onMessage: (payload) => latest.current.onMessage(payload),
      onFailure: (error) => latest.current.onFailure(error),
    });
  }, [active, streamKey]);
}
