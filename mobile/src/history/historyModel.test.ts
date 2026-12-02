import { describe, expect, it } from 'vitest';
import type { HistoryEntry, HistoryPage } from './api';
import {
  flattenHistoryPages,
  formatHistoryTime,
  groupHistoryByDay,
  HISTORY_CLOCK_SKEW_MS,
  historyClearWindow,
  historyDayKey,
  historyEntryTrack,
  historyQueueFrom,
  startOfHistoryDay,
  withoutHistoryEntry,
} from './historyModel';

function entry(playId: number, playedAt: string, id = String(100 + playId)): HistoryEntry {
  return {
    play_id: playId,
    played_at: playedAt,
    id,
    title: `Song ${playId}`,
    artist: 'Artist',
    artist_id: '9',
    artists: [{ id: '9', name: 'Artist' }],
    album: 'Album',
    album_id: '7',
    cover: '',
    duration_sec: 180,
  };
}

// Wednesday 2 December 2026, 11:00 in Berlin, 05:00 in New York.
const NOW = new Date('2026-12-02T10:00:00Z');
const ENTRIES = [
  entry(5, '2026-12-02T08:00:00Z'),
  // 00:30 on 2 Dec in Berlin, but still 1 Dec in UTC and New York.
  entry(4, '2026-12-01T23:30:00Z'),
  entry(3, '2026-12-01T22:30:00Z'),
  entry(2, '2026-11-30T20:43:00Z'),
  entry(1, '2025-12-24T12:00:00Z'),
];

function summary(groups: ReturnType<typeof groupHistoryByDay>) {
  return groups.map((group) => [group.title, group.data.map((item) => item.play_id)]);
}

describe('groupHistoryByDay', () => {
  it('groups by the local calendar day across midnight (Berlin, de)', () => {
    const groups = groupHistoryByDay(ENTRIES, NOW, 'de', 'Europe/Berlin');
    expect(summary(groups)).toEqual([
      ['Heute', [5, 4]],
      ['Gestern', [3]],
      ['Montag, 30. November', [2]],
      ['Mittwoch, 24. Dezember 2025', [1]],
    ]);
    expect(groups.map((group) => group.key)).toEqual([
      '2026-12-02',
      '2026-12-01',
      '2026-11-30',
      '2025-12-24',
    ]);
  });

  it('moves the same plays to other days in another time zone', () => {
    const groups = groupHistoryByDay(ENTRIES, NOW, 'de', 'America/New_York');
    expect(summary(groups)).toEqual([
      ['Heute', [5]],
      ['Gestern', [4, 3]],
      ['Montag, 30. November', [2]],
      ['Mittwoch, 24. Dezember 2025', [1]],
    ]);
  });

  it('localizes the day titles in English', () => {
    const groups = groupHistoryByDay(ENTRIES, NOW, 'en', 'Europe/Berlin');
    expect(groups.map((group) => group.title)).toEqual([
      'Today',
      'Yesterday',
      'Monday, November 30',
      'Wednesday, December 24, 2025',
    ]);
  });

  it('treats "yesterday" correctly across a month and year boundary', () => {
    const groups = groupHistoryByDay(
      [entry(2, '2027-01-01T09:00:00Z'), entry(1, '2026-12-31T21:00:00Z')],
      new Date('2027-01-01T12:00:00Z'),
      'de',
      'Europe/Berlin',
    );
    expect(summary(groups)).toEqual([
      ['Heute', [2]],
      ['Gestern', [1]],
    ]);
  });

  it('returns no groups for an empty history and fails loudly on a broken timestamp', () => {
    expect(groupHistoryByDay([], NOW, 'de', 'Europe/Berlin')).toEqual([]);
    expect(() => groupHistoryByDay([entry(1, 'gestern')], NOW, 'de')).toThrow(/invalid played_at/);
    expect(() => groupHistoryByDay(ENTRIES, new Date(Number.NaN), 'de')).toThrow(/not a valid date/);
  });
});

