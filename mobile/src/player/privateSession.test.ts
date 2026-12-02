import { afterEach, describe, expect, it } from 'vitest';
import type { PlaybackSettings } from '../api/types';
import {
  getPrivateSessionSnapshot,
  privateSessionRemainingMs,
  resetPrivateSession,
  setPrivateSessionFromSettings,
  splitRemaining,
  subscribePrivateSession,
} from './privateSession';

const base: PlaybackSettings = { crossfade_enabled: false, crossfade_duration_sec: 0 };

describe('privateSession store', () => {
  afterEach(() => resetPrivateSession());

  it('mirrors the server expiry and notifies only on change', () => {
    const calls: number[] = [];
    const unsubscribe = subscribePrivateSession(() => calls.push(1));
    setPrivateSessionFromSettings({ ...base, private_session_until: '2026-12-02T18:00:00+00:00' });
    setPrivateSessionFromSettings({ ...base, private_session_until: '2026-12-02T18:00:00+00:00' });
    unsubscribe();
    expect(getPrivateSessionSnapshot()).toEqual({
      supported: true,
      untilMs: Date.parse('2026-12-02T18:00:00Z'),
    });
    expect(calls).toHaveLength(1);
  });

  it('treats a missing field as an unsupported server and null as off', () => {
    setPrivateSessionFromSettings(base);
    expect(getPrivateSessionSnapshot()).toEqual({ supported: false, untilMs: null });
    setPrivateSessionFromSettings({ ...base, private_session_until: null });
    expect(getPrivateSessionSnapshot()).toEqual({ supported: true, untilMs: null });
  });

  it('rejects an unparseable expiry loudly', () => {
    expect(() =>
      setPrivateSessionFromSettings({ ...base, private_session_until: 'soon' }),
    ).toThrow('private_session_until is not a date-time: soon');
  });

  it('ends on its own once the expiry has passed', () => {
    const state = { supported: true, untilMs: 10_000_000 };
    expect(privateSessionRemainingMs(state, 9_000_000)).toBe(1_000_000);
    expect(privateSessionRemainingMs(state, 10_000_000)).toBeNull();
    expect(privateSessionRemainingMs({ supported: true, untilMs: null }, 0)).toBeNull();
  });

  it('splits the remaining time into hours and minutes, rounding up', () => {
    expect(splitRemaining(6 * 3_600_000)).toEqual({ hours: 6, minutes: 0 });
    expect(splitRemaining(5 * 3_600_000 + 12 * 60_000 - 1)).toEqual({ hours: 5, minutes: 12 });
    expect(splitRemaining(1)).toEqual({ hours: 0, minutes: 1 });
  });
});
