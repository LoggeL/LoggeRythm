import { refreshLibraryAutoBrowse } from '../data/autoBrowseRefresh';
import { BACKGROUND_FAILURE_CODES, reportBackgroundFailure } from '../diagnostics/backgroundFailure';
import { refreshBrowseTree } from '../player/browseTree';

/**
 * After a hide or unhide: republish Android Auto's mix nodes. The personal mixes and the Tagesmix
 * are inlined into the published tree from the phone's last fetch, so without this the car keeps
 * listing (and playing) a hidden track or artist until the next daypart or app start, while its
 * server-loaded folders are already filtered. The hide itself is done; a failed republish is a
 * background diagnostic (outbox), not a second error for the listener.
 */
export function refreshAutoBrowseAfterHiddenChange(): Promise<void> {
  return refreshLibraryAutoBrowse(() => refreshBrowseTree('mixes'), (error) => {
    reportBackgroundFailure(
      BACKGROUND_FAILURE_CODES.hiddenBrowseRefresh,
      'Android Auto mix refresh after a hide or unhide',
      error,
    );
  });
}
