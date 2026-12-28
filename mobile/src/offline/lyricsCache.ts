import AsyncStorage from '@react-native-async-storage/async-storage';
import { decodeLyricsResponse } from '../api/decoders';
import type { DeezerId, LyricsResponse } from '../api/types';

/**
 * Offline lyrics: one row per track plus a small index (save time and size per track) for the caps.
 * Android's SQLite cursor cannot return an AsyncStorage row above about 2 MB, so a single row for
 * all tracks would become unreadable, and with it every later save.
 */
export const OFFLINE_LYRICS_PREFIX = 'lr.offline-lyrics.v2:';
/** v1 kept every track in one row. It may be too large to read, so it is only ever deleted. */
export const LEGACY_OFFLINE_LYRICS_PREFIX = 'lr.offline-lyrics.v1:';
export const MAX_CACHED_LYRICS_TRACKS = 500;
/**
 * All of AsyncStorage shares one database of at most 6 MB on Android. Lyrics stay within half of
 * it, or a large word-timed library would make every other persisted setting unwritable.
 */
export const MAX_CACHED_LYRICS_BYTES = 3_000_000;
// Leave space for the key and cursor metadata inside the 2 MiB window.
const MAX_LYRICS_ROW_BYTES = 1_900_000;

export interface OfflineLyricsStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

interface LyricsIndexEntry {
  /** Time of the last save in epoch milliseconds; the oldest entries make room for new ones. */
  savedAt: number;
  bytes: number;
}

type LyricsIndex = Record<string, LyricsIndexEntry>;

function normalizedScope(accountScope: string): string {
  const normalized = accountScope.trim();
  if (normalized.length === 0) {
    throw new Error('Offline lyrics storage scope must not be empty');
  }
  return normalized;
}

/** Common start of every row of one account (the encoded scope contains no ':'). */
export function offlineLyricsScopePrefix(accountScope: string): string {
  return `${OFFLINE_LYRICS_PREFIX}${encodeURIComponent(normalizedScope(accountScope))}:`;
}

export function offlineLyricsIndexKey(accountScope: string): string {
  return `${offlineLyricsScopePrefix(accountScope)}index`;
}

export function offlineLyricsTrackKey(accountScope: string, trackId: DeezerId): string {
  return `${offlineLyricsScopePrefix(accountScope)}track:${encodeURIComponent(String(trackId).trim())}`;
}

export function legacyOfflineLyricsStorageKey(accountScope: string): string {
  return `${LEGACY_OFFLINE_LYRICS_PREFIX}${encodeURIComponent(normalizedScope(accountScope))}`;
}

const legacyRemovals = new WeakMap<OfflineLyricsStorage, Map<string, Promise<void>>>();

/** Deletes the v1 row without reading it, once per process and account; a failure is retried. */
function removeLegacyStore(storage: OfflineLyricsStorage, scope: string): Promise<void> {
  let removals = legacyRemovals.get(storage);
  if (removals === undefined) {
    removals = new Map();
    legacyRemovals.set(storage, removals);
  }
  const known = removals.get(scope);
  if (known !== undefined) return known;
  const scopes = removals;
  const removal = storage.removeItem(legacyOfflineLyricsStorageKey(scope));
  scopes.set(scope, removal);
  removal.catch(() => {
    // The callers awaiting `removal` report the failure; here it only becomes retryable.
    scopes.delete(scope);
  });
  return removal;
}

function parseJson(raw: string, label: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`${label} is not valid JSON: ${(error as Error).message}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${label} is not an object`);
  }
  return parsed as Record<string, unknown>;
}

function isIndexEntry(value: unknown): value is LyricsIndexEntry {
  if (typeof value !== 'object' || value === null) return false;
  const { savedAt, bytes } = value as Record<string, unknown>;
  return typeof savedAt === 'number' && typeof bytes === 'number';
}

