import type {
  GeneratedApiResponse,
  PersonalArtistTrackStatWire,
} from '../../api/generated/contract';
import type {
  PersonalArtistStats,
  PersonalArtistTrackStat,
  PersonalTrackStats,
} from '../../domain/listeningStats';
import { decodeRecentPlayWire, mapRecentPlay } from './listeningStats';

export type PersonalArtistStatsWire =
  GeneratedApiResponse<'get_personal_artist_stats_api_me_stats_artists__artist_id__get'>;
export type PersonalTrackStatsWire =
  GeneratedApiResponse<'get_personal_track_stats_api_me_stats_tracks__deezer_id__get'>;

/** Mirrors api/app/schemas/stats.py (DEEZER_ID_PATTERN, PERSONAL_ARTIST_TOP_TRACKS). */
export const PERSONAL_DEEZER_ID_PATTERN = /^[1-9][0-9]{0,18}$/;
export const PERSONAL_ARTIST_TOP_TRACKS = 10;

export class PersonalStatsContractError extends Error {
  readonly path: string;

  constructor(path: string, message: string) {
    super(`${path}: ${message}`);
    this.name = 'PersonalStatsContractError';
    this.path = path;
  }
}

type JsonObject = Record<string, unknown>;

function object(value: unknown, path: string): JsonObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new PersonalStatsContractError(path, 'must be an object');
  }
  return value as JsonObject;
}

function deezerId(value: unknown, path: string): string {
  if (typeof value !== 'string' || !PERSONAL_DEEZER_ID_PATTERN.test(value)) {
    throw new PersonalStatsContractError(path, 'must be a Deezer id string');
  }
  return value;
}

function count(value: unknown, path: string, minimum: 0 | 1): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
    throw new PersonalStatsContractError(path, `must be a safe integer >= ${minimum}`);
  }
  return value;
}

function nullableTimestamp(value: unknown, path: string): string | null {
  if (value === null) return null;
  if (
    typeof value !== 'string'
    || !/(Z|[+-]\d{2}:\d{2})$/.test(value)
    || Number.isNaN(Date.parse(value))
  ) {
    throw new PersonalStatsContractError(
      path,
      `must be null or an ISO-8601 timestamp with offset, got ${JSON.stringify(value)}`,
    );
  }
  return value;
}

/** Zero plays ⇔ both dates null; otherwise both present and ordered. */
function requirePlayWindow(
  path: string,
  playCount: number,
  first: string | null,
  last: string | null,
): void {
  if (playCount === 0) {
    if (first !== null || last !== null) {
      throw new PersonalStatsContractError(path, 'dates must be null when play_count is 0');
    }
    return;
  }
  if (first === null || last === null) {
    throw new PersonalStatsContractError(path, 'dates are required when play_count is positive');
  }
  if (Date.parse(first) > Date.parse(last)) {
    throw new PersonalStatsContractError(path, 'first_played_at must not be after last_played_at');
  }
}

function decodeArtistTrackStatWire(value: unknown, path: string): PersonalArtistTrackStatWire {
  const source = object(value, path);
  return {
    track: decodeRecentPlayWire(source.track, `${path}.track`),
    play_count: count(source.play_count, `${path}.play_count`, 1),
  };
}

export function decodePersonalArtistStatsWire(value: unknown): PersonalArtistStatsWire {
  const path = 'PersonalArtistStats';
  const source = object(value, path);
  if (!Array.isArray(source.top_tracks)) {
    throw new PersonalStatsContractError(`${path}.top_tracks`, 'must be an array');
  }
  if (source.top_tracks.length > PERSONAL_ARTIST_TOP_TRACKS) {
    throw new PersonalStatsContractError(
      `${path}.top_tracks`,
      `must contain at most ${PERSONAL_ARTIST_TOP_TRACKS} items`,
    );
  }
  return {
    artist_id: deezerId(source.artist_id, `${path}.artist_id`),
    play_count: count(source.play_count, `${path}.play_count`, 0),
    listening_sec: count(source.listening_sec, `${path}.listening_sec`, 0),
    first_played_at: nullableTimestamp(source.first_played_at, `${path}.first_played_at`),
    last_played_at: nullableTimestamp(source.last_played_at, `${path}.last_played_at`),
    top_tracks: source.top_tracks.map((item, index) =>
      decodeArtistTrackStatWire(item, `${path}.top_tracks[${index}]`),
    ),
  };
}

