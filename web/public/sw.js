/* SpotiFrei service worker — offline-first support for downloaded music.
 *
 * Online behaviour stays fresh (network-first for navigations + API). Offline
 * support serves:
 *   - immutable Next static chunks (cache-first; content-hashed -> safe)
 *   - tracks the user explicitly DOWNLOADED (served from the sf-audio cache,
 *     with HTTP Range support preserving the original Content-Type)
 *   - cached cover images for downloaded tracks
 *   - the most recently fetched other covers, up to a fixed number
 *   - the public, anonymous start page and everything it needs to boot
 */
const VERSION = "sf-v4";
const SHELL = `${VERSION}-shell`;
const STATIC = `${VERSION}-static`;
const OUTDATED = `${self.location.origin}/outdated-static-files`; // a note in SHELL, never requested
const AUDIO = "sf-audio"; // unversioned — user downloads must persist across releases
const DOWNLOAD_COVERS = "sf-img"; // written by the app for downloads only
const BROWSED_COVERS = "sf-covers"; // written here, bounded
const BROWSED_COVERS_MAX = 600;

// The first document and most of its chunks loaded before registration. A
// client-side navigation will never cause a second document request.
self.addEventListener("install", (event) => {
  event.waitUntil(prepareOfflineShell().then(() => self.skipWaiting()));
});

// Recheck at download time: the build can change without sw.js changing, and
// a browser may have evicted a previously installed asset.
self.addEventListener("message", (event) => {
  if (event.data !== "prepare-offline-shell") return;
  const [reply] = event.ports;
  event.waitUntil(prepareOfflineShell().then(
    () => reply.postMessage({ ready: true }),
    (error) => reply.postMessage({ ready: false, error: error instanceof Error ? error.message : String(error) }),
  ));
});

async function publicResource(url, type) {
  const req = new Request(url, { credentials: "omit", cache: "no-cache", redirect: "error" });
  const res = await fetch(req);
  if (!res.ok) throw new Error(`Offline-Start: ${url} (HTTP ${res.status})`);
  const contentType = res.headers.get("content-type");
  if (!contentType || !type.test(contentType)) {
    throw new Error(`Offline-Start: Ungültiger Inhalt für ${url} (${contentType}).`);
  }
  return res;
}

const ASSET_TYPES = {
  js: /^(text|application)\/javascript\b/i,
  css: /^text\/css\b/i,
  woff2: /^(font\/woff2|application\/font-woff2)\b/i,
};
const SHELL_IMAGES = {
  "/Logo.svg": /^image\/svg\+xml\b/i,
  "/icon.png": /^image\/png\b/i,
  "/favicon.ico": /^image\/(?:x-icon|vnd\.microsoft\.icon)\b/i,
};

/** Files a script loads later, on a click: they appear in no HTML, only in the scripts. */
function lazyFiles(script) {
  return Array.from(script.matchAll(/["'](static\/chunks\/[^"'\\]+\.(?:js|css))["']/g), ([, path]) => `/_next/${path}`);
}

// One at a time: each run compares the new build with the stored one.
let preparing = Promise.resolve();
function prepareOfflineShell(options) {
  const run = () => storeOfflineShell(options);
  preparing = preparing.then(run, run);
  return preparing;
}

