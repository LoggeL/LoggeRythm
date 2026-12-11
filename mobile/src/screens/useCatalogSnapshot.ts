import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getRadarState, getReleasesState } from '../api/endpoints';
import type { CatalogState } from '../api/types';
import { queryKeys } from '../data/queryKeys';

function useSnapshot<T>(key: readonly unknown[], load: (refresh: boolean, signal?: AbortSignal) => Promise<CatalogState<T>>, enabled: boolean) {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: key, queryFn: ({ signal }) => load(false, signal), enabled,
    // An incomplete snapshot (artists Deezer did not deliver) is asked again sooner.
    staleTime: (q) => q.state.data?.missing?.length ? 5 * 60_000 : 60 * 60_000,
    refetchInterval: (q) => q.state.data?.state === 'loading' ? 1000 : false,
  });
  const refresh = useMutation({
    mutationFn: async (request: { key: readonly unknown[]; fetch: typeof load }) => {
      await client.cancelQueries({ queryKey: request.key, exact: true });
      return request.fetch(true);
    },
    onSuccess: (state, request) => client.setQueryData(request.key, state),
  });
  const request = { key: key, fetch: load };
  const sameRequest = refresh.variables && JSON.stringify(refresh.variables.key) === JSON.stringify(key);
  const state = query.data;
  const data = state?.items ?? undefined;
  const error = (sameRequest ? refresh.error : null) ?? query.error ?? (state?.error ? new Error(state.error) : null);
  const running = enabled && !error && (query.isPending || (sameRequest && refresh.isPending) || state?.state === 'loading');
  return { ...query, data, error, missing: state?.missing ?? [], isError: error !== null, isPending: running && data === undefined,
    isFetching: running || query.isFetching, fetchStatus: running ? 'fetching' as const : query.fetchStatus,
    completed: state?.completed, total: state?.total, updatedAt: state?.updated_at,
    refetch: () => refresh.mutateAsync(request).then((state) => ({ data: state, error: null }), (error: Error) => ({ data: undefined, error })),
  };
}

export function useRadarSnapshot(scope: string, enabled = true) {
  return useSnapshot([...queryKeys.home.personalized(scope), 'radar-state'], getRadarState, enabled);
}

export function useReleasesSnapshot(enabled = true) {
  return useSnapshot([...queryKeys.catalog.root(), 'releases-state'], getReleasesState, enabled);
}
