import { refreshLibraryAutoBrowse } from '../data/autoBrowseRefresh';
import { BACKGROUND_FAILURE_CODES, reportBackgroundFailure } from '../diagnostics/backgroundFailure';
import { refreshBrowseTree } from '../player/browseTree';

/**
 * Republishes the native mix nodes after mix-auto downloads changed: the inlined personal mixes
 * get their new file:// URIs and the Downloads "Mixe" folders follow the kept mixes, so Android
 * Auto plays them without a connection. The sync runs in the background, so a failure is logged
 * and recorded in the diagnostics outbox (never a listener toast); it never fails the download
 * pass that already completed.
 */
export function refreshMixAutoBrowse(): Promise<void> {
  return refreshLibraryAutoBrowse(() => refreshBrowseTree('mixes'), (error) => {
    reportBackgroundFailure(
      BACKGROUND_FAILURE_CODES.mixSyncBrowseRefresh,
      'Mix browse-tree refresh after the auto-offline sync',
      error,
    );
  });
}
