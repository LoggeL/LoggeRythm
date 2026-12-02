import { useEffect, useState } from 'react';
import type { ConnectDevice, ConnectPlaybackState, Track } from '../api/types';
import { mediaItemToTrack } from '../player/mediaItem';
import {
  PlaybackState,
  RepeatMode,
  useActiveMediaItem,
  useActiveQueueSlot,
  useHasActiveTrack,
  useIsPlaying,
  usePlaybackState,
  useProgress,
} from '../player/player';
import { useActiveConnectSelector } from './activeConnect';
import {
  activeRemoteTrack,
  connectRepeatToPlayer,
  extrapolatedConnectPosition,
  type ConnectSessionSnapshot,
} from './connectModel';

/**
 * Remote playback while this device controls another one that has a track,
 * otherwise null. Connect replaces its snapshot on every frame (every few
 * seconds while anything plays, background included), so the hooks below
 * select only what they render; local playback then ignores those frames.
 */
export function selectRemotePlayback(snapshot: ConnectSessionSnapshot): ConnectPlaybackState | null {
  if (!snapshot.isControllingRemote || snapshot.state === null) return null;
  const playback = snapshot.state.playback;
  return activeRemoteTrack(playback) === null ? null : playback;
}

function selectHasRemoteTrack(snapshot: ConnectSessionSnapshot): boolean {
  return selectRemotePlayback(snapshot) !== null;
}

function selectActiveDevice(snapshot: ConnectSessionSnapshot): ConnectDevice | null {
  return snapshot.activeDevice;
}

/**
 * Same device as far as player chrome is concerned. Every Connect frame parses
 * fresh device objects, and `last_seen_at` moves with heartbeats; neither is a
 * reason to re-render, so the previous object (with its older `last_seen_at`)
 * is kept while everything else matches.
 */
export function sameConnectDeviceForChrome(
  previous: ConnectDevice | null,
  next: ConnectDevice | null,
): boolean {
  if (previous === next) return true;
  if (previous === null || next === null) return false;
  return previous.device_id === next.device_id
    && previous.name === next.name
    && previous.device_type === next.device_type
    && previous.volume === next.volume
    && previous.muted === next.muted
    && previous.is_active === next.is_active
    && previous.party_code === next.party_code
    && previous.connected_at === next.connected_at
    && previous.capabilities.can_play_audio === next.capabilities.can_play_audio
    && previous.capabilities.can_control_volume === next.capabilities.can_control_volume;
}

function selectRemoteQueueSlot(snapshot: ConnectSessionSnapshot): EffectiveQueueSlot | null {
  const playback = selectRemotePlayback(snapshot);
  if (playback === null) return null;
  const remoteTrack = activeRemoteTrack(playback);
  if (remoteTrack === null) {
    throw new Error('Remote playback was selected without an active remote track');
  }
  return {
    key: `remote:${playback.current_index}:${remoteTrack.id}`,
    trackId: String(remoteTrack.id),
    index: playback.current_index,
    length: playback.queue.length,
    repeatAll: playback.repeat === 'all',
  };
}

function sameRemoteQueueSlot(previous: EffectiveQueueSlot | null, next: EffectiveQueueSlot | null): boolean {
  if (previous === next) return true;
  if (previous === null || next === null) return false;
  return previous.key === next.key
    && previous.trackId === next.trackId
    && previous.index === next.index
    && previous.length === next.length
    && previous.repeatAll === next.repeatAll;
}

export interface EffectivePlaybackState {
  readonly mode: 'local' | 'remote';
  readonly track: Track | null;
  readonly playing: boolean;
  readonly buffering: boolean;
  readonly contextLabel: string | null;
  readonly activeDevice: ConnectDevice | null;
  readonly remotePlayback: ConnectPlaybackState | null;
  readonly repeatMode: RepeatMode | null;
  readonly shuffle: boolean | null;
}

/**
 * Unified read-only playback state across local native playback and Spotify
 * Connect remote playback. Kept free of `player/controller` imports so light
 * chrome hooks (`useBottomInset`, `playerOverlays`, `NowPlayingTransport`,
 * `TvShellChrome`) never pull native API/controller modules into unit tests.
 */
export function useEffectivePlayback(): EffectivePlaybackState {
  const localItem = useActiveMediaItem();
  const localPlaying = useIsPlaying();
  const localPlaybackState = usePlaybackState();
  const playback = useActiveConnectSelector(selectRemotePlayback);
  const activeDevice = useActiveConnectSelector(selectActiveDevice, sameConnectDeviceForChrome);

  if (playback !== null) {
    const remoteTrack = activeRemoteTrack(playback);
    if (remoteTrack === null) {
      throw new Error('Remote playback was selected without an active remote track');
    }
    return {
      mode: 'remote',
      track: remoteTrack,
      playing: playback.is_playing,
      buffering: false,
      contextLabel: playback.queue_context,
      activeDevice,
      remotePlayback: playback,
      repeatMode: connectRepeatToPlayer(playback.repeat),
      shuffle: playback.shuffle,
    };
  }

  return {
    mode: 'local',
    track: mediaItemToTrack(localItem),
    playing: localPlaying,
    buffering: localPlaybackState === PlaybackState.Buffering,
    contextLabel: null,
    activeDevice,
    remotePlayback: null,
    repeatMode: null,
    shuffle: null,
  };
}

/**
 * Queue position of the effective (local or controlled remote) track, used by
 * the mini player to slide track changes in the direction of travel.
 */
export interface EffectiveQueueSlot {
  /** Unique per queue entry; prefixed so local and remote entries never collide. */
  readonly key: string;
  readonly trackId: string;
  readonly index: number;
  readonly length: number;
  readonly repeatAll: boolean;
}

export function useEffectiveQueueSlot(): EffectiveQueueSlot | null {
  const local = useActiveQueueSlot();
  const remote = useActiveConnectSelector(selectRemoteQueueSlot, sameRemoteQueueSlot);
  if (remote !== null) return remote;
  if (local === null) return null;
  return {
    key: `local:${local.mediaId}`,
    trackId: local.trackId,
    index: local.index,
    length: local.length,
    repeatAll: local.repeatAll,
  };
}

/** True when either local native playback or a controlled remote device has an active track. */
export function useHasEffectiveActiveTrack(): boolean {
  const localActive = useHasActiveTrack();
  const remoteActive = useActiveConnectSelector(selectHasRemoteTrack);
  return localActive || remoteActive;
}

/**
 * Progress for the MiniPlayer / NowPlaying scrubber. Uses native snapshots when
 * local, and client-side playhead extrapolation when controlling a remote device.
 */
export function useEffectiveProgress(updateInterval = 1): { position: number; duration: number } {
  const localProgress = useProgress(updateInterval);
  const remotePlayback = useActiveConnectSelector(selectRemotePlayback);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (remotePlayback === null || !remotePlayback.is_playing) return undefined;
    const interval = setInterval(() => {
      setNowMs(Date.now());
    }, Math.max(250, Math.round(updateInterval * 1000)));
    return () => clearInterval(interval);
  }, [remotePlayback, updateInterval]);

  if (remotePlayback === null) {
    return { position: localProgress.position, duration: localProgress.duration };
  }
  const active = activeRemoteTrack(remotePlayback);
  const duration =
    remotePlayback.duration_sec > 0
      ? remotePlayback.duration_sec
      : active?.duration_sec ?? 0;
  return {
    position: extrapolatedConnectPosition(remotePlayback, nowMs),
    duration,
  };
}
