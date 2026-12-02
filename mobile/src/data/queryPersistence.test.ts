import { describe, expect, it } from 'vitest';
import { createMusicQueryClient } from './queryClient';
import { queryKeys } from './queryKeys';
import {
  hydrateAccountQueryCache,
  isPersistableQueryKey,
  isQueryDataChangeAction,
  legacyQueryCacheStorageKeys,
  MAX_PERSISTED_QUERY_CACHE_CHARS,
  packQueryCacheSnapshot,
  persistAccountQueryCache,
  QUERY_CACHE_VERSION,
  queryCacheStorageKey,
  readAccountQueryCacheSnapshot,
} from './queryPersistence';

describe('account-scoped query cache persistence', () => {
  const scopeA = 'https://music.example.test::user:7';
  const scopeB = 'https://music.example.test::user:8';

  it('persists and hydrates Library/Home/Profile queries strictly within one account scope', async () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: async (key: string) => store.get(key) ?? null,
      setItem: async (key: string, value: string) => { store.set(key, value); },
      removeItem: async (key: string) => { store.delete(key); },
    };

    const writer = createMusicQueryClient();
    writer.setQueryData(queryKeys.library.likes(scopeA), [{ id: '1', title: 'Track 1' }]);
    writer.setQueryData(queryKeys.playlists.owned(scopeA), [{ id: 10, name: 'Roadtrip' }]);
    writer.setQueryData(queryKeys.playlists.outgoingInvitations(scopeA, 10), [
      { invitee: { id: 9, display_name: 'pending-invitee', avatar_url: null } },
    ]);
    writer.setQueryData(queryKeys.playlists.incomingInvitations(scopeA), [
      { id: 3, playlist: { name: 'incoming-invitation' } },
    ]);
    writer.setQueryData(queryKeys.playlists.inviteCandidates(scopeA, 10, 'Ju'), [
      { user: { id: 9, display_name: 'candidate-search' }, status: 'available' },
    ]);
    writer.setQueryData(queryKeys.library.likes(scopeB), [{ id: '2', title: 'Other Account' }]);

    await persistAccountQueryCache(writer, storage, scopeA);
    expect(store.has(queryCacheStorageKey(scopeA))).toBe(true);
    expect(store.get(queryCacheStorageKey(scopeA))).not.toContain('pending-invitee');
    expect(store.get(queryCacheStorageKey(scopeA))).not.toContain('incoming-invitation');
    expect(store.get(queryCacheStorageKey(scopeA))).not.toContain('candidate-search');
    expect(store.get(queryCacheStorageKey(scopeA))).not.toContain('Other Account');

    const reader = createMusicQueryClient();
    const count = await hydrateAccountQueryCache(reader, storage, scopeA);
    expect(count).toBe(2);
    expect(reader.getQueryData(queryKeys.library.likes(scopeA))).toEqual([
      { id: '1', title: 'Track 1' },
    ]);
    expect(reader.getQueryData(queryKeys.playlists.owned(scopeA))).toEqual([
      { id: 10, name: 'Roadtrip' },
    ]);
    expect(reader.getQueryData(queryKeys.library.likes(scopeB))).toBeUndefined();
  });

  it('rejects non-account or volatile keys from persistence', () => {
    expect(isPersistableQueryKey(queryKeys.library.likes(scopeA), scopeA)).toBe(true);
    expect(isPersistableQueryKey(queryKeys.home.mixes(scopeA), scopeA)).toBe(true);
    expect(isPersistableQueryKey(queryKeys.profile.stats(scopeA), scopeA)).toBe(true);
    // The Hörjahr payload is large and ETag-cached by the server: never persisted.
    expect(isPersistableQueryKey(queryKeys.wrapped.exhibition(scopeA, 2026, 'Europe/Berlin'), scopeA)).toBe(false);
    expect(isPersistableQueryKey(queryKeys.playlists.detail(scopeA, 42), scopeA)).toBe(true);
    expect(isPersistableQueryKey(queryKeys.playlists.outgoingInvitations(scopeA, 42), scopeA))
      .toBe(false);
    expect(isPersistableQueryKey(queryKeys.playlists.inviteCandidates(scopeA, 42, 'Ju'), scopeA))
      .toBe(false);
    expect(isPersistableQueryKey(queryKeys.playlists.incomingInvitations(scopeA), scopeA))
      .toBe(false);
    expect(isPersistableQueryKey(queryKeys.library.likes(scopeB), scopeA)).toBe(false);
    expect(isPersistableQueryKey(queryKeys.search.tracks(scopeA, 'daft'), scopeA)).toBe(false);
  });

  it('never hydrates a v1 snapshot written before playlists carried blend fields', async () => {
    const [legacyKey] = legacyQueryCacheStorageKeys(scopeA);
    expect(legacyKey).toBe(`lr.query-cache.v1:${encodeURIComponent(scopeA)}`);
    expect(queryCacheStorageKey(scopeA)).not.toBe(legacyKey);
    const store = new Map<string, string>([[
      legacyKey,
      JSON.stringify({
        version: 1,
        scope: scopeA,
        entries: [{
          queryKey: queryKeys.playlists.owned(scopeA),
          // Pre-blend PlaylistSummary: no is_blend / blend_members.
          data: [{ id: 10, name: 'Blend: A × B', owner_id: 1 }],
          dataUpdatedAt: 1,
        }],
      }),
    ]]);
    const storage = {
      getItem: async (key: string) => store.get(key) ?? null,
      setItem: async (key: string, value: string) => { store.set(key, value); },
      removeItem: async (key: string) => { store.delete(key); },
    };

    const reader = createMusicQueryClient();
    expect(await hydrateAccountQueryCache(reader, storage, scopeA)).toBe(0);
    expect(reader.getQueryData(queryKeys.playlists.owned(scopeA))).toBeUndefined();
    expect(store.has(legacyKey)).toBe(false);
  });

  it('never hydrates a v2 snapshot holding loudness from before the Deezer GAIN fix', async () => {
    const legacyKey = legacyQueryCacheStorageKeys(scopeA)[1];
    expect(legacyKey).toBe(`lr.query-cache.v2:${encodeURIComponent(scopeA)}`);
    expect(queryCacheStorageKey(scopeA)).toBe(`lr.query-cache.v3:${encodeURIComponent(scopeA)}`);
    const store = new Map<string, string>([[
      legacyKey,
      JSON.stringify({
        version: 2,
        scope: scopeA,
        entries: [{
          queryKey: queryKeys.library.likes(scopeA),
          // Raw Deezer loudness persisted as a gain: would attenuate this quiet track by 13.5 dB.
          data: [{ id: '1', title: 'Quiet', loudness_gain_db: -13.5, loudness_lufs: null }],
          dataUpdatedAt: 1,
        }],
      }),
    ]]);
    const storage = {
      getItem: async (key: string) => store.get(key) ?? null,
      setItem: async (key: string, value: string) => { store.set(key, value); },
      removeItem: async (key: string) => { store.delete(key); },
    };

    const reader = createMusicQueryClient();
    expect(await hydrateAccountQueryCache(reader, storage, scopeA)).toBe(0);
    expect(reader.getQueryData(queryKeys.library.likes(scopeA))).toBeUndefined();
    expect(store.size).toBe(0);
  });

  it('packs entries with the exact JSON.stringify shape when everything fits', () => {
    const entries = [
      { queryKey: ['music', 'library', scopeA, 'likes'], data: [{ id: '1' }], dataUpdatedAt: 2 },
      { queryKey: ['music', 'follows', scopeA], data: { artists: [] }, dataUpdatedAt: 1 },
    ];
    const packed = packQueryCacheSnapshot(scopeA, entries);
    expect(packed.serialized).toBe(JSON.stringify({ version: QUERY_CACHE_VERSION, scope: scopeA, entries }));
    expect(packed).toMatchObject({ persisted: 2, trimmed: 0, oversized: [] });
  });

  it('trims older entries and reports entries that never fit, staying within the budget', () => {
    const entry = (name: string, size: number, at: number) => ({
      queryKey: ['music', 'home', 'scope', scopeA, name],
      data: 'x'.repeat(size),
      dataUpdatedAt: at,
    });
    const entries = [entry('huge', 900, 4), entry('a', 300, 3), entry('b', 300, 2), entry('c', 50, 1)];
    const packed = packQueryCacheSnapshot(scopeA, entries, 800);
    expect(packed.serialized.length).toBeLessThanOrEqual(800);
    const parsed = JSON.parse(packed.serialized) as { entries: { queryKey: unknown[] }[] };
    expect(parsed.entries.map((e) => e.queryKey[4])).toEqual(['a', 'c']);
    expect(packed.trimmed).toBe(1);
    expect(packed.oversized).toEqual([
      { queryKey: entries[0].queryKey, chars: JSON.stringify(entries[0]).length },
    ]);
  });

  it('removes the snapshot and reports when the only entry is larger than the budget', async () => {
    const store = new Map<string, string>([[queryCacheStorageKey(scopeA), 'stale']]);
    const storage = {
      getItem: async (key: string) => store.get(key) ?? null,
      setItem: async (key: string, value: string) => { store.set(key, value); },
      removeItem: async (key: string) => { store.delete(key); },
    };
    const writer = createMusicQueryClient();
    writer.setQueryData(queryKeys.library.likes(scopeA), 'x'.repeat(MAX_PERSISTED_QUERY_CACHE_CHARS));
    const result = await persistAccountQueryCache(writer, storage, scopeA);
    expect(result.persisted).toBe(0);
    expect(result.oversized).toHaveLength(1);
    expect(store.has(queryCacheStorageKey(scopeA))).toBe(false);
  });

  it('fails loudly on an over-budget stored snapshot instead of ignoring it', async () => {
    const key = queryCacheStorageKey(scopeA);
    const store = new Map<string, string>([[key, 'x'.repeat(MAX_PERSISTED_QUERY_CACHE_CHARS + 1)]]);
    const storage = {
      getItem: async (k: string) => store.get(k) ?? null,
      setItem: async (k: string, value: string) => { store.set(k, value); },
      removeItem: async (k: string) => { store.delete(k); },
    };
    await expect(readAccountQueryCacheSnapshot(storage, scopeA)).rejects.toThrow(/chars; expected/);
    expect(store.has(key)).toBe(false);
  });

  it('persists only on data changes, not on fetch starts or invalidations', () => {
    expect(isQueryDataChangeAction('success')).toBe(true);
    expect(isQueryDataChangeAction('setState')).toBe(true);
    expect(isQueryDataChangeAction('fetch')).toBe(false);
    expect(isQueryDataChangeAction('invalidate')).toBe(false);
    expect(isQueryDataChangeAction('error')).toBe(false);
  });
});
