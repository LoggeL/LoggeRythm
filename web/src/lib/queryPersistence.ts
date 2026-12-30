import type {
  PersistedClient,
  Persister,
} from "@tanstack/react-query-persist-client";
import { queryPersistenceStrings } from "./queryPersistenceStrings";

export const QUERY_CACHE_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
// Bump whenever a persisted query's data shape changes, so caches written by an
// older build are discarded instead of being rendered with missing fields.
// v3: playlist summaries carry collaborative metadata.
export const QUERY_CACHE_BUSTER = "loggerhythm-ui-v3";

const QUERY_CACHE_STORAGE_KEY = "loggerhythm:query-cache";
const PERSIST_THROTTLE_MS = 1_000;

/** One entry per visited page, unlike the home page's fixed set of shelves. */
const DETAIL_PAGE_ROOTS = new Set<unknown>(["genre", "album", "artist", "artist-about"]);
/** An artist page takes some 20 KB; browsers grant the whole site 2.5 to 5 million characters. */
export const MAX_PERSISTED_DETAIL_PAGES = 60;

export const PERSISTED_QUERY_ROOTS = [
  "home-shelf",
  "home-shelf-index",
  "chart-shelf",
  "chart-index",
  "new-releases-state",
  "home-mixes",
  "home-personal-mixes",
  "because-you-listened",
  "home-collections",
  "release-radar",
  "new-releases",
  "genres",
  "public-playlists",
  "home-mood",
  "genre",
  "album",
  "artist",
  "artist-about",
] as const;

const PERSISTED_QUERY_ROOT_SET = new Set<string>(PERSISTED_QUERY_ROOTS);
const USER_SCOPED_QUERY_ROOTS = new Set<string>([
  "home-shelf",
  "home-shelf-index",
  "home-mixes",
  "home-personal-mixes",
  "because-you-listened",
  "release-radar",
]);
const PRIVATE_QUERY_ROOTS = new Set<string>([
  "likes",
  "playlists",
  "playlist",
  "playlist-folders",
  "playlist-invitations",
  "playlist-invite-candidates",
  "people-search",
  "my-playlist-invitations",
  "playlist-duplicates",
  "playlist-recommendations",
  "playlist-sync-preview",
  "following",
  "playback-settings",
  "next-track-preload",
  "lyrics",
  "lyrics-translation",
  "download-templates",
  "stats",
  "stats-insights",
  "stats-wrapped-years",
  "stats-wrapped-exhibition",
  "social-activity",
  // SOCIAL_QUERY_ROOT (lib/sendToFriend): account friends / follow state.
  "social-friends-inbox",
  "party",
  "import-jobs",
  "import-job",
  "admin-users",
  "admin-storage",
  "admin-invites",
  "admin-status",
  "admin-usage",
  "admin-usage-user",
  "admin-diagnostics",
  "admin-diagnostic-events",
  "search",
  "track-plays",
  "passkeys",
]);

export function isPersistedQueryKey(queryKey: readonly unknown[]): boolean {
  const root = queryKey[0];
  if (typeof root !== "string" || !PERSISTED_QUERY_ROOT_SET.has(root)) {
    return false;
  }
  if (!USER_SCOPED_QUERY_ROOTS.has(root)) return true;
  return typeof queryKey[1] === "string" && queryKey[1].length > 0;
}

export function shouldRemoveQueryForUserChange(
  queryKey: readonly unknown[],
  nextUserId?: string,
): boolean {
  const root = queryKey[0];
  if (typeof root !== "string") return false;
  if (PRIVATE_QUERY_ROOTS.has(root)) return true;
  if (!USER_SCOPED_QUERY_ROOTS.has(root)) return false;
  return nextUserId === undefined || queryKey[1] !== nextUserId;
}

