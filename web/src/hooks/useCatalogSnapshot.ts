import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CatalogState } from "@/types";

export function useCatalogSnapshot<T>(queryKey: readonly unknown[], load: (refresh: boolean) => Promise<CatalogState<T>>, enabled = true) {
  const client = useQueryClient();
  const query = useQuery({
    queryKey, enabled, queryFn: () => load(false),
    // An incomplete catalog is asked for again as soon as the server would rebuild it.
    staleTime: (q) => (q.state.data?.missing?.length ? 5 : 60) * 60_000,
    refetchInterval: (q) => q.state.data?.state === "loading" ? 1000 : false,
  });
  const refresh = useMutation({
    mutationFn: async (request: { key: readonly unknown[]; fetch: typeof load }) => {
      await client.cancelQueries({ queryKey: request.key, exact: true });
      return request.fetch(true);
    },
    onSuccess: (state, request) => client.setQueryData(request.key, state),
  });
  const request = { key: queryKey, fetch: load };
  const sameRequest = refresh.variables && JSON.stringify(refresh.variables.key) === JSON.stringify(queryKey);
  const state = query.data;
  const data = state?.items ?? undefined;
  const error = (sameRequest ? refresh.error : null) ?? query.error ?? (state?.error ? new Error(state.error) : null);
  const running = enabled && !error && (query.isLoading || (sameRequest && refresh.isPending) || state?.state === "loading");
  return {
    data, error, missing: state?.missing ?? [], isError: error !== null, isSuccess: state?.state === "ready" && !error,
    isLoading: running && data === undefined, isFetching: running || query.isFetching,
    running, updatedAt: state?.updated_at, completed: state?.completed, total: state?.total,
    refetch: () => refresh.mutateAsync(request).then((state) => ({ data: state, error: null }), (error: Error) => ({ data: undefined, error })), refresh: () => refresh.mutate(request),
  };
}
