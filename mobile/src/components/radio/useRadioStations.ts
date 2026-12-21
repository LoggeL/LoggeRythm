import { useMemo, useState } from 'react';
import { AccessibilityInfo } from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Track } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentApiBase } from '../../config';
import { musicCacheScope, musicQueries } from '../../data';
import { recentPlayTrack } from '../../screens/libraryModel';
import { strings } from '../../localization';
import { playTracks, startRadio } from '../../player/controller';
import {
  RADIO_MOODS,
  orderedUniqueRadioTracks,
  radioContentState,
} from '../../screens/radioModel';
import { type Failure, failure } from '../ui/failure';

/** Queue-context ids of the three station kinds; they double as the "starting" keys. */
export const radioStationKey = {
  personal: (trackId: string) => `personal:${trackId}`,
  mood: (tag: string) => `mood:${tag}`,
  genre: (genreId: string) => `genre:${genreId}`,
};

/** The Entdecken shelf a station lives on; a start failure is shown on that shelf. */
export type RadioShelf = keyof typeof radioStationKey;

/** A station that could not start, with the shelf whose tile the user tapped. */
export interface RadioStartError extends Failure {
  shelf: RadioShelf;
}

/**
 * Everything the radio shelves on Entdecken need: the personal, mood and genre queries
 * mapped to visual states, a combined refresh, and the single-flight station
 * starters with their user-facing failure message.
 */
export function useRadioStations() {
  const { user } = useAuth();
  if (user === null) throw new Error('Radio stations on Entdecken require an authenticated user');

  const queryClient = useQueryClient();
  const scope = musicCacheScope(getCurrentApiBase(), user.id);
  const [startingKey, setStartingKey] = useState<string | null>(null);
  const [startError, setStartError] = useState<RadioStartError | null>(null);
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
  const runStation = async (
    shelf: RadioShelf,
    key: string,
    title: string,
    action: () => Promise<void>,
  ) => {
    if (startingKey !== null) return;
    setStartingKey(key);
    setStartError(null);
    try {
      await action();
      AccessibilityInfo.announceForAccessibility(strings.radio.started(title));
    } catch (error) {
      setStartError({
        shelf,
        ...(error instanceof Error && error.message === strings.radio.stationEmpty
          ? { message: `${strings.radio.startFailed(title)}: ${strings.radio.stationEmpty}` }
          : failure(strings.radio.startFailed(title), error)),
      });
    } finally {
      setStartingKey(null);
    }
  };

  const playStation = async (key: string, title: string, tracks: Track[]) => {
    if (tracks.length === 0) throw new Error(strings.radio.stationEmpty);
    await playTracks(tracks, 0, { radio: true, context: { type: 'radio', id: key, label: title } });
  };

  return {
    startingKey,
    startError,
    dismissStartError: () => setStartError(null),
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
    startPersonal: (track: Track) =>
      void runStation(
        'personal',
        radioStationKey.personal(String(track.id)),
        track.title,
        () => startRadio(track),
      ),
    startMood: (tag: (typeof RADIO_MOODS)[number]['tag']) => {
      const key = radioStationKey.mood(tag);
      const title = strings.radio.moods[tag].title;
      void runStation('mood', key, title, async () => {
        const tracks = await queryClient.fetchQuery(musicQueries.mood(tag));
        await playStation(key, title, orderedUniqueRadioTracks(tracks));
      });
    },
    startGenre: (id: string, name: string) => {
      const key = radioStationKey.genre(id);
      const title = strings.radio.genreRadio(name);
      void runStation('genre', key, title, async () => {
        const detail = await queryClient.fetchQuery(musicQueries.genreChart(id));
        await playStation(key, title, orderedUniqueRadioTracks(detail.tracks));
      });
    },
  };
}

/** The radio state the Entdecken screen hands to its station shelves. */
export type RadioStations = ReturnType<typeof useRadioStations>;
