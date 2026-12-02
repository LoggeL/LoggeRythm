import { reportAutoBrowseRefreshFailure } from '../components/library/autoBrowse';
import { refreshLibraryAutoBrowse } from '../data/autoBrowseRefresh';
import { refreshBrowseTree } from '../player/browseTree';

/**
 * Republishes the native "Lieblingstitel" browse node after liked-auto downloads changed, so its
 * items carry the new file:// URIs (or lose deleted ones). The music alarm's Offline-Ersatz and
 * Android Auto play from that node without the JS runtime. A failure is logged and shown as the
 * shared car-library player notice; it never fails the download pass that already completed.
 */
export function refreshLikedAutoBrowse(): Promise<void> {
  return refreshLibraryAutoBrowse(() => refreshBrowseTree('likes'), (error) => {
    console.error('[LoggeRythm] Liked songs browse-tree refresh after auto-offline sync failed:', error);
    reportAutoBrowseRefreshFailure();
  });
}
