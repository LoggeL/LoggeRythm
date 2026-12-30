"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useTransition } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useStrings } from "@/hooks/useStrings";
import { belongsToPage } from "@/lib/queryPersistence";
import { appStrings } from "./appStrings";

/** Recover just the failed route. The player and queue live in the parent layout. */
export default function PageError({ error, retry }: { error: unknown; retry: () => void }) {
  const s = useStrings(appStrings);
  const path = usePathname();
  const client = useQueryClient();
  const [pending, startTransition] = useTransition();
  function reload() {
    // Invalidating alone would synchronously render the same broken data
    // again before TanStack had a chance to fetch a new response.
    client.removeQueries({ type: "inactive", predicate: (query) => belongsToPage(path, query.queryKey) });
    startTransition(retry);
  }

  useEffect(() => {
    console.error("LoggeRythm page failed", error);
  }, [error]);

  return (
    <section role="alert" className="empty-panel mx-auto max-w-xl">
      <h1 className="font-display text-xl font-bold text-foreground">{s.pageFailedTitle}</h1>
      <p className="mt-2 text-sm text-muted">{s.pageFailedBody}</p>
      <div className="mt-5 flex flex-wrap justify-center gap-3">
        <button type="button" className="action-primary" disabled={pending} onClick={reload}>
          {pending ? s.pageLoading : s.retry}
        </button>
        <Link href="/" className="action-secondary">{s.home}</Link>
      </div>
    </section>
  );
}
