import assert from "node:assert/strict";
import test from "node:test";
import { resolveSourceImports } from "./support/resolve.mjs";

const resolver = resolveSourceImports();
const { api, ApiError, parseRetryAfterHeader, parseRetryAfterBody } = await import("../src/lib/api.ts");
const { userMessage } = await import("../src/lib/userMessage.ts");
resolver.deregister();

test("JSON endpoints reject HTML and malformed success responses", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response("<html>Bad gateway</html>", { headers: { "content-type": "text/html" } }));
  await assert.rejects(api.me(), /JSON erwartet/);
  globalThis.fetch.mock.mockImplementation(async () => new Response("{", { headers: { "content-type": "application/json" } }));
  await assert.rejects(api.me(), /ungültige oder leere JSON/);
});

test("invalid provider flags do not advertise unavailable sign-in methods", async (t) => {
  const replies = [
    { google: "false", passkey: false }, { google: false, passkey: 1 }, { google: true },
    [], null, { google: true, passkey: false, more: true },
  ];
  t.mock.method(globalThis, "fetch", async () => Response.json(replies.shift()));
  while (replies.length > 1) {
    const raw = replies[0];
    await assert.rejects(api.authProviders(), (err) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 200);
      assert.deepEqual(err.body, raw);
      assert.match(err.message, /\/auth\/providers/);
      assert.doesNotMatch(userMessage(err), /\/auth\/providers|\[object|\{/);
      return true;
    });
  }
  assert.deepEqual(await api.authProviders(), { google: true, passkey: false });
});

test("HTTP failures retain status and server detail", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ detail: "Session expired" }, { status: 401 }));
  await assert.rejects(api.me(), (error) => error instanceof ApiError && error.status === 401 && error.message.includes("Session expired"));
});

test("the interface names the cause without the request path, the message keeps it for logs", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ detail: "Der Dienst antwortet nicht." }, { status: 503 }));
  await assert.rejects(api.me(), (error) => {
    assert.match(error.message, /^API \/\S+: Der Dienst antwortet nicht\.$/);
    assert.equal(userMessage(error), "Der Dienst antwortet nicht.");
    return true;
  });
  assert.equal(userMessage(new Error("Mikrofon gesperrt")), "Mikrofon gesperrt");
  assert.equal(userMessage("abgebrochen"), "abgebrochen");
});

test("transport diagnostics stay available for logs without appearing in player or catalog messages", async (t) => {
  const raw = "Deezer error: HTTPSConnectionPool(host='api.deezer.com', port=443): Read timed out. (read timeout=8.0)";
  t.mock.method(globalThis, "fetch", async () => Response.json({ detail: raw }, { status: 500 }));
  await assert.rejects(api.me(), (error) => {
    assert.ok(error.message.includes(raw));
    assert.equal(error.body.detail, raw);
    assert.equal(userMessage(error), "Deezer hat nicht rechtzeitig geantwortet.");
    return true;
  });
  assert.equal(userMessage(new TypeError("Failed to fetch")), "Keine Verbindung zum Server.");
  assert.equal(userMessage(new Error('{"detail":[{"input":"raw"}]}')), "Der Server konnte die Anfrage nicht verarbeiten.");
});

test("proxy HTML error pages become a short message and keep the page on body", async (t) => {
  const page = "<!DOCTYPE html>\n<html><head><title>logge.top | 502: Bad gateway</title></head><body>…</body></html>";
  for (const headers of [{ "content-type": "text/html; charset=UTF-8" }, {}]) {
    t.mock.method(globalThis, "fetch", async () => new Response(page, { status: 502, headers }));
    await assert.rejects(api.me(), (error) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.status, 502);
      assert.equal(error.message, "API /auth/me: HTTP 502 – der Server antwortete mit einer HTML-Fehlerseite statt einer API-Antwort.");
      assert.equal(error.body, page);
      return true;
    });
    globalThis.fetch.mock.restore();
  }
});

