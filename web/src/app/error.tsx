"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useTransition } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { belongsToPage } from "@/lib/queryPersistence";

/** Recover just the failed route. The player and queue live in the parent layout. */
export default function PageError({ error, retry }: { error: unknown; retry: () => void }) {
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
      <h1 className="font-display text-xl font-bold text-foreground">Diese Seite konnte nicht angezeigt werden</h1>
      <p className="mt-2 text-sm text-muted">Du kannst sie erneut laden. Deine Warteschlange bleibt erhalten.</p>
      <div className="mt-5 flex flex-wrap justify-center gap-3">
        <button type="button" className="action-primary" disabled={pending} onClick={reload}>
          {pending ? "Seite wird geladen…" : "Erneut versuchen"}
        </button>
        <Link href="/" className="action-secondary">Zur Startseite</Link>
      </div>
    </section>
  );
}
