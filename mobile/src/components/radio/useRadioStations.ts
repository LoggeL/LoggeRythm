import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Track } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentApiBase } from '../../config';
import { musicCacheScope, musicQueries } from '../../data';
import { recentPlayTrack } from '../../screens/libraryModel';
import { openRadioInActiveTab } from '../../navigation/rootNavigation';
import type { RadioStationParams } from '../../navigationLinks';
import {
  RADIO_MOODS,
  orderedUniqueRadioTracks,
  radioContentState,
} from '../../screens/radioModel';

export type RadioShelf = 'personal' | 'mood' | 'genre';

/** The shelves only navigate. The detail screen owns requests and playback controls. */
export function useRadioStations() {
  const { user } = useAuth();
  if (user === null) throw new Error('Radio stations on Entdecken require an authenticated user');

  const scope = musicCacheScope(getCurrentApiBase(), user.id);
  const [navigationError, setNavigationError] = useState<RadioShelf | null>(null);
  const [manualRefreshing, setManualRefreshing] = useState(false);

  const stats = useQuery(musicQueries.stats(scope));
  const genres = useQuery(musicQueries.genres());
  const personal = useMemo(() =>
    orderedUniqueRadioTracks((stats.data?.recent ?? []).map(recentPlayTrack))
      .slice(0, 12).map((track) => ({ id: track.id, track })),
  [stats.data?.recent]);
  const personalState = radioContentState({
    hasData: stats.data !== undefined,
    empty: stats.data !== undefined && personal.length === 0,
    pending: stats.isPending,
    fetching: stats.isFetching,
    stale: stats.isStale,
    fetchStatus: stats.fetchStatus,
    error: stats.error,
  });
  const genreState = radioContentState({
    hasData: genres.data !== undefined,
    empty: genres.data !== undefined && genres.data.length === 0,
    pending: genres.isPending,
    fetching: genres.isFetching,
    stale: genres.isStale,
    fetchStatus: genres.fetchStatus,
    error: genres.error,
  });
  const open = (shelf: RadioShelf, station: RadioStationParams) => {
    setNavigationError(openRadioInActiveTab(station) === 'opened' ? null : shelf);
  };

  return {
    navigationError,
    dismissNavigationError: () => setNavigationError(null),
    refreshing: manualRefreshing,
    refresh: () => {
      setManualRefreshing(true);
      void Promise.allSettled([stats, genres].map((query) => query.refetch())).finally(() =>
        setManualRefreshing(false),
      );
    },
    personal,
    personalState,
    personalBusy: stats.isFetching,
    retryPersonal: () => {
      void stats.refetch();
    },
    moods: RADIO_MOODS,
    genres: genres.data ?? [],
    genreState,
    genresBusy: genres.isFetching,
    retryGenres: () => void genres.refetch(),
    openPersonal: (track: Track) => open('personal', { kind: 'song', stationId: String(track.id) }),
    openMood: (tag: (typeof RADIO_MOODS)[number]['tag']) => open('mood', { kind: 'mood', stationId: tag }),
    openGenre: (id: string) => open('genre', { kind: 'genre', stationId: id }),
  };
}

/** The radio state the Entdecken screen hands to its station shelves. */
export type RadioStations = ReturnType<typeof useRadioStations>;