test("successful JSON and bodyless mutations still work", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ id: "1" }));
  assert.deepEqual(await api.me(), { id: "1" });
  globalThis.fetch.mock.mockImplementation(async () => new Response(null, { status: 204 }));
  assert.equal(await api.logout(), undefined);
});

test("admin ARL is sent only in the same-origin PUT body and a redirect cannot forward it", async (t) => {
  const arl = "fixture-secret".repeat(4);
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "/api/admin/settings/deezer");
    assert.equal(options.method, "PUT");
    assert.equal(options.redirect, "error");
    assert.equal(options.cache, "no-store");
    assert.equal(options.headers.get("content-type"), "application/json");
    assert.deepEqual(JSON.parse(options.body), { arl });
    return new Response(null, { status: 204 });
  });
  assert.equal(await api.adminSetDeezerArl(arl), undefined);
  globalThis.fetch.mock.mockImplementation(async () => Response.json({ ok: true }));
  await assert.rejects(api.adminSetDeezerArl(arl), /Unerwartete Antwort/);
});

test("the lyrics client distinguishes opening, polling and retrying an unchanged track", async (t) => {
  const pending = { lines: null, synced: false, transcription: { state: "queued", position: 2 } };
  const old = { lines: [{ t: 1, text: "Text" }], synced: true, source: "groq-word-v4", ai_generated: true };
  const payloads = [pending, { ...old, transcription: { state: "processing", stage: "separating", stage_percent: 36 } },
    { ...old, transcription: { state: "failed", message: "Bitte erneut versuchen." } }];
  const seen = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    assert.equal(init.headers.get("prefer"), "respond-async");
    assert.equal(init.cache, "no-store");
    seen.push(init.headers.get("x-lyrics-action"));
    return Response.json(payloads[seen.length - 1]);
  });
  for (const action of [undefined, "poll", "retry"]) {
    const response = await api.lyrics("A", "B", "1", "ai", { action });
    assert.deepEqual(response, payloads[seen.length - 1]);
  }
  assert.deepEqual(seen, [null, "poll", "retry"]);
});

test("unknown job states and malformed word times do not enter the lyric cache", async (t) => {
  let body;
  t.mock.method(globalThis, "fetch", async () => Response.json(body));
  for (const transcription of [{ state: "processing", stage: "done" }, { state: "failed", message: " " },
    { state: "processing", stage: "separating", stage_percent: 101 },
    { state: "processing", stage: "separating", stage_percent: 0.1 },
    { state: "processing", stage: "preparing", stage_percent: 40 },
    { state: "queued", position: 0 }, { state: "unknown" }, null]) {
    body = { lines: null, synced: false, transcription };
    await assert.rejects(api.lyrics("A", "B", "1", "ai"), /Status/);
  }
  body = { lines: [{ t: 2, text: "Test", words: [{ t: 2, end: 1, text: "Test" }] }], synced: true };
  await assert.rejects(api.lyrics("A", "B", "1", "words"), /Songtextzeilen/);
});

test("stalled connections time out and abort the network request", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let signal;
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    signal = options.signal;
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  });
  const request = api.me();
  const rejection = assert.rejects(request, /Zeitüberschreitung nach 30 Sekunden/);
  t.mock.timers.tick(30_000);
  await rejection;
  assert.equal(signal.aborted, true);
});

test("deadline covers a stalled response body after headers arrive", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let bodyStarted;
  const started = new Promise((resolve) => { bodyStarted = resolve; });
  t.mock.method(globalThis, "fetch", async (_url, { signal }) => ({
    text: () => {
      bodyStarted();
      return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    },
  }));
  const rejection = assert.rejects(api.me(), /Zeitüberschreitung/);
  await started;
  t.mock.timers.tick(30_000);
  await rejection;
});