async function readIndex(storage: OfflineLyricsStorage, scope: string): Promise<LyricsIndex> {
  const key = offlineLyricsIndexKey(scope);
  const raw = await storage.getItem(key);
  if (raw === null) return {};
  const { version, entries } = parseJson(raw, `Offline lyrics index ${key}`);
  if (
    version !== 2
    || typeof entries !== 'object'
    || entries === null
    || !Object.values(entries).every(isIndexEntry)
  ) {
    throw new Error(`Offline lyrics index ${key} has an invalid schema`);
  }
  return entries as LyricsIndex;
}

/** UTF-8 size, rounded up: every non-ASCII code unit counts as three bytes. */
function storedBytes(json: string): number {
  return json.length + 2 * (json.match(/[\u0080-\uffff]/g)?.length ?? 0);
}

export interface OfflineLyricsSaveFailure {
  trackId: string;
  error: unknown;
}

function decodeRow(key: string, raw: string): LyricsResponse {
  const response = decodeLyricsResponse(parseJson(raw, `Offline lyrics ${key}`));
  if (!response.lines || response.transcription) {
    throw new Error(`Offline lyrics ${key} are incomplete`);
  }
  return { ...response, cached: true };
}

// A download can finish after the player has already saved upgraded lyrics.
// Compare inside the serialized write without waiting on our own pending
// write through readOfflineLyrics().
async function retainSavedLyrics(
  storage: OfflineLyricsStorage,
  key: string,
  incoming: LyricsResponse,
): Promise<LyricsResponse> {
  const lines = incoming.lines;
  const legacy = incoming.ai_generated && /^(groq|karaoke-groq-)/.test(incoming.source ?? '');
  const untimed = !incoming.ai_generated && incoming.synced && !incoming.instrumental && !incoming.word_alignment
    && lines?.length && !lines.some((line) => line.words?.length);
  if (!legacy && !untimed) return incoming;
  const raw = await storage.getItem(key);
  if (raw === null) return incoming;
  const saved = decodeRow(key, raw);
  if (legacy) {
    return saved.lines?.length && saved.ai_generated && saved.source?.startsWith('karaoke-cohere2-') ? saved : incoming;
  }
  return lines && saved.synced && !saved.ai_generated && !saved.instrumental && saved.source === incoming.source
    && saved.lines?.length === lines.length && saved.lines.some((line) => line.words?.length)
    && saved.lines.every((line, i) => line.t === lines[i]!.t && line.text === lines[i]!.text)
    ? saved : incoming;
}

/**
 * The index is written before the tracks: a crash in between leaves an index entry without a row
 * (read as „not saved“), never a row the caps do not know about.
 */
async function writeLyrics(
  scope: string,
  tracks: ReadonlyMap<string, LyricsResponse>,
  storage: OfflineLyricsStorage,
): Promise<OfflineLyricsSaveFailure[]> {
  await removeLegacyStore(storage, scope);
  const index = await readIndex(storage, scope);
  const savedAt = Date.now();
  const failures: OfflineLyricsSaveFailure[] = [];
  const rows = new Map<string, string>();
  let batchBytes = 0;
  for (const [trackId, response] of tracks) {
    if (response.transcription) {
      failures.push({ trackId, error: new Error('Cannot store an unfinished lyrics job') });
      continue;
    }
    let payload = response;
    if (index[trackId]) {
      try {
        payload = await retainSavedLyrics(storage, offlineLyricsTrackKey(scope, trackId), response);
      } catch (error) {
        failures.push({ trackId, error });
        continue;
      }
    }
    const json = JSON.stringify({ ...payload, cached: true });
    const bytes = storedBytes(json);
    if (bytes > MAX_LYRICS_ROW_BYTES) {
      failures.push({ trackId, error: new Error('Offline lyrics exceed the Android cursor limit') });
      continue;
    }
    if (rows.size === MAX_CACHED_LYRICS_TRACKS || batchBytes + bytes > MAX_CACHED_LYRICS_BYTES) {
      failures.push({
        trackId,
        error: new Error(
          `Offline lyrics storage is full (${MAX_CACHED_LYRICS_TRACKS} tracks or ${MAX_CACHED_LYRICS_BYTES} bytes)`,
        ),
      });
      continue;
    }
    rows.set(trackId, json);
    batchBytes += bytes;
    index[trackId] = { savedAt, bytes };
  }

  // Older tracks make room, oldest first.
  const older = Object.keys(index)
    .filter((trackId) => !rows.has(trackId))
    .sort((a, b) => index[a]!.savedAt - index[b]!.savedAt);
  let count = rows.size + older.length;
  let totalBytes = older.reduce((sum, trackId) => sum + index[trackId]!.bytes, batchBytes);
  const evicted: string[] = [];
  for (const trackId of older) {
    if (count <= MAX_CACHED_LYRICS_TRACKS && totalBytes <= MAX_CACHED_LYRICS_BYTES) break;
    evicted.push(trackId);
    count -= 1;
    totalBytes -= index[trackId]!.bytes;
    delete index[trackId];
  }
  await Promise.all(evicted.map((trackId) => storage.removeItem(offlineLyricsTrackKey(scope, trackId))));
  await storage.setItem(offlineLyricsIndexKey(scope), JSON.stringify({ version: 2, entries: index }));

  await Promise.all([...rows].map(async ([trackId, json]) => {
    try {
      await storage.setItem(offlineLyricsTrackKey(scope, trackId), json);
    } catch (error) {
      failures.push({ trackId, error });
    }
  }));
  return failures;
}

