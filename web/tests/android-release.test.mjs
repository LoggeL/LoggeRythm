import assert from "node:assert/strict";
import test from "node:test";
import { fetchLatestApk } from "../src/lib/androidRelease.ts";

const apk = {
  name: "test.apk",
  size: 1024,
  browser_download_url: "https://github.com/LoggeL/LoggeRythm/releases/download/v1/test.apk",
};
const fixture = { tag_name: "v1", assets: [{ name: "test.txt" }, apk] };
const lookup = () => fetchLatestApk(new AbortController());

test("the Android download retries after an outage with a fresh request", async (t) => {
  const request = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  await assert.rejects(lookup(), (error) =>
    error.cause.message.includes("503") && !error.message.includes("503"));
  request.mock.mockImplementation(async () => Response.json(fixture));
  assert.deepEqual(await lookup(), { version: "1", url: apk.browser_download_url, sizeBytes: 1024 });
});

test("the timeout also covers a stalled response body", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let reading = false;
  t.mock.method(globalThis, "fetch", async (_, { signal }) => ({
    ok: true,
    json: () => new Promise((_, reject) => {
      reading = true;
      signal.addEventListener("abort", () => reject(signal.reason));
    }),
  }));
  const result = lookup();
  await Promise.resolve();
  assert.equal(reading, true);
  t.mock.timers.tick(8_000);
  await assert.rejects(result, /nicht rechtzeitig/);
});

test("leaving the profile aborts the lookup and preserves the cancellation reason", async (t) => {
  const request = t.mock.method(globalThis, "fetch", (_, { signal }) =>
    new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))));
  const controller = new AbortController();
  const pending = fetchLatestApk(controller);
  const reason = new Error("Left profile");
  controller.abort(reason);
  await assert.rejects(pending, (error) => error === reason);
  await assert.rejects(fetchLatestApk(controller), (error) => error === reason);
  assert.equal(request.mock.callCount(), 1);
});

test("a missing or ambiguous release does not produce a download link", async (t) => {
  const request = t.mock.method(globalThis, "fetch");
  for (const assets of [[], [null], [apk, apk], [{ ...apk, size: 0 }], [{ ...apk, browser_download_url: "" }]]) {
    request.mock.mockImplementation(async () => Response.json({ ...fixture, assets }));
    await assert.rejects(lookup(), /APK|Download-Link/);
  }
});