export function decodePersonalTrackStatsWire(value: unknown): PersonalTrackStatsWire {
  const path = 'PersonalTrackStats';
  const source = object(value, path);
  return {
    deezer_id: deezerId(source.deezer_id, `${path}.deezer_id`),
    play_count: count(source.play_count, `${path}.play_count`, 0),
    first_played_at: nullableTimestamp(source.first_played_at, `${path}.first_played_at`),
    last_played_at: nullableTimestamp(source.last_played_at, `${path}.last_played_at`),
  };
}

/**
 * Wire → product model. `expectedArtistId` guards against a response for a
 * different artist landing in this artist's cache entry.
 */
export function mapPersonalArtistStatsWire(
  wire: PersonalArtistStatsWire,
  expectedArtistId: string,
): PersonalArtistStats {
  const path = `PersonalArtistStats(${expectedArtistId})`;
  if (wire.artist_id !== expectedArtistId) {
    throw new PersonalStatsContractError(path, `answered for artist ${wire.artist_id}`);
  }
  requirePlayWindow(path, wire.play_count, wire.first_played_at, wire.last_played_at);
  const topTracks: PersonalArtistTrackStat[] = wire.top_tracks.map((entry, index) => {
    const track = mapRecentPlay(entry.track, `${path}.top_tracks[${index}].track`);
    if (String(track.id).length === 0) {
      throw new PersonalStatsContractError(`${path}.top_tracks[${index}].track.id`, 'must not be empty');
    }
    return { track, playCount: entry.play_count };
  });
  if (wire.play_count === 0 && (topTracks.length > 0 || wire.listening_sec !== 0)) {
    throw new PersonalStatsContractError(path, 'must not list tracks or time without plays');
  }
  if (wire.play_count > 0 && topTracks.length === 0) {
    throw new PersonalStatsContractError(path, 'must list top tracks when played');
  }
  const listed = topTracks.reduce((sum, entry) => sum + entry.playCount, 0);
  if (listed > wire.play_count) {
    throw new PersonalStatsContractError(path, 'top track counts exceed play_count');
  }
  return {
    artistId: wire.artist_id,
    playCount: wire.play_count,
    listeningSec: wire.listening_sec,
    firstPlayedAt: wire.first_played_at,
    lastPlayedAt: wire.last_played_at,
    topTracks,
  };
}

export function mapPersonalTrackStatsWire(
  wire: PersonalTrackStatsWire,
  expectedDeezerId: string,
): PersonalTrackStats {
  const path = `PersonalTrackStats(${expectedDeezerId})`;
  if (wire.deezer_id !== expectedDeezerId) {
    throw new PersonalStatsContractError(path, `answered for track ${wire.deezer_id}`);
  }
  requirePlayWindow(path, wire.play_count, wire.first_played_at, wire.last_played_at);
  return {
    deezerId: wire.deezer_id,
    playCount: wire.play_count,
    firstPlayedAt: wire.first_played_at,
    lastPlayedAt: wire.last_played_at,
  };
}

/** Client-side guard so a malformed id fails before any request leaves the app. */
export function requirePersonalStatsId(value: string | number, label: string): string {
  const id = String(value).trim();
  if (!PERSONAL_DEEZER_ID_PATTERN.test(id)) {
    throw new Error(`${label} ${JSON.stringify(String(value))} is not a Deezer id`);
  }
  return id;
}