const pendingWrites = new Map<string, Promise<unknown>>();

/**
 * Saves the lyrics of several tracks and returns the tracks that could not be saved. Rejects only
 * when nothing could be saved (index or legacy cleanup failed). Tracks without lyrics are not
 * stored. Writes are serialized per account so concurrent saves never drop each other or race
 * logout cleanup.
 */
export function saveOfflineLyricsBatch(
  accountScope: string,
  lyrics: Readonly<Record<string, LyricsResponse>>,
  storage: OfflineLyricsStorage = AsyncStorage,
): Promise<OfflineLyricsSaveFailure[]> {
  const scope = normalizedScope(accountScope);
  const tracks = new Map<string, LyricsResponse>();
  for (const [rawId, response] of Object.entries(lyrics)) {
    const trackId = rawId.trim();
    if (trackId.length > 0 && response.lines !== null) tracks.set(trackId, response);
  }
  if (tracks.size === 0) return Promise.resolve([]);
  const previous = pendingWrites.get(scope) ?? Promise.resolve();
  const task = previous
    // The previous save reports its own failure to its caller.
    .catch(() => undefined)
    .then(() => writeLyrics(scope, tracks, storage));
  pendingWrites.set(scope, task);
  const release = () => {
    if (pendingWrites.get(scope) === task) pendingWrites.delete(scope);
  };
  void task.then(release, release);
  return task;
}

export async function saveOfflineLyrics(
  accountScope: string,
  trackId: DeezerId,
  response: LyricsResponse,
  storage: OfflineLyricsStorage = AsyncStorage,
): Promise<void> {
  const [failure] = await saveOfflineLyricsBatch(accountScope, { [String(trackId)]: response }, storage);
  if (failure !== undefined) throw failure.error;
}

export async function waitForOfflineLyricsWrites(accountScope: string | null): Promise<void> {
  if (accountScope === null) {
    await Promise.all([...pendingWrites.values()].map((write) => write.catch(() => undefined)));
    return;
  }
  await pendingWrites.get(normalizedScope(accountScope))?.catch(() => undefined);
}

export async function readOfflineLyrics(
  accountScope: string,
  trackId: DeezerId,
  storage: OfflineLyricsStorage = AsyncStorage,
): Promise<LyricsResponse | null> {
  const scope = normalizedScope(accountScope);
  const id = String(trackId).trim();
  if (id.length === 0) return null;
  await waitForOfflineLyricsWrites(scope);
  const key = offlineLyricsTrackKey(scope, id);
  const raw = await storage.getItem(key);
  removeLegacyStore(storage, scope).catch((error: unknown) => {
    // Must not hide the lyrics just read; the next save or read tries again.
    console.error('[LoggeRythm] Failed to delete the old offline lyrics store:', error);
  });
  if (raw === null) return null;
  return decodeRow(key, raw);
}