test("the shorter search timeout aborts stalled bodies across all search types", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const signals = [];
  t.mock.method(globalThis, "fetch", async (_url, { signal }) => ({
    text: () => new Promise((_resolve, reject) => {
      signals.push(signal);
      signal.addEventListener("abort", () => reject(signal.reason));
    }),
  }));
  const deadlines = [api.search("a", "track"), api.search("a", "album"), api.searchArtists("a"),
    api.searchPlaylists("a"), api.searchUsers("a")].map((request) =>
    assert.rejects(request, /Zeitüberschreitung nach 10 Sekunden/));
  await new Promise(setImmediate);
  assert.equal(signals.length, 5);
  t.mock.timers.tick(9_999);
  assert.ok(signals.every((signal) => !signal.aborted));
  t.mock.timers.tick(1);
  await Promise.all(deadlines);
  assert.ok(signals.every((signal) => signal.aborted));
});

test("search cancellation reaches fetch and is not converted to a network failure", async (t) => {
  const controller = new AbortController();
  t.mock.method(globalThis, "fetch", async (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason));
  }));
  const rejection = assert.rejects(api.search("old query", "track", controller.signal), { name: "AbortError" });
  controller.abort();
  await rejection;
});

test("AI lyrics ask for background processing and bound the HTTP request", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let requestedUrl;
  t.mock.method(globalThis, "fetch", async (url, { signal, headers }) => {
    requestedUrl = url;
    assert.equal(headers.get("prefer"), "respond-async");
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  });
  const rejection = assert.rejects(api.lyrics("A & B", "Song", "42", "ai"), /Zeitüberschreitung nach 30 Sekunden/);
  assert.equal(requestedUrl, "/api/lyrics?artist=A%20%26%20B&title=Song&deezer_id=42&variant=ai");
  t.mock.timers.tick(30_000);
  await rejection;
});

test("lyrics keep the 429 deadline and show the cause without the query string", async (t) => {
  const detail = "Groq hat das Limit für Transkriptionen erreicht.";
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ detail }, { status: 429, headers: { "Retry-After": "864" } }),
  );
  const before = Date.now();
  for (const variant of [undefined, "ai", "words"]) {
    await assert.rejects(api.lyrics("Juul Exler", "ABYSS", "2557076122", variant), (error) => {
      assert.equal(error.status, 429);
      assert.equal(error.message, detail);
      assert.equal(error.retryAfterSec, 864);
      assert.ok(error.retryAfterAt >= before + 864000);
      return true;
    });
  }
});

test("lyrics distinguish provider misses and instrumentals from empty responses", async (t) => {
  let response;
  t.mock.method(globalThis, "fetch", async () => response);
  const lookup = (variant) => api.lyrics("Artist", "Title", "42", variant);
  response = new Response(null, { status: 204 });
  await assert.rejects(lookup(), /leer/);
  response = new Response("", { headers: { "Content-Type": "application/json" } });
  await assert.rejects(lookup(), /leere JSON/);
  for (const payload of [null, {}, { synced: true, lines: [] },
    { synced: false, lines: [{ t: 0, text: " " }] }, { synced: false, ai_generated: true, lines: null }]) {
    response = Response.json(payload);
    await assert.rejects(lookup(), ApiError);
  }
  const missing = { synced: false, lines: null, source: null, ai_generated: false };
  const instrumental = { synced: false, lines: [], instrumental: true };
  for (const valid of [missing, instrumental, { synced: true, lines: [{ t: 0, text: "" }, { t: 1, text: "Hi" }] }]) {
    response = Response.json(valid);
    assert.deepEqual(await lookup(), valid);
  }
  response = Response.json(missing);
  await assert.rejects(lookup("ai"), ApiError);
});

test("cold discovery survives the ordinary deadline and still aborts stalled requests", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const signals = [];
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, { signal, cache }) => {
    signals.push(signal);
    requests.push({ url, cache });
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  });
  const pending = [
    api.homeMixes(),
    api.becauseYouListened(),
    api.homeChartsCollections(),
    api.releaseRadar(true),
    api.homeMood("chill"),
    api.radio("66609426"),
  ].map((request) => assert.rejects(request, /Zeitüberschreitung nach 90 Sekunden/));
  t.mock.timers.tick(35_000);
  assert.equal(signals.length, 6);
  assert.equal(signals.every((signal) => !signal.aborted), true);
  assert.equal(requests[3].url, "/api/home/release-radar?refresh=true");
  assert.equal(requests[3].cache, "no-store");
  t.mock.timers.tick(55_000);
  await Promise.all(pending);
  assert.equal(signals.every((signal) => signal.aborted), true);
});

