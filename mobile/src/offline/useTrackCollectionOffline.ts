import { downloadOrQueue } from './wifiQueue';
import { useCallback, useMemo, useState } from 'react';
import type { Track } from '../api/types';
import { refreshOfflineAutoBrowse } from '../components/library/autoBrowse';
import { WifiOnlyDownloadError } from './downloadSettings';
import { useOfflineManifestState } from './hooks';
import { getOfflineSnapshot, type OfflineRuntimeSnapshot } from './registry';
import {
  downloadTracksBatchForOffline,
  removeTracksBatchOffline,
} from './runtime';

export type CollectionOfflinePhase = 'idle' | 'downloading' | 'downloaded' | 'removing';

export interface UseTrackCollectionOfflineOptions {
  scope: string | null;
  jobId: string | number | null;
  tracks: readonly Track[];
  downloadFailedMessage: string;
  removeFailedMessage: string;
  /**
   * Liked Songs only: songs kept by "Lieblingstitel automatisch offline" count as downloaded, and
   * this message explains why removing the explicit downloads left them on the device. `null` for
   * collections the feature does not cover (albums).
   */
  autoOfflineKeptMessage: string | null;
  onError: (message: string | null) => void;
}

export interface TrackCollectionOfflineState {
  phase: CollectionOfflinePhase;
  downloadedCount: number;
  totalCount: number;
  busy: boolean;
  downloadAll: () => void;
  removeAll: () => void;
}

/**
 * Tracks of a collection with a verified file and an owner the collection control speaks for:
 * explicit downloads, plus (Liked Songs) songs kept by "Lieblingstitel automatisch offline".
 */
export function collectionDownloadedCount(
  snapshot: Pick<OfflineRuntimeSnapshot, 'hydrated' | 'scope' | 'manifest' | 'downloadedTrackIds'>,
  scope: string | null,
  uniqueTrackIds: readonly string[],
  countLikedAuto: boolean,
): number {
  if (scope === null || !snapshot.hydrated || snapshot.scope !== scope) return 0;
  return uniqueTrackIds.filter((id) => {
    const entry = snapshot.manifest?.tracks[id];
    const owned = entry?.individualDownload === true
      || (countLikedAuto && entry?.likedAutoDownload === true);
    return owned && snapshot.downloadedTrackIds.has(id);
  }).length;
}

/**
 * Shared offline batch controller for non-playlist track collections
 * (Liked Songs and Albums). Tracks live downloaded coverage from the
 * account-scoped OfflineRuntimeSnapshot and reports Wi-Fi/download errors loudly.
 */
export function useTrackCollectionOffline({
  scope,
  jobId,
  tracks,
  downloadFailedMessage,
  removeFailedMessage,
  autoOfflineKeptMessage,
  onError,
}: UseTrackCollectionOfflineOptions): TrackCollectionOfflineState {
  const countLikedAuto = autoOfflineKeptMessage !== null;
  const snapshot = useOfflineManifestState();
  const [operation, setOperation] = useState<'downloading' | 'removing' | null>(null);

  const uniqueTrackIds = useMemo(
    () => [...new Set(tracks.map((track) => track.id))],
    [tracks],
  );
  const downloadedCount = useMemo(
    () => collectionDownloadedCount(snapshot, scope, uniqueTrackIds, countLikedAuto),
    [countLikedAuto, scope, snapshot, uniqueTrackIds],
  );

  const totalCount = uniqueTrackIds.length;
  const allDownloaded = totalCount > 0 && downloadedCount === totalCount;
  const phase: CollectionOfflinePhase =
    operation === 'downloading'
      ? 'downloading'
      : operation === 'removing'
        ? 'removing'
        : allDownloaded
          ? 'downloaded'
          : 'idle';

  const downloadAll = useCallback(() => {
    if (scope === null || operation !== null || tracks.length === 0) return;
    const resolvedJobId = jobId ?? tracks[0]?.id;
    if (resolvedJobId === undefined || resolvedJobId === null) return;
    onError(null);
    setOperation('downloading');
    void downloadOrQueue(
      { kind: 'collection', scope, id: resolvedJobId, tracks },
      () => downloadTracksBatchForOffline(scope, resolvedJobId, tracks),
    ).then((result) => result === 'downloaded' ? refreshOfflineAutoBrowse() : undefined)
      .catch((error: unknown) => {
        if (error instanceof WifiOnlyDownloadError) {
          onError(error.message);
        } else {
          onError(downloadFailedMessage);
        }
      })
      .finally(() => setOperation(null));
  }, [downloadFailedMessage, jobId, onError, operation, scope, tracks]);

  const removeAll = useCallback(() => {
    if (scope === null || operation !== null || uniqueTrackIds.length === 0) return;
    onError(null);
    setOperation('removing');
    void removeTracksBatchOffline(scope, uniqueTrackIds)
      .then(async () => {
        await refreshOfflineAutoBrowse();
        if (autoOfflineKeptMessage === null) return;
        // Explicit owners are gone; auto-offline still keeps these files, so the control stays
        // "downloaded". Say why instead of looking like the tap did nothing.
        const kept = getOfflineSnapshot();
        if (
          kept.scope === scope
          && uniqueTrackIds.some((id) => kept.manifest?.tracks[id]?.likedAutoDownload === true)
        ) {
          onError(autoOfflineKeptMessage);
        }
      })
      .catch(() => {
        onError(removeFailedMessage);
      })
      .finally(() => setOperation(null));
  }, [autoOfflineKeptMessage, onError, operation, removeFailedMessage, scope, uniqueTrackIds]);

  return {
    phase,
    downloadedCount,
    totalCount,
    busy: operation !== null,
    downloadAll,
    removeAll,
  };
}
