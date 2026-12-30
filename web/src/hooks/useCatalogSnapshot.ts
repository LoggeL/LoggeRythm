import { useQuery, useQueryClient, type QueryClient, type QueryKey } from "@tanstack/react-query";
import type { CatalogState } from "@/types";
import { useStrings } from "@/hooks/useStrings";
import { catalogStrings } from "./catalogStrings";

type LoadCatalog<T> = (refresh: boolean, signal?: AbortSignal) => Promise<CatalogState<T>>;

// A failed progress check leaves the last snapshot in the query cache.
// Never let that snapshot's "loading" restart a failed poll every second.
export function catalogPollInterval(state: {
  data?: Pick<CatalogState<unknown>, "state" | "error">;
  status: string;
  fetchStatus: string;
}): number | false {
  return state.status === "success" && state.fetchStatus === "idle" &&
    state.data?.state === "loading" && !state.data.error ? 1000 : false;
}

/** Polls and refreshes share one in-flight request, including across views. */
export async function refreshCatalog<T>(client: QueryClient, queryKey: QueryKey, load: LoadCatalog<T>) {
  await client.cancelQueries({ queryKey, exact: true });
  return client.fetchQuery({
    queryKey,
    queryFn: ({ signal }) => load(true, signal),
    staleTime: 0,
    retry: false,
  });
}

export function useCatalogSnapshot<T>(queryKey: QueryKey, load: LoadCatalog<T>, enabled = true) {
  const s = useStrings(catalogStrings);
  const client = useQueryClient();
  const query = useQuery({
    queryKey,
    enabled,
    queryFn: ({ signal }) => load(false, signal),
    staleTime: (q) => {
      if (q.state.data?.state !== "ready" || q.state.error) return 0;
      return (q.state.data.missing.length ? 5 : 60) * 60_000;
    },
    refetchInterval: (q) => catalogPollInterval(q.state),
    retry: false,
  });
  const state = query.data;
  const data = state?.items ?? undefined;
  const problem = state?.error || (state?.state === "failed" ? s.refreshFailed : null);
  const error = query.error ?? (problem ? new Error(problem) : null);
  const running = enabled && !query.isPaused && (query.isFetching || (!error && state?.state === "loading"));
  const refetch = () => refreshCatalog(client, queryKey, load).then(
    (data) => ({ data, error: null }),
    (error: Error) => ({ data: undefined, error }),
  );
  return {
    data, error, missing: state?.missing ?? [], isError: error !== null, isSuccess: state?.state === "ready" && !error,
    isLoading: running && data === undefined, isFetching: running, isPaused: query.isPaused,
    running, updatedAt: state?.updated_at, completed: state?.completed, total: state?.total,
    refetch, refresh: () => { void refetch(); },
  };
}
