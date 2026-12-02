import { useSyncExternalStore } from 'react';
import { useExternalStoreSelector, type SelectionEquality } from '../hooks/useExternalStoreSelector';
import {
  getOfflineSnapshot,
  subscribeOfflineDownloads,
  type OfflineRuntimeSnapshot,
} from './registry';

export function useOfflineDownloads(): OfflineRuntimeSnapshot {
  return useSyncExternalStore(
    subscribeOfflineDownloads,
    getOfflineSnapshot,
    getOfflineSnapshot,
  );
}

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

function selectExplicitDownloadedTrackIds(snapshot: OfflineRuntimeSnapshot): ReadonlySet<string> | null {
  return snapshot.hydrated ? snapshot.downloadedTrackIds : null;
}

/** Downloaded track ids once hydrated; the Set keeps its identity until the id set changes. */
export function useExplicitDownloadedTrackIds(): ReadonlySet<string> | null {
  return useOfflineDownloadsSelector(selectExplicitDownloadedTrackIds);
}
