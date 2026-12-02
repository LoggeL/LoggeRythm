import { describe, expect, it, vi } from 'vitest';
import type { ConnectDevice } from '../api/types';
import { IDLE_CONNECT_SNAPSHOT } from '../connect/connectModel';
import { sameConnectDeviceForChrome, selectRemotePlayback } from '../connect/effectivePlaybackState';
import { selectFromSnapshot } from './useExternalStoreSelector';

vi.mock('../player/player', () => ({}));

describe('selectFromSnapshot', () => {
  it('keeps the previous value when a new snapshot selects an equal primitive', () => {
    const cache = { current: null };
    const selector = (snapshot: { flag: boolean; tick: number }) => snapshot.flag;
    expect(selectFromSnapshot(cache, { flag: true, tick: 1 }, selector, Object.is)).toBe(true);
    expect(selectFromSnapshot(cache, { flag: true, tick: 2 }, selector, Object.is)).toBe(true);
    expect(selectFromSnapshot(cache, { flag: false, tick: 3 }, selector, Object.is)).toBe(false);
  });

  it('returns the previous object identity when the custom equality matches', () => {
    const cache = { current: null };
    const selector = (snapshot: { name: string; tick: number }) => ({ name: snapshot.name });
    const sameName = (a: { name: string }, b: { name: string }) => a.name === b.name;
    const first = selectFromSnapshot(cache, { name: 'a', tick: 1 }, selector, sameName);
    expect(selectFromSnapshot(cache, { name: 'a', tick: 2 }, selector, sameName)).toBe(first);
    expect(selectFromSnapshot(cache, { name: 'b', tick: 3 }, selector, sameName)).not.toBe(first);
  });

  it('does not re-run the selector for the same snapshot and selector', () => {
    const cache = { current: null };
    let calls = 0;
    const selector = (snapshot: { value: number }) => {
      calls += 1;
      return snapshot.value;
    };
    const snapshot = { value: 4 };
    selectFromSnapshot(cache, snapshot, selector, Object.is);
    selectFromSnapshot(cache, snapshot, selector, Object.is);
    expect(calls).toBe(1);
  });
});

describe('Connect chrome selections', () => {
  const device: ConnectDevice = {
    device_id: 'd1',
    name: 'Phone',
    device_type: 'mobile',
    capabilities: { can_play_audio: true, can_control_volume: true },
    volume: 50,
    muted: false,
    is_active: true,
    party_code: null,
    connected_at: '2026-01-01T00:00:00Z',
    last_seen_at: '2026-01-01T00:00:00Z',
  };

  it('treats a heartbeat-only device change as the same device', () => {
    expect(sameConnectDeviceForChrome(device, { ...device, last_seen_at: '2026-01-01T00:00:03Z' })).toBe(true);
    expect(sameConnectDeviceForChrome(device, { ...device, name: 'Tablet' })).toBe(false);
    expect(sameConnectDeviceForChrome(device, null)).toBe(false);
  });

  it('selects no remote playback while not controlling a remote device', () => {
    expect(selectRemotePlayback(IDLE_CONNECT_SNAPSHOT)).toBeNull();
  });
});
