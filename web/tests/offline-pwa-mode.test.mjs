import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import test, { beforeEach } from "node:test";
import vm from "node:vm";

const resolver = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      return nextResolve(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
    }
    return nextResolve(specifier, context);
  },
});

const saved = new Map();
globalThis.window = {
  localStorage: {
    getItem: (key) => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
    removeItem: (key) => saved.delete(key),
  },
};

const {
  DOWNLOADS_STORAGE_KEY,
  assertDownloadEntries,
  hasOfflineDownloadsSnapshot,
} = await import("../src/lib/offlineDownloads.ts");
resolver.deregister();

const swSource = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");

function bootServiceWorker({ fetchImpl }) {
  const cacheMap = new Map();
  const getStore = (name) => {
    if (!cacheMap.has(name)) cacheMap.set(name, new Map());
    const store = cacheMap.get(name);
    const keyOf = (req) => (typeof req === "string" ? req : req.url);
    return {
      async match(req) {
        const hit = store.get(keyOf(req));
        return hit ? hit.clone() : undefined;
      },
      async put(req, res) {
        store.delete(keyOf(req)); // a replaced entry moves to the end, as in the browser
        store.set(keyOf(req), res.clone());
      },
      async keys() {
        return [...store.keys()].map((url) => ({ url }));
      },
      async delete(req) {
        return store.delete(keyOf(req));
      },
      _store: store,
    };
  };

  const listeners = new Map();
  const self = {
    location: { origin: "https://music.example" },
    skipWaiting() {},
    clients: { async claim() {} },
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
  };
  const caches = {
    async open(name) {
      return getStore(name);
    },
    async keys() {
      return [...cacheMap.keys()];
    },
    async delete(name) {
      return cacheMap.delete(name);
    },
  };

  const sandbox = {
    self,
    caches,
    fetch: fetchImpl,
    URL,
    Response,
    Request,
    Headers,
    Uint8Array,
    ArrayBuffer,
  };
  vm.runInNewContext(swSource, sandbox, { filename: "public/sw.js" });

  async function dispatchFetch(request) {
    let responsePromise = null;
    const background = [];
    const event = {
      request,
      respondWith(promise) {
        responsePromise = promise;
      },
      waitUntil(promise) {
        background.push(promise);
      },
    };
    listeners.get("fetch")(event);
    const response = responsePromise ? await responsePromise : null;
    await Promise.all(background);
    return response;
  }

  async function lifecycle(type, fields = {}) {
    const pending = [];
    listeners.get(type)({ ...fields, waitUntil(task) { pending.push(task); } });
    await Promise.all(pending);
  }

  async function prepare() {
    let response;
    await lifecycle("message", {
      data: "prepare-offline-shell",
      ports: [{ postMessage(value) { response = value; } }],
    });
    return response;
  }

  return { caches, cacheMap, dispatchFetch, lifecycle, prepare };
}

beforeEach(() => {
  saved.clear();
});

test("assertDownloadEntries accepts v2 snapshots with kind/cover/tracks and rejects malformed entries", () => {
  const valid = {
    liked: {
      name: "Gelikte Titel",
      total: 1,
      kind: "liked",
      cover: "https://cdn.example/c.jpg",
      trackIds: ["101"],
      tracks: [
        {
          id: "101",
          title: "Signal",
          artist: "Logge",
          album: "Ink",
          cover: "https://cdn.example/c.jpg",
          duration_sec: 195,
        },
      ],
    },
  };
  assert.doesNotThrow(() => assertDownloadEntries(valid));

  assert.throws(
    () => assertDownloadEntries({ bad: { name: "X", total: 1, kind: "podcast" } }),
    /sf_downloads/,
  );
  assert.throws(
    () => assertDownloadEntries({ bad: { name: "X", total: 1, tracks: [{ id: "" }] } }),
    /sf_downloads/,
  );
});

