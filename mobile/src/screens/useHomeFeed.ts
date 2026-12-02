import { useRadarSnapshot } from './useCatalogSnapshot';
import { releaseRadarTracks } from '../data/releaseRadar';
import { useHomeShelves } from './useHomeShelves';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { HomeSectionState } from '../components/home/HomeSection';
import type { RemoteFetchStatus } from '../data/remoteState';
import { musicQueries } from '../data';
import { daypartRailShelves } from '../data/daypart';
import { useCurrentDaypart } from './useCurrentDaypart';

/** The slice of a query result a Home section needs. */
export interface HomeFeedQuery<T> {
  data: T | undefined;
  isPending: boolean;
  isFetching: boolean;
  fetchStatus: RemoteFetchStatus;
  isStale: boolean;
  error: unknown;
  refetch: () => Promise<unknown>;
}

export interface HomeFeedSection<T> {
  data: T | undefined;
  /** Spread into `<HomeSection>`. */
  state: HomeSectionState;
}

/** Maps a query to the HomeSection contract. The error passes through untouched. */
export function homeFeedSection<T>(query: HomeFeedQuery<T>): HomeFeedSection<T> {
  return {
    data: query.data,
    state: {
      hasData: query.data !== undefined,
      pending: query.isPending,
      fetching: query.isFetching,
      fetchStatus: query.fetchStatus,
      stale: query.isStale,
      error: query.error,
      onRetry: () => void query.refetch(),
    },
  };
}

/**
 * Every remote source of the personal Home feed. `moodTag === null` is the
 * "Top" view (stats, Tagesmix, personal mixes, mixes, radar and — once scrolled near —
 * "because you listened"); any other tag loads only that mood rail. Catalog-wide shelves
 * (charts, releases, community playlists, genres) belong to Entdecken and are
 * not loaded here. The inactive side stays disabled, so switching moods never
 * fetches the whole feed and pull-to-refresh only refetches what is on screen.
 */
export function useHomeFeed(scope: string, moodTag: string | null, nearDiscovery = true) {
  const top = moodTag === null;
  const discover = top && nearDiscovery;
  // The spinner belongs to a pull the user made. Background refetches (the
  // stats are invalidated after every recorded play) must not drop it into
  // the page on their own; each section reports its own refresh state.
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const stats = useQuery({ ...musicQueries.stats(scope), enabled: top });
  // Tagesmix: keyed by zone + daypart, so a passed boundary refetches it.
  const { timeZone, daypartId } = useCurrentDaypart();
  const daypartMix = useQuery({ ...musicQueries.daypartMix(scope, timeZone, daypartId), enabled: top });
  const personalMixes = useQuery({ ...musicQueries.personalMixes(scope), enabled: top });
  const mixes = useHomeShelves(scope, 'mixes', top);
  const radar = useRadarSnapshot(scope, top);
  const because = useHomeShelves(scope, 'because', discover);
  const mood = useQuery({ ...musicQueries.mood(moodTag ?? 'inactive'), enabled: !top });

  const active = top
    ? [stats, daypartMix, personalMixes, mixes, radar, ...(discover ? [because] : [])]
    : [mood];

  return {
    stats: homeFeedSection(stats),
    daypartMix: homeFeedSection({ ...daypartMix, data: daypartMix.data && daypartRailShelves(daypartMix.data) }),
    personalMixes: homeFeedSection(personalMixes),
    mixes: homeFeedSection(mixes),
    radar: homeFeedSection({ ...radar, data: radar.data && releaseRadarTracks(radar.data) }),
    because: homeFeedSection(because),
    mood: homeFeedSection(mood),
    refreshing: manualRefreshing,
    refresh: () => {
      setManualRefreshing(true);
      void Promise.allSettled(active.map((query) => query.refetch())).finally(() => {
        setManualRefreshing(false);
      });
    },
  };
}
