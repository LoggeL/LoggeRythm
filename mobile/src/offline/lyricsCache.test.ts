import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LyricsResponse } from '../api/types';
import {
  MAX_CACHED_LYRICS_BYTES,
  MAX_CACHED_LYRICS_TRACKS,
  legacyOfflineLyricsStorageKey,
  offlineLyricsIndexKey,
  offlineLyricsScopePrefix,
  offlineLyricsTrackKey,
  readOfflineLyrics,
  saveOfflineLyrics,
  saveOfflineLyricsBatch,
} from './lyricsCache';

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() },
}));

const SCOPE = 'https://a.test::user:1';
/** Android's cursor cannot return a larger row. */
const CURSOR_WINDOW_BYTES = 2 * 1024 * 1024;

function lyrics(text: string, wordTimed = false): LyricsResponse {
  return {
    lines: Array.from({ length: wordTimed ? 45 : 1 }, (_, line) => ({
      t: line,
      text,
      ...(wordTimed
        ? { words: Array.from({ length: 7 }, (_, word) => ({ t: line + word / 10, end: line + word / 10 + 0.05, text: 'Straße' })) }
        : {}),
    })),
    synced: true,
    source: 'lrclib',
    ai_generated: false,
  };
}

/** AsyncStorage on Android: a row above the cursor window can be written but never read. */
function androidStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: vi.fn(async (key: string) => {
      const value = map.get(key) ?? null;
      if (value !== null && Buffer.byteLength(value) > CURSOR_WINDOW_BYTES) {
        throw new Error('Row too big to fit into CursorWindow');
      }
      return value;
    }),
    setItem: vi.fn(async (key: string, value: string) => {
      map.set(key, value);
    }),
    removeItem: vi.fn(async (key: string) => {
      map.delete(key);
    }),
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('offline lyrics cache', () => {
  it('keeps an upgraded transcript when an older playlist download finishes later', async () => {
    const storage = androidStorage();
    const old = { ...lyrics('Alt'), ai_generated: true, source: 'groq-word-v4' };
    const fresh = { ...lyrics('Neu'), ai_generated: true, source: 'karaoke-cohere2-q8-v1-vocal' };
    await saveOfflineLyricsBatch(SCOPE, { 1: old }, storage);
    expect(await readOfflineLyrics(SCOPE, '1', storage)).toEqual({ ...old, cached: true });
    await Promise.all([
      saveOfflineLyrics(SCOPE, '1', fresh, storage),
      saveOfflineLyricsBatch(SCOPE, { 1: old }, storage),
      saveOfflineLyricsBatch(SCOPE, { 1: { ...old, source: 'karaoke-groq-vocal' } }, storage),
    ]);
    expect(await readOfflineLyrics(SCOPE, '1', storage)).toEqual({ ...fresh, cached: true });
    const provider = lyrics('Vorlage');
    await saveOfflineLyricsBatch(SCOPE, { 1: provider }, storage);
    expect(await readOfflineLyrics(SCOPE, '1', storage)).toEqual({ ...provider, cached: true });
  });

  it('keeps checked word times on a playlist refresh only for identical provider lines', async () => {
    const storage = androidStorage();
    const timed = {
      ...lyrics('Eins'),
      lines: [{ t: 1, text: 'Eins', words: [{ t: 1, end: 1.5, text: 'Eins' }] }],
      word_alignment: { aligned_lines: 1, text_lines: 1 },
    };
    const plain = { ...lyrics('Eins'), lines: [{ t: 1, text: 'Eins' }] };
    await Promise.all([
      saveOfflineLyrics(SCOPE, '1', timed, storage),
      saveOfflineLyricsBatch(SCOPE, { 1: plain }, storage),
    ]);
    expect(await readOfflineLyrics(SCOPE, '1', storage)).toEqual({ ...timed, cached: true });
    for (const changed of [lyrics('Eins'), { ...plain, source: 'other' }, { ...plain, lines: [{ t: 1, text: 'Zwei' }] }]) {
      await saveOfflineLyrics(SCOPE, '1', timed, storage);
      await saveOfflineLyricsBatch(SCOPE, { 1: changed }, storage);
      expect(await readOfflineLyrics(SCOPE, '1', storage)).toEqual({ ...changed, cached: true });
    }
  });

  it('rejects unfinished jobs and individual rows beyond the cursor budget without losing the previous version', async () => {
    const storage = androidStorage();
    await saveOfflineLyrics(SCOPE, '1', lyrics('Alt'), storage);
    const failures = await saveOfflineLyricsBatch(SCOPE, {
      1: { ...lyrics('Entwurf'), transcription: { state: 'queued', position: 2 } },
      2: lyrics('A'.repeat(CURSOR_WINDOW_BYTES)),
      3: lyrics('Klein'),
    }, storage);
    expect(failures.map(({ trackId }) => trackId)).toEqual(['1', '2']);
    expect(await readOfflineLyrics(SCOPE, '1', storage)).toMatchObject(lyrics('Alt'));
    expect(await readOfflineLyrics(SCOPE, '2', storage)).toBeNull();
    expect(await readOfflineLyrics(SCOPE, '3', storage)).toMatchObject(lyrics('Klein'));
  });

  it('validates stored word times before they reach the player', async () => {
    const storage = androidStorage();
    storage.map.set(offlineLyricsTrackKey(SCOPE, '1'), JSON.stringify({
      ...lyrics('Alt'), lines: [{ t: 1, text: 'Alt', words: [{ text: 'Alt', t: 1, end: 'kaputt' }] }],
    }));
    await expect(readOfflineLyrics(SCOPE, '1', storage)).rejects.toThrow('end');
  });

  it('saves and reads lyrics scoped by account and track id', async () => {
    const storage = androidStorage();
    await saveOfflineLyrics(SCOPE, '3135556', lyrics('Around the world'), storage);
    await expect(readOfflineLyrics(SCOPE, '3135556', storage)).resolves.toEqual({
      ...lyrics('Around the world'),
      cached: true,
    });
    await expect(readOfflineLyrics('https://a.test::user:2', '3135556', storage)).resolves.toBeNull();
    expect([...storage.map.keys()].every((key) => key.startsWith(offlineLyricsScopePrefix(SCOPE)))).toBe(true);
  });

  it('serializes concurrent saves for the same account scope without dropping tracks', async () => {
    const storage = androidStorage();
    await Promise.all([
      saveOfflineLyrics(SCOPE, '101', lyrics('First'), storage),
      saveOfflineLyrics(SCOPE, '102', lyrics('Second'), storage),
    ]);
    await expect(readOfflineLyrics(SCOPE, '101', storage)).resolves.toMatchObject(lyrics('First'));
    await expect(readOfflineLyrics(SCOPE, '102', storage)).resolves.toMatchObject(lyrics('Second'));
    const index = JSON.parse(storage.map.get(offlineLyricsIndexKey(SCOPE))!) as { entries: object };
    expect(Object.keys(index.entries)).toEqual(['101', '102']);
  });

  it('keeps every row readable for a playlist whose lyrics exceed the cursor window together', async () => {
    const storage = androidStorage();
    const batch = Object.fromEntries(
      Array.from({ length: 160 }, (_, i) => [String(i + 1), lyrics('Durch die stille Straße', true)]),
    );
    await expect(saveOfflineLyricsBatch(SCOPE, batch, storage)).resolves.toEqual([]);
    const stored = [...storage.map.values()].reduce((sum, row) => sum + Buffer.byteLength(row), 0);
    expect(stored).toBeGreaterThan(CURSOR_WINDOW_BYTES);
    await expect(readOfflineLyrics(SCOPE, '160', storage)).resolves.toMatchObject({ cached: true });
    // One index read and write for the whole batch, not one per track.
    expect(storage.getItem.mock.calls.filter(([key]) => key === offlineLyricsIndexKey(SCOPE))).toHaveLength(1);
    expect(storage.setItem).toHaveBeenCalledTimes(161);
  });

  it('deletes an unreadable v1 store without reading it and saves normally', async () => {
    const storage = androidStorage();
    const legacyKey = legacyOfflineLyricsStorageKey(SCOPE);
    storage.map.set(legacyKey, 'x'.repeat(CURSOR_WINDOW_BYTES + 1));
    await saveOfflineLyrics(SCOPE, '1', lyrics('Neu'), storage);
    expect(storage.map.has(legacyKey)).toBe(false);
    expect(storage.getItem).not.toHaveBeenCalledWith(legacyKey);
    await expect(readOfflineLyrics(SCOPE, '1', storage)).resolves.toMatchObject(lyrics('Neu'));
  });

  it('retries the v1 deletion after it failed and still answers reads meanwhile', async () => {
    const storage = androidStorage();
    storage.map.set(offlineLyricsTrackKey(SCOPE, '1'), JSON.stringify(lyrics('Da')));
    storage.removeItem.mockRejectedValueOnce(new Error('database is locked'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(readOfflineLyrics(SCOPE, '1', storage)).resolves.toMatchObject(lyrics('Da'));
    await vi.waitFor(() => expect(consoleError).toHaveBeenCalledOnce());
    await saveOfflineLyrics(SCOPE, '2', lyrics('Neu'), storage);
    expect(storage.removeItem).toHaveBeenCalledTimes(2);
  });

  it('returns the tracks that could not be saved and keeps the others', async () => {
    const storage = androidStorage();
    const diskFull = new Error('database or disk is full');
    storage.setItem.mockImplementation(async (key, value) => {
      if (key === offlineLyricsTrackKey(SCOPE, '2')) throw diskFull;
      storage.map.set(key, value);
    });
    await expect(
      saveOfflineLyricsBatch(SCOPE, { 1: lyrics('A'), 2: lyrics('B'), 3: lyrics('C') }, storage),
    ).resolves.toEqual([{ trackId: '2', error: diskFull }]);
    await expect(readOfflineLyrics(SCOPE, '3', storage)).resolves.toMatchObject(lyrics('C'));
    await expect(readOfflineLyrics(SCOPE, '2', storage)).resolves.toBeNull();
    await expect(saveOfflineLyrics(SCOPE, '2', lyrics('B'), storage)).rejects.toBe(diskFull);
  });

  it('drops the oldest tracks beyond the track cap, row and index entry', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000);
    const storage = androidStorage();
    await saveOfflineLyrics(SCOPE, 'old', lyrics('alt'), storage);
    vi.setSystemTime(2_000);
    await saveOfflineLyricsBatch(
      SCOPE,
      Object.fromEntries(Array.from({ length: MAX_CACHED_LYRICS_TRACKS }, (_, i) => [String(i), lyrics('neu')])),
      storage,
    );
    expect(storage.map.has(offlineLyricsTrackKey(SCOPE, 'old'))).toBe(false);
    await expect(readOfflineLyrics(SCOPE, '0', storage)).resolves.toMatchObject(lyrics('neu'));
    expect(storage.map.size).toBe(MAX_CACHED_LYRICS_TRACKS + 1);
  });

  it('stays within the byte budget and names the tracks of a batch that do not fit', async () => {
    const storage = androidStorage();
    const big = lyrics('ä'.repeat(300_000));
    const batch = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [String(i + 1), big]));
    const failures = await saveOfflineLyricsBatch(SCOPE, batch, storage);
    expect(failures.map(({ trackId }) => trackId)).toEqual(['4', '5']);
    expect(String(failures[0]!.error)).toContain('Offline lyrics storage is full');
    const stored = [...storage.map.values()].reduce((sum, row) => sum + Buffer.byteLength(row), 0);
    expect(stored).toBeLessThan(MAX_CACHED_LYRICS_BYTES);
    // A later save makes room by dropping an older track instead of failing.
    await expect(saveOfflineLyrics(SCOPE, '9', big, storage)).resolves.toBeUndefined();
  });

  it('rejects a damaged index loudly', async () => {
    const storage = androidStorage();
    storage.map.set(offlineLyricsIndexKey(SCOPE), '{"version":1}');
    await expect(saveOfflineLyrics(SCOPE, '1', lyrics('A'), storage)).rejects.toThrow('has an invalid schema');
  });
});
