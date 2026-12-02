import type { QueryClient } from '@tanstack/react-query';

/**
 * Bump whenever a persisted payload shape gains required fields: hydration
 * puts snapshots back into the cache WITHOUT running the API decoders, so an
 * older snapshot would reach screens with fields missing. v2: playlists carry
 * the required `is_blend` / `blend_members`. v3: tracks carry loudness from
 * after the Deezer GAIN fix; v2 snapshots hold the raw Deezer loudness in
 * `loudness_gain_db`, which would invert normalization when played.
 */
export const QUERY_CACHE_VERSION = 3 as const;
export const QUERY_CACHE_PREFIX = `lr.query-cache.v${QUERY_CACHE_VERSION}:`;
/**
 * Prefixes of snapshots written by older app versions. They are obsolete by
 * design after an update (not a failure), so they are deleted unread and are
 * part of the logout/deletion boundary until no install can still hold them.
 */
export const LEGACY_QUERY_CACHE_PREFIXES = ['lr.query-cache.v1:', 'lr.query-cache.v2:'] as const;
export const MAX_PERSISTED_QUERY_CACHE_CHARS = 512_000;
const PERSIST_DEBOUNCE_MS = 1_200;

export interface QueryCacheStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export interface PersistedQueryEntry {
  queryKey: readonly unknown[];
  data: unknown;
  dataUpdatedAt: number;
}

export interface PersistedQuerySnapshot {
  version: typeof QUERY_CACHE_VERSION;
  scope: string;
  entries: PersistedQueryEntry[];
}

const pendingWrites = new Map<string, Promise<unknown>>();
const pendingTimers = new Map<string, Set<() => void>>();

function registerPendingTimer(scope: string, cancel: () => void): () => void {
  let set = pendingTimers.get(scope);
  if (set === undefined) {
    set = new Set();
    pendingTimers.set(scope, set);
  }
  set.add(cancel);
  return () => {
    set.delete(cancel);
    if (set.size === 0) pendingTimers.delete(scope);
  };
}

function cancelPendingTimers(accountScope: string | null): void {
  if (accountScope === null) {
    for (const set of [...pendingTimers.values()]) {
      for (const cancel of [...set]) cancel();
    }
    pendingTimers.clear();
    return;
  }
  const scope = normalizedScope(accountScope);
  const set = pendingTimers.get(scope);
  if (set === undefined) return;
  for (const cancel of [...set]) cancel();
  pendingTimers.delete(scope);
}

function normalizedScope(accountScope: string): string {
  const normalized = accountScope.trim();
  if (normalized.length === 0) {
    throw new Error('Query cache storage scope must not be empty');
  }
  return normalized;
}

export function queryCacheStorageKey(accountScope: string): string {
  return `${QUERY_CACHE_PREFIX}${encodeURIComponent(normalizedScope(accountScope))}`;
}

export function legacyQueryCacheStorageKeys(accountScope: string): readonly string[] {
  const encoded = encodeURIComponent(normalizedScope(accountScope));
  return LEGACY_QUERY_CACHE_PREFIXES.map((prefix) => `${prefix}${encoded}`);
}

/**
 * Only persist account-scoped Library/Home/Profile/Playlist read queries that
 * make cold offline startup instant without leaking another account's data.
 */
export function isPersistableQueryKey(
  queryKey: readonly unknown[],
  accountScope: string,
): boolean {
  if (queryKey[0] !== 'music') return false;
  const domain = queryKey[1];
  if (domain === 'library' && queryKey[2] === accountScope) return true;
  if (domain === 'follows' && queryKey[2] === accountScope) return true;
  if (domain === 'playlists' && queryKey[2] === 'scope' && queryKey[3] === accountScope) {
    // Exclude volatile invitation lists and invite-candidate searches.
    const sub = queryKey[4];
    return sub === 'owned' || sub === 'public' || (sub === 'detail' && queryKey.length === 6);
  }
  if (domain === 'home' && queryKey[2] === 'scope' && queryKey[3] === accountScope) return true;
  if (domain === 'profile' && queryKey[2] === 'private' && queryKey[3] === accountScope) return true;
  return false;
}

/** A persistable query whose data alone is larger than the whole persistence budget. */
export interface OversizedQueryCacheEntry {
  readonly queryKey: readonly unknown[];
  /** Characters of that entry's JSON. */
  readonly chars: number;
}

export interface QueryCacheWriteResult {
  /** Entries in the written snapshot (0 when the key was removed). */
  readonly persisted: number;
  /** Older entries left out because the newer ones filled the budget (by design). */
  readonly trimmed: number;
  /** Entries that can never fit; they are left out and must be reported. */
  readonly oversized: readonly OversizedQueryCacheEntry[];
}

