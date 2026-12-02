import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ NativeModules: {} }));

import {
  decodeMusicAlarmStatus,
  formatAlarmTime,
  playlistAlarmSourceId,
  stepAlarmTime,
  toggleWeekday,
} from './musicAlarm';

const config = {
  hour: 6,
  minute: 45,
  weekdays: [5, 1],
  sourceId: 'catalog:playlist:42',
  sourceTitle: 'Morgenrunde',
  offlineFallback: true,
};

describe('musicAlarm', () => {
  it('decodes a native status strictly and sorts weekdays', () => {
    const status = decodeMusicAlarmStatus(JSON.stringify({
      config,
      enabled: true,
      nextTriggerAtMs: 1_800_000_000_000,
      snoozeUntilMs: null,
      notificationsEnabled: false,
    }));
    expect(status.config?.weekdays).toEqual([1, 5]);
    expect(status.notificationsEnabled).toBe(false);
  });

  it('rejects malformed status payloads with the failing path', () => {
    const base = { config, enabled: true, nextTriggerAtMs: 1_800_000_000_000, snoozeUntilMs: null, notificationsEnabled: true };
    expect(() => decodeMusicAlarmStatus(JSON.stringify({ ...base, extra: 1 }))).toThrow('must have exactly');
    expect(() => decodeMusicAlarmStatus(JSON.stringify({ ...base, nextTriggerAtMs: null }))).toThrow('nextTriggerAtMs');
    expect(() => decodeMusicAlarmStatus(JSON.stringify({ ...base, config: { ...config, sourceId: 'https://x' } })))
      .toThrow('config.sourceId');
    expect(() => decodeMusicAlarmStatus(JSON.stringify({ ...base, config: { ...config, hour: 24 } })))
      .toThrow('config.hour');
  });

  it('steps the time around midnight and formats it', () => {
    expect(stepAlarmTime(23, 58, 5)).toEqual({ hour: 0, minute: 3 });
    expect(stepAlarmTime(0, 2, -60)).toEqual({ hour: 23, minute: 2 });
    expect(formatAlarmTime(7, 5)).toBe('07:05');
  });

  it('toggles weekdays and validates playlist sources', () => {
    expect(toggleWeekday([3, 1], 2)).toEqual([1, 2, 3]);
    expect(toggleWeekday([1, 2], 1)).toEqual([2]);
    expect(playlistAlarmSourceId('17')).toBe('catalog:playlist:17');
    expect(() => playlistAlarmSourceId('../x')).toThrow('cannot be an alarm source');
  });
});
