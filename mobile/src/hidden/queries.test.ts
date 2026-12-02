import { describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { queryKeys } from '../data/queryKeys';
import {
  hiddenCounts,
  hiddenQueryKeys,
  invalidateAfterHiddenChange,
  removeFromHiddenCache,
} from './queries';

vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('../config', () => ({ getCurrentApiBase: () => 'https://music.example.test' }));
vi.mock('../data/queryClient', () => ({
  musicCacheScope: (_origin: string, userId: number) => `account-${userId}`,
}));
vi.mock('./api', () => ({ getHiddenItems: vi.fn() }));

describe('hidden queries', () => {
  it('counts tracks and artists', () => {
    expect(hiddenCounts([])).toEqual({ tracks: 0, artists: 0 });
    expect(hiddenCounts([
      { kind: 'track', id: '1', title: 'a', subtitle: '', cover: null, hidden_at: 'x' },
      { kind: 'artist', id: '2', title: 'b', subtitle: '', cover: null, hidden_at: 'x' },
      { kind: 'track', id: '3', title: 'c', subtitle: '', cover: null, hidden_at: 'x' },
    ])).toEqual({ tracks: 2, artists: 1 });
  });

  it('invalidates the hidden list, Home, radio and playlist suggestions but not catalog pages', async () => {
    const client = new QueryClient();
    const scope = 'account-7';
    const keys = {
      hidden: hiddenQueryKeys.list(scope),
      mixes: queryKeys.home.mixes(scope),
      mood: queryKeys.home.mood('chill'),
      radar: queryKeys.home.releaseRadar(scope),
      radio: queryKeys.radio.similar('42'),
      recommendations: queryKeys.playlists.recommendations(scope, 5, 'seed'),
      playlist: queryKeys.playlists.detail(scope, 5),
      album: queryKeys.catalog.album('9'),
      otherAccount: hiddenQueryKeys.list('account-8'),
    };
    for (const key of Object.values(keys)) client.setQueryData(key, ['cached']);

    const refresh = invalidateAfterHiddenChange(client, scope);
    // Marked stale synchronously, so callers can go on without awaiting the refetch.
    expect(client.getQueryState(keys.mixes)?.isInvalidated).toBe(true);
    await refresh;

    const invalidated = (key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated;
    expect(invalidated(keys.hidden)).toBe(true);
    expect(invalidated(keys.mixes)).toBe(true);
    expect(invalidated(keys.mood)).toBe(true);
    expect(invalidated(keys.radar)).toBe(true);
    expect(invalidated(keys.radio)).toBe(true);
    expect(invalidated(keys.recommendations)).toBe(true);
    expect(invalidated(keys.playlist)).toBe(false);
    expect(invalidated(keys.album)).toBe(false);
    expect(invalidated(keys.otherAccount)).toBe(false);
    client.clear();
  });

  it('drops an unhidden entry from the cached list and leaves an empty cache alone', () => {
    const client = new QueryClient();
    const keep = { kind: 'artist' as const, id: '100', title: 'a', subtitle: '', cover: null, hidden_at: 'x' };
    const drop = { kind: 'track' as const, id: '100', title: 'b', subtitle: '', cover: null, hidden_at: 'x' };
    client.setQueryData(hiddenQueryKeys.list('account-7'), [keep, drop]);
    removeFromHiddenCache(client, 'account-7', drop);
    expect(client.getQueryData(hiddenQueryKeys.list('account-7'))).toEqual([keep]);

    removeFromHiddenCache(client, 'account-8', drop);
    expect(client.getQueryData(hiddenQueryKeys.list('account-8'))).toBeUndefined();
    client.clear();
  });
});
