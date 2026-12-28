import { useQuery } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import type { LyricsVariant } from '../../../api/endpoints';
import type { Track } from '../../../api/types';
import { getConnectivitySnapshot, subscribeConnectivity } from '../../../connectivity/store';
import { musicQueries } from '../../../data';
import { needsWordTimings } from '../../../screens/lyricsModel';

/** Shared by the phone, fullscreen player and TV. Always allow an initial
 * local lookup, but stop polling every variant while the device is offline. */
export function useTrackLyrics(track: Track, variant: LyricsVariant = 'default') {
  const connectivity = useSyncExternalStore(
    subscribeConnectivity,
    getConnectivitySnapshot,
    getConnectivitySnapshot,
  );
  const offline = connectivity.status === 'offline';
  const lookup = { album: track.album, durationSec: track.duration_sec };
  const standard = useQuery({
    ...musicQueries.lyrics(track.artist, track.title, track.id, 'default', lookup, offline),
    enabled: offline ? (query) => query.state.status === 'pending' : true,
  });
  const wantWords =
    variant === 'default' && /^\d+$/.test(track.id) && needsWordTimings(standard.data);
  const words = useQuery({
    ...musicQueries.lyrics(track.artist, track.title, track.id, 'words', lookup),
    enabled: wantWords && !offline,
  });
  return { standard, words, wantWords, lookup, offline };
}
