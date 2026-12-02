import {
  infiniteQueryOptions,
  useInfiniteQuery,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import { ApiError } from '../api/error';
import type { Track } from '../api/types';
import { queryKeys } from '../data/queryKeys';
import type { PlayTracksOptions } from '../player/controller';
import {
  deleteHistoryEntry,
  deleteHistoryRange,
  getHistoryPage,
  type HistoryEntry,
  type HistoryPage,
  type HistoryPageRequest,
} from './api';
import {
  historyClearWindow,
  historyQueueFrom,
  withoutHistoryEntry,
  type HistoryDayGroup,
} from './historyModel';
import { historyStrings, type HistoryClearRange } from './historyStrings';

export type HistoryPages = InfiniteData<HistoryPage, string | null>;

/**
 * Account-scoped and deliberately outside the persisted `music` domains
 * (queryPersistence allowlists library/home/profile/...): a cold start
 * reloads the first page instead of restoring a stale multi-page list.
 */
export const historyQueryKeys = {
  root: (scope: string) => ['music', 'history', scope] as const,
  list: (scope: string, q: string) => [...historyQueryKeys.root(scope), 'list', q] as const,
};

export function normalizeHistorySearch(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

/** Infinite, newest-first history options: each page's cursor fetches the next (older) page. */
export function historyPagesOptions(
  scope: string,
  q: string,
  fetchPage: (request: HistoryPageRequest, signal?: AbortSignal) => Promise<HistoryPage> =
    getHistoryPage,
) {
  return infiniteQueryOptions({
    queryKey: historyQueryKeys.list(scope, q),
    queryFn: ({ pageParam, signal }) => fetchPage({ cursor: pageParam, q }, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage: HistoryPage) => lastPage.next_cursor ?? undefined,
  });
}

export function useHistoryPages(scope: string, q: string) {
  return useInfiniteQuery(historyPagesOptions(scope, q));
}

/**
 * Everything derived from plays: stats (Library "Zuletzt gehört", Home quick
 * grid), Insights and Wrapped for every range, and the play-based Home mixes
 * ("On Repeat", "Vergessene Favoriten", the Tagesmix for every zone/daypart,
 * „Für dich" with "Mix der Woche"/"Entdecke Neues", and "Weil du … gehört hast").
 */
export function invalidatePlayDerivedQueries(queryClient: QueryClient, scope: string): void {
  const profile = queryKeys.profile.private(scope);
  void queryClient.invalidateQueries({ queryKey: queryKeys.profile.stats(scope) });
  void queryClient.invalidateQueries({ queryKey: [...profile, 'insights'] });
  void queryClient.invalidateQueries({ queryKey: [...profile, 'wrapped'] });
  // „Du & {Künstler}" on artist pages and the track sheet's „{n}× gehört".
  void queryClient.invalidateQueries({ queryKey: queryKeys.profile.artistStatsRoot(scope) });
  void queryClient.invalidateQueries({ queryKey: queryKeys.profile.trackStatsRoot(scope) });
  void queryClient.invalidateQueries({ queryKey: queryKeys.home.personalMixes(scope) });
  void queryClient.invalidateQueries({ queryKey: queryKeys.home.daypartMixes(scope) });
  // Seeded from the most played tracks and artists (the server drops its cache on delete).
  void queryClient.invalidateQueries({ queryKey: queryKeys.home.mixes(scope) });
  void queryClient.invalidateQueries({ queryKey: queryKeys.home.becauseYouListened(scope) });
}

export interface HistoryConfirmRequest {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
}

export interface HistoryNotice {
  kind: 'error' | 'info';
  message: string;
}

export interface HistoryActionDeps {
  queryClient: QueryClient;
  scope: string;
  accountId: string | number;
  deleteEntry?: (playId: number) => Promise<void>;
  deleteRange?: (since: Date, until: Date) => Promise<number>;
  playTracks: (tracks: Track[], startIndex: number, options: PlayTracksOptions) => Promise<unknown>;
  confirm: (request: HistoryConfirmRequest) => Promise<boolean>;
  notify: (notice: HistoryNotice) => void;
  now?: () => Date;
}

export type HistoryRemoveOutcome = 'removed' | 'already-gone' | 'failed';
export type HistoryClearOutcome = 'cleared' | 'cancelled' | 'failed';

export interface HistoryActions {
  removeEntry: (entry: HistoryEntry) => Promise<HistoryRemoveOutcome>;
  clearRange: (range: HistoryClearRange) => Promise<HistoryClearOutcome>;
  play: (group: HistoryDayGroup, index: number) => Promise<void>;
}

/**
 * The screen's side effects as plain functions so they are testable without
 * a renderer: optimistic removal with rollback, confirmed range deletion, and
 * day-queue playback.
 */
export function createHistoryActions({
  queryClient,
  scope,
  accountId,
  deleteEntry = deleteHistoryEntry,
  deleteRange = deleteHistoryRange,
  playTracks,
  confirm,
  notify,
  now = () => new Date(),
}: HistoryActionDeps): HistoryActions {
  const root = historyQueryKeys.root(scope);
  const contextId = String(accountId).trim();
  if (contextId.length === 0) throw new Error('History actions require an account id');

  async function removeEntry(entry: HistoryEntry): Promise<HistoryRemoveOutcome> {
    await queryClient.cancelQueries({ queryKey: root });
    const snapshot = queryClient.getQueriesData<HistoryPages>({ queryKey: root });
    queryClient.setQueriesData<HistoryPages>({ queryKey: root }, (data) =>
      data === undefined ? data : withoutHistoryEntry(data, entry.play_id),
    );
    try {
      await deleteEntry(entry.play_id);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        // Already gone on the server (e.g. removed on another device): the
        // optimistic state is the truth, so only resync the lists.
        void queryClient.invalidateQueries({ queryKey: root });
        invalidatePlayDerivedQueries(queryClient, scope);
        return 'already-gone';
      }
      for (const [key, data] of snapshot) queryClient.setQueryData(key, data);
      // A concurrent removal may have been rolled back with this snapshot:
      // refetch so the list matches the server again.
      void queryClient.invalidateQueries({ queryKey: root });
      console.error('Listening history entry removal failed', error);
      notify({ kind: 'error', message: historyStrings.removeFailed(entry.title) });
      return 'failed';
    }
    invalidatePlayDerivedQueries(queryClient, scope);
    return 'removed';
  }

  async function clearRange(range: HistoryClearRange): Promise<HistoryClearOutcome> {
    const label = historyStrings.clearOptions[range];
    const confirmed = await confirm({
      title: historyStrings.clearConfirmTitle(label),
      message: historyStrings.clearConfirmBody,
      confirmLabel: historyStrings.clearConfirm,
      cancelLabel: historyStrings.cancel,
    });
    if (!confirmed) return 'cancelled';
    const { since, until } = historyClearWindow(range, now());
    let deleted: number;
    try {
      deleted = await deleteRange(since, until);
    } catch (error) {
      console.error('Listening history range deletion failed', error);
      notify({ kind: 'error', message: historyStrings.clearFailed });
      return 'failed';
    }
    void queryClient.resetQueries({ queryKey: root });
    invalidatePlayDerivedQueries(queryClient, scope);
    notify({ kind: 'info', message: historyStrings.cleared(deleted) });
    return 'cleared';
  }

  async function play(group: HistoryDayGroup, index: number): Promise<void> {
    const tracks = historyQueueFrom(group, index);
    try {
      await playTracks(tracks, 0, {
        context: {
          type: 'recent',
          id: `history:${contextId}:${group.key}`,
          label: historyStrings.queueContext,
        },
      });
    } catch (error) {
      console.error('Listening history playback failed', error);
      notify({ kind: 'error', message: historyStrings.playFailed });
    }
  }

  return { removeEntry, clearRange, play };
}