describe('history formatting', () => {
  it('formats the time of a play per locale and zone', () => {
    expect(formatHistoryTime('2026-11-30T20:43:00Z', 'de', 'Europe/Berlin')).toBe('21:43');
    expect(formatHistoryTime('2026-11-30T07:05:00Z', 'de', 'Europe/Berlin')).toBe('08:05');
    expect(formatHistoryTime('2026-11-30T20:43:00Z', 'en', 'Europe/Berlin')).toMatch(/^9:43\sPM$/u);
  });

  it('computes local day keys', () => {
    expect(historyDayKey(new Date('2026-12-01T23:30:00Z'), 'Europe/Berlin')).toBe('2026-12-02');
    expect(historyDayKey(new Date('2026-12-01T23:30:00Z'), 'UTC')).toBe('2026-12-01');
  });
});

describe('history playback queue', () => {
  it('plays the tapped row and then the older entries of the same day', () => {
    const [today] = groupHistoryByDay(ENTRIES, NOW, 'de', 'Europe/Berlin');
    const queue = historyQueueFrom(today, 0);
    expect(queue.map((track) => track.id)).toEqual(['105', '104']);
    expect(historyQueueFrom(today, 1).map((track) => track.id)).toEqual(['104']);
    expect(() => historyQueueFrom(today, 2)).toThrow(/outside/);
  });

  it('strips history-only fields from the playable track', () => {
    const track = historyEntryTrack(entry(7, '2026-12-02T08:00:00Z'));
    expect(track).not.toHaveProperty('play_id');
    expect(track).not.toHaveProperty('played_at');
    expect(track).toMatchObject({ id: '107', title: 'Song 7', preview_url: null, rank: 0 });
  });
});

describe('history clear windows', () => {
  it('starts "today" at local midnight, also on a DST switch day', () => {
    expect(startOfHistoryDay(NOW, 'Europe/Berlin').toISOString()).toBe('2026-12-01T23:00:00.000Z');
    expect(startOfHistoryDay(NOW, 'America/New_York').toISOString()).toBe(
      '2026-12-02T05:00:00.000Z',
    );
    // Berlin switches to summer time at 02:00 on 29 March 2026; midnight was still +01:00.
    expect(
      startOfHistoryDay(new Date('2026-03-29T10:00:00Z'), 'Europe/Berlin').toISOString(),
    ).toBe('2026-03-28T23:00:00.000Z');
  });

  it('builds the hour, today and 7-day windows with clock-skew headroom', () => {
    const until = new Date(NOW.getTime() + HISTORY_CLOCK_SKEW_MS);
    expect(historyClearWindow('hour', NOW)).toEqual({
      since: new Date('2026-12-02T09:00:00Z'),
      until,
    });
    expect(historyClearWindow('today', NOW, 'Europe/Berlin')).toEqual({
      since: new Date('2026-12-01T23:00:00Z'),
      until,
    });
    expect(historyClearWindow('week', NOW)).toEqual({
      since: new Date('2026-11-25T10:00:00Z'),
      until,
    });
  });
});

describe('history page helpers', () => {
  const pages: HistoryPage[] = [
    { items: [entry(3, '2026-12-02T08:00:00Z'), entry(2, '2026-12-02T07:00:00Z')], next_cursor: 'c1' },
    { items: [entry(1, '2026-12-01T08:00:00Z')], next_cursor: null },
  ];

  it('removes one play from loaded pages and keeps identity when absent', () => {
    const data = { pages, pageParams: [null, 'c1'] };
    const without = withoutHistoryEntry(data, 2);
    expect(flattenHistoryPages(without.pages).map((item) => item.play_id)).toEqual([3, 1]);
    expect(without.pages[1]).toBe(pages[1]);
    expect(withoutHistoryEntry(data, 99)).toBe(data);
  });

  it('fails loudly when a play repeats across pages', () => {
    expect(() => flattenHistoryPages([pages[0], pages[0]])).toThrow(/more than one page/);
  });
});
