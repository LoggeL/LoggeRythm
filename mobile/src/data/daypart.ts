import type { DayClass, DaypartId, DaypartMix, HomeShelf } from '../api/types';

/**
 * Client copy of the Tagesmix dayparts (`api/app/services/daypart_mix.py`), only used to key the
 * query: Morgen 05–11, Nachmittag 11–17, Abend 17–22, Nacht 22–05. 00:00–05:00 belongs to the
 * previous day's night, so Saturday 00:30 is still Friday night.
 */
export interface LocalDaypart {
  daypart: DaypartId;
  /** The daypart's own local day, `YYYY-MM-DD` (Friday for Saturday 00:30). */
  day: string;
  /** ISO weekday of `day`: 1 = Monday … 7 = Sunday. */
  weekday: number;
  dayClass: DayClass;
  /** Query-key id, e.g. `2026-12-04:evening`. Changes exactly when a daypart boundary passes. */
  id: string;
}

/** The device's IANA time zone; throws when the runtime cannot name one. */
export function deviceTimeZone(): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (typeof zone !== 'string' || zone.trim() === '') {
    throw new Error('The device reports no IANA time zone (Intl.DateTimeFormat().resolvedOptions().timeZone)');
  }
  return zone;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let cached = formatters.get(timeZone);
  if (cached === undefined) {
    // Throws a RangeError for an unknown zone.
    cached = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      hourCycle: 'h23',
    });
    formatters.set(timeZone, cached);
  }
  return cached;
}

function part(parts: Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes, timeZone: string): number {
  const value = parts.find((entry) => entry.type === type)?.value;
  const parsed = value === undefined ? Number.NaN : Number(value);
  if (!Number.isInteger(parsed)) {
    throw new Error(`Could not read the local ${type} in ${timeZone} (got ${String(value)})`);
  }
  return parsed;
}

function daypartOfHour(hour: number): DaypartId {
  if (hour >= 5 && hour < 11) return 'morning';
  if (hour >= 11 && hour < 17) return 'afternoon';
  if (hour >= 17 && hour < 22) return 'evening';
  return 'night';
}

/** The daypart `now` falls into in `timeZone`. */
export function currentDaypart(now: Date, timeZone: string): LocalDaypart {
  if (Number.isNaN(now.getTime())) throw new Error('currentDaypart needs a valid date');
  const parts = formatter(timeZone).formatToParts(now);
  // Some engines print midnight as 24 even with h23.
  const hour = part(parts, 'hour', timeZone) % 24;
  const daypart = daypartOfHour(hour);
  // A UTC date stands in for the local calendar day, so subtracting a day never meets a DST gap.
  const day = new Date(Date.UTC(part(parts, 'year', timeZone), part(parts, 'month', timeZone) - 1, part(parts, 'day', timeZone)));
  if (daypart === 'night' && hour < 5) day.setUTCDate(day.getUTCDate() - 1);
  const iso = day.toISOString().slice(0, 10);
  const weekday = day.getUTCDay() === 0 ? 7 : day.getUTCDay();
  return {
    daypart,
    day: iso,
    weekday,
    dayClass: weekday >= 6 ? 'weekend' : 'weekday',
    id: `${iso}:${daypart}`,
  };
}

/** Shelf key of the Tagesmix; the first card of the „Für dich“ rail when available. */
export const DAYPART_MIX_KEY = 'daypart';

function daypartShelf(mix: DaypartMix, subtitle: string): HomeShelf {
  return { key: mix.key, title: mix.title, subtitle, cover: mix.cover, tracks: mix.tracks };
}

/** The Tagesmix as rail shelves: one card, or none when the server has too little history. */
export function daypartRailShelves(mix: DaypartMix): HomeShelf[] {
  return mix.available ? [daypartShelf(mix, mix.subtitle)] : [];
}

/**
 * The Tagesmix for its own page: an unavailable mix still opens (with no tracks and `message` as
 * its subtitle) so the page can say why instead of „not found“.
 */
export function daypartPageShelves(mix: DaypartMix, message: string): HomeShelf[] {
  return [daypartShelf(mix, mix.available ? mix.subtitle : message)];
}

const DAYPART_IDS: readonly DaypartId[] = ['morning', 'afternoon', 'evening', 'night'];

/** The daypart a query key names (`2026-12-04:evening`); throws for anything else. */
export function parseDaypartId(id: string): Pick<LocalDaypart, 'daypart' | 'day' | 'weekday' | 'id'> {
  const match = /^(\d{4})-(\d{2})-(\d{2}):([a-z]+)$/.exec(id);
  const daypart = match?.[4] as DaypartId | undefined;
  if (match === null || daypart === undefined || !DAYPART_IDS.includes(daypart)) {
    throw new Error(`Not a Tagesmix daypart id: '${id}' (expected YYYY-MM-DD:morning|afternoon|evening|night)`);
  }
  const day = `${match[1]}-${match[2]}-${match[3]}`;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== day) {
    throw new Error(`Not a calendar day in Tagesmix daypart id '${id}'`);
  }
  const weekday = date.getUTCDay() === 0 ? 7 : date.getUTCDay();
  return { daypart, day, weekday, id };
}

/**
 * Retry delays when the server built another daypart's Tagesmix than the device asked for: around
 * a boundary the server's clock can still (or already) be in the neighbouring daypart.
 */
export const DAYPART_MIX_MISMATCH_RETRY_DELAYS_MS: readonly number[] = [2_000, 5_000];

/** The server's Tagesmix is for another daypart than the device's, even after the retries. */
export class DaypartMixMismatchError extends Error {
  constructor(expected: string, mix: DaypartMix) {
    super(
      `The server built the Tagesmix for ${mix.daypart} (weekday ${mix.weekday}, valid until ${mix.valid_until}), `
        + `but this device is in ${expected}: device and server clocks disagree around the daypart boundary`,
    );
    this.name = 'DaypartMixMismatchError';
  }
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new Error('Tagesmix request aborted');
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortReason(signal));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortReason(signal as AbortSignal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface DaypartMixFetchOptions {
  signal?: AbortSignal;
  /** Test seam: waits `ms`, or rejects when `signal` aborts. */
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/**
 * Loads the Tagesmix and makes sure it is the one for `expected` (the device's daypart, which keys
 * the cache and drives the car refresh). The server picks the slot from its own clock, so right
 * after a boundary it can still answer with the previous daypart's mix, which would otherwise sit
 * under the new key for the whole daypart. A mismatch is fetched again after a short wait; if it
 * persists the load fails with {@link DaypartMixMismatchError}.
 */
export async function fetchDaypartMixFor(
  load: (signal?: AbortSignal) => Promise<DaypartMix>,
  expected: Pick<LocalDaypart, 'daypart' | 'weekday' | 'id'>,
  { signal, wait = sleep }: DaypartMixFetchOptions = {},
): Promise<DaypartMix> {
  for (let attempt = 0; ; attempt += 1) {
    const mix = await load(signal);
    if (mix.daypart === expected.daypart && mix.weekday === expected.weekday) return mix;
    const delay = DAYPART_MIX_MISMATCH_RETRY_DELAYS_MS[attempt];
    if (delay === undefined) throw new DaypartMixMismatchError(expected.id, mix);
    await wait(delay, signal);
  }
}
