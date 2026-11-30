import { useQueries, useQuery } from '@tanstack/react-query';
import type { ShelfGroup } from '../api/endpoints';
import { musicQueries } from '../data';

export function useHomeShelves(scope: string, group: ShelfGroup, enabled: boolean) {
  const index = useQuery({ ...musicQueries.shelfKeys(scope, group), enabled });
  const keys = index.data ?? [];
  const parts = useQueries({
    queries: keys.map((key) => ({ ...musicQueries.shelfItems(scope, group, key), enabled })),
  });
  const needsTop = group === 'mixes' && index.isSuccess &&
    parts.every((part) => part.isSuccess && part.data?.length === 0);
  const top = useQuery({ ...musicQueries.shelfItems(scope, 'mixes', 'top'), enabled: enabled && needsTop });
  const active = needsTop ? [...parts, top] : parts;
  const rows = active.flatMap((part) => part.data ?? []);
  const queries = [index, ...active];
  const failures = queries.flatMap((query, i) => query.error
    ? [`${i === 0 ? group : (keys[i - 1] ?? 'Top Hits')}: ${query.error.message}`] : []);
  const complete = index.isSuccess && active.every((part) => part.isSuccess);
  const data = rows.length || complete ? rows : undefined;
  return {
    data,
    isPending: data === undefined && queries.some((q) => q.isPending),
    isFetching: queries.some((q) => q.isFetching),
    isStale: queries.some((q) => q.isStale),
    fetchStatus: queries.find((q) => q.fetchStatus === 'paused')?.fetchStatus
      ?? queries.find((q) => q.isFetching)?.fetchStatus ?? 'idle',
    error: failures.length ? new Error(failures.join(' · ')) : null,
    refetch: () => Promise.all((failures.length ? queries.filter((q) => q.isError) : queries).map((q) => q.refetch())),
  };
}
