import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { beforeEach } from "node:test";
import vm from "node:vm";
import { resolveSourceImports } from "./support/resolve.mjs";

const resolver = resolveSourceImports();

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
    console,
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
const STREAM = `${ORIGIN}/api/tracks/77/stream`;
const SONG = Uint8Array.from({ length: 1000 }, (_, index) => index % 251);

/** Requests `range` from a downloaded song of 1000 bytes; the network is off. */
async function downloadedRange(range, headers = { "content-type": "audio/mpeg" }) {
  const sw = bootServiceWorker({ fetchImpl: async () => { throw new Error("must not reach the network"); } });
  await (await sw.caches.open("sf-audio")).put(STREAM, new Response(SONG, { headers }));
  return sw.dispatchFetch(new Request(STREAM, { headers: { range } }));
}

test("sw.js answers the ranges browsers ask for with exactly those bytes", async () => {
  const cases = {
    "bytes=0-1": [0, 1], // Safari's first request decides whether it plays at all
    "bytes=0-": [0, 999],
    "bytes=990-": [990, 999],
    "bytes=990-5000": [990, 999],
    "bytes=-10": [990, 999],
    "bytes=-5000": [0, 999],
  };
  for (const [range, [start, end]] of Object.entries(cases)) {
    const response = await downloadedRange(range);
    assert.equal(response.status, 206, range);
    assert.equal(response.headers.get("content-range"), `bytes ${start}-${end}/1000`, range);
    assert.equal(response.headers.get("content-length"), String(end - start + 1), range);
    assert.equal(response.headers.get("content-type"), "audio/mpeg", range);
    assert.equal(response.headers.get("accept-ranges"), "bytes", range);
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), SONG.slice(start, end + 1), range);
  }
});

test("sw.js rejects malformed and unsatisfiable ranges instead of sending the whole song", async () => {
  for (const range of ["bytes=5-2", "bytes=1000-", "bytes=-0", "bytes=-", "bytes=a-b", "bytes=1-2x", "seconds=0-1", "nonsense"]) {
    const response = await downloadedRange(range);
    assert.equal(response.status, 416, range);
    assert.equal(response.headers.get("content-range"), "bytes */1000", range);
    assert.equal((await response.arrayBuffer()).byteLength, 0, range);
  }
});

test("sw.js names a download without an audio format instead of guessing one", async () => {
  const response = await downloadedRange("bytes=0-1", {});
  assert.equal(response.status, 500);
  assert.match((await response.json()).detail, /keine Angabe zum Audioformat/);
});

test("sw.js does not read the whole song for a small range", async () => {
  const read = [];
  const part = (from, to) => ({
    size: to - from,
    slice: (start, end) => { read.push(end - start); return new Blob([SONG.slice(from + start, from + end)]); },
  });
  const stored = {
    headers: new Headers({ "content-type": "audio/mpeg" }),
    clone: () => stored,
    blob: async () => part(0, 1000),
    arrayBuffer: () => { throw new Error("read the whole song into memory"); },
  };
  const sw = bootServiceWorker({ fetchImpl: async () => { throw new Error("must not reach the network"); } });
  await (await sw.caches.open("sf-audio")).put(STREAM, stored);
  const response = await sw.dispatchFetch(new Request(STREAM, { headers: { range: "bytes=500-599" } }));
  assert.equal((await response.arrayBuffer()).byteLength, 100);
  assert.deepEqual(read, [100]);
});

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

test("the app icons are available offline under their exact versioned URLs", async () => {
  const icons = { "/icon.png?icon.next.png": "image/png", "/favicon.ico?favicon.next.ico": "image/x-icon" };
  const sw = bootServiceWorker({
    fetchImpl: async (req) => {
      const { pathname, search } = new URL(req.url);
      if (pathname === "/") {
        const links = Object.keys(icons).map((href) => '<link rel="icon" href="' + href + '">').join("");
        return new Response(anonymousShell("app") + links, { headers: { "content-type": "text/html" } });
      }
      const type = icons[pathname + search];
      if (type) return new Response(pathname, { headers: { "content-type": type } });
      return publicShellAsset(req, "app");
    },
  });
  await sw.lifecycle("install");
  const urls = await stored(sw, "sf-v4-static");
  for (const icon of Object.keys(icons)) assert.ok(urls.includes(ORIGIN + icon));
});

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

