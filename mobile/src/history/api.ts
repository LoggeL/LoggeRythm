import { requestGeneratedOperation } from '../api/generatedOperationClient';
import type {
  GeneratedApiResponse,
  HistoryEntryWire,
  HistoryPageWire,
  StatsArtistRefWire,
} from '../api/generated/contract';
import type { RecentPlay } from '../domain/listeningStats';

/** Server page size; the endpoint accepts 1–100. */
export const HISTORY_PAGE_SIZE = 50;
const HISTORY_MAX_PAGE_SIZE = 100;

/** One stored play: the track identity plus when (UTC) and which row it was. */
export interface HistoryEntry extends RecentPlay {
  /** Server row id; the handle for "Aus Verlauf entfernen". */
  readonly play_id: number;
  /** ISO-8601 UTC timestamp of the play. */
  readonly played_at: string;
}

export interface HistoryPage {
  readonly items: HistoryEntry[];
  /** Opaque cursor of the next (older) page; null on the last page. */
  readonly next_cursor: string | null;
}

export interface HistoryPageRequest {
  readonly cursor: string | null;
  /** Normalized search text, or '' for the unfiltered history. */
  readonly q: string;
  readonly limit?: number;
}

export class HistoryContractError extends Error {
  readonly path: string;

  constructor(path: string, message: string) {
    super(`${path}: ${message}`);
    this.name = 'HistoryContractError';
    this.path = path;
  }
}

type JsonObject = Record<string, unknown>;

function object(value: unknown, path: string): JsonObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new HistoryContractError(path, 'must be an object');
  }
  return value as JsonObject;
}

function text(value: unknown, path: string): string {
  if (typeof value !== 'string') throw new HistoryContractError(path, 'must be a string');
  return value;
}

function optionalText(value: unknown, path: string): string {
  return value === undefined ? '' : text(value, path);
}

function wireId(value: unknown, path: string, optional: boolean): string | number {
  if (value === undefined && optional) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  throw new HistoryContractError(path, 'must be a string or safe non-negative integer');
}

function integer(value: unknown, path: string, minimum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
    throw new HistoryContractError(path, `must be a safe integer >= ${minimum}`);
  }
  return value;
}

function timestamp(value: unknown, path: string): string {
  const raw = text(value, path);
  // The server always sends an explicit offset; a naive timestamp would be
  // read as device-local time and land plays in the wrong day group.
  if (!/(Z|[+-]\d{2}:\d{2})$/.test(raw) || Number.isNaN(Date.parse(raw))) {
    throw new HistoryContractError(path, `must be an ISO-8601 timestamp with offset, got "${raw}"`);
  }
  return raw;
}

function array<T>(
  value: unknown,
  path: string,
  maximum: number,
  decode: (item: unknown, path: string) => T,
): T[] {
  if (!Array.isArray(value)) throw new HistoryContractError(path, 'must be an array');
  if (value.length > maximum) {
    throw new HistoryContractError(path, `must contain at most ${maximum} items`);
  }
  return value.map((item, index) => decode(item, `${path}[${index}]`));
}

function decodeArtistRefWire(value: unknown, path: string): StatsArtistRefWire {
  const source = object(value, path);
  return {
    id: wireId(source.id, `${path}.id`, true),
    name: optionalText(source.name, `${path}.name`),
  };
}

function decodeHistoryEntryWire(value: unknown, path: string): HistoryEntryWire {
  const source = object(value, path);
  return {
    play_id: integer(source.play_id, `${path}.play_id`, 1),
    played_at: timestamp(source.played_at, `${path}.played_at`),
    id: wireId(source.id, `${path}.id`, false),
    title: text(source.title, `${path}.title`),
    artist: optionalText(source.artist, `${path}.artist`),
    artist_id: wireId(source.artist_id, `${path}.artist_id`, true),
    artists: source.artists === undefined
      ? []
      : array(source.artists, `${path}.artists`, 100, decodeArtistRefWire),
    album: optionalText(source.album, `${path}.album`),
    album_id: wireId(source.album_id, `${path}.album_id`, true),
    cover: optionalText(source.cover, `${path}.cover`),
    duration_sec: source.duration_sec === undefined
      ? 0
      : integer(source.duration_sec, `${path}.duration_sec`, 0),
  };
}

