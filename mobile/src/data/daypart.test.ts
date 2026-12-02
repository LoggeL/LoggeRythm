import { describe, expect, it } from 'vitest';
import { currentDaypart, deviceTimeZone } from './daypart';

const BERLIN = 'Europe/Berlin';

describe('currentDaypart', () => {
  it.each([
    // 2026-12-04 is a Friday; Berlin is UTC+1 in winter.
    ['2026-12-04T03:59:00Z', 'night', '2026-12-03', 4, 'weekday'],
    ['2026-12-04T04:00:00Z', 'morning', '2026-12-04', 5, 'weekday'],
    ['2026-12-04T09:59:00Z', 'morning', '2026-12-04', 5, 'weekday'],
    ['2026-12-04T10:00:00Z', 'afternoon', '2026-12-04', 5, 'weekday'],
    ['2026-12-04T15:59:00Z', 'afternoon', '2026-12-04', 5, 'weekday'],
    ['2026-12-04T16:00:00Z', 'evening', '2026-12-04', 5, 'weekday'],
    ['2026-12-04T20:59:00Z', 'evening', '2026-12-04', 5, 'weekday'],
    ['2026-12-04T21:00:00Z', 'night', '2026-12-04', 5, 'weekday'],
    ['2026-12-05T08:00:00Z', 'morning', '2026-12-05', 6, 'weekend'],
  ] as const)('%s in Berlin is %s of %s', (instant, daypart, day, weekday, dayClass) => {
    expect(currentDaypart(new Date(instant), BERLIN)).toEqual({
      daypart,
      day,
      weekday,
      dayClass,
      id: `${day}:${daypart}`,
    });
  });

  it('counts the hours after midnight as the previous day’s night', () => {
    const beforeMidnight = currentDaypart(new Date('2026-12-04T22:30:00Z'), BERLIN); // Fri 23:30
    const afterMidnight = currentDaypart(new Date('2026-12-04T23:30:00Z'), BERLIN); // Sat 00:30
    expect(afterMidnight).toEqual(beforeMidnight);
    expect(afterMidnight).toMatchObject({ id: '2026-12-04:night', weekday: 5, dayClass: 'weekday' });
    // Sunday 00:30 is Saturday night, a weekend night; across a month boundary too.
    expect(currentDaypart(new Date('2026-11-28T23:30:00Z'), BERLIN)).toMatchObject({
      id: '2026-11-28:night',
      dayClass: 'weekend',
    });
    expect(currentDaypart(new Date('2026-12-31T23:30:00Z'), BERLIN).id).toBe('2026-12-31:night');
  });

  it('follows DST in Berlin', () => {
    // 2026-03-29: 01:30 UTC = 03:30 CEST, still Saturday night; 04:30 UTC = 06:30 CEST, morning.
    expect(currentDaypart(new Date('2026-03-29T01:30:00Z'), BERLIN).id).toBe('2026-03-28:night');
    expect(currentDaypart(new Date('2026-03-29T04:30:00Z'), BERLIN).id).toBe('2026-03-29:morning');
    // Summer: 16:30 UTC = 18:30 CEST, evening.
    expect(currentDaypart(new Date('2026-07-03T16:30:00Z'), BERLIN).daypart).toBe('evening');
  });

  it('changes the id exactly at a boundary', () => {
    // 17:00 in Berlin is 16:00 UTC; 05:00 is 04:00 UTC.
    expect(currentDaypart(new Date('2026-12-04T15:59:59Z'), BERLIN).id).toBe('2026-12-04:afternoon');
    expect(currentDaypart(new Date('2026-12-04T16:00:00Z'), BERLIN).id).toBe('2026-12-04:evening');
    expect(currentDaypart(new Date('2026-12-05T03:59:59Z'), BERLIN).id).toBe('2026-12-04:night');
    expect(currentDaypart(new Date('2026-12-05T04:00:00Z'), BERLIN).id).toBe('2026-12-05:morning');
  });

  it('fails loudly for an unknown zone or an invalid date', () => {
    expect(() => currentDaypart(new Date('2026-12-04T12:00:00Z'), 'Mars/Olympus')).toThrow(RangeError);
    expect(() => currentDaypart(new Date('nope'), BERLIN)).toThrow('valid date');
  });

  it('reads the device zone', () => {
    expect(deviceTimeZone()).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });
});