/**
 * Pack the newest-first entries into one snapshot string of at most
 * `maxChars`. Every entry is serialized exactly once and the snapshot is built
 * by joining those pieces, so trimming costs one pass instead of one full
 * re-serialization per dropped entry. Entries that do not fit next to the
 * newer ones are trimmed; entries larger than the budget on their own are
 * returned as `oversized` for the caller to report.
 */
export function packQueryCacheSnapshot(
  scope: string,
  entries: readonly PersistedQueryEntry[],
  maxChars: number = MAX_PERSISTED_QUERY_CACHE_CHARS,
): { serialized: string; persisted: number; trimmed: number; oversized: OversizedQueryCacheEntry[] } {
  const head = `{"version":${JSON.stringify(QUERY_CACHE_VERSION)},"scope":${JSON.stringify(scope)},"entries":[`;
  const tail = ']}';
  const envelopeChars = head.length + tail.length;
  if (envelopeChars >= maxChars) {
    throw new Error(`Query cache envelope for scope ${scope} needs ${envelopeChars} chars; the budget is ${maxChars}`);
  }
  const kept: string[] = [];
  const oversized: OversizedQueryCacheEntry[] = [];
  let trimmed = 0;
  let total = envelopeChars;
  for (const entry of entries) {
    const part = JSON.stringify(entry);
    if (envelopeChars + part.length > maxChars) {
      oversized.push({ queryKey: entry.queryKey, chars: part.length });
      continue;
    }
    const added = part.length + (kept.length > 0 ? 1 : 0);
    if (total + added > maxChars) {
      trimmed += 1;
      continue;
    }
    kept.push(part);
    total += added;
  }
  return { serialized: head + kept.join(',') + tail, persisted: kept.length, trimmed, oversized };
}

async function writeAccountQueryCache(
  client: QueryClient,
  storage: QueryCacheStorage,
  scope: string,
): Promise<QueryCacheWriteResult> {
  const queries = client.getQueryCache().getAll();
  const entries: PersistedQueryEntry[] = [];
  for (const query of queries) {
    if (query.state.status !== 'success' || query.state.data === undefined) continue;
    if (!isPersistableQueryKey(query.queryKey, scope)) continue;
    entries.push({
      queryKey: query.queryKey,
      data: query.state.data,
      dataUpdatedAt: query.state.dataUpdatedAt,
    });
  }
  entries.sort((a, b) => b.dataUpdatedAt - a.dataUpdatedAt);
  const key = queryCacheStorageKey(scope);
  if (entries.length === 0) {
    await storage.removeItem(key);
    return { persisted: 0, trimmed: 0, oversized: [] };
  }
  const packed = packQueryCacheSnapshot(scope, entries);
  if (packed.persisted === 0) {
    // Only oversized entries: drop the stale snapshot; the caller reports them.
    await storage.removeItem(key);
  } else {
    await storage.setItem(key, packed.serialized);
  }
  return { persisted: packed.persisted, trimmed: packed.trimmed, oversized: packed.oversized };
}

/** Serialize per-scope writes so an older slow snapshot cannot overwrite a newer one or survive logout cleanup. */
export function persistAccountQueryCache(
  client: QueryClient,
  storage: QueryCacheStorage,
  accountScope: string,
): Promise<QueryCacheWriteResult> {
  const scope = normalizedScope(accountScope);
  const previous = pendingWrites.get(scope) ?? Promise.resolve();
  const task = previous.catch(() => undefined).then(() => writeAccountQueryCache(client, storage, scope));
  pendingWrites.set(scope, task);
  void task.then(
    () => {
      if (pendingWrites.get(scope) === task) pendingWrites.delete(scope);
    },
    () => {
      if (pendingWrites.get(scope) === task) pendingWrites.delete(scope);
    },
  );
  return task;
}

/** Cancel queued debounced writes and wait for all in-flight query cache writes to settle. */
export async function waitForQueryCacheWrites(accountScope: string | null): Promise<void> {
  cancelPendingTimers(accountScope);
  if (accountScope === null) {
    await Promise.all([...pendingWrites.values()].map((write) => write.catch(() => undefined)));
    return;
  }
  await pendingWrites.get(normalizedScope(accountScope))?.catch(() => undefined);
}