test("hasOfflineDownloadsSnapshot reports local availability and fails loud on corrupt storage", () => {
  assert.equal(hasOfflineDownloadsSnapshot(), false);
  saved.set(DOWNLOADS_STORAGE_KEY, JSON.stringify({}));
  assert.equal(hasOfflineDownloadsSnapshot(), false);
  saved.set(
    DOWNLOADS_STORAGE_KEY,
    JSON.stringify({ "album:5": { name: "Discovery", total: 14, kind: "album", trackIds: ["1"] } }),
  );
  assert.equal(hasOfflineDownloadsSnapshot(), true);

  saved.set(DOWNLOADS_STORAGE_KEY, "{not-json");
  assert.throws(() => hasOfflineDownloadsSnapshot(), SyntaxError);
  saved.set(DOWNLOADS_STORAGE_KEY, JSON.stringify({ broken: { name: "X", total: -2 } }));
  assert.throws(() => hasOfflineDownloadsSnapshot(), /sf_downloads/);
});

test("sw.js rangeFrom preserves original Content-Type (e.g. audio/flac) for 200, 206, and 416 responses", async () => {
  const sw = bootServiceWorker({
    fetchImpl: async () => {
      throw new Error("should serve cached audio without hitting network");
    },
  });
  const audioCache = await sw.caches.open("sf-audio");
  const payload = new Uint8Array([0x66, 0x4c, 0x61, 0x43, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06]);
  await audioCache.put(
    "https://music.example/api/tracks/77/stream",
    new Response(payload, { status: 200, headers: { "content-type": "audio/flac" } }),
  );

  // Full 200 response preserves audio/flac.
  const fullRes = await sw.dispatchFetch(
    new Request("https://music.example/api/tracks/77/stream", { method: "GET" }),
  );
  assert.equal(fullRes.status, 200);
  assert.equal(fullRes.headers.get("content-type"), "audio/flac");
  assert.equal(fullRes.headers.get("content-length"), "10");

  // Partial 206 Range response preserves audio/flac and byte slice.
  const rangeRes = await sw.dispatchFetch(
    new Request("https://music.example/api/tracks/77/stream", {
      method: "GET",
      headers: { range: "bytes=0-3" },
    }),
  );
  assert.equal(rangeRes.status, 206);
  assert.equal(rangeRes.headers.get("content-type"), "audio/flac");
  assert.equal(rangeRes.headers.get("content-range"), "bytes 0-3/10");
  assert.deepEqual(new Uint8Array(await rangeRes.arrayBuffer()), new Uint8Array([0x66, 0x4c, 0x61, 0x43]));

  // Out-of-bounds range returns 416.
  const oobRes = await sw.dispatchFetch(
    new Request("https://music.example/api/tracks/77/stream", {
      method: "GET",
      headers: { range: "bytes=99-120" },
    }),
  );
  assert.equal(oobRes.status, 416);
  assert.equal(oobRes.headers.get("content-range"), "bytes */10");
});

const ORIGIN = "https://music.example";
const navReq = (path) => ({
  url: ORIGIN + path,
  method: "GET",
  mode: "navigate",
  headers: new Headers(),
});
const anonymousShell = (version) => `<!doctype html><html>
  <link rel="preload" href="/_next/static/font.woff2" as="font">
  <link rel="stylesheet" href="/_next/static/chunks/base.css">
  <link rel="preload" href="/Logo.svg" as="image">
  <link rel="preload" href="/api/auth/me" as="fetch">
  <script src="/_next/static/chunks/${version}.js" async></script>
  <script src="https://other.example/example.js"></script>
</html>`;
function publicShellAsset(req, version) {
  assert.equal(req.credentials, "omit");
  assert.equal(req.redirect, "error");
  const path = new URL(req.url).pathname;
  const type = {
    "/": "text/html",
    "/Logo.svg": "image/svg+xml",
    "/_next/static/font.woff2": "font/woff2",
    "/_next/static/chunks/base.css": "text/css",
    [`/_next/static/chunks/${version}.js`]: "text/javascript",
  }[path];
  assert.ok(type, `Unexpected precache request: ${path}`);
  return new Response(path === "/" ? anonymousShell(version) : path, { headers: { "content-type": type } });
}

