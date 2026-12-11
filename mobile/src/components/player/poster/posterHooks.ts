import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useState } from 'react';
import type { Track } from '../../../api/types';
import { useEffectivePlayback, useEffectiveQueueSlot } from '../../../connect/effectivePlaybackState';
import { posterStrings } from '../../../localization/posterStrings';
import { reportPlayerError, UserFacingPlayerError } from '../../../player/errors';
import { mediaItemToTrack } from '../../../player/mediaItem';
import Player, { Event } from '../../../player/player';
import { nextQueueIndex } from '../../../screens/posterModel';

const NIGHT_KEY = 'player:poster-night';

function reportNightFailure(cause: unknown): void {
  const reason = cause instanceof Error ? cause.message : String(cause);
  reportPlayerError(posterStrings.nightPreferenceFailed, new UserFacingPlayerError(reason, { cause }));
}

/** "Licht aus" is remembered on this device. */
export function usePosterNight(): [boolean, () => void] {
  const [night, setNight] = useState(false);

  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem(NIGHT_KEY).then((stored) => {
      if (cancelled || stored === null) return;
      if (stored !== '0' && stored !== '1') {
        reportNightFailure(new Error(`${NIGHT_KEY} holds ${JSON.stringify(stored)}`));
        return;
      }
      setNight(stored === '1');
    }, reportNightFailure);
    return () => {
      cancelled = true;
    };
  }, []);

  const toggle = useCallback(() => {
    const next = !night;
    setNight(next);
    AsyncStorage.setItem(NIGHT_KEY, next ? '1' : '0').catch(reportNightFailure);
  }, [night]);

  return [night, toggle];
}

/** The track that plays after this one, from the local or the controlled remote queue. */
export function useUpNext(): Track | null {
  const { remotePlayback } = useEffectivePlayback();
  const slot = useEffectiveQueueSlot();
  // A reordered queue keeps index and length, so follow the queue itself too.
  const [, setRevision] = useState(0);
  useEffect(() => {
    const subscription = Player.addEventListener(Event.QueueChanged, () => {
      setRevision((revision) => revision + 1);
    });
    return () => subscription.remove();
  }, []);

  if (slot === null) return null;
  const next = nextQueueIndex(slot.index, slot.length, slot.repeatAll);
  if (next === null) return null;
  if (remotePlayback !== null) return remotePlayback.queue[next];
  return mediaItemToTrack(Player.getQueue()[next]);
}

/** How far the clock may run ahead of the last native progress tick (they come once a second). */
const MAX_EXTRAPOLATION_SEC = 1.5;
const FRAME_MS = 100;

/** The playhead between two progress ticks, so sung words fill instead of jumping. */
export function useSmoothPosition(position: number, playing: boolean): number {
  const [clock, setClock] = useState({ from: position, elapsed: 0 });
  useEffect(() => {
    if (!playing) return undefined;
    const startedAt = Date.now();
    const timer = setInterval(() => {
      setClock({ from: position, elapsed: (Date.now() - startedAt) / 1000 });
    }, FRAME_MS);
    return () => clearInterval(timer);
  }, [position, playing]);
  if (!playing || clock.from !== position) return position;
  return position + Math.min(clock.elapsed, MAX_EXTRAPOLATION_SEC);
}
