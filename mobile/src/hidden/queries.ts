import { useQuery, type QueryClient } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthContext';
import { getCurrentApiBase } from '../config';
import { musicCacheScope } from '../data/queryClient';
import { queryKeys } from '../data/queryKeys';
import { getHiddenItems, type HiddenItem } from './api';

/**
 * Account-scoped and not persisted: queryPersistence only keeps allowlisted
 * `music` domains, and this list is small and cheap to refetch.
 */
export const hiddenQueryKeys = {
  root: (scope: string) => ['music', 'hidden', scope] as const,
  list: (scope: string) => [...hiddenQueryKeys.root(scope), 'list'] as const,
};

/** Account scope of the signed-in user, or null while signed out. */
export function useHiddenScope(): string | null {
  const { user } = useAuth();
  return user === null ? null : musicCacheScope(getCurrentApiBase(), user.id);
}

export function useHiddenItems(scope: string | null, enabled = true) {
  return useQuery({
    queryKey: hiddenQueryKeys.list(scope ?? 'signed-out'),
    queryFn: ({ signal }) => {
      if (scope === null) throw new Error('Hidden content requires a signed-in account');
      return getHiddenItems(signal);
    },
    enabled: enabled && scope !== null,
  });
}

export interface HiddenCounts {
  tracks: number;
  artists: number;
}

export function hiddenCounts(items: readonly HiddenItem[]): HiddenCounts {
  let tracks = 0;
  let artists = 0;
  for (const item of items) {
    if (item.kind === 'track') tracks += 1;
    else artists += 1;
  }
  return { tracks, artists };
}

function isPlaylistRecommendationKey(key: readonly unknown[]): boolean {
  const playlistsRoot = queryKeys.playlists.root();
  return playlistsRoot.every((part, index) => key[index] === part)
    && key.includes('recommendations');
}

/**
 * After a hide/unhide: refetch the hidden list and every recommendation the
 * server now filters differently — Home (mixes, personal mixes, "Weil du …",
 * moods, sections, Release Radar), song radio and playlist suggestions.
 * Explicit catalog pages (album, playlist, search, artist) are not affected.
 *
 * The queries are marked stale synchronously and their refetch starts in the
 * background: callers must not hold the skip or the „Ausgeblendet" feedback
 * until every Home shelf reloaded. A failed refetch is not lost: TanStack
 * Query keeps it on that query (`isError`/`error`), where its own screen
 * shows it — `invalidateQueries` never rejects for a refetch error. The
 * returned promise settles once every active refetch finished (tests await it).
 */
export function invalidateAfterHiddenChange(
  queryClient: QueryClient,
  scope: string,
): Promise<void> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: hiddenQueryKeys.root(scope) }),
    queryClient.invalidateQueries({ queryKey: queryKeys.home.root() }),
    queryClient.invalidateQueries({ queryKey: queryKeys.radio.root() }),
    queryClient.invalidateQueries({
      predicate: (query) => isPlaylistRecommendationKey(query.queryKey),
    }),
  ]).then(() => undefined);
}

/**
 * Drop an unhidden entry from the cached hidden list right away, so its row
 * disappears (and cannot be tapped twice) before the background refetch of
 * {@link invalidateAfterHiddenChange} confirms it from the server.
 */
export function removeFromHiddenCache(
  queryClient: QueryClient,
  scope: string,
  item: { kind: HiddenItem['kind']; id: string },
): void {
  queryClient.setQueryData<HiddenItem[]>(hiddenQueryKeys.list(scope), (current) =>
    current?.filter((entry) => entry.kind !== item.kind || entry.id !== item.id));
}
