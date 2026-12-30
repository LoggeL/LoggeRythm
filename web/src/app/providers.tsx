"use client";

import { useEffect, useState } from "react";
import { QueryClient } from "@tanstack/react-query";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import ServiceWorkerRegister from "@/components/ServiceWorkerRegister";
import {
  createBrowserQueryPersister,
  isPersistedQueryKey,
  PERSISTED_QUERY_ROOTS,
  QUERY_CACHE_BUSTER,
  QUERY_CACHE_MAX_AGE,
} from "@/lib/queryPersistence";
import { useLocale, useStrings } from "@/hooks/useStrings";
import { followLocaleOfOtherTabs } from "@/lib/i18n";
import { shouldRetryQuery } from "@/lib/rateLimit";
import { toast } from "@/store/toast";
import { appStrings } from "./appStrings";

const STALE_TIME_BY_ROOT: Record<(typeof PERSISTED_QUERY_ROOTS)[number], number> = {
  "home-shelf": 60 * 60_000,
  "home-shelf-index": 60 * 60_000,
  "chart-shelf": 60 * 60_000,
  "chart-index": 60 * 60_000,
  "new-releases-state": 60 * 60_000,
  "home-personal-mixes": 15 * 60_000,
  "home-mixes": 60 * 60 * 1000,
  "because-you-listened": 60 * 60 * 1000,
  "home-collections": 15 * 60 * 1000,
  "release-radar": 60 * 60 * 1000,
  "new-releases": 60 * 60 * 1000,
  genres: 24 * 60 * 60 * 1000,
  "public-playlists": 5 * 60 * 1000,
  "home-mood": 30 * 60 * 1000,
  genre: 60 * 60 * 1000,
  album: 60 * 60 * 1000,
  artist: 60 * 60 * 1000,
  "artist-about": 24 * 60 * 60 * 1000,
};

function createQueryClient() {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        gcTime: 30 * 60 * 1000,
        refetchOnWindowFocus: false,
        retry: shouldRetryQuery,
      },
    },
  });

  for (const root of PERSISTED_QUERY_ROOTS) {
    client.setQueryDefaults([root], {
      gcTime: QUERY_CACHE_MAX_AGE,
      staleTime: STALE_TIME_BY_ROOT[root],
    });
  }
  return client;
}

function reportFullStorage(error: Error) {
  console.error("[cache] browser storage is full", error);
  toast.error(appStrings.storageFull);
}

export default function Providers({
  children,
}: {
  children: React.ReactNode;
}) {
  const s = useStrings(appStrings);
  const locale = useLocale();
  const [cacheError, setCacheError] = useState<Error | null>(null);
  const [client] = useState(createQueryClient);
  const [persister] = useState(() =>
    createBrowserQueryPersister(setCacheError, reportFullStorage),
  );

  useEffect(() => {
    if (cacheError) console.error("LoggeRythm page cache failed", cacheError);
  }, [cacheError]);

  useEffect(followLocaleOfOtherTabs, []);
  // The prerendered pages say "de"; screen readers and hyphenation need the real one.
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  // Route boundaries live below the query provider. A corrupt snapshot
  // otherwise strands the entire application on a generic browser error.
  if (cacheError) {
    const blocked = cacheError.cause instanceof DOMException && cacheError.cause.name === "SecurityError";
    return (
      <main className="grid min-h-dvh place-items-center px-5">
        <section role="alert" className="empty-panel w-full max-w-md">
          <h1 className="font-display text-xl font-bold text-foreground">
            {blocked ? s.storageBlockedTitle : s.cacheBrokenTitle}
          </h1>
          <p className="mt-2 text-sm text-muted">
            {blocked
              ? s.storageBlockedBody
              : s.cacheBrokenBody}
          </p>
          <button type="button" className="action-primary mt-5" onClick={() => window.location.reload()}>
            {s.reload}
          </button>
        </section>
      </main>
    );
  }

  return (
    <PersistQueryClientProvider
      client={client}
      persistOptions={{
        persister,
        maxAge: QUERY_CACHE_MAX_AGE,
        buster: QUERY_CACHE_BUSTER,
        dehydrateOptions: {
          shouldDehydrateQuery: (query) =>
            query.state.data !== undefined &&
            isPersistedQueryKey(query.queryKey),
          shouldDehydrateMutation: () => false,
        },
      }}
      onError={() =>
        setCacheError(
          (current) =>
            current ??
            new Error(
              "The persisted query cache could not be restored.",
            ),
        )
      }
    >
      <ServiceWorkerRegister />
      {children}
    </PersistQueryClientProvider>
  );
}