export async function readAccountQueryCacheSnapshot(
  storage: QueryCacheStorage,
  accountScope: string,
): Promise<PersistedQuerySnapshot | null> {
  const scope = normalizedScope(accountScope);
  await waitForQueryCacheWrites(scope);
  // Snapshots from older app versions predate required fields; never hydrate them.
  await Promise.all(legacyQueryCacheStorageKeys(scope).map((legacy) => storage.removeItem(legacy)));
  const key = queryCacheStorageKey(scope);
  const raw = await storage.getItem(key);
  if (raw === null) return null;
  if (raw.length === 0 || raw.length > MAX_PERSISTED_QUERY_CACHE_CHARS) {
    // The writer never stores an empty or over-budget snapshot.
    await storage.removeItem(key);
    throw new Error(
      `Persisted query cache ${key} has ${raw.length} chars; expected 1..${MAX_PERSISTED_QUERY_CACHE_CHARS}`,
    );
  }
  let parsed: Partial<PersistedQuerySnapshot>;
  try {
    parsed = JSON.parse(raw) as Partial<PersistedQuerySnapshot>;
  } catch (error) {
    await storage.removeItem(key);
    throw new Error(`Persisted query cache ${key} is not valid JSON: ${(error as Error).message}`);
  }
  if (
    parsed.version !== QUERY_CACHE_VERSION
    || parsed.scope !== scope
    || !Array.isArray(parsed.entries)
  ) {
    await storage.removeItem(key);
    throw new Error(
      `Persisted query cache ${key} has incompatible schema (version=${String(parsed.version)}, scope=${String(parsed.scope)})`,
    );
  }
  return {
    version: QUERY_CACHE_VERSION,
    scope,
    entries: parsed.entries,
  };
}

export function applyAccountQueryCacheSnapshot(
  client: QueryClient,
  accountScope: string,
  snapshot: PersistedQuerySnapshot | null,
): number {
  if (snapshot === null) return 0;
  const scope = normalizedScope(accountScope);
  if (snapshot.scope !== scope) return 0;
  let hydratedCount = 0;
  for (const entry of snapshot.entries) {
    if (
      entry === null
      || typeof entry !== 'object'
      || !Array.isArray(entry.queryKey)
      || !isPersistableQueryKey(entry.queryKey, scope)
      || entry.data === undefined
    ) {
      continue;
    }
    if (client.getQueryData(entry.queryKey) !== undefined) continue;
    client.setQueryData(entry.queryKey, entry.data, {
      updatedAt:
        typeof entry.dataUpdatedAt === 'number' && Number.isFinite(entry.dataUpdatedAt)
          ? entry.dataUpdatedAt
          : Date.now(),
    });
    hydratedCount += 1;
  }
  return hydratedCount;
}

export async function hydrateAccountQueryCache(
  client: QueryClient,
  storage: QueryCacheStorage,
  accountScope: string,
): Promise<number> {
  const snapshot = await readAccountQueryCacheSnapshot(storage, accountScope);
  return applyAccountQueryCacheSnapshot(client, accountScope, snapshot);
}

/** Where a debounced background write reports what it could not persist. */
export interface QueryCachePersistenceReporter {
  /** The write threw; nothing new was stored. */
  writeFailed(error: unknown): void;
  /** This entry can never fit the budget; reported once per key and size. */
  oversizedEntry(entry: OversizedQueryCacheEntry): void;
}

/**
 * Persist only when a query's data changed: a fetch start, an invalidation or
 * a failed refetch leaves the stored snapshot correct, so re-serializing up to
 * 512 KB for them is wasted work. `setState` covers direct state writes.
 */
export function isQueryDataChangeAction(actionType: string): boolean {
  return actionType === 'success' || actionType === 'setState';
}

/**
 * Subscribe to query cache updates for one authenticated account scope and
 * write debounced snapshots to AsyncStorage. Unsubscribing cancels pending timers.
 */
export function attachAccountQueryPersistence(
  client: QueryClient,
  storage: QueryCacheStorage,
  accountScope: string,
  reporter: QueryCachePersistenceReporter,
): () => void {
  const scope = normalizedScope(accountScope);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let active = true;
  const reportedOversized = new Set<string>();

  const cancelTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  const unregisterTimer = registerPendingTimer(scope, cancelTimer);

  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (!active) return;
    if (event.type !== 'updated' || !isQueryDataChangeAction(event.action.type)) return;
    if (event.query.state.status !== 'success') return;
    if (!isPersistableQueryKey(event.query.queryKey, scope)) return;
    cancelTimer();
    timer = setTimeout(() => {
      timer = null;
      if (!active) return;
      persistAccountQueryCache(client, storage, scope).then(
        (result) => {
          for (const entry of result.oversized) {
            const id = `${JSON.stringify(entry.queryKey)}:${entry.chars}`;
            if (reportedOversized.has(id)) continue;
            reportedOversized.add(id);
            reporter.oversizedEntry(entry);
          }
        },
        (error: unknown) => {
          reporter.writeFailed(error);
        },
      );
    }, PERSIST_DEBOUNCE_MS);
  });

  return () => {
    active = false;
    cancelTimer();
    unregisterTimer();
    unsubscribe();
  };
}
