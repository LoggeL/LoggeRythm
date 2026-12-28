import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { catalogPollInterval, refreshCatalog } from "../src/hooks/useCatalogSnapshot.ts";

const key = ["release-radar", 1, "state"];
const loading = { state: "loading", items: ["vorher"], missing: [], error: null };

test("a poll cannot overwrite a manual refresh or race the progress interval", async () => {
  const client = new QueryClient();
  client.setQueryData(key, loading);
  const old = Promise.withResolvers();
  let signal;
  const observer = new QueryObserver(client, {
    queryKey: key, queryFn: (context) => { signal = context.signal; return old.promise; }, retry: false,
  });
  const unsubscribe = observer.subscribe(() => {});
  try {
    assert.equal(signal.aborted, false);
    const fresh = Promise.withResolvers();
    const started = Promise.withResolvers();
    const refreshing = refreshCatalog(client, key, async (force, abort) => {
      assert.equal(force, true);
      assert.equal(abort.aborted, false);
      started.resolve();
      return fresh.promise;
    });
    await started.promise;
    assert.equal(signal.aborted, true);
    assert.equal(catalogPollInterval(client.getQueryState(key)), false);
    const next = { ...loading, items: ["aktuell"], state: "ready" };
    fresh.resolve(next);
    await refreshing;
    old.resolve(loading);
    await old.promise;
    assert.deepEqual(client.getQueryData(key), next);
    assert.equal(catalogPollInterval(client.getQueryState(key)), false);
  } finally {
    unsubscribe();
    client.clear();
  }
});

test("a failed refresh leaves old tracks readable and stops polling until retry", async () => {
  const client = new QueryClient();
  client.setQueryData(key, loading);
  try {
    assert.equal(catalogPollInterval(client.getQueryState(key)), 1000);
    await assert.rejects(refreshCatalog(client, key, async () => { throw Error("offline"); }), /offline/);
    assert.deepEqual(client.getQueryData(key), loading);
    assert.equal(catalogPollInterval(client.getQueryState(key)), false);
    await refreshCatalog(client, key, async () => loading);
    assert.equal(catalogPollInterval(client.getQueryState(key)), 1000);
  } finally {
    client.clear();
  }
});