async function storeOfflineShell({ onlyNewBuild = false } = {}) {
  // Never cache a signed-in navigation, auth callback, search or invitation.
  const root = new URL("/", self.location.origin).href;
  const page = await publicResource(root, /^text\/html\b/i);
  if (/\b(private|no-store)\b/i.test(page.headers.get("cache-control"))) {
    throw new Error("Offline-Start: Die Startseite darf nicht gespeichert werden.");
  }
  const html = await page.clone().text();
  const shell = await caches.open(SHELL);
  const storedPage = await shell.match(root);
  const isNewBuild = !storedPage || (await storedPage.text()) !== html;
  if (onlyNewBuild && !isNewBuild) return;

  const assets = new Map();
  const add = (path) => {
    const url = new URL(path, root);
    if (url.origin !== self.location.origin || !isStatic(url)) {
      throw new Error(`Offline-Start: Unzulässiger Dateipfad ${path}.`);
    }
    const type = SHELL_IMAGES[url.pathname] ?? ASSET_TYPES[url.pathname.split(".").pop()];
    if (type) assets.set(url.href, type);
  };
  // Next emits links for the styles, font preloads and script chunks in the
  // static HTML. Workers have no DOMParser. Only accept this origin's static files.
  for (const [, path] of html.matchAll(/<(?:script|link)\b[^>]*?\s(?:src|href)=["'](\/_next\/static\/[^"']+|\/(?:Logo\.svg|icon\.png|favicon\.ico)(?:\?[^"']*)?)["']/gi)) {
    add(path.replaceAll("&amp;", "&"));
  }
  for (const suffix of [".js", ".css"]) {
    if (![...assets.keys()].some((url) => new URL(url).pathname.endsWith(suffix))) {
      throw new Error(`Offline-Start: Die Startseite enthält keine ${suffix}-Datei.`);
    }
  }

  const cache = await caches.open(STATIC);
  const failures = [];
  const done = new Set();
  // Scripts name further files, so repeat until there is nothing new.
  while (done.size < assets.size) {
    const batch = [...assets].filter(([url]) => !done.has(url));
    const results = await Promise.allSettled(batch.map(([url, type]) => storeAsset(cache, url, type)));
    batch.forEach(([url]) => done.add(url));
    for (const result of results) {
      if (result.status === "rejected") failures.push(result.reason);
      else lazyFiles(result.value).forEach(add);
    }
  }
  if (failures.length) {
    throw new AggregateError(failures, `Offline-Start fehlgeschlagen: ${failures.map(String).join(", ")}`);
  }
  // Publish only after every asset has been stored. A failed upgrade leaves
  // the previous complete shell intact.
  await shell.put(root, page);
  if (isNewBuild) await forgetOldBuilds(shell, cache, assets);
}

/** Makes sure a file is stored and returns the source of a script, "" for the rest. */
async function storeAsset(cache, url, type) {
  let res = await cache.match(url);
  if (!res || !type.test(res.headers.get("content-type"))) {
    res = await publicResource(url, type);
    await cache.put(url, res.clone());
  }
  return new URL(url).pathname.endsWith(".js") ? res.text() : "";
}

/**
 * Tabs opened before a deploy still need the files of their build, so files
 * the new build does not start with are only noted here and removed when the
 * build after it is installed.
 */
async function forgetOldBuilds(shell, cache, current) {
  const noted = await shell.match(OUTDATED);
  const outdated = noted ? await noted.json() : [];
  await Promise.all(outdated.filter((url) => !current.has(url)).map((url) => cache.delete(url)));
  const rest = (await cache.keys()).map(({ url }) => url).filter((url) => !current.has(url));
  await shell.put(OUTDATED, new Response(JSON.stringify(rest), { headers: { "Content-Type": "application/json" } }));
}

let checkingBuild = null;
/** A static file nobody had stored may belong to a new build: move the offline copy along. */
function followNewBuild() {
  checkingBuild ??= prepareOfflineShell({ onlyNewBuild: true })
    // The previous offline copy stays complete. A download checks again and shows the error.
    .catch((error) => console.error("[sw] updating the offline start failed", error))
    .finally(() => { checkingBuild = null; });
  return checkingBuild;
}

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => k.startsWith("sf-v") && !k.startsWith(VERSION))
          .map((k) => caches.delete(k)),
      );
      await self.clients.claim();
    })(),
  );
});

function isAudio(url) {
  return url.pathname.includes("/tracks/") && url.pathname.endsWith("/stream");
}
function isStatic(url) {
  return url.pathname.startsWith("/_next/static/") || Object.hasOwn(SHELL_IMAGES, url.pathname);
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }

  // Downloaded audio: serve from cache (with Range), else go to network.
  if (url.origin === self.location.origin && isAudio(url)) {
    event.respondWith(handleAudio(req, url));
    return;
  }
  // Cross-origin cover images: serve cached copies when available.
  if (url.origin !== self.location.origin) {
    if (/\.(jpg|jpeg|png|webp|gif)$/i.test(url.pathname)) {
      event.respondWith(coverImage(event, url));
    }
    return;
  }
  // Uploaded playlist covers use a versioned API image URL. A local
  // download can supply the image, never an API or navigation response.
  if (req.destination === "image" && url.pathname.startsWith("/api/")) {
    event.respondWith(downloadedImage(req));
    return;
  }
  // Immutable static assets: cache-first.
  if (isStatic(url)) {
    event.respondWith(cacheFirst(event));
    return;
  }
  // Only actual page navigations can open the offline workspace. Never serve
  // the application HTML for an unavailable API request or a download.
  if (req.mode === "navigate" && !url.pathname.startsWith("/api/")) {
    event.respondWith(networkFirstNav(req));
    return;
  }
  // Everything else (API, etc.): passthrough to the network.
});

