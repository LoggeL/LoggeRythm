import { describe, expect, it, vi } from 'vitest';
import type { AutoResumePlaybackContext } from './nativeAudioCraft';

vi.mock('react-native', () => ({ NativeModules: {}, NativeEventEmitter: class {} }));

const { computeAutoResumePlaybackContext, startAutoResumeContextSync } = await import('./autoResumeContextSync');

const idle = { remoteConnect: false, partyGuest: false, privateSession: false };

function party(isHost: boolean, detached = false) {
  return { party: { is_host: isHost } as never, detached };
}

async function flush() {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

describe('computeAutoResumePlaybackContext', () => {
  it('maps Connect, Jam guest role and private session', () => {
    const none = { party: null, detached: false };
    expect(computeAutoResumePlaybackContext({ isControllingRemote: false }, none, { supported: true, untilMs: null }))
      .toEqual(idle);
    expect(
      computeAutoResumePlaybackContext({ isControllingRemote: true }, party(false), { supported: true, untilMs: 5 }),
    ).toEqual({ remoteConnect: true, partyGuest: true, privateSession: true });
    // the host and a guest whose player left the Jam own their local playback
    expect(computeAutoResumePlaybackContext({ isControllingRemote: false }, party(true), { supported: false, untilMs: null }).partyGuest)
      .toBe(false);
    expect(computeAutoResumePlaybackContext({ isControllingRemote: false }, party(false, true), { supported: false, untilMs: null }).partyGuest)
      .toBe(false);
  });
});

describe('startAutoResumeContextSync', () => {
  function harness(available = true) {
    let current: AutoResumePlaybackContext = idle;
    const listeners = new Set<() => void>();
    const push = vi.fn((context: AutoResumePlaybackContext) => Promise.resolve(context));
    const onError = vi.fn();
    const stop = startAutoResumeContextSync({
      isAvailable: () => available,
      read: () => current,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      push,
      onError,
    });
    const change = (next: AutoResumePlaybackContext) => {
      current = next;
      for (const listener of listeners) listener();
    };
    return { push, onError, stop, change, listeners };
  }

  it('pushes once at start and then only real changes', async () => {
    const h = harness();
    await flush();
    expect(h.push).toHaveBeenCalledWith(idle);
    h.change({ ...idle });
    h.change({ ...idle, privateSession: true });
    await flush();
    expect(h.push.mock.calls.map(([context]) => context)).toEqual([idle, { ...idle, privateSession: true }]);
    h.stop();
    expect(h.listeners.size).toBe(0);
  });

  it('reports a failed push and retries with the next change', async () => {
    const h = harness();
    await flush();
    h.push.mockRejectedValueOnce(new Error('bridge down'));
    h.change({ ...idle, partyGuest: true });
    await flush();
    expect(h.onError).toHaveBeenCalledWith(new Error('bridge down'));
    h.change({ ...idle, partyGuest: true });
    await flush();
    expect(h.push).toHaveBeenCalledTimes(3);
  });

  it('does nothing without the native method (the settings row shows the error)', async () => {
    const h = harness(false);
    await flush();
    expect(h.push).not.toHaveBeenCalled();
    expect(h.listeners.size).toBe(0);
  });
});
