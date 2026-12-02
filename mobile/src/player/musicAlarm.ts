import * as ReactNative from 'react-native';
import type { LoggeRythmPlayerNativeSpec } from '../../modules/loggerythm-player/src';

/** ISO weekday: 1 = Monday .. 7 = Sunday. */
export type AlarmWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;
export const ALARM_WEEKDAYS: readonly AlarmWeekday[] = [1, 2, 3, 4, 5, 6, 7];

export type AlarmMixId = 'weekly' | 'chill' | 'discover';
export const ALARM_MIX_IDS: readonly AlarmMixId[] = ['weekly', 'chill', 'discover'];

/** Browse-tree containers the native media service resolves on its own when the alarm fires. */
export const LIKED_ALARM_SOURCE_ID = 'library:liked';
export const mixAlarmSourceId = (mix: AlarmMixId): string => `catalog:mix:${mix}`;
export const playlistAlarmSourceId = (playlistId: string): string => {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(playlistId)) {
    throw new Error(`Playlist id ${JSON.stringify(playlistId)} cannot be an alarm source`);
  }
  return `catalog:playlist:${playlistId}`;
};

export interface MusicAlarmConfig {
  hour: number;
  minute: number;
  /** Sorted, unique; empty = rings once. */
  weekdays: AlarmWeekday[];
  sourceId: string;
  /** Localized label for the alarm notification. */
  sourceTitle: string;
  /** Play downloaded Lieblingstitel when the source cannot be played at wake time. */
  offlineFallback: boolean;
}

export interface MusicAlarmStatus {
  config: MusicAlarmConfig | null;
  enabled: boolean;
  nextTriggerAtMs: number | null;
  snoozeUntilMs: number | null;
  notificationsEnabled: boolean;
}

const SOURCE_ID = /^(library:liked|catalog:mix:(weekly|chill|discover)|catalog:playlist:[A-Za-z0-9_-]{1,64})$/;
const CONFIG_KEYS = ['hour', 'minute', 'weekdays', 'sourceId', 'sourceTitle', 'offlineFallback'];
const STATUS_KEYS = ['config', 'enabled', 'nextTriggerAtMs', 'snoozeUntilMs', 'notificationsEnabled'];

function fail(path: string, expectation: string): never {
  throw new Error(`Music alarm status: ${path} ${expectation}`);
}

function exactKeys(value: unknown, keys: readonly string[], path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(path, 'must be an object');
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (actual.join(',') !== expected.join(',')) fail(path, `must have exactly ${expected.join(', ')}`);
  return value as Record<string, unknown>;
}

function intIn(value: unknown, min: number, max: number, path: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    fail(path, `must be an integer in ${min}..${max}`);
  }
  return value;
}

function timestampOrNull(value: unknown, path: string): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) fail(path, 'must be a positive epoch ms or null');
  return value;
}

export function decodeMusicAlarmConfig(value: unknown, path = 'config'): MusicAlarmConfig {
  const raw = exactKeys(value, CONFIG_KEYS, path);
  if (!Array.isArray(raw.weekdays)) fail(`${path}.weekdays`, 'must be an array');
  const weekdays = raw.weekdays.map((day, index) => intIn(day, 1, 7, `${path}.weekdays[${index}]`) as AlarmWeekday);
  if (new Set(weekdays).size !== weekdays.length) fail(`${path}.weekdays`, 'must be unique');
  if (typeof raw.sourceId !== 'string' || !SOURCE_ID.test(raw.sourceId)) fail(`${path}.sourceId`, 'is not an alarm source');
  if (typeof raw.sourceTitle !== 'string' || raw.sourceTitle.trim() === '' || raw.sourceTitle.length > 120) {
    fail(`${path}.sourceTitle`, 'must be 1..120 characters');
  }
  if (typeof raw.offlineFallback !== 'boolean') fail(`${path}.offlineFallback`, 'must be a boolean');
  return {
    hour: intIn(raw.hour, 0, 23, `${path}.hour`),
    minute: intIn(raw.minute, 0, 59, `${path}.minute`),
    weekdays: [...weekdays].sort((a, b) => a - b),
    sourceId: raw.sourceId,
    sourceTitle: raw.sourceTitle,
    offlineFallback: raw.offlineFallback,
  };
}

export function decodeMusicAlarmStatus(json: unknown): MusicAlarmStatus {
  if (typeof json !== 'string') fail('payload', 'must be a JSON string');
  const raw = exactKeys(JSON.parse(json), STATUS_KEYS, 'status');
  if (typeof raw.enabled !== 'boolean') fail('enabled', 'must be a boolean');
  if (typeof raw.notificationsEnabled !== 'boolean') fail('notificationsEnabled', 'must be a boolean');
  const config = raw.config === null ? null : decodeMusicAlarmConfig(raw.config);
  if (raw.enabled && config === null) fail('enabled', 'cannot be true without a config');
  const nextTriggerAtMs = timestampOrNull(raw.nextTriggerAtMs, 'nextTriggerAtMs');
  if (raw.enabled !== (nextTriggerAtMs !== null)) fail('nextTriggerAtMs', 'must be set exactly while enabled');
  return {
    config,
    enabled: raw.enabled,
    nextTriggerAtMs,
    snoozeUntilMs: timestampOrNull(raw.snoozeUntilMs, 'snoozeUntilMs'),
    notificationsEnabled: raw.notificationsEnabled,
  };
}

/** Moves the alarm time by [deltaMinutes], wrapping around midnight. */
export function stepAlarmTime(hour: number, minute: number, deltaMinutes: number): { hour: number; minute: number } {
  const total = (((hour * 60 + minute + deltaMinutes) % 1440) + 1440) % 1440;
  return { hour: Math.floor(total / 60), minute: total % 60 };
}

export function formatAlarmTime(hour: number, minute: number): string {
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function toggleWeekday(weekdays: readonly AlarmWeekday[], day: AlarmWeekday): AlarmWeekday[] {
  return (weekdays.includes(day) ? weekdays.filter((d) => d !== day) : [...weekdays, day]).sort((a, b) => a - b);
}

function requireMethod<K extends 'getMusicAlarm' | 'setMusicAlarm' | 'disableMusicAlarm'>(
  name: K,
): LoggeRythmPlayerNativeSpec[K] {
  const modules = (ReactNative as { NativeModules?: Record<string, unknown> }).NativeModules;
  const mod = modules?.LoggeRythmPlayer as Partial<LoggeRythmPlayerNativeSpec> | undefined;
  const fn = mod?.[name];
  if (typeof fn !== 'function') {
    throw new Error(`NativeModules.LoggeRythmPlayer.${name} is not available (music alarm needs the Android app)`);
  }
  return fn.bind(mod) as LoggeRythmPlayerNativeSpec[K];
}

export async function getMusicAlarm(): Promise<MusicAlarmStatus> {
  return decodeMusicAlarmStatus(await requireMethod('getMusicAlarm')());
}

export async function setMusicAlarm(config: MusicAlarmConfig): Promise<MusicAlarmStatus> {
  const validated = decodeMusicAlarmConfig(config, 'request');
  return decodeMusicAlarmStatus(await requireMethod('setMusicAlarm')(JSON.stringify(validated)));
}

export async function disableMusicAlarm(): Promise<MusicAlarmStatus> {
  return decodeMusicAlarmStatus(await requireMethod('disableMusicAlarm')());
}
