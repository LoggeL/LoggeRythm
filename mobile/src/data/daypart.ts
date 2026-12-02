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