/** A site whose build can be exchanged: every file is served as long as it is deployed. */
function deployments() {
  const site = { online: true, files: {}, asked: [] };
  site.deploy = (version, scripts) => {
    site.files = { "/": anonymousShell(version), "/Logo.svg": "logo", "/_next/static/font.woff2": "font", "/_next/static/chunks/base.css": "css" };
    for (const [name, source] of Object.entries(scripts)) site.files[`/_next/static/chunks/${name}`] = source;
  };
  site.fetchImpl = async (req) => {
    if (!site.online) throw new TypeError("Failed to fetch");
    const path = new URL(req.url).pathname;
    site.asked.push(path);
    if (!(path in site.files)) return new Response(null, { status: 404 });
    const type = { "/": "text/html", svg: "image/svg+xml", woff2: "font/woff2", css: "text/css", js: "text/javascript" }[path === "/" ? "/" : path.split(".").pop()];
    return new Response(site.files[path], { headers: { "content-type": type } });
  };
  return site;
}
const chunk = (name) => new Request(`${ORIGIN}/_next/static/chunks/${name}`);
const storedChunks = async (sw) => (await stored(sw, "sf-v4-static")).filter((url) => url.endsWith(".js")).map((url) => url.split("/").pop()).sort();

test("the offline start includes every file its scripts load on demand", async () => {
  const site = deployments();
  site.deploy("app", {
    "app.js": 'e.v(t=>Promise.all(["static/chunks/player.js","static/chunks/player.css"].map(t=>e.l(t))))',
    "player.js": 'Promise.all(["static/chunks/scenes.js"].map(t=>e.l(t)))',
    "player.css": "css",
    "scenes.js": "scenes",
  });
  const sw = bootServiceWorker({ fetchImpl: site.fetchImpl });
  await sw.lifecycle("install");
  site.online = false;
  for (const name of ["player.js", "player.css", "scenes.js"]) {
    assert.equal(await (await sw.dispatchFetch(chunk(name))).text(), site.files[`/_next/static/chunks/${name}`]);
  }
});

test("a missing on-demand file fails the installation and names itself", async () => {
  const site = deployments();
  site.deploy("app", { "app.js": '["static/chunks/gone.js"]' });
  const sw = bootServiceWorker({ fetchImpl: site.fetchImpl });
  await assert.rejects(sw.lifecycle("install"), /gone\.js \(HTTP 404\)/);
});

test("installing a build removes the files of the build before the previous one", async () => {
  const site = deployments();
  site.deploy("v1", { "v1.js": "", "page1.js": "", "shared.js": "" });
  const sw = bootServiceWorker({ fetchImpl: site.fetchImpl });
  await sw.lifecycle("install");
  await sw.dispatchFetch(chunk("page1.js"));
  await sw.dispatchFetch(chunk("shared.js"));

  site.deploy("v2", { "v2.js": '["static/chunks/shared.js"]', "shared.js": "", "page2.js": "" });
  await sw.lifecycle("install");
  await sw.prepare(); // a download rechecks the same build: nothing may move on
  await sw.prepare();
  assert.deepEqual(await storedChunks(sw), ["page1.js", "shared.js", "v1.js", "v2.js"], "tabs of v1 may still be open");

  site.deploy("broken", { "broken.js": '["static/chunks/gone.js"]' });
  assert.equal((await sw.prepare()).ready, false);
  assert.ok((await storedChunks(sw)).includes("v1.js"), "a failed installation removes nothing");

  site.deploy("v3", { "v3.js": '["static/chunks/shared.js"]', "shared.js": "" });
  assert.equal((await sw.prepare()).ready, true);
  const left = await storedChunks(sw);
  assert.ok(["shared.js", "v2.js", "v3.js"].every((name) => left.includes(name)), left.join());
  assert.ok(!left.includes("v1.js") && !left.includes("page1.js"), left.join());
  site.online = false;
  assert.equal(await (await sw.dispatchFetch(navReq("/"))).text(), anonymousShell("v3"));
});

test("a deploy without a new worker still moves the offline copy along, once", async () => {
  const site = deployments();
  site.deploy("v1", { "v1.js": "", "page1.js": "" });
  const sw = bootServiceWorker({ fetchImpl: site.fetchImpl });
  await sw.lifecycle("install");
  await sw.dispatchFetch(chunk("page1.js"));
  site.deploy("v2", { "v2.js": "" });
  await sw.dispatchFetch(chunk("v2.js"));
  site.asked.length = 0;
  await sw.dispatchFetch(chunk("v2.js"));
  assert.deepEqual(site.asked, [], "a stored file asks nothing");
  site.online = false;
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

  // A thumbnail shows the cover first, then its colours are read from the pixels.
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

test("uploaded covers stay visible offline only for image requests of the downloaded version", async () => {
  const asked = [];
  const sw = bootServiceWorker({ fetchImpl: async (req) => {
    asked.push(req.url);
    return new Response("live");
  } });
  const url = "https://music.example/api/playlists/77/cover?v=1";
  await (await sw.caches.open("sf-img")).put(url, new Response("saved"));
  const image = (src) => ({ method: "GET", url: src, destination: "image", mode: "no-cors" });
  assert.equal(await (await sw.dispatchFetch(image(url))).text(), "saved");
  assert.equal(await sw.dispatchFetch(new Request(url)), null);
  const other = url.replace("v=1", "v=2");
  assert.equal(await (await sw.dispatchFetch(image(other))).text(), "live");
  assert.deepEqual(asked, [other]);
  assert.deepEqual(await stored(sw, "sf-covers"), []);
});
