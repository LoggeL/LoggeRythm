import { useCallback, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthContext';
import { getCurrentApiBase } from '../config';
import { musicCacheScope, musicQueries } from '../data';
import { resolveDiscoverPlaylistsSection } from './discoverPlaylistsModel';
import { useReleasesSnapshot } from './useCatalogSnapshot';

/**
 * The catalog shelves of Entdecken: charts, new releases and the combined
 * own + community playlists, plus one refetch that settles all four queries.
 */
export function useDiscoverCatalog() {
  const { user } = useAuth();
  if (user === null) throw new Error('DiscoverScreen requires an authenticated user');

  const apiBase = getCurrentApiBase();
  const scope = musicCacheScope(apiBase, user.id);
  const charts = useQuery(musicQueries.charts());
  const releases = useReleasesSnapshot();
  const ownPlaylists = useQuery(musicQueries.playlists(scope));
  const communityPlaylists = useQuery(musicQueries.publicPlaylists(scope));
  const playlists = useMemo(
    () =>
      resolveDiscoverPlaylistsSection(
        {
          data: ownPlaylists.data,
          isPending: ownPlaylists.isPending,
          isFetching: ownPlaylists.isFetching,
          isStale: ownPlaylists.isStale,
          fetchStatus: ownPlaylists.fetchStatus,
          error: ownPlaylists.error,
        },
        {
          data: communityPlaylists.data,
          isPending: communityPlaylists.isPending,
          isFetching: communityPlaylists.isFetching,
          isStale: communityPlaylists.isStale,
          fetchStatus: communityPlaylists.fetchStatus,
          error: communityPlaylists.error,
        },
      ),
    [
      ownPlaylists.data,
      ownPlaylists.isPending,
      ownPlaylists.isFetching,
      ownPlaylists.isStale,
      ownPlaylists.fetchStatus,
      ownPlaylists.error,
      communityPlaylists.data,
      communityPlaylists.isPending,
      communityPlaylists.isFetching,
      communityPlaylists.isStale,
      communityPlaylists.fetchStatus,
      communityPlaylists.error,
    ],
  );

  const retryPlaylists = useCallback(
    () => Promise.allSettled([ownPlaylists.refetch(), communityPlaylists.refetch()]),
    [communityPlaylists, ownPlaylists],
  );
  const refetchAll = useCallback(
    () =>
      Promise.allSettled([
        charts.refetch(),
        releases.refetch(),
        ownPlaylists.refetch(),
        communityPlaylists.refetch(),
      ]),
    [charts, communityPlaylists, ownPlaylists, releases],
  );

  return { apiBase, charts, releases, playlists, retryPlaylists, refetchAll };
}

export type DiscoverCatalog = ReturnType<typeof useDiscoverCatalog>;
