import { queryOptions, type QueryFunctionContext } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { retryAfterSeconds } from "@/lib/rateLimit";

export const SEARCH_DEBOUNCE_MS = 250;
export const SEARCH_MIN_LENGTH = 2;
export const SEARCH_STALE_TIME = 5 * 60_000;

// The provider keeps processing requests after a browser abort. On "Alle"
// give titles and artists a short head start so an unfinished word doesn't
// also issue two expensive lookups. Explicit tabs and retries start at once.
function secondarySearch<T>(defer: boolean, run: (signal: AbortSignal) => Promise<T>) {
  return async ({ client, queryKey, signal }: QueryFunctionContext) => {
    const state = client.getQueryState(queryKey);
    if (defer && !state?.errorUpdatedAt && !state?.dataUpdatedAt) {
      await new Promise<void>((resolve) => setTimeout(resolve, 180));
      signal.throwIfAborted();
    }
    return run(signal);
  };
}

/** Trim outer whitespace only; preserves case and internal spaces (e.g. quoted phrases). */
export function normalizeCatalogQuery(query: string): string {
  return query.trim();
}

type SearchEntity = "track" | "album" | "artist" | "playlist";

type SearchQueryState = { state: { error: Error | null; errorUpdatedAt: number } };

// Opening the palette or switching filters immediately after a failure should
// show the existing recovery action, not start four more requests. Explicit
// retries bypass this short pause, but always respect the server's Retry-After.
function canSearchOnMount({ state }: SearchQueryState): boolean {
  if (!state.error) return true;
  const remaining = retryAfterSeconds(state.error);
  if (remaining !== null) return remaining === 0;
  return Date.now() - state.errorUpdatedAt >= 5_000;
}

export function canSearch(query: SearchQueryState): boolean {
  // Keep the observer enabled for a real network recovery. Mounting a second
  // surface on its own still goes through the guard above.
  const { error } = query.state;
  return !!(error && "status" in error && error.status === 0) || canSearchOnMount(query);
}

const searchPolicy = {
  staleTime: SEARCH_STALE_TIME,
  retry: false,
  retryOnMount: canSearchOnMount,
  refetchOnMount: canSearchOnMount,
  refetchOnReconnect: canSearch,
} as const;

/**
 * Route search, quick search, artist search, playlist quick-add and party
 * search share one in-flight request and one cached result per entity/term.
 */
export function catalogSearchKey(entity: SearchEntity, query: string) {
  return ["search", entity, normalizeCatalogQuery(query)] as const;
}

/**
 * Listeners on this server by display name. Not a catalog entity: results carry
 * the viewer's follow state, so the key root is private (dropped on user change).
 */
export function peopleSearchOptions(query: string) {
  const term = normalizeCatalogQuery(query);
  return queryOptions({
    ...searchPolicy,
    queryKey: ["people-search", term] as const,
    queryFn: ({ signal }) => api.searchUsers(term, signal),
    staleTime: 30_000,
  });
}

export function searchTracksOptions(query: string) {
  const term = normalizeCatalogQuery(query);
  return queryOptions({
    ...searchPolicy,
    queryKey: catalogSearchKey("track", term),
    queryFn: ({ signal }) => api.search(term, "track", signal),
  });
}

export function searchAlbumsOptions(query: string, defer = false) {
  const term = normalizeCatalogQuery(query);
  return queryOptions({
    ...searchPolicy,
    queryKey: catalogSearchKey("album", term),
    queryFn: secondarySearch(defer, (signal) => api.search(term, "album", signal)),
  });
}

export function searchArtistsOptions(query: string) {
  const term = normalizeCatalogQuery(query);
  return queryOptions({
    ...searchPolicy,
    queryKey: catalogSearchKey("artist", term),
    queryFn: ({ signal }) => api.searchArtists(term, signal),
  });
}

export function searchPlaylistsOptions(query: string, defer = false) {
  const term = normalizeCatalogQuery(query);
  return queryOptions({
    ...searchPolicy,
    queryKey: catalogSearchKey("playlist", term),
    queryFn: secondarySearch(defer, (signal) => api.searchPlaylists(term, signal)),
  });
}