/** Strictly validate unknown JSON into the generated history page wire. */
export function decodeHistoryPageWire(value: unknown): HistoryPageWire {
  const source = object(value, 'HistoryPage');
  const cursor = source.next_cursor;
  if (cursor !== undefined && cursor !== null && (typeof cursor !== 'string' || cursor === '')) {
    throw new HistoryContractError('HistoryPage.next_cursor', 'must be a non-empty string or null');
  }
  return {
    items: array(source.items, 'HistoryPage.items', HISTORY_MAX_PAGE_SIZE, decodeHistoryEntryWire),
    next_cursor: cursor ?? null,
  };
}

function canonicalId(value: string | number | undefined): string {
  return String(value ?? '').trim();
}

export function mapHistoryEntryWire(wire: HistoryEntryWire): HistoryEntry {
  const id = canonicalId(wire.id);
  if (id.length === 0) {
    throw new HistoryContractError(`HistoryEntry(${wire.play_id}).id`, 'must not be empty');
  }
  return {
    play_id: wire.play_id,
    played_at: wire.played_at,
    id,
    title: wire.title.trim(),
    artist: (wire.artist ?? '').trim(),
    artist_id: canonicalId(wire.artist_id),
    artists: (wire.artists ?? []).map((artist) => ({
      id: canonicalId(artist.id),
      name: (artist.name ?? '').trim(),
    })),
    album: (wire.album ?? '').trim(),
    album_id: canonicalId(wire.album_id),
    cover: (wire.cover ?? '').trim(),
    duration_sec: wire.duration_sec ?? 0,
  };
}

export function mapHistoryPageWire(wire: HistoryPageWire): HistoryPage {
  const items = wire.items.map(mapHistoryEntryWire);
  const seen = new Set<number>();
  for (const item of items) {
    if (seen.has(item.play_id)) {
      throw new HistoryContractError('HistoryPage.items', `duplicate play_id ${item.play_id}`);
    }
    seen.add(item.play_id);
  }
  return { items, next_cursor: wire.next_cursor ?? null };
}

function noContent(operation: string): (value: unknown) => never {
  return () => {
    throw new HistoryContractError(operation, 'expected HTTP 204 without a body');
  };
}

function decodeRangeDeletion(
  value: unknown,
): GeneratedApiResponse<'delete_history_range_api_me_history_delete'> {
  const source = object(value, 'HistoryRangeDeletion');
  return { deleted: integer(source.deleted, 'HistoryRangeDeletion.deleted', 0) };
}

/** One page of GET /api/me/history (newest first). The cursor is passed through untouched. */
export async function getHistoryPage(
  { cursor, q, limit = HISTORY_PAGE_SIZE }: HistoryPageRequest,
  signal?: AbortSignal,
): Promise<HistoryPage> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > HISTORY_MAX_PAGE_SIZE) {
    throw new Error(`History page size ${String(limit)} is outside 1–${HISTORY_MAX_PAGE_SIZE}`);
  }
  if (cursor !== null && cursor.length === 0) {
    throw new Error('History cursor must be null or a non-empty server cursor');
  }
  const query = q.trim();
  const wire = await requestGeneratedOperation('get_history_api_me_history_get', {
    request: {
      query: {
        limit,
        ...(cursor === null ? {} : { cursor }),
        ...(query.length === 0 ? {} : { q: query }),
      },
    },
    signal,
    decode: decodeHistoryPageWire,
  });
  return mapHistoryPageWire(wire);
}

/** DELETE /api/me/history/{play_id}: removes exactly one own play. */
export async function deleteHistoryEntry(playId: number): Promise<void> {
  if (!Number.isSafeInteger(playId) || playId < 1) {
    throw new Error(`History play id ${String(playId)} must be a positive integer`);
  }
  await requestGeneratedOperation('delete_history_entry_api_me_history__play_id__delete', {
    request: { path: { play_id: playId } },
    decode: noContent('DELETE /api/me/history/{play_id}'),
  });
}

/** DELETE /api/me/history?since&until: removes every own play with since <= played_at < until. */
export async function deleteHistoryRange(since: Date, until: Date): Promise<number> {
  const sinceMs = since.getTime();
  const untilMs = until.getTime();
  if (!Number.isFinite(sinceMs) || !Number.isFinite(untilMs)) {
    throw new Error('History range bounds must be valid dates');
  }
  if (untilMs <= sinceMs) {
    throw new Error('History range end must be after its start');
  }
  const result = await requestGeneratedOperation('delete_history_range_api_me_history_delete', {
    request: { query: { since: since.toISOString(), until: until.toISOString() } },
    decode: decodeRangeDeletion,
  });
  return result.deleted;
}
