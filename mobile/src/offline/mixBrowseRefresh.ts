import { reportAutoBrowseRefreshFailure } from '../components/library/autoBrowse';
import { refreshLibraryAutoBrowse } from '../data/autoBrowseRefresh';
import { refreshBrowseTree } from '../player/browseTree';

/**
 * Republishes the native mix nodes after mix-auto downloads changed: the inlined personal mixes
 * get their new file:// URIs and the Downloads "Mixe" folders follow the kept mixes, so Android
 * Auto plays them without a connection. A failure is logged and shown as the shared car-library
 * player notice; it never fails the download pass that already completed.
 */
export function refreshMixAutoBrowse(): Promise<void> {
  return refreshLibraryAutoBrowse(() => refreshBrowseTree('mixes'), (error) => {
    console.error('[LoggeRythm] Mix browse-tree refresh after auto-offline sync failed:', error);
    reportAutoBrowseRefreshFailure();
  });
}
