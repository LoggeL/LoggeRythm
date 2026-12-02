import type { HomeShelf } from '../../api/types';
import { isRemoteOffline } from '../../data/remoteState';
import { playableHomeShelves } from '../../screens/homeModel';
import type { HomeFeedSection } from '../../screens/useHomeFeed';
import type { HomeSectionState } from './HomeSection';

/** One remote source of the "Für dich" rail. */
export interface ForYouSource {
  id: string;
  /** Localized name of the source, shown on its own failure notice. */
  label: string;
  section: HomeFeedSection<readonly HomeShelf[]>;
}

export interface ForYouRail {
  /** Playable shelves of every loaded source in source order, first key wins. */
  shelves: HomeShelf[];
  /** Spread into `<HomeSection>`. */
  state: HomeSectionState;
  empty: boolean;
  /**
   * Sources that never loaded and failed while the rail shows other content.
   * Each needs its own visible notice: the shared header cannot say which
   * part of the rail is missing.
   */
  failed: ForYouSource[];
}

function hasError(state: HomeSectionState): boolean {
  return state.error !== null && state.error !== undefined;
}

function hasProblem(state: HomeSectionState): boolean {
  return hasError(state) || isRemoteOffline(state.error, state.fetchStatus);
}

/** A non-offline failure first, so the rail only reads "offline" when every failure is. */
function primaryFailure(sources: readonly ForYouSource[]): ForYouSource | undefined {
  return (
    sources.find((source) => !isRemoteOffline(source.section.state.error, source.section.state.fetchStatus))
    ?? sources[0]
  );
}

function retry(sources: readonly ForYouSource[]): () => void {
  return () => {
    for (const source of sources) source.section.state.onRetry();
  };
}

/**
 * Folds the Tagesmix, the personal mixes (Auf Dauerschleife, Wiederentdeckt, …)
 * and the other Home mixes into one rail. Shelves keep source order and are
 * de-duplicated by key. Loading and failures stay visible per source:
 *
 * - nothing to show yet and a source still loading → the rail's skeleton;
 * - nothing to show and every unfinished source failed → the rail's error
 *   (offline only when every failure is offline);
 * - content from one source while another failed → the content plus that
 *   source's own notice (`failed`); a source still loading marks the header
 *   as refreshing;
 * - a refresh failure of loaded content → the rail's cached-content notice.
 */
export function mergeForYouSources(sources: readonly ForYouSource[]): ForYouRail {
  if (sources.length === 0) throw new Error('The "Für dich" rail needs at least one source');

  const loaded = sources.filter((source) => source.section.state.hasData);
  const unloaded = sources.filter((source) => !source.section.state.hasData);
  const failed = unloaded.filter((source) => hasProblem(source.section.state));
  const loading = unloaded.filter((source) => !hasProblem(source.section.state));

  const seen = new Set<string>();
  const shelves: HomeShelf[] = [];
  for (const source of loaded) {
    for (const shelf of playableHomeShelves(source.section.data)) {
      if (seen.has(shelf.key)) continue;
      seen.add(shelf.key);
      shelves.push(shelf);
    }
  }

  const states = sources.map((source) => source.section.state);
  const fetching = states.some((state) => state.fetching) || loading.length > 0;
  const stale = loaded.some((source) => source.section.state.stale);
  const troubled = sources.filter(
    (source) => !source.section.state.hasData || hasProblem(source.section.state),
  );
  const onRetry = retry(troubled.length > 0 ? troubled : sources);

  if (shelves.length === 0 && loading.length > 0) {
    return {
      shelves,
      empty: false,
      failed: [],
      state: {
        hasData: false,
        pending: true,
        fetching: true,
        fetchStatus: 'fetching',
        stale: false,
        error: null,
        onRetry,
      },
    };
  }

  if (shelves.length === 0 && failed.length > 0) {
    const failure = primaryFailure(failed);
    if (failure === undefined) throw new Error('A failed "Für dich" source vanished');
    return {
      shelves,
      empty: false,
      failed: [],
      state: {
        hasData: false,
        pending: false,
        fetching,
        fetchStatus: failure.section.state.fetchStatus,
        stale: false,
        error: failure.section.state.error,
        onRetry: retry(failed),
      },
    };
  }

  // Content (or a successful empty rail): only refresh failures of the loaded
  // sources become the rail's cached-content notice.
  const refreshFailure = primaryFailure(
    loaded.filter((source) => hasProblem(source.section.state)),
  );
  return {
    shelves,
    empty: shelves.length === 0,
    failed,
    state: {
      hasData: true,
      pending: false,
      fetching,
      fetchStatus: refreshFailure !== undefined
        ? refreshFailure.section.state.fetchStatus
        : fetching
          ? 'fetching'
          : 'idle',
      stale,
      error: refreshFailure !== undefined ? refreshFailure.section.state.error : null,
      onRetry,
    },
  };
}

/**
 * "Mixe offline halten": when no remote source has loaded and every one of them is offline, the
 * kept mixes (their downloaded tracks) join the rail as an extra source after the remote ones.
 * The remote sources keep their own offline notices and retry, so the rail never pretends to be
 * current. With any remote content, or a non-offline failure, the sources stay unchanged.
 */
export function withOfflineMixSource(
  sources: readonly ForYouSource[],
  offlineMixes: readonly HomeShelf[],
  label: string,
): ForYouSource[] {
  const remoteOffline = sources.every((source) =>
    !source.section.state.hasData
    && isRemoteOffline(source.section.state.error, source.section.state.fetchStatus));
  if (offlineMixes.length === 0 || !remoteOffline) return [...sources];
  return [
    ...sources,
    {
      id: 'offline-mixes',
      label,
      section: {
        data: offlineMixes,
        state: {
          hasData: true,
          pending: false,
          fetching: false,
          fetchStatus: 'idle',
          stale: false,
          error: null,
          onRetry: retry(sources),
        },
      },
    },
  ];
}
