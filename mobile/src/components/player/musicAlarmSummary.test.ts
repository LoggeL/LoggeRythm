import { describe, expect, it, vi } from 'vitest';
import { strings } from '../../localization';
import type { MusicAlarmStatus } from '../../player/musicAlarm';
import { alarmFailure, alarmPillTime, alarmSummaryLabel, formatAlarmWeekdays } from './musicAlarmSummary';

vi.mock('react-native', () => ({ NativeModules: {} }));

const short = strings.alarm.weekdaysShort;

function status(overrides: Partial<MusicAlarmStatus> = {}): MusicAlarmStatus {
  return {
    config: {
      hour: 6,
      minute: 45,
      weekdays: [1, 2, 3, 4, 5],
      sourceId: 'library:liked',
      sourceTitle: 'Lieblingstitel',
      offlineFallback: false,
    },
    enabled: true,
    nextTriggerAtMs: new Date(2026, 11, 3, 6, 45).getTime(),
    snoozeUntilMs: null,
    notificationsEnabled: true,
    ...overrides,
  };
}

describe('formatAlarmWeekdays', () => {
  it('collapses runs of three or more days and lists the rest', () => {
    expect(formatAlarmWeekdays([1, 2, 3, 4, 5])).toBe(`${short[0]}–${short[4]}`);
    expect(formatAlarmWeekdays([6, 7])).toBe(`${short[5]}, ${short[6]}`);
    expect(formatAlarmWeekdays([5, 1, 3])).toBe(`${short[0]}, ${short[2]}, ${short[4]}`);
    expect(formatAlarmWeekdays([1, 2, 3, 6])).toBe(`${short[0]}–${short[2]}, ${short[5]}`);
    expect(formatAlarmWeekdays([1, 2, 3, 4, 5, 6, 7])).toBe(strings.alarm.everyDay);
  });

  it('refuses an empty selection instead of inventing a label', () => {
    expect(() => formatAlarmWeekdays([])).toThrow(/at least one weekday/);
  });
});

describe('alarmSummaryLabel / alarmPillTime', () => {
  const now = new Date(2026, 11, 2, 22, 0).getTime();

  it('summarizes a repeating alarm', () => {
    expect(alarmSummaryLabel(status(), now)).toBe(strings.alarm.summaryOn('06:45', `${short[0]}–${short[4]}`));
    expect(alarmPillTime(status())).toBe('06:45');
  });

  it('uses the next ring day for a one-time alarm', () => {
    const once = status({ config: { ...status().config!, weekdays: [] } });
    expect(alarmSummaryLabel(once, now)).toBe(strings.alarm.summaryOn('06:45', strings.alarm.tomorrow));
  });

  it('reports off and snoozed states', () => {
    const off = status({ enabled: false, nextTriggerAtMs: null });
    expect(alarmSummaryLabel(off, now)).toBe(strings.alarm.summaryOff);
    expect(alarmPillTime(off)).toBeNull();

    const snoozed = status({ snoozeUntilMs: new Date(2026, 11, 3, 6, 54).getTime() });
    expect(alarmSummaryLabel(snoozed, now)).toBe(strings.alarm.summarySnoozed('06:54'));
    expect(alarmPillTime(snoozed)).toBe('06:54');
  });
});

describe('alarmFailure', () => {
  it('names the missing permission in plain words and keeps the native code as detail', () => {
    const cause = new Error('alarm-exact-permission-missing');
    expect(alarmFailure(strings.alarm.saveFailed, cause)).toEqual({
      message: `${strings.alarm.saveFailed} ${strings.alarm.exactAlarmPermissionMissing}`,
      detail: 'alarm-exact-permission-missing',
    });
  });

  it('keeps any other cause out of the message', () => {
    expect(alarmFailure(strings.alarm.loadFailed, new Error('disk I/O'))).toEqual({
      message: strings.alarm.loadFailed,
      detail: 'disk I/O',
    });
  });
});