async function downloadedImage(req) {
  const saved = await (await caches.open(DOWNLOAD_COVERS)).match(req);
  return saved ?? fetch(req);
}

async function cacheFirst(event) {
  const c = await caches.open(STATIC);
  const hit = await c.match(event.request);
  if (hit) return hit;
  const res = await fetch(event.request);
  if (res.ok) {
    await c.put(event.request, res.clone());
    event.waitUntil(followNewBuild());
  }
  return res;
}

async function coverImage(event, url) {
  const req = event.request;
  // The cache matches by URL alone. A downloaded cover may be an opaque copy,
  // which the browser rejects for a crossOrigin request (dot raster, cover
  // colours): such a request goes on to the network.
  const downloaded = await (await caches.open(DOWNLOAD_COVERS)).match(req);
  if (downloaded && (downloaded.type !== "opaque" || req.mode === "no-cors")) return downloaded;
  const browsed = await caches.open(BROWSED_COVERS);
  const hit = await browsed.match(req);
  if (hit) return hit;
  try {
    // The Deezer image CDN allows every origin, so its covers are always readable.
    const res = await fetch(
      url.hostname.endsWith(".dzcdn.net") ? new Request(req.url, { mode: "cors", credentials: "omit" }) : req,
    );
    // The browser bills an opaque copy at several megabytes: keep readable ones only.
    if (res.ok) event.waitUntil(remember(browsed, req, res.clone()));
    return res;
  } catch {
    return Response.error();
  }
}

/** Store a browsed cover and forget the oldest ones beyond the limit. */
async function remember(cache, req, res) {
  await cache.put(req, res);
  const keys = await cache.keys();
  const surplus = keys.slice(0, Math.max(0, keys.length - BROWSED_COVERS_MAX));
  await Promise.all(surplus.map((key) => cache.delete(key)));
}

async function networkFirstNav(req) {
  try {
    return await fetch(req);
  } catch (cause) {
    const shell = await caches.open(SHELL);
    const page = await shell.match(new URL("/", self.location.origin).href);
    if (!page) throw new Error("Offline-Start: Die gespeicherte Startseite fehlt.", { cause });
    return page;
  }
}

async function handleAudio(req, url) {
  const key = url.origin + url.pathname;
  const c = await caches.open(AUDIO);
  const cached = await c.match(key);
  if (cached) return rangeFrom(req, cached);
  return fetch(req); // not downloaded -> stream online
}

/** The bytes one `Range` header asks for, or null when it asks for none we have. */
function byteRange(header, size) {
  const [, first, last, suffix] = /^bytes=(?:(\d+)-(\d*)|-(\d+))$/.exec(header.trim()) ?? [];
  const start = suffix === undefined ? Number(first) : Math.max(0, size - Number(suffix));
  const end = last ? Math.min(Number(last), size - 1) : size - 1;
  // NaN (a malformed header) fails the comparison as well.
  return start <= end ? { start, end } : null;
}

async function rangeFrom(req, cached) {
  const type = cached.headers.get("content-type");
  if (!type) {
    // The player shows this text. Guessing a format would only move the failure.
    const detail = "Der gespeicherte Download enthält keine Angabe zum Audioformat. Lösche ihn und lade den Titel neu herunter.";
    return Response.json({ detail }, { status: 500 });
  }
  // A blob stays on disk: only the requested part of the song is ever read.
  const file = await cached.blob();
  const headers = { "Content-Type": type, "Accept-Ranges": "bytes" };
  const range = req.headers.get("range");
  if (range === null) {
    return new Response(file, { status: 200, headers: { ...headers, "Content-Length": String(file.size) } });
  }
  const part = byteRange(range, file.size);
  if (!part) {
    return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${file.size}` } });
  }
  return new Response(file.slice(part.start, part.end + 1), {
    status: 206,
    headers: {
      ...headers,
      "Content-Range": `bytes ${part.start}-${part.end}/${file.size}`,
      "Content-Length": String(part.end - part.start + 1),
    },
  });
}
