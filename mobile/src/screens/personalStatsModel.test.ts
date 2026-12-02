import { describe, expect, it } from 'vitest';
import type { PersonalArtistStats, PersonalArtistTrackStat } from '../domain/listeningStats';
import { catalogs } from '../localization';
import { catalogScreenCatalogs } from './catalogStrings';
import {
  formatLastPlayedRelative,
  formatListeningTime,
  formatMonthYear,
  personalArtistCardVisible,
  personalArtistSummary,
  personalTopTrackQueue,
  personalTopTracksExpandable,
  personalTopTracksVisible,
  personalTrackLine,
  trackHasPersonalStats,
  trackSheetStatsLine,
} from './personalStatsModel';

const de = catalogScreenCatalogs.de.artist.personal;
const en = catalogScreenCatalogs.en.artist.personal;
const relativeDe = catalogs.de.home.radarRelativeDate;
const relativeEn = catalogs.en.home.radarRelativeDate;
// Midday UTC keeps every play on the same calendar day in any device zone.
const NOW = new Date('2026-12-02T12:00:00Z');

function topTrack(id: string, playCount: number): PersonalArtistTrackStat {
  return {
    playCount,
    track: {
      id,
      title: `Song ${id}`,
      artist: 'Die Ärzte',
      artist_id: '9',
      artists: [{ id: '9', name: 'Die Ärzte' }],
      album: 'Album',
      album_id: '7',
      cover: '',
      duration_sec: 180,
    },
  };
}

const played: PersonalArtistStats = {
  artistId: '9',
  playCount: 1234,
  listeningSec: 3 * 3600 + 12 * 60 + 59,
  firstPlayedAt: '2025-11-15T12:00:00Z',
  lastPlayedAt: '2026-12-01T12:00:00Z',
  topTracks: [topTrack('1', 3)],
};

describe('personal listening stats formatting', () => {
  it('formats the listening time in hours and minutes', () => {
    expect(formatListeningTime(3 * 3600 + 12 * 60 + 59, de)).toBe('3 Std. 12 Min.');
    expect(formatListeningTime(2 * 3600, de)).toBe('2 Std.');
    expect(formatListeningTime(45 * 60, de)).toBe('45 Min.');
    expect(formatListeningTime(59, de)).toBe('unter 1 Min.');
    expect(formatListeningTime(0, de)).toBe('unter 1 Min.');
    expect(formatListeningTime(3 * 3600 + 12 * 60, en)).toBe('3 h 12 min');
    expect(() => formatListeningTime(-1, de)).toThrow(/non-negative/);
  });

  it('names the month and year of the first play', () => {
    expect(formatMonthYear('2025-11-15T12:00:00Z', 'de', 'Europe/Berlin')).toBe('November 2025');
    expect(formatMonthYear('2025-11-15T12:00:00Z', 'en', 'Europe/Berlin')).toBe('November 2025');
    // 23:30 UTC on Dec 31 is already January in Berlin.
    expect(formatMonthYear('2025-12-31T23:30:00Z', 'de', 'Europe/Berlin')).toBe('Januar 2026');
    expect(() => formatMonthYear('soon', 'de')).toThrow(/not a valid timestamp/);
  });

  it('says how long ago the last play was, by calendar day', () => {
    expect(formatLastPlayedRelative('2026-12-02T11:30:00Z', NOW, relativeDe)).toBe('heute');
    expect(formatLastPlayedRelative('2026-12-01T12:00:00Z', NOW, relativeDe)).toBe('gestern');
    expect(formatLastPlayedRelative('2026-11-29T12:00:00Z', NOW, relativeDe)).toBe('vor 3 Tagen');
    expect(formatLastPlayedRelative('2026-11-22T12:00:00Z', NOW, relativeDe)).toBe('vor 1 Woche');
    expect(formatLastPlayedRelative('2026-08-02T12:00:00Z', NOW, relativeDe)).toBe('vor 4 Monaten');
    expect(formatLastPlayedRelative('2026-11-29T12:00:00Z', NOW, relativeEn)).toBe('3 days ago');
    expect(() => formatLastPlayedRelative('', NOW, relativeDe)).toThrow(/not a valid timestamp/);
  });

  it('builds the „Du & {Name}" summary line', () => {
    expect(personalArtistSummary(played, NOW, 'de', de, relativeDe)).toBe(
      '1.234× gehört · 3 Std. 12 Min. · seit November 2025 · zuletzt gestern',
    );
    expect(personalArtistSummary(played, NOW, 'en', en, relativeEn)).toBe(
      '1,234× played · 3 h 12 min · since November 2025 · last played yesterday',
    );
    const never = { ...played, playCount: 0, firstPlayedAt: null, lastPlayedAt: null };
    expect(() => personalArtistSummary(never, NOW, 'de', de, relativeDe)).toThrow(/no plays/);
  });

  it('hides the card only for a loaded zero', () => {
    expect(personalArtistCardVisible(undefined)).toBe(false);
    expect(personalArtistCardVisible({ ...played, playCount: 0 })).toBe(false);
    expect(personalArtistCardVisible(played)).toBe(true);
  });

  it('lists five top tracks until expanded to all ten, as one playable queue', () => {
    const ten = Array.from({ length: 10 }, (_, index) => topTrack(String(index + 1), 10 - index));
    expect(personalTopTracksVisible(ten, false).map((t) => t.track.id)).toEqual(['1', '2', '3', '4', '5']);
    expect(personalTopTracksVisible(ten, true)).toHaveLength(10);
    expect(personalTopTracksExpandable(ten)).toBe(true);
    expect(personalTopTracksExpandable(ten.slice(0, 5))).toBe(false);
    const queue = personalTopTrackQueue(ten.slice(0, 2));
    expect(queue.map((track) => track.id)).toEqual(['1', '2']);
    expect(queue[0]).toMatchObject({ preview_url: null, rank: 0, release_date: '' });
  });
});

describe('track sheet play line', () => {
  const copy = catalogs.de.trackActions;

  it('says „Noch nie gehört" at zero and „{n}× gehört · zuletzt …" otherwise', () => {
    expect(personalTrackLine(
      { deezerId: '42', playCount: 0, firstPlayedAt: null, lastPlayedAt: null },
      NOW, copy, relativeDe,
    )).toBe('Noch nie gehört');
    expect(personalTrackLine(
      {
        deezerId: '42',
        playCount: 7,
        firstPlayedAt: '2026-01-01T12:00:00Z',
        lastPlayedAt: '2026-11-29T12:00:00Z',
      },
      NOW, copy, relativeDe,
    )).toBe('7× gehört · zuletzt vor 3 Tagen');
  });

  it('maps loading and failure to the sheet line', () => {
    expect(trackSheetStatsLine({ data: undefined, error: null }, NOW, copy, relativeDe))
      .toEqual({ kind: 'loading', text: copy.playStatsLoading });
    expect(trackSheetStatsLine({ data: undefined, error: new Error('503') }, NOW, copy, relativeDe))
      .toEqual({ kind: 'error', text: 'Statistik nicht verfügbar' });
  });

  it('only queries Deezer catalog ids', () => {
    expect(trackHasPersonalStats('3135556')).toBe(true);
    expect(trackHasPersonalStats('0')).toBe(false);
    expect(trackHasPersonalStats('upload:abc')).toBe(false);
    expect(trackHasPersonalStats('')).toBe(false);
  });
});
