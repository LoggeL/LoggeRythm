import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { resolveSourceImports } from "./support/resolve.mjs";

const resolver = resolveSourceImports();
const { nextTrackPreloadOptions, preloadReason } = await import("../src/lib/nextTrackPreload.ts");
const { isPersistedQueryKey, shouldRemoveQueryForUserChange } = await import("../src/lib/queryPersistence.ts");
resolver.deregister();
const target = { userId: 7, trackId: "123", quality: "high" };

test("preload is optional, coalesced and scoped to account, track and requested quality", async (t) => {
  const client = new QueryClient();
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    requests.push([init.method, url]);
    return new Response(null, { status: 204 });
  });
  const idle = new QueryObserver(client, nextTrackPreloadOptions(null));
  const unsubscribe = idle.subscribe(() => {});
  t.after(() => { unsubscribe(); client.clear(); });
  assert.equal(requests.length, 0);
  const options = nextTrackPreloadOptions(target);
  assert.equal(isPersistedQueryKey(options.queryKey), false);
  assert.equal(shouldRemoveQueryForUserChange(options.queryKey), true);
  const preload = (changes = {}) => client.fetchQuery(nextTrackPreloadOptions({ ...target, ...changes }));
  assert.deepEqual(await Promise.all([preload(), preload()]), ["123", "123"]);
  await preload();
  assert.deepEqual(requests, [["POST", "/api/tracks/123/preload?quality=high"]]);
  await preload({ quality: "saver" });
  await preload({ userId: 8 });
  await preload({ trackId: "456" });
  assert.deepEqual(requests.slice(1).map(([, url]) => url), [
    "/api/tracks/123/preload?quality=saver", "/api/tracks/123/preload?quality=high", "/api/tracks/456/preload?quality=high",
  ]);
});

test("one transient failure recovers after a single delayed attempt", async (t) => {
  const client = new QueryClient();
  t.after(() => client.clear());
  let attempts = 0;
  t.mock.method(globalThis, "fetch", async () => {
    if (++attempts === 1) throw new TypeError("Failed to fetch");
    return new Response(null, { status: 204 });
  });
  const options = nextTrackPreloadOptions(target);
  assert.equal(options.retryDelay, 3_000);
  assert.equal(await client.fetchQuery({ ...options, retryDelay: 0 }), "123");
  assert.equal(attempts, 2);
  assert.equal(client.getQueryState(options.queryKey).error, null);
});

test("replacing a queue cancels an obsolete retry without aborting the in-flight server job", async (t) => {
  const client = new QueryClient();
  const calls = [];
  let release;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push(url);
    if (url.includes("123")) {
      await new Promise((resolve) => { release = resolve; });
      assert.equal(init.signal.aborted, false);
      return Response.json({ detail: "Offline" }, { status: 500 });
    }
    return new Response(null, { status: 204 });
  });
  const first = { ...nextTrackPreloadOptions(target), retryDelay: 0 };
  const observer = new QueryObserver(client, first);
  const unsubscribe = observer.subscribe(() => {});
  t.after(() => { unsubscribe(); client.clear(); });
  const pending = observer.getCurrentQuery().promise;
  observer.setOptions(nextTrackPreloadOptions({ ...target, trackId: "456" }));
  release();
  await assert.rejects(pending, /Offline/);
  await observer.getCurrentQuery().promise;
  assert.equal(observer.getCurrentResult().data, "456");
  assert.equal(observer.getCurrentResult().error, null);
  assert.deepEqual(calls, ["/api/tracks/123/preload?quality=high", "/api/tracks/456/preload?quality=high"]);
});

for (const [status, count, reason] of [
  [500, 2, "Serverfehler (HTTP 500)"],
  [404, 1, "Titel nicht verfügbar"],
  [429, 1, "Anfragelimit erreicht"],
]) {
  test(`preload ${status} stops after ${count} attempt(s) even across pause and resume`, async (t) => {
    const client = new QueryClient();
    let attempts = 0;
    t.mock.method(globalThis, "fetch", async () => {
      attempts++;
      return Response.json({ detail: "internal transport diagnostics" }, {
        status, headers: status === 429 ? { "Retry-After": "120" } : {},
      });
    });
    const options = { ...nextTrackPreloadOptions(target), retryDelay: 0 };
    await assert.rejects(client.fetchQuery(options), (error) => preloadReason(error) === reason);
    const observer = new QueryObserver(client, options);
    const unsubscribe = observer.subscribe(() => {});
    t.after(() => { unsubscribe(); client.clear(); });
    observer.setOptions(nextTrackPreloadOptions(null));
    assert.equal(observer.getCurrentResult().error, null);
    observer.setOptions(options);
    assert.equal(attempts, count);
    assert.equal(observer.getCurrentResult().isFetching, false);
    if (status === 429) {
      const after = Date.now() + 60_000;
      t.mock.method(Date, "now", () => after);
      assert.equal(options.enabled(observer.getCurrentQuery()), false);
    }
  });
}
