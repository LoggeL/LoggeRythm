import { useExternalStoreSelector, type SelectionEquality } from '../hooks/useExternalStoreSelector';
import {
  getOfflineSnapshot,
  subscribeOfflineDownloads,
  type OfflineDownloadProgress,
  type OfflineRuntimeSnapshot,
} from './registry';

/**
 * One slice of the offline snapshot. A playlist download publishes progress
 * many times per track; components that do not show progress select only
 * what they render so those publishes do not re-render them.
 */
export function useOfflineDownloadsSelector<T>(
  selector: (snapshot: OfflineRuntimeSnapshot) => T,
  isEqual?: SelectionEquality<T>,
): T {
  return useExternalStoreSelector(subscribeOfflineDownloads, getOfflineSnapshot, selector, isEqual);
}

/** The parts of the snapshot that change only with the manifest (never with progress). */
export type OfflineManifestState = Pick<
  OfflineRuntimeSnapshot,
  'scope' | 'hydrated' | 'manifest' | 'downloadedTrackIds' | 'error'
>;

function selectOfflineManifestState(snapshot: OfflineRuntimeSnapshot): OfflineManifestState {
  return {
    scope: snapshot.scope,
    hydrated: snapshot.hydrated,
    manifest: snapshot.manifest,
    downloadedTrackIds: snapshot.downloadedTrackIds,
    error: snapshot.error,
  };
}

function sameOfflineManifestState(previous: OfflineManifestState, next: OfflineManifestState): boolean {
  return previous.scope === next.scope
    && previous.hydrated === next.hydrated
    && previous.manifest === next.manifest
    && previous.downloadedTrackIds === next.downloadedTrackIds
    && previous.error === next.error;
}

/** Manifest-level offline state; download progress alone does not change it. */
export function useOfflineManifestState(): OfflineManifestState {
  return useOfflineDownloadsSelector(selectOfflineManifestState, sameOfflineManifestState);
}

export type OfflinePlaylistState = OfflineManifestState & {
  /** Null while another playlist is downloading; without the byte counters. */
  progress: Pick<OfflineDownloadProgress, 'phase' | 'playlistId' | 'done' | 'total'> | null;
};

/** Manifest-level state plus the per-song progress of one playlist only. */
export function selectOfflinePlaylistState(
  snapshot: OfflineRuntimeSnapshot,
  playlistId: string | null,
): OfflinePlaylistState {
  const { progress } = snapshot;
  return {
    ...selectOfflineManifestState(snapshot),
    progress: progress === null || progress.playlistId !== playlistId
      ? null
      : { phase: progress.phase, playlistId, done: progress.done, total: progress.total },
  };
}

export function sameOfflinePlaylistState(
  previous: OfflinePlaylistState,
  next: OfflinePlaylistState,
): boolean {
  return sameOfflineManifestState(previous, next)
    && previous.progress?.phase === next.progress?.phase
    && previous.progress?.playlistId === next.progress?.playlistId
    && previous.progress?.done === next.progress?.done
    && previous.progress?.total === next.progress?.total;
}

/** What a playlist screen shows; `null` for a collection without an offline playlist of its own. */
export function useOfflinePlaylistState(playlistId: string | null): OfflinePlaylistState {
  return useOfflineDownloadsSelector(
    (snapshot) => selectOfflinePlaylistState(snapshot, playlistId),
    sameOfflinePlaylistState,
  );
}

export type OfflineStorageState = Pick<
  OfflineRuntimeSnapshot,
  'scope' | 'downloadedTrackIds' | 'storageBytes' | 'availableDiskBytes'
> & { transferActive: boolean };

export function selectOfflineStorageState(snapshot: OfflineRuntimeSnapshot): OfflineStorageState {
  return {
    scope: snapshot.scope,
    downloadedTrackIds: snapshot.downloadedTrackIds,
    storageBytes: snapshot.storageBytes,
    availableDiskBytes: snapshot.availableDiskBytes,
    transferActive: snapshot.progress !== null,
  };
}

export function sameOfflineStorageState(previous: OfflineStorageState, next: OfflineStorageState): boolean {
  return previous.scope === next.scope
    && previous.downloadedTrackIds === next.downloadedTrackIds
    && previous.storageBytes === next.storageBytes
    && previous.availableDiskBytes === next.availableDiskBytes
    && previous.transferActive === next.transferActive;
}

/** Storage totals, and only whether something is being transferred, not how far. */
export function useOfflineStorageState(): OfflineStorageState {
  return useOfflineDownloadsSelector(selectOfflineStorageState, sameOfflineStorageState);
}

function selectExplicitDownloadedTrackIds(snapshot: OfflineRuntimeSnapshot): ReadonlySet<string> | null {
  return snapshot.hydrated ? snapshot.downloadedTrackIds : null;
}

/** Downloaded track ids once hydrated; the Set keeps its identity until the id set changes. */
export function useExplicitDownloadedTrackIds(): ReadonlySet<string> | null {
  return useOfflineDownloadsSelector(selectExplicitDownloadedTrackIds);
}
