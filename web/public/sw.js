/* SpotiFrei service worker — offline-first support for downloaded music.
 *
 * Online behaviour stays fresh (network-first for navigations + API). Offline
 * support serves:
 *   - immutable Next static chunks (cache-first; content-hashed -> safe)
 *   - tracks the user explicitly DOWNLOADED (served from the sf-audio cache,
 *     with HTTP Range support preserving the original Content-Type)
 *   - cached cover images for downloaded tracks
 *   - the most recently fetched other covers, up to a fixed number
 *   - per-route cached app shells without clobbering "/"
 */
const VERSION = "sf-v3";
const SHELL = `${VERSION}-shell`;
const STATIC = `${VERSION}-static`;
const AUDIO = "sf-audio"; // unversioned — user downloads must persist across releases
const DOWNLOAD_COVERS = "sf-img"; // written by the app for downloads only
const BROWSED_COVERS = "sf-covers"; // written here, bounded
const BROWSED_COVERS_MAX = 600;

self.addEventListener("install", () => {
  self.skipWaiting();
});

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
  return url.pathname.startsWith("/_next/static");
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
  if (isStatic(url)) {
    event.respondWith(cacheFirst(req, STATIC));
    return;
  }
  // Navigations: network-first, fall back to the matching cached route or root shell.
  if (req.mode === "navigate") {
    event.respondWith(networkFirstNav(req, url));
    return;
  }
  // Everything else (API, etc.): passthrough to the network.
});

async function cacheFirst(req, cacheName) {
  const c = await caches.open(cacheName);
  const hit = await c.match(req);
  if (hit) return hit;
  try {
    const res = await fetch(req);
    if (res && (res.ok || res.type === "opaque")) c.put(req, res.clone());
    return res;
  } catch {
    return Response.error();
  }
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

async function networkFirstNav(req, url) {
  const shell = await caches.open(SHELL);
  try {
    const res = await fetch(req);
    if (res.ok) {
      await shell.put(req, res.clone());
      if (url.pathname === "/") {
        await shell.put("/", res.clone());
      }
    }
    return res;
  } catch {
    return (await shell.match(req)) || (await shell.match("/")) || Response.error();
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