test("first install alone boots offline with anonymous HTML, scripts, CSS, fonts and logo", async () => {
  let online = true;
  const sw = bootServiceWorker({
    fetchImpl: async (req) => {
      if (!online) throw new TypeError("Failed to fetch");
      return publicShellAsset(req, "app");
    },
  });
  await sw.lifecycle("install");
  await sw.lifecycle("activate");
  online = false;
  assert.equal(await (await sw.dispatchFetch(navReq("/"))).text(), anonymousShell("app"));
  for (const asset of ["/_next/static/chunks/app.js", "/_next/static/chunks/base.css", "/_next/static/font.woff2", "/Logo.svg"]) {
    assert.equal(await (await sw.dispatchFetch(new Request(ORIGIN + asset))).text(), asset);
  }
});

test("signed-in navigations and private URLs never replace or enter the anonymous offline shell", async () => {
  let online = true;
  const sw = bootServiceWorker({
    fetchImpl: async (req) => {
      if (!online) throw new TypeError("Failed to fetch");
      if (req.mode === "navigate") return new Response("<html>private</html>");
      return publicShellAsset(req, "app");
    },
  });
  await sw.lifecycle("install");
  const routes = ["/", "/library", "/login?token=secret", "/party/ABC123"];
  for (const path of routes) {
    assert.equal(await (await sw.dispatchFetch(navReq(path))).text(), "<html>private</html>");
  }
  online = false;
  for (const path of [...routes, "/album/123"]) {
    assert.equal(await (await sw.dispatchFetch(navReq(path))).text(), anonymousShell("app"));
  }
  assert.equal(await sw.dispatchFetch(navReq("/api/auth/me")), null);
  assert.equal(await sw.dispatchFetch(new Request(ORIGIN + "/api/auth/me")), null);
  const cachedKeys = [...sw.cacheMap.values()].flatMap((bucket) => [...bucket.keys()]);
  assert.equal(cachedKeys.some((key) => /secret|ABC123|library/.test(key)), false);
});

test("failed asset preparation blocks readiness and preserves the previous working build", async () => {
  let version = "bad";
  const sw = bootServiceWorker({
    fetchImpl: async (req) => {
      if (req.mode === "navigate") throw new TypeError("Offline");
      if (req.url.endsWith("/bad.js")) return new Response(null, { status: 503 });
      return publicShellAsset(req, version);
    },
  });
  await assert.rejects(sw.lifecycle("install"), /bad\.js.*503/);
  await assert.rejects(sw.dispatchFetch(navReq("/")), /Startseite fehlt/);
  version = "v1";
  await sw.lifecycle("install");
  version = "bad";
  const failed = await sw.prepare();
  assert.equal(failed.ready, false);
  assert.match(failed.error, /bad\.js.*503/);
  assert.equal(await (await sw.dispatchFetch(navReq("/"))).text(), anonymousShell("v1"));
  version = "v2";
  assert.equal((await sw.prepare()).ready, true);
  assert.equal(await (await sw.dispatchFetch(navReq("/"))).text(), anonymousShell("v2"));
});

const COVER = "https://cdn.example/images/cover/abc/1000x1000-000000-80-0-0.jpg";

/** Node cannot build an opaque response; this has what the worker looks at. */
function opaqueCover() {
  const response = { type: "opaque", ok: false, status: 0, clone: () => response };
  return response;
}

/** A CDN as the browser sees it: opaque for `<img>`, readable for `crossOrigin="anonymous"`. */
function coverCdn() {
  const cdn = { online: true, asked: [] };
  cdn.fetchImpl = async (request) => {
    cdn.asked.push(request.mode);
    if (!cdn.online) throw new TypeError("Failed to fetch");
    if (request.mode === "no-cors") return opaqueCover();
    const response = { type: "cors", ok: true, status: 200, clone: () => response };
    return response;
  };
  return cdn;
}

