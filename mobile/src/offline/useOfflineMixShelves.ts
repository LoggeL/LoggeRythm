import { useMemo } from 'react';
import type { HomeShelf } from '../api/types';
import { offlinePlayableMixShelves, useAutoMixOffline } from './autoMixDownloads';
import { useOfflineManifestState } from './hooks';

const NONE: readonly HomeShelf[] = [];

/**
 * The mixes kept by "Mixe offline halten", reduced to their verified offline tracks. Empty while
 * the feature is off or the stores belong to another account.
 */
export function useOfflineMixShelves(scope: string): readonly HomeShelf[] {
  const auto = useAutoMixOffline();
  const offline = useOfflineManifestState();
  const active = auto.hydrated
    && auto.scope === scope
    && auto.settings.enabled
    && offline.hydrated
    && offline.scope === scope;
  return useMemo(
    () => (active ? offlinePlayableMixShelves(auto.kept, offline.downloadedTrackIds) : NONE),
    [active, auto.kept, offline.downloadedTrackIds],
  );
}
