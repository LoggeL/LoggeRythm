import type { Track } from '../api/types';
import type {
  PersonalArtistStats,
  PersonalArtistTrackStat,
  PersonalTrackStats,
} from '../domain/listeningStats';
import { historyDayKey } from '../history/historyModel';
import type { AppLocale } from '../localization';
import { formatRadarReleaseDate, type RadarRelativeDateCopy } from './homeModel';
import { recentPlayTrack } from './libraryModel';

/** Rows of „Deine meistgehörten" before „Alle anzeigen" (the API sends up to 10). */
export const PERSONAL_TOP_TRACKS_COLLAPSED = 5;

export interface PersonalArtistSummaryCopy {
  plays: (count: number) => string;
  listeningTime: (hours: number, minutes: number) => string;
  listeningUnderMinute: string;
  since: (monthYear: string) => string;
  lastPlayed: (relative: string) => string;
}

export interface PersonalTrackLineCopy {
  playStats: (count: number, lastPlayed: string) => string;
  neverPlayed: string;
}

function parseInstant(iso: string, label: string): Date {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) {
    throw new Error(`${label} "${iso}" is not a valid timestamp`);
  }
  return date;
}

function intlLocale(locale: AppLocale): string {
  return locale === 'de' ? 'de-DE' : 'en-US';
}

/** „3 Std. 12 Min.", „45 Min.", „unter 1 Min." (never a misleading „0 Min."). */
export function formatListeningTime(seconds: number, copy: PersonalArtistSummaryCopy): string {
  if (!Number.isSafeInteger(seconds) || seconds < 0) {
    throw new Error(`Listening time must be a non-negative integer, got ${String(seconds)}`);
  }
  if (seconds < 60) return copy.listeningUnderMinute;
  const totalMinutes = Math.floor(seconds / 60);
  return copy.listeningTime(Math.floor(totalMinutes / 60), totalMinutes % 60);
}

/** Month and year of the first play in the device zone: „November 2025". */
export function formatMonthYear(iso: string, locale: AppLocale, timeZone?: string): string {
  const date = parseInstant(iso, 'First play');
  return new Intl.DateTimeFormat(intlLocale(locale), {
    ...(timeZone === undefined ? {} : { timeZone }),
    month: 'long',
    year: 'numeric',
  }).format(date);
}

/**
 * Calendar-day recency of a play, „heute", „gestern", „vor 3 Tagen", with the
 * same thresholds and copy as the Release Radar dates. The play's UTC instant
 * is first moved to its local calendar day (as the history screen groups it).
 */
export function formatLastPlayedRelative(
  iso: string,
  now: Date,
  copy: RadarRelativeDateCopy,
  timeZone?: string,
): string {
  const playedAt = parseInstant(iso, 'Last play');
  const relative = formatRadarReleaseDate(historyDayKey(playedAt, timeZone), now, copy);
  if (relative.length === 0) {
    throw new Error(`Last play "${iso}" could not be formatted relative to ${now.toISOString()}`);
  }
  return relative;
}

/** „12× gehört · 3 Std. 12 Min. · seit November 2025 · zuletzt gestern". */
export function personalArtistSummary(
  stats: PersonalArtistStats,
  now: Date,
  locale: AppLocale,
  copy: PersonalArtistSummaryCopy,
  relativeCopy: RadarRelativeDateCopy,
  timeZone?: string,
): string {
  if (stats.playCount === 0 || stats.firstPlayedAt === null || stats.lastPlayedAt === null) {
    throw new Error(`Artist ${stats.artistId} has no plays to summarize`);
  }
  return [
    copy.plays(stats.playCount),
    formatListeningTime(stats.listeningSec, copy),
    copy.since(formatMonthYear(stats.firstPlayedAt, locale, timeZone)),
    copy.lastPlayed(formatLastPlayedRelative(stats.lastPlayedAt, now, relativeCopy, timeZone)),
  ].join(' · ');
}

/** Whether „Du & {Name}" is shown: never having played the artist hides it. */
export function personalArtistCardVisible(stats: PersonalArtistStats | undefined): boolean {
  return stats !== undefined && stats.playCount > 0;
}

export function personalTopTracksVisible(
  topTracks: readonly PersonalArtistTrackStat[],
  expanded: boolean,
): PersonalArtistTrackStat[] {
  return expanded ? [...topTracks] : topTracks.slice(0, PERSONAL_TOP_TRACKS_COLLAPSED);
}

export function personalTopTracksExpandable(topTracks: readonly PersonalArtistTrackStat[]): boolean {
  return topTracks.length > PERSONAL_TOP_TRACKS_COLLAPSED;
}

/** The listed rows as one playable context, in the order shown. */
export function personalTopTrackQueue(topTracks: readonly PersonalArtistTrackStat[]): Track[] {
  return topTracks.map((entry) => recentPlayTrack(entry.track));
}

export interface TrackSheetStatsCopy extends PersonalTrackLineCopy {
  playStatsLoading: string;
  playStatsUnavailable: string;
}

export interface TrackSheetStatsLine {
  kind: 'loading' | 'ready' | 'error';
  text: string;
}

/** Only Deezer catalog tracks have server-side play stats (the API's id pattern). */
export function trackHasPersonalStats(trackId: string): boolean {
  return /^[1-9][0-9]{0,18}$/.test(trackId.trim());
}

/**
 * The track sheet's secondary header line. A failure stays a small inline
 * „Statistik nicht verfügbar" so it never blocks the sheet's actions.
 */
export function trackSheetStatsLine(
  query: { data: PersonalTrackStats | undefined; error: unknown },
  now: Date,
  copy: TrackSheetStatsCopy,
  relativeCopy: RadarRelativeDateCopy,
  timeZone?: string,
): TrackSheetStatsLine {
  if (query.error !== null && query.error !== undefined) {
    return { kind: 'error', text: copy.playStatsUnavailable };
  }
  if (query.data === undefined) return { kind: 'loading', text: copy.playStatsLoading };
  return {
    kind: 'ready',
    text: personalTrackLine(query.data, now, copy, relativeCopy, timeZone),
  };
}

/** Track sheet line: „7× gehört · zuletzt vor 3 Tagen" or „Noch nie gehört". */
export function personalTrackLine(
  stats: PersonalTrackStats,
  now: Date,
  copy: PersonalTrackLineCopy,
  relativeCopy: RadarRelativeDateCopy,
  timeZone?: string,
): string {
  if (stats.playCount === 0) return copy.neverPlayed;
  if (stats.lastPlayedAt === null) {
    throw new Error(`Track ${stats.deezerId} has ${stats.playCount} plays but no last play`);
  }
  return copy.playStats(
    stats.playCount,
    formatLastPlayedRelative(stats.lastPlayedAt, now, relativeCopy, timeZone),
  );
}
