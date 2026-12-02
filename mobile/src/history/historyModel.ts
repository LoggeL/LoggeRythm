import type { Track } from '../api/types';
import type { AppLocale } from '../localization';
import { recentPlayTrack } from '../screens/libraryModel';
import type { HistoryEntry, HistoryPage } from './api';
import { historyCatalogs, type HistoryClearRange } from './historyStrings';

/** One calendar day of the history, newest first. */
export interface HistoryDayGroup {
  /** Local calendar day `YYYY-MM-DD`; stable SectionList key. */
  readonly key: string;
  /** "Heute", "Gestern" or "Montag, 30. November". */
  readonly title: string;
  readonly data: readonly HistoryEntry[];
}

interface ZonedParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

const partFormatters = new Map<string, Intl.DateTimeFormat>();

function partFormatter(timeZone: string | undefined): Intl.DateTimeFormat {
  const cacheKey = timeZone ?? '';
  let formatter = partFormatters.get(cacheKey);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-US', {
      ...(timeZone === undefined ? {} : { timeZone }),
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      hourCycle: 'h23',
    });
    partFormatters.set(cacheKey, formatter);
  }
  return formatter;
}

function requireValidDate(date: Date, label: string): number {
  const ms = date.getTime();
  if (!Number.isFinite(ms)) throw new Error(`${label} is not a valid date`);
  return ms;
}