test("sw.js never answers a CORS cover request with an opaque copy", async () => {
  const cdn = coverCdn();
  const sw = bootServiceWorker({ fetchImpl: cdn.fetchImpl });

  // A thumbnail shows the cover first, then the dot raster reads its pixels.
  assert.equal((await sw.dispatchFetch(new Request(COVER, { mode: "no-cors" }))).type, "opaque");
  assert.equal((await sw.dispatchFetch(new Request(COVER, { mode: "cors" }))).type, "cors");
  assert.deepEqual(cdn.asked, ["no-cors", "cors"]);

  // The readable copy replaces the opaque one and serves both kinds from then on.
  assert.equal((await sw.dispatchFetch(new Request(COVER, { mode: "no-cors" }))).type, "cors");
  assert.equal((await sw.dispatchFetch(new Request(COVER, { mode: "cors" }))).type, "cors");
  assert.deepEqual(cdn.asked, ["no-cors", "cors"]);
});

test("sw.js offline keeps showing a downloaded cover but reports that it cannot be read", async () => {
  const cdn = coverCdn();
  const sw = bootServiceWorker({ fetchImpl: cdn.fetchImpl });
  await (await sw.caches.open("sf-img")).put(COVER, opaqueCover());
  cdn.online = false;

  assert.equal((await sw.dispatchFetch(new Request(COVER, { mode: "no-cors" }))).type, "opaque");
  assert.equal((await sw.dispatchFetch(new Request(COVER, { mode: "cors" }))).type, "error");
});

const stored = async (sw, name) => (await (await sw.caches.open(name)).keys()).map((key) => key.url);

test("sw.js keeps browsed covers apart from downloaded ones and drops the oldest beyond 600", async () => {
  const cdn = coverCdn();
  const sw = bootServiceWorker({ fetchImpl: cdn.fetchImpl });
  const url = (n) => `https://cdn.example/images/cover/${n}/250x250.jpg`;
  for (let n = 0; n < 603; n += 1) await sw.dispatchFetch(new Request(url(n), { mode: "cors" }));

  const browsed = await stored(sw, "sf-covers");
  assert.equal(browsed.length, 600);
  assert.equal(browsed[0], url(3));
  assert.equal(browsed.at(-1), url(602));
  assert.deepEqual(await stored(sw, "sf-img"), []);
});

test("sw.js stores no opaque covers: the browser bills each at several megabytes", async () => {
  const cdn = coverCdn();
  const sw = bootServiceWorker({ fetchImpl: cdn.fetchImpl });
  await sw.dispatchFetch(new Request(COVER, { mode: "no-cors" }));
  assert.deepEqual(await stored(sw, "sf-covers"), []);
  assert.deepEqual(await stored(sw, "sf-img"), []);
});

test("sw.js asks the Deezer image CDN for a readable copy even for a plain <img>", async () => {
  const asked = [];
  const cdn = coverCdn();
  const sw = bootServiceWorker({
    fetchImpl: (request) => {
      asked.push([request.url, request.mode, request.credentials]);
      return cdn.fetchImpl(request);
    },
  });
  const url = "https://cdn-images.dzcdn.net/images/cover/abc/250x250-000000-80-0-0.jpg";
  assert.equal((await sw.dispatchFetch(new Request(url, { mode: "no-cors" }))).type, "cors");
  assert.deepEqual(asked, [[url, "cors", "omit"]]);
  assert.deepEqual(await stored(sw, "sf-covers"), [url]);
});

test("sw.js serves a downloaded cover without asking the network", async () => {
  const cdn = coverCdn();
  const sw = bootServiceWorker({ fetchImpl: cdn.fetchImpl });
  await (await sw.caches.open("sf-img")).put(COVER, opaqueCover());
  cdn.online = false;
  assert.equal((await sw.dispatchFetch(new Request(COVER, { mode: "no-cors" }))).type, "opaque");
  assert.deepEqual(cdn.asked, []);
});
