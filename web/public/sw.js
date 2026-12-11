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

async function prepareOfflineShell() {
  // Never cache a signed-in navigation, auth callback, search or invitation.
  const root = new URL("/", self.location.origin).href;
  const page = await publicResource(root, /^text\/html\b/i);
  if (/\b(private|no-store)\b/i.test(page.headers.get("cache-control"))) {
    throw new Error("Offline-Start: Die Startseite darf nicht gespeichert werden.");
  }
  const html = await page.clone().text();
  const assets = new Map();
  // Next emits links for the styles, font preloads and script chunks in the
  // static HTML. Workers have no DOMParser. Only accept this origin's static files.
  for (const [, path] of html.matchAll(/<(?:script|link)\b[^>]*?\s(?:src|href)=["'](\/_next\/static\/[^"']+|\/Logo\.svg)["']/gi)) {
    const url = new URL(path.replaceAll("&amp;", "&"), root);
    if (url.origin !== self.location.origin || (!isStatic(url) && url.pathname !== "/Logo.svg")) {
      throw new Error(`Offline-Start: Unzulässiger Dateipfad ${path}.`);
    }
    if (url.pathname === "/Logo.svg") assets.set(url.href, /^image\/svg\+xml\b/i);
    else if (url.pathname.endsWith(".js")) assets.set(url.href, /^(text|application)\/javascript\b/i);
    else if (url.pathname.endsWith(".css")) assets.set(url.href, /^text\/css\b/i);
    else if (url.pathname.endsWith(".woff2")) assets.set(url.href, /^(font\/woff2|application\/font-woff2)\b/i);
  }
  for (const suffix of [".js", ".css"]) {
    if (![...assets.keys()].some((url) => new URL(url).pathname.endsWith(suffix))) {
      throw new Error(`Offline-Start: Die Startseite enthält keine ${suffix}-Datei.`);
    }
  }

  const cache = await caches.open(STATIC);
  const results = await Promise.allSettled([...assets].map(async ([url, type]) => {
    const hit = await cache.match(url);
    if (!hit || !type.test(hit.headers.get("content-type"))) {
      await cache.put(url, await publicResource(url, type));
    }
  }));
  const failures = results.flatMap((result) => result.status === "rejected" ? [result.reason] : []);
  if (failures.length) {
    throw new AggregateError(failures, `Offline-Start fehlgeschlagen: ${failures.map(String).join(", ")}`);
  }
  // Publish only after every asset has been stored. A failed upgrade leaves
  // the previous complete shell intact.
  const shell = await caches.open(SHELL);
  await shell.put(root, page);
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
  return url.pathname.startsWith("/_next/static/");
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
  // Immutable static assets: cache-first.
  if (isStatic(url) || url.pathname === "/Logo.svg") {
    event.respondWith(cacheFirst(req, STATIC));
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

async function cacheFirst(req, cacheName) {
  const c = await caches.open(cacheName);
  const hit = await c.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) await c.put(req, res.clone());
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

async function rangeFrom(req, cached) {
  const buf = await cached.arrayBuffer();
  const size = buf.byteLength;
  const contentType = cached.headers.get("content-type") || "audio/mpeg";
  const range = req.headers.get("range");
  if (!range) {
    return new Response(buf, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Accept-Ranges": "bytes",
        "Content-Length": String(size),
      },
    });
  }
  const m = /bytes=(\d*)-(\d*)/.exec(range) || [];
  let start = m[1] ? parseInt(m[1], 10) : 0;
  let end = m[2] ? parseInt(m[2], 10) : size - 1;
  if (Number.isNaN(start)) start = 0;
  if (Number.isNaN(end)) end = size - 1;
  end = Math.min(end, size - 1);
  if (start >= size || start > end) {
    return new Response(null, {
      status: 416,
      headers: {
        "Content-Range": `bytes */${size}`,
      },
    });
  }
  const chunk = buf.slice(start, end + 1);
  return new Response(chunk, {
    status: 206,
    headers: {
      "Content-Type": contentType,
      "Accept-Ranges": "bytes",
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Content-Length": String(chunk.byteLength),
    },
  });
}
