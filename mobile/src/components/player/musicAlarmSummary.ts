import { strings } from '../../localization';
import { formatAlarmTime, type AlarmWeekday, type MusicAlarmStatus } from '../../player/musicAlarm';
import { errorDetail, type Failure } from '../ui/failure';

/** Native error code from LoggeRythmMusicAlarm when Android refuses exact alarms (Android 12+). */
const EXACT_ALARM_PERMISSION_MISSING = 'alarm-exact-permission-missing';

/**
 * A failed alarm read/write in plain words, with the native cause as detail. The one cause the
 * listener can fix, the missing exact-alarm permission, is named in the message itself.
 */
export function alarmFailure(message: string, cause: unknown): Failure {
  const detail = errorDetail(cause);
  return {
    message: detail.includes(EXACT_ALARM_PERMISSION_MISSING)
      ? `${message} ${strings.alarm.exactAlarmPermissionMissing}`
      : message,
    detail,
  };
}

/** "heute" / "morgen" / weekday name for the next ring, in the device's time zone. */
export function alarmDayLabel(triggerAtMs: number, nowMs: number): string {
  const startOfDay = (ms: number) => {
    const day = new Date(ms);
    day.setHours(0, 0, 0, 0);
    return day.getTime();
  };
  const days = Math.round((startOfDay(triggerAtMs) - startOfDay(nowMs)) / 86_400_000);
  if (days === 0) return strings.alarm.today;
  if (days === 1) return strings.alarm.tomorrow;
  const jsDay = new Date(triggerAtMs).getDay(); // 0 = Sunday
  return strings.alarm.weekdaysLong[(jsDay + 6) % 7];
}

/** "Mo–Fr", "Mo, Mi, Fr", "Sa, So", "täglich": runs of three or more days collapse to a range. */
export function formatAlarmWeekdays(weekdays: readonly AlarmWeekday[]): string {
  if (weekdays.length === 0) throw new Error('formatAlarmWeekdays needs at least one weekday');
  if (weekdays.length === 7) return strings.alarm.everyDay;
  const sorted = [...weekdays].sort((a, b) => a - b);
  const short = (day: AlarmWeekday) => strings.alarm.weekdaysShort[day - 1];
  const parts: string[] = [];
  let start = 0;
  for (let index = 1; index <= sorted.length; index += 1) {
    if (index < sorted.length && sorted[index] === sorted[index - 1] + 1) continue;
    const run = sorted.slice(start, index);
    if (run.length >= 3) parts.push(`${short(run[0])}–${short(run[run.length - 1])}`);
    else parts.push(...run.map(short));
    start = index;
  }
  return parts.join(', ');
}

/** Whether the alarm will ring (scheduled or snoozing); mirrors the panel's status chip. */
export function isAlarmArmed(status: MusicAlarmStatus): boolean {
  if (status.snoozeUntilMs !== null) return true;
  return status.enabled && status.config !== null && status.nextTriggerAtMs !== null;
}

/** Time the pill shows: the snooze end while snoozing, else the configured wake time; null when off. */
export function alarmPillTime(status: MusicAlarmStatus): string | null {
  if (status.snoozeUntilMs !== null) {
    const until = new Date(status.snoozeUntilMs);
    return formatAlarmTime(until.getHours(), until.getMinutes());
  }
  if (!isAlarmArmed(status) || status.config === null) return null;
  return formatAlarmTime(status.config.hour, status.config.minute);
}

/** One-line summary for the Timer & Wecker sheet: "Wecker · 07:00 Mo–Fr" or "Wecker aus". */
export function alarmSummaryLabel(status: MusicAlarmStatus, nowMs: number): string {
  if (status.snoozeUntilMs !== null) {
    const pillTime = alarmPillTime(status);
    if (pillTime === null) throw new Error('Snoozing alarm has no snooze time');
    return strings.alarm.summarySnoozed(pillTime);
  }
  if (!isAlarmArmed(status) || status.config === null || status.nextTriggerAtMs === null) {
    return strings.alarm.summaryOff;
  }
  const { config } = status;
  const when = config.weekdays.length === 0
    ? alarmDayLabel(status.nextTriggerAtMs, nowMs)
    : formatAlarmWeekdays(config.weekdays);
  return strings.alarm.summaryOn(formatAlarmTime(config.hour, config.minute), when);
}