/** Scope a manual error-boundary retry to data for the failed page. */
export function belongsToPage(pathname: string, key: readonly unknown[]): boolean {
  const [, page, id] = pathname.split("/");
  const [root, entity] = key;
  if (typeof root !== "string") return false;
  if (id) {
    if (page === "users") return root === "public-profile" && String(entity) === id;
    if (page === "playlist") return root === page && String(entity) === id.split("-")[0];
    return (DETAIL_PAGE_ROOTS.has(page) || page === "deezer-playlist") && root === page && String(entity) === id;
  }
  if (page === "genre") return ["genres", "new-releases-state", "public-playlists", "chart-index", "chart-shelf"].includes(root);
  if (page === "radar") return root === "release-radar";
  if (page === "search") return root === "search";
  if (!page) return isPersistedQueryKey(key) && !DETAIL_PAGE_ROOTS.has(root);
  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function assertPersistedClient(value: unknown): asserts value is PersistedClient {
  if (
    !isRecord(value) ||
    typeof value.timestamp !== "number" ||
    !Number.isFinite(value.timestamp) ||
    typeof value.buster !== "string" ||
    !isRecord(value.clientState) ||
    !Array.isArray(value.clientState.queries) ||
    !Array.isArray(value.clientState.mutations)
  ) {
    throw new Error(queryPersistenceStrings.invalidFormat(QUERY_CACHE_STORAGE_KEY));
  }
}

type Failure = "saveFailed" | "restoreFailed" | "removeFailed";

function failure(what: Failure, cause: unknown): Error {
  const detail = cause instanceof Error ? cause.message : String(cause);
  return new Error(queryPersistenceStrings[what](detail), { cause });
}

function browserStorage(): Storage {
  if (typeof window === "undefined") {
    throw new Error("The UI cache was used outside the browser.");
  }
  return window.localStorage;
}

export function keepLastGoodQueryData(
  client: PersistedClient,
): PersistedClient {
  return {
    ...client,
    clientState: {
      ...client.clientState,
      queries: client.clientState.queries.map((query) => {
        if (query.state.data === undefined || query.state.status !== "error") {
          return query;
        }
        return {
          ...query,
          state: {
            ...query.state,
            status: "success" as const,
            error: null,
            errorUpdatedAt: 0,
            fetchFailureCount: 0,
            fetchFailureReason: null,
          },
        };
      }),
    },
  };
}

/** Keeps the most recently loaded detail pages; everything else always stays. */
export function limitDetailPages(client: PersistedClient): PersistedClient {
  const { queries } = client.clientState;
  const loadedAt = new Map<string, number>();
  const pageOf = ({ queryKey }: (typeof queries)[number]) =>
    DETAIL_PAGE_ROOTS.has(queryKey[0]) ? JSON.stringify(queryKey.slice(0, 2)) : null;
  for (const query of queries) {
    const page = pageOf(query);
    if (page !== null) loadedAt.set(page, Math.max(loadedAt.get(page) ?? 0, query.state.dataUpdatedAt));
  }
  if (loadedAt.size <= MAX_PERSISTED_DETAIL_PAGES) return client;
  const kept = new Set(
    [...loadedAt].sort(([, a], [, b]) => b - a).slice(0, MAX_PERSISTED_DETAIL_PAGES).map(([page]) => page),
  );
  return {
    ...client,
    clientState: {
      ...client.clientState,
      queries: queries.filter((query) => {
        const page = pageOf(query);
        return page === null || kept.has(page);
      }),
    },
  };
}

function isQuotaError(cause: unknown): boolean {
  return cause instanceof DOMException && cause.name === "QuotaExceededError";
}

/**
 * A strict localStorage persister. Cache corruption and storage errors are
 * reported to React for explicit recovery by the root provider. A full
 * storage is different: this cache only saves loading time, so it gives its
 * space back (the download index needs it), says so once through `reportFull`
 * and writes nothing more until the next start.
 */
export function createBrowserQueryPersister(
  reportError: (error: Error) => void,
  reportFull: (error: Error) => void,
): Persister {
  let full = false;
  let pendingClient: PersistedClient | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function fail(what: Failure, cause: unknown): never {
    const error = failure(what, cause);
    reportError(error);
    throw error;
  }

  function writePendingClient() {
    timer = undefined;
    const client = pendingClient;
    pendingClient = undefined;
    if (!client) {
      fail(
        "saveFailed",
        new Error("There was no pending cache snapshot."),
      );
    }
    try {
      browserStorage().setItem(
        QUERY_CACHE_STORAGE_KEY,
        JSON.stringify(limitDetailPages(keepLastGoodQueryData(client))),
      );
    } catch (cause) {
      if (!isQuotaError(cause)) fail("saveFailed", cause);
      full = true;
      browserStorage().removeItem(QUERY_CACHE_STORAGE_KEY);
      reportFull(failure("saveFailed", cause));
    }
  }

  return {
    persistClient(client) {
      if (full) return;
      pendingClient = client;
      if (timer !== undefined) return;
      timer = setTimeout(writePendingClient, PERSIST_THROTTLE_MS);
    },
    restoreClient() {
      try {
        const raw = browserStorage().getItem(QUERY_CACHE_STORAGE_KEY);
        if (raw === null) return undefined;
        const parsed: unknown = JSON.parse(raw);
        assertPersistedClient(parsed);
        return parsed;
      } catch (cause) {
        fail("restoreFailed", cause);
      }
    },
    removeClient() {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
        pendingClient = undefined;
      }
      try {
        browserStorage().removeItem(QUERY_CACHE_STORAGE_KEY);
      } catch (cause) {
        fail("removeFailed", cause);
      }
    },
  };
}
