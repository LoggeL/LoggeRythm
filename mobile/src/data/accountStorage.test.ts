import { describe, expect, it, vi } from 'vitest';
import {
  accountScopedStorageKeys,
  clearAccountScopedStorage,
  recentSearchStorageKey,
} from './accountStorage';
import { markReleaseRadarTracksSeen, releaseRadarSeenStorageKey } from './releaseRadar';
import { createMusicQueryClient } from './queryClient';
import { queryKeys } from './queryKeys';
import {
  legacyQueryCacheStorageKeys,
  persistAccountQueryCache,
  queryCacheStorageKey,
} from './queryPersistence';
import { navigationStateStorageKey } from '../navigationPersistence';
import {
  legacyOfflineLyricsStorageKey,
  offlineLyricsIndexKey,
  offlineLyricsTrackKey,
  saveOfflineLyrics,
} from '../offline/lyricsCache';

describe('account-scoped persisted storage', () => {
  it('uses an origin-and-user-safe recent-search key', () => {
    const key = recentSearchStorageKey('https://music.test::user:7');
    expect(key).toBe(
      'lr.recent-searches.v1:https%3A%2F%2Fmusic.test%3A%3Auser%3A7',
    );
    expect(accountScopedStorageKeys('https://music.test::user:7')).toEqual([
      key,
      releaseRadarSeenStorageKey('https://music.test::user:7'),
      'lr.release-notify.v1:https%3A%2F%2Fmusic.test%3A%3Auser%3A7',
      'lr.inbox-notify.v1:https%3A%2F%2Fmusic.test%3A%3Auser%3A7',
      navigationStateStorageKey('https://music.test::user:7'),
      queryCacheStorageKey('https://music.test::user:7'),
      legacyOfflineLyricsStorageKey('https://music.test::user:7'),
      'lr.query-cache.v1:https%3A%2F%2Fmusic.test%3A%3Auser%3A7',
      'lr.query-cache.v2:https%3A%2F%2Fmusic.test%3A%3Auser%3A7',
    ]);
    expect(recentSearchStorageKey('https://other.test::user:7')).not.toBe(key);
    expect(recentSearchStorageKey('https://music.test::user:8')).not.toBe(key);
  });

  it('rejects an unscoped key instead of creating shared persisted state', () => {
    expect(() => recentSearchStorageKey('   ')).toThrow(
      'Account storage scope must not be empty',
    );
  });

  it('clears every registered key and safely no-ops before a scope exists', async () => {
    const removeItem = vi.fn(async () => undefined);
    const getAllKeys = vi.fn(async () => [
      recentSearchStorageKey('origin::user:1'),
      'unrelated-setting',
      recentSearchStorageKey('origin::user:2'),
      releaseRadarSeenStorageKey('origin::user:1'),
      releaseRadarSeenStorageKey('origin::user:2'),
      navigationStateStorageKey('origin::user:1'),
      navigationStateStorageKey('origin::user:2'),
      queryCacheStorageKey('origin::user:1'),
      legacyOfflineLyricsStorageKey('origin::user:1'),
      offlineLyricsIndexKey('origin::user:1'),
      offlineLyricsTrackKey('origin::user:1', '11'),
      offlineLyricsTrackKey('origin::user:12', '12'),
      'lr.release-notify.v1:origin%3A%3Auser%3A2',
      'lr.inbox-notify.v1:origin%3A%3Auser%3A2',
      ...legacyQueryCacheStorageKeys('origin::user:2'),
    ]);
    await clearAccountScopedStorage({ getAllKeys, removeItem }, null);
    expect(getAllKeys).toHaveBeenCalledOnce();
    expect(removeItem).toHaveBeenCalledTimes(15);
    expect(removeItem).toHaveBeenCalledWith('lr.release-notify.v1:origin%3A%3Auser%3A2');
    expect(removeItem).toHaveBeenCalledWith('lr.inbox-notify.v1:origin%3A%3Auser%3A2');
    expect(removeItem).toHaveBeenCalledWith('lr.query-cache.v1:origin%3A%3Auser%3A2');
    expect(removeItem).toHaveBeenCalledWith('lr.query-cache.v2:origin%3A%3Auser%3A2');
    expect(removeItem).not.toHaveBeenCalledWith('unrelated-setting');

    removeItem.mockClear();
    await clearAccountScopedStorage({ getAllKeys, removeItem }, 'origin::user:1');
    expect(removeItem).toHaveBeenCalledTimes(11);
    expect(removeItem).toHaveBeenCalledWith('lr.release-notify.v1:origin%3A%3Auser%3A1');
    expect(removeItem).toHaveBeenCalledWith('lr.inbox-notify.v1:origin%3A%3Auser%3A1');
    expect(removeItem).toHaveBeenCalledWith('lr.query-cache.v1:origin%3A%3Auser%3A1');
    expect(removeItem).toHaveBeenCalledWith('lr.query-cache.v2:origin%3A%3Auser%3A1');
    expect(removeItem).toHaveBeenCalledWith(recentSearchStorageKey('origin::user:1'));
    expect(removeItem).toHaveBeenCalledWith(releaseRadarSeenStorageKey('origin::user:1'));
    expect(removeItem).toHaveBeenCalledWith(navigationStateStorageKey('origin::user:1'));
    expect(removeItem).toHaveBeenCalledWith(queryCacheStorageKey('origin::user:1'));
    expect(removeItem).toHaveBeenCalledWith(legacyOfflineLyricsStorageKey('origin::user:1'));
    expect(removeItem).toHaveBeenCalledWith(offlineLyricsIndexKey('origin::user:1'));
    expect(removeItem).toHaveBeenCalledWith(offlineLyricsTrackKey('origin::user:1', '11'));
    // user:12 shares the text prefix of user:1 but is another account.
    expect(removeItem).not.toHaveBeenCalledWith(offlineLyricsTrackKey('origin::user:12', '12'));
  });

  it('waits for an in-flight radar acknowledgement before logout removes its key', async () => {
    const scope = 'origin::user:1';
    const order: string[] = [];
    let releaseWrite: (() => void) | undefined;
    const writeGate = new Promise<void>((resolve) => { releaseWrite = resolve; });
    const storage = {
      getItem: vi.fn(async () => null),
      setItem: vi.fn(async () => {
        order.push('write-start');
        await writeGate;
        order.push('write-end');
      }),
      getAllKeys: vi.fn(async () => []),
      removeItem: vi.fn(async () => { order.push('remove'); }),
    };

    const acknowledgement = markReleaseRadarTracksSeen(storage, scope, ['7']);
    await vi.waitFor(() => expect(storage.setItem).toHaveBeenCalledOnce());
    const cleanup = clearAccountScopedStorage(storage, scope);
    await Promise.resolve();
    expect(storage.removeItem).not.toHaveBeenCalled();

    releaseWrite?.();
    await acknowledgement;
    await cleanup;
    expect(order).toEqual([
      'write-start',
      'write-end',
      'remove',
      'remove',
      'remove',
      'remove',
      'remove',
      'remove',
      'remove',
      'remove',
      'remove',
    ]);
  });

  it('waits for in-flight query cache and offline lyrics writes before logout removes keys', async () => {
    const scope = 'origin::user:9';
    const order: string[] = [];
    let releaseQueryWrite: (() => void) | undefined;
    let releaseLyricsWrite: (() => void) | undefined;
    const queryGate = new Promise<void>((resolve) => { releaseQueryWrite = resolve; });
    const lyricsGate = new Promise<void>((resolve) => { releaseLyricsWrite = resolve; });
    const storage = {
      getItem: vi.fn(async () => null),
      setItem: vi.fn(async (key: string) => {
        if (key === queryCacheStorageKey(scope)) {
          order.push('query-write-start');
          await queryGate;
          order.push('query-write-end');
        } else if (key === offlineLyricsTrackKey(scope, '1')) {
          order.push('lyrics-write-start');
          await lyricsGate;
          order.push('lyrics-write-end');
        }
      }),
      getAllKeys: vi.fn(async () => []),
      removeItem: vi.fn(async (key: string) => {
        // The save itself deletes the unreadable v1 row first.
        if (key !== legacyOfflineLyricsStorageKey(scope)) order.push('remove');
      }),
    };

    const client = createMusicQueryClient();
    client.setQueryData(queryKeys.library.likes(scope), [{ id: '1', title: 'Track' }]);
    const queryWrite = persistAccountQueryCache(client, storage, scope);
    const lyricsWrite = saveOfflineLyrics(
      scope,
      '1',
      { lines: [{ t: 1, text: 'Hello' }], synced: true, source: 'lrclib', ai_generated: false },
      storage,
    );
    await vi.waitFor(() => {
      expect(order).toEqual(expect.arrayContaining(['query-write-start', 'lyrics-write-start']));
    });

    const cleanup = clearAccountScopedStorage(storage, scope);
    await Promise.resolve();
    expect(order).not.toContain('remove');

    releaseQueryWrite?.();
    releaseLyricsWrite?.();
    await Promise.all([queryWrite, lyricsWrite, cleanup]);
    expect(order.indexOf('query-write-end')).toBeLessThan(order.indexOf('remove'));
    expect(order.indexOf('lyrics-write-end')).toBeLessThan(order.indexOf('remove'));
  });

});