/** Wall-clock parts of `date` in `timeZone` (device zone when omitted). */
function zonedParts(date: Date, timeZone: string | undefined): ZonedParts {
  const values: Record<string, number> = {};
  for (const part of partFormatter(timeZone).formatToParts(date)) {
    if (part.type !== 'literal') values[part.type] = Number(part.value);
  }
  const { year, month, day, hour, minute, second } = values;
  if ([year, month, day, hour, minute, second].some((value) => !Number.isInteger(value))) {
    throw new Error(`Could not resolve calendar parts for ${date.toISOString()}`);
  }
  // Some ICU builds render midnight as 24 even with h23.
  return { year, month, day, hour: hour === 24 ? 0 : hour, minute, second };
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function dayKeyFromUtcDate(utcMidnight: number): string {
  const date = new Date(utcMidnight);
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

/** Local calendar day `YYYY-MM-DD` of `date` in `timeZone`. */
export function historyDayKey(date: Date, timeZone?: string): string {
  requireValidDate(date, 'History day');
  const parts = zonedParts(date, timeZone);
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
}

function parsePlayedAt(entry: HistoryEntry): Date {
  const date = new Date(entry.played_at);
  if (!Number.isFinite(date.getTime())) {
    throw new Error(`History play ${entry.play_id} has an invalid played_at "${entry.played_at}"`);
  }
  return date;
}

function intlLocale(locale: AppLocale): string {
  return locale === 'de' ? 'de-DE' : 'en-US';
}

function dayTitle(
  date: Date,
  key: string,
  todayKey: string,
  yesterdayKey: string,
  sameYear: boolean,
  locale: AppLocale,
  timeZone: string | undefined,
): string {
  const copy = historyCatalogs[locale];
  if (key === todayKey) return copy.today;
  if (key === yesterdayKey) return copy.yesterday;
  return new Intl.DateTimeFormat(intlLocale(locale), {
    ...(timeZone === undefined ? {} : { timeZone }),
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(date);
}

/**
 * Group newest-first history entries into local calendar days: "Heute",
 * "Gestern", then "Montag, 30. November" (with the year once it differs from
 * `now`'s). `timeZone` defaults to the device zone; tests pin it.
 */
export function groupHistoryByDay(
  entries: readonly HistoryEntry[],
  now: Date,
  locale: AppLocale,
  timeZone?: string,
): HistoryDayGroup[] {
  requireValidDate(now, 'History "now"');
  const nowParts = zonedParts(now, timeZone);
  const todayUtc = Date.UTC(nowParts.year, nowParts.month - 1, nowParts.day);
  const todayKey = dayKeyFromUtcDate(todayUtc);
  const yesterdayKey = dayKeyFromUtcDate(todayUtc - 24 * 60 * 60 * 1000);

  const groups = new Map<string, { title: string; data: HistoryEntry[] }>();
  for (const entry of entries) {
    const playedAt = parsePlayedAt(entry);
    const parts = zonedParts(playedAt, timeZone);
    const key = `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
    let group = groups.get(key);
    if (group === undefined) {
      group = {
        title: dayTitle(
          playedAt,
          key,
          todayKey,
          yesterdayKey,
          parts.year === nowParts.year,
          locale,
          timeZone,
        ),
        data: [],
      };
      groups.set(key, group);
    }
    group.data.push(entry);
  }
  return [...groups].map(([key, group]) => ({ key, title: group.title, data: group.data }));
}

/** Time of day of a play: "21:43" (de) or "9:43 PM" (en). */
export function formatHistoryTime(playedAt: string, locale: AppLocale, timeZone?: string): string {
  const date = new Date(playedAt);
  requireValidDate(date, `History played_at "${playedAt}"`);
  return new Intl.DateTimeFormat(intlLocale(locale), {
    ...(timeZone === undefined ? {} : { timeZone }),
    hour: locale === 'de' ? '2-digit' : 'numeric',
    minute: '2-digit',
    hourCycle: locale === 'de' ? 'h23' : 'h12',
  }).format(date);
}

/** A history row as a playable Track, without the history-only fields. */
export function historyEntryTrack(entry: HistoryEntry): Track {
  // Strip the history-only fields: queues and Connect payloads carry plain tracks.
  const { play_id: _playId, played_at: _playedAt, ...play } = entry;
  return recentPlayTrack(play);
}

/**
 * Tapping a row plays it and then the older entries of the same day, in the
 * order they were heard back then (the list is newest first).
 */
export function historyQueueFrom(group: HistoryDayGroup, index: number): Track[] {
  if (!Number.isInteger(index) || index < 0 || index >= group.data.length) {
    throw new Error(
      `History row ${String(index)} is outside the ${group.data.length}-entry day ${group.key}`,
    );
  }
  return group.data.slice(index).map(historyEntryTrack);
}

/** Wall-clock offset (ms) of `timeZone` at instant `ms`. */
function zoneOffsetMs(ms: number, timeZone: string | undefined): number {
  const parts = zonedParts(new Date(ms), timeZone);
  const wallAsUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  return wallAsUtc - Math.floor(ms / 1000) * 1000;
}

/** The instant of local midnight that starts `now`'s calendar day in `timeZone`. */
export function startOfHistoryDay(now: Date, timeZone?: string): Date {
  const nowMs = requireValidDate(now, 'History "now"');
  const parts = zonedParts(now, timeZone);
  const wallMidnight = Date.UTC(parts.year, parts.month - 1, parts.day);
  let candidate = wallMidnight - zoneOffsetMs(nowMs, timeZone);
  // A DST switch between midnight and now changes the offset: settle on it.
  candidate = wallMidnight - zoneOffsetMs(candidate, timeZone);
  return new Date(candidate);
}

/**
 * Server timestamps come from the server clock. The window end reaches a few
 * minutes past the device's "now" so a play the server stamped slightly ahead
 * of a lagging phone clock is still covered.
 */
export const HISTORY_CLOCK_SKEW_MS = 5 * 60 * 1000;

export function historyClearWindow(
  range: HistoryClearRange,
  now: Date,
  timeZone?: string,
): { since: Date; until: Date } {
  const nowMs = requireValidDate(now, 'History "now"');
  const until = new Date(nowMs + HISTORY_CLOCK_SKEW_MS);
  switch (range) {
    case 'hour':
      return { since: new Date(nowMs - 60 * 60 * 1000), until };
    case 'today':
      return { since: startOfHistoryDay(now, timeZone), until };
    case 'week':
      return { since: new Date(nowMs - 7 * 24 * 60 * 60 * 1000), until };
  }
}

/** Infinite-query pages without one play; identity is kept when nothing matched. */
export function withoutHistoryEntry<Data extends { pages: readonly HistoryPage[] }>(
  data: Data,
  playId: number,
): Data {
  let changed = false;
  const pages = data.pages.map((page) => {
    const items = page.items.filter((item) => item.play_id !== playId);
    if (items.length === page.items.length) return page;
    changed = true;
    return { ...page, items };
  });
  return changed ? { ...data, pages } : data;
}

/**
 * Flatten loaded pages. Keyset pagination never repeats a play across pages,
 * so a repeat is a server or cursor bug and fails loudly instead of being hidden.
 */
export function flattenHistoryPages(pages: readonly HistoryPage[]): HistoryEntry[] {
  const seen = new Set<number>();
  const entries: HistoryEntry[] = [];
  for (const page of pages) {
    for (const item of page.items) {
      if (seen.has(item.play_id)) {
        throw new Error(`History play ${item.play_id} appeared on more than one page`);
      }
      seen.add(item.play_id);
      entries.push(item);
    }
  }
  return entries;
}