test("HTTP 429 parses Retry-After headers (delta-seconds and HTTP-date) and JSON fallback onto ApiError", async (t) => {
  const fixedNow = Date.UTC(2026, 10, 27, 12, 0, 0);
  assert.equal(parseRetryAfterHeader("7", fixedNow), 7);
  assert.equal(parseRetryAfterHeader("180", fixedNow), 180);
  assert.equal(parseRetryAfterHeader("2.2", fixedNow), 3);
  assert.equal(parseRetryAfterHeader("0", fixedNow), 0);
  assert.equal(parseRetryAfterHeader("Fri, 27 Nov 2026 12:00:12 GMT", fixedNow), 12);
  assert.equal(parseRetryAfterHeader("Fri, 27 Nov 2026 12:02:00 GMT", fixedNow), 120);
  assert.equal(parseRetryAfterHeader("Fri, 27 Nov 2026 11:59:50 GMT", fixedNow), 0);
  assert.equal(parseRetryAfterHeader("not-a-date", fixedNow), null);
  assert.equal(parseRetryAfterHeader(null, fixedNow), null);
  assert.equal(parseRetryAfterBody({ retry_after: 9 }), 9);
  assert.equal(parseRetryAfterBody({ retry_after_sec: 4.1 }), 5);
  assert.equal(parseRetryAfterBody({ detail: "limit" }), null);

  t.mock.method(globalThis, "fetch", async () =>
    Response.json(
      { detail: "Deezer rate limit reached. Retry after 8s." },
      { status: 429, headers: { "Retry-After": "8" } },
    ),
  );
  await assert.rejects(api.search("Queen", "track"), (error) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 429);
    assert.equal(error.retryAfterSec, 8);
    assert.equal(typeof error.retryAfterAt, "number");
    assert.ok(error.retryAfterAt > Date.now());
    assert.match(error.message, /Retry after 8s/);
    return true;
  });

  globalThis.fetch.mock.mockImplementation(async () =>
    Response.json({ detail: "Quota exceeded", retry_after: 5 }, { status: 429 }),
  );
  await assert.rejects(api.searchArtists("Queen"), (error) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 429);
    assert.equal(error.retryAfterSec, 5);
    return true;
  });
});

test("bad charts and incomplete catalogs cannot be cached as successful pages", async (t) => {
  const valid = { state: "loading", missing: [], items: null, error: null, updated_at: null, completed: 0, total: 3 };
  const brokenChart = { tracks: {}, artists: [], albums: [] };
  const data = [brokenChart, { state: "ready" }, valid, { ...valid, state: "ready" },
    { ...valid, state: "ready", items: [{ id: "1", title: "Test" }] }];
  t.mock.method(globalThis, "fetch", async () => Response.json(data.shift()));
  await assert.rejects(api.genreChart("1"), (err) => err instanceof ApiError && err.status === 200 && err.body.tracks !== undefined);
  await assert.rejects(api.releasesState(), /Katalogstatus/);
  assert.deepEqual(await api.releasesState(), valid);
  await assert.rejects(api.releasesState(), /Katalogstatus/);
  await assert.rejects(api.radarState(), /Release-Radar/);
});

test("track detail and play-count requests forward AbortSignal", async (t) => {
  const trackAbort = new AbortController();
  const playsAbort = new AbortController();
  t.mock.method(globalThis, "fetch", async (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  }));
  const trackRejection = assert.rejects(api.track("42", trackAbort.signal), { name: "AbortError" });
  const playsRejection = assert.rejects(
    api.trackPlays([{ id: "42", artist: "Queen", title: "Bohemian" }], playsAbort.signal),
    { name: "AbortError" },
  );
  trackAbort.abort();
  playsAbort.abort();
  await Promise.all([trackRejection, playsRejection]);
});
