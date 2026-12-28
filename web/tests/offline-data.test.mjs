import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { readLocalJsonSnapshot, writeLocalJsonValue } from "../src/hooks/useLocalJson.ts";
import { resolveSourceImports } from "./support/resolve.mjs";

const resolver = resolveSourceImports();
const { assertDownloadEntries, cachePlaylistTracks, clearOfflineCaches, legacyPlaylistTracks, pruneDownloadCovers, refreshDownloadedLyrics, removePlaylistAudio, resolveLegacyDownloadEntries, withDownloadLock } = await import("../src/lib/offlineDownloads.ts");
const { useDownloadedTracks, reportTrackCacheFailure } = await import("../src/store/downloads.ts");
const { api, ApiError } = await import("../src/lib/api.ts");
const { useToastStore } = await import("../src/store/toast.ts");
resolver.deregister();

const saved = new Map();
const events = [];
globalThis.window = {
  localStorage: {
    getItem: (key) => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
  },
  dispatchEvent: (event) => events.push(event.type),
  setTimeout: () => 0,
  location: { href: "https://app.example/" },
};

beforeEach(() => {
  saved.clear();
  events.length = 0;
  useDownloadedTracks.setState(useDownloadedTracks.getInitialState(), true);
  useToastStore.setState({ toasts: [] });
});

test("missing local JSON is initial state; malformed stored JSON identifies the key", () => {
  const initial = [];
  assert.equal(readLocalJsonSnapshot("missing", initial), initial);
  saved.set("broken-json", "{");
  assert.throws(() => readLocalJsonSnapshot("broken-json", initial), /broken-json.*als JSON gelesen/);
  saved.set("empty-json", "");
  assert.throws(() => readLocalJsonSnapshot("empty-json", initial), /empty-json.*als JSON gelesen/);
});

test("successful local writes are reactive and stable; failed writes publish no change", (t) => {
  writeLocalJsonValue("reactive-json", [{ id: "1" }]);
  const first = readLocalJsonSnapshot("reactive-json", []);
  assert.equal(readLocalJsonSnapshot("reactive-json", []), first);
  assert.deepEqual(events, ["local-json:reactive-json"]);
  t.mock.method(window.localStorage, "setItem", () => { throw new Error("QuotaExceededError"); });
  assert.throws(() => writeLocalJsonValue("reactive-json", [{ id: "2" }]), /reactive-json.*QuotaExceededError/);
  assert.deepEqual(readLocalJsonSnapshot("reactive-json", []), [{ id: "1" }]);
  assert.equal(events.length, 1);
});

test("local read permissions and non-JSON values fail with storage context", (t) => {
  t.mock.method(window.localStorage, "getItem", () => { throw new Error("SecurityError"); });
  assert.throws(() => readLocalJsonSnapshot("protected-json", []), /protected-json.*SecurityError/);
  assert.throws(() => writeLocalJsonValue("undefined-json", undefined), /undefined-json.*nicht als JSON speicherbar/);
  assert.equal(events.length, 0);
});

function cacheFixture() {
  const audio = new Map();
  const images = new Map();
  const deleted = [];
  const handles = {
    "sf-audio": {
      match: async (url) => audio.get(url),
      put: async (url, response) => audio.set(url, response),
      delete: async (url) => { deleted.push(url); return audio.delete(url); },
      keys: async () => [...audio.keys()].map((url) => ({ url })),
    },
    "sf-img": {
      match: async (url) => images.get(url),
      put: async (url, response) => images.set(url, response),
      keys: async () => [...images.keys()].map((url) => ({ url })),
      delete: async (request) => images.delete(request.url),
    },
  };
  globalThis.caches = { open: async (name) => handles[name] };
  return { audio, images, deleted, handles };
}

const track = (id, cover = "") => ({ id, title: `Track ${id}`, cover });

test("only complete primary transcripts or aligned originals update a downloaded track", async () => {
  const cached = cacheFixture();
  const writes = [];
  cached.handles["sf-lyrics"] = { put: async (key, value) => writes.push([key, await value.json()]) };
  const lyrics = { synced: true, ai_generated: true, lines: [{ t: 1, text: "Neu" }] };
  const original = { ...lyrics, ai_generated: false };
  saved.set("sf_downloads", JSON.stringify({ a: { name: "A", total: 2, trackIds: ["1", "2"] } }));
  cached.audio.set("/api/tracks/1/stream", new Response("downloaded"));
  cached.audio.set("/api/tracks/3/stream", new Response("incomplete download"));
  await refreshDownloadedLyrics("1", lyrics, "ai");
  await refreshDownloadedLyrics("1", original);
  for (const state of ["queued", "processing", "failed"]) {
    await refreshDownloadedLyrics("1", { ...lyrics, transcription: { state } });
  }
  await refreshDownloadedLyrics("2", lyrics);
  await refreshDownloadedLyrics("3", lyrics);
  assert.deepEqual(writes, []);
  await refreshDownloadedLyrics("1", lyrics);
  const aligned = { ...original, word_alignment: { text_lines: 1, aligned_lines: 1 } };
  await refreshDownloadedLyrics("1", aligned, "words");
  assert.deepEqual(writes, [["/offline-lyrics/1", lyrics], ["/offline-lyrics/1", aligned]]);
});

test("a delayed lyrics write cannot bring back a removed download", async () => {
  const cached = cacheFixture();
  saved.set("sf_downloads", JSON.stringify({ a: { name: "A", total: 1, trackIds: ["1"] } }));
  cached.audio.set("/api/tracks/1/stream", new Response("downloaded"));
  let write;
  await withDownloadLock(async () => {
    write = refreshDownloadedLyrics("1", { synced: true, ai_generated: true, lines: [{ t: 2, text: "Neu" }] });
    saved.delete("sf_downloads");
  });
  await write;
  assert.equal(Object.hasOwn(cached.handles, "sf-lyrics"), false);
});

test("offline retries reuse completed audio and covers instead of fetching them again", async (t) => {
  const cached = cacheFixture();
  const urls = [];
  const progress = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    urls.push(url);
    return new Response("audio or artwork");
  });
  assert.deepEqual(await cachePlaylistTracks([track("1", "/cover-1.jpg"), track("1", "/cover-1.jpg")], (done) => progress.push(done)), ["1", "1"]);
  assert.deepEqual(urls, ["/api/tracks/1/stream", "/cover-1.jpg"]);
  assert.deepEqual(progress, [1, 2]);
  await cachePlaylistTracks([track("1", "/cover-1.jpg")], () => {});
  assert.equal(urls.length, 2);
  assert.equal(cached.audio.size, 1);
  assert.equal(cached.images.size, 1);
});

test("a download keeps the collection's own cover for offline use", async (t) => {
  const cached = cacheFixture();
  t.mock.method(globalThis, "fetch", async () => new Response("audio or artwork"));
  await cachePlaylistTracks([track("1", "/cover-1.jpg")], () => {}, "https://cdn.example/playlist.jpg");
  assert.deepEqual([...cached.images.keys()].sort(), ["/cover-1.jpg", "https://cdn.example/playlist.jpg"]);
  await cachePlaylistTracks([track("1", "/cover-1.jpg")], () => {}, "/api/playlists/7/cover?v=1");
  assert.ok(cached.images.has("/api/playlists/7/cover?v=1"));
});

test("pruning keeps the covers of downloads and drops everything merely browsed", async () => {
  const cached = cacheFixture();
  const cdn = (name) => `https://cdn.example/${name}.jpg`;
  // The cache names its entries by the normalised URL, the index by the one the server sent.
  for (const name of ["track", "collection", "with%20space", "browsed-1", "browsed-2"]) cached.images.set(cdn(name), name);
  const title = (id, cover) => ({ id, title: "T", artist: "A", album: "B", cover, duration_sec: 10 });
  saved.set("sf_downloads", JSON.stringify({
    a: { name: "First", total: 2, cover: cdn("collection"), trackIds: ["1", "2"], tracks: [
      title("1", cdn("track")),
      title("2", "https://CDN.example/with space.jpg"),
    ] },
  }));
  assert.equal(await pruneDownloadCovers(), 2);
  assert.deepEqual([...cached.images.keys()].sort(), [cdn("collection"), cdn("track"), cdn("with%20space")]);
});

test("pruning deletes nothing while a download does not say which titles it holds, and says how to fix it", async () => {
  const cached = cacheFixture();
  cached.images.set("https://cdn.example/maybe-needed.jpg", "x");
  const fresh = { name: "Neu", total: 1, tracks: [{ id: "1", title: "T", artist: "A", album: "B", cover: "", duration_sec: 10 }] };
  saved.set("sf_downloads", JSON.stringify({ legacy: { name: "Alt", total: 1, cover: "" }, fresh }));
  await assert.rejects(pruneDownloadCovers(), {
    message:
      "Die Offline-Sammlung „Alt“ stammt aus einer älteren App-Version ohne Titelliste. " +
      "Entferne sie unter Bibliothek → Downloads und lade sie bei Bedarf neu herunter.",
  });

  saved.set("sf_downloads", JSON.stringify({
    a: { name: "Alt", total: 1, cover: "" },
    b: { name: "Älter", total: 2, trackIds: ["1", "2"] },
    c: { name: "Uralt", total: 3, tracks: [] },
    fresh,
  }));
  await assert.rejects(pruneDownloadCovers(), {
    message:
      "Die Offline-Sammlungen „Alt“, „Älter“ und „Uralt“ stammen aus einer älteren App-Version ohne Titelliste. " +
      "Entferne sie unter Bibliothek → Downloads und lade sie bei Bedarf neu herunter.",
  });
  assert.equal(cached.images.size, 1);
});

test("an older download of a playlist that is gone says it can only go with all downloads", async (t) => {
  const gone = new ApiError(404, "Playlist nicht gefunden");
  t.mock.method(api, "playlist", async () => { throw gone; });
  await assert.rejects(legacyPlaylistTracks("4", "L&E"), (error) => {
    assert.equal(
      error.message,
      "„L&E“ gibt es nicht mehr als Playlist, und dieser ältere Download nennt seine Titel nicht. " +
        "Entfernen lässt er sich nur zusammen mit allen anderen Downloads über „Alle Offline-Downloads löschen“.",
    );
    assert.equal(error.cause, gone);
    return true;
  });
});

test("an older download reads its titles from its playlist; other failures stay as they are", async (t) => {
  const tracks = [track("1", "/cover-1.jpg")];
  const playlist = t.mock.method(api, "playlist", async () => ({ id: 4, name: "L&E", tracks }));
  assert.equal(await legacyPlaylistTracks("4", "L&E"), tracks);
  assert.deepEqual(playlist.mock.calls.map((call) => call.arguments), [["4"]]);

  const offline = new ApiError(503, "Server nicht erreichbar");
  playlist.mock.mockImplementation(async () => { throw offline; });
  await assert.rejects(legacyPlaylistTracks("4", "L&E"), (error) => error === offline);

  playlist.mock.mockImplementation(async () => ({ id: 4, name: "L&E" }));
  await assert.rejects(legacyPlaylistTracks("4", "L&E"), /keine gültige Titelliste/);
});

test("pruning waits for a running download, and refuses a corrupt download index", async () => {
  const cached = cacheFixture();
  cached.images.set("https://cdn.example/new.jpg", "in progress");
  const steps = [];
  let finish;
  const download = withDownloadLock(() => new Promise((resolve) => { finish = resolve; })).then(() => steps.push("download"));
  const pruning = pruneDownloadCovers().then(() => steps.push("prune"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(steps, []);
  saved.set("sf_downloads", JSON.stringify({ a: { name: "A", total: 1, tracks: [
    { id: "1", title: "T", artist: "A", album: "B", cover: "https://cdn.example/new.jpg", duration_sec: 10 },
  ] } }));
  finish();
  await Promise.all([download, pruning]);
  assert.deepEqual(steps, ["download", "prune"]);
  assert.equal(cached.images.size, 1);

  saved.set("sf_downloads", "[]");
  await assert.rejects(pruneDownloadCovers(), /sf_downloads/);
  assert.equal(cached.images.size, 1);
});

test("offline failures preserve every track cause and expose failed cover requests", async (t) => {
  cacheFixture();
  const progress = [];
  t.mock.method(globalThis, "fetch", async (url) => url.includes("/tracks/1/")
    ? new Response("unavailable", { status: 503 })
    : url === "/cover-2.jpg" ? Promise.reject(new Error("Cover connection lost")) : new Response("audio"));
  await assert.rejects(cachePlaylistTracks([track("1"), track("2", "/cover-2.jpg")], (done) => progress.push(done)), (error) => {
    assert.ok(error instanceof AggregateError);
    assert.equal(error.errors.length, 2);
    assert.match(error.message, /Track 1.*HTTP 503/);
    assert.match(error.message, /Track 2.*Cover connection lost/);
    assert.equal(error.userMessage, "1 Titel und 1 Cover fehlen.");
    return true;
  });
  assert.deepEqual(progress, [1, 2]);
});

test("a retry downloads only missing audio and a shared cover once", async (t) => {
  const cached = cacheFixture();
  const tracks = [track("1", "/album.jpg"), track("2", "/album.jpg"), track("3", "/album.jpg")];
  const requests = [];
  let broken = true;
  t.mock.method(globalThis, "fetch", async (url) => {
    requests.push(url);
    if (broken && (url === "/album.jpg" || url.includes("/tracks/2/"))) {
      return new Response("technical details", { status: 503 });
    }
    return new Response("ok");
  });
  const save = () => cachePlaylistTracks(tracks, () => {}, "/album.jpg");
  await assert.rejects(save(), { userMessage: "1 Titel und 1 Cover fehlen." });
  assert.equal(requests.filter((url) => url === "/album.jpg").length, 1);
  assert.equal(cached.audio.size, 2);
  requests.length = 0;
  broken = false;
  assert.deepEqual(await save(), ["1", "2", "3"]);
  assert.deepEqual(requests, ["/album.jpg", "/api/tracks/2/stream"]);
  assert.equal(cached.audio.size, 3);
  assert.equal(cached.images.size, 1);
});

test("large outages have a bounded message and a full cache has specific guidance", async (t) => {
  const cached = cacheFixture();
  const request = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  const tracks = Array.from({ length: 200 }, (_, index) => track(String(index + 1)));
  await assert.rejects(cachePlaylistTracks(tracks, () => {}), (error) => {
    assert.equal(error.errors.length, 200);
    assert.equal(error.userMessage, "200 von 200 Titeln fehlen.");
    return true;
  });
  await assert.rejects(cachePlaylistTracks([tracks[0]], () => {}), { userMessage: "1 Titel fehlt." });
  request.mock.mockImplementation(async () => new Response("ok"));
  cached.handles["sf-audio"].put = async () => { throw new DOMException("Quota", "QuotaExceededError"); };
  await assert.rejects(cachePlaylistTracks([tracks[0]], () => {}), { userMessage: /Zu wenig Speicherplatz/ });
});

test("offline removal needs no network and keeps tracks shared with another playlist", async (t) => {
  const cached = cacheFixture();
  cached.audio.set("/api/tracks/1/stream", "one");
  cached.audio.set("/api/tracks/2/stream", "two");
  t.mock.method(globalThis, "fetch", () => { throw new Error("Removal must work offline"); });
  await removePlaylistAudio("a", {
    a: { name: "First", total: 2, trackIds: ["1", "2"] },
    b: { name: "Second", total: 1, trackIds: ["2"] },
  });
  assert.deepEqual(cached.deleted, ["/api/tracks/1/stream"]);
  assert.equal(cached.audio.get("/api/tracks/2/stream"), "two");
});

test("two legacy offline entries can resolve their indexes before safe individual removal", async () => {
  const cached = cacheFixture();
  cached.audio.set("/api/tracks/1/stream", new Response("one"));
  cached.audio.set("/api/tracks/2/stream", new Response("two"));
  const original = { a: { name: "First", total: 2 }, b: { name: "Second", total: 1 } };
  const calls = [];
  const indexed = await resolveLegacyDownloadEntries(original, async (id) => {
    calls.push(id);
    return id === "a" ? [track("1"), track("2")] : [track("2")];
  });
  assert.deepEqual(calls, ["a", "b"]);
  assert.equal(original.a.trackIds, undefined);
  await removePlaylistAudio("a", indexed);
  assert.equal(cached.audio.has("/api/tracks/1/stream"), false);
  assert.equal(cached.audio.has("/api/tracks/2/stream"), true);
  assert.equal(await resolveLegacyDownloadEntries(indexed, async () => { throw new Error("No network for indexed entries"); }), indexed);
});

test("lost legacy sources report all names and the available total cleanup action", async () => {
  await assert.rejects(resolveLegacyDownloadEntries({ a: { name: "Deleted", total: 1 }, b: { name: "Changed", total: 2 } }, async (id) => {
    if (id === "a") throw new Error("HTTP 404");
    return [track("2")];
  }), (error) => {
    assert.equal(error.errors.length, 2);
    assert.match(error.message, /Deleted.*a.*HTTP 404/);
    assert.match(error.message, /Changed.*b.*Titelliste hat sich geändert/);
    assert.match(error.message, /Alle Offline-Downloads löschen/);
    return true;
  });
});

test("total offline cleanup clears indexes only after audio deletion and reports retained covers", async () => {
  const calls = [];
  let indexRemoved = false;
  globalThis.caches = { delete: async (name) => { calls.push(name); throw new Error("Deletion denied"); } };
  await assert.rejects(clearOfflineCaches(() => { indexRemoved = true; }), /Offline-Audio.*Deletion denied/);
  assert.equal(indexRemoved, false);
  assert.deepEqual(calls, ["sf-audio"]);
  globalThis.caches = { delete: async (name) => {
    if (name === "sf-audio") return true;
    assert.equal(indexRemoved, true);
    throw new Error("Cover deletion denied");
  } };
  await assert.rejects(clearOfflineCaches(() => { indexRemoved = true; }), /Audio-Downloads wurden entfernt.*Cover deletion denied/);
  assert.equal(indexRemoved, true);
});

test("offline removal rejects cache failures before callers remove playlist metadata", async (t) => {
  const cached = cacheFixture();
  t.mock.method(cached.handles["sf-audio"], "delete", async () => { throw new Error("Cache deletion denied"); });
  await assert.rejects(removePlaylistAudio("a", { a: { name: "First", total: 1, trackIds: ["1"] } }), /First.*Cache deletion denied/);
  await assert.rejects(removePlaylistAudio("a", {
    a: { name: "First", total: 1, trackIds: ["1"] },
    legacy: { name: "Legacy", total: 1 },
  }), /Legacy.*keine gespeicherten Titel-IDs/);
  assert.throws(() => assertDownloadEntries({ a: { name: "First", total: 1, trackIds: "1" } }), /sf_downloads.*ungültiges Format/);
});

test("a failed offline removal restores deletions that already succeeded", async (t) => {
  const cached = cacheFixture();
  const first = new Response("first audio");
  const second = new Response("second audio");
  cached.audio.set("/api/tracks/1/stream", first);
  cached.audio.set("/api/tracks/2/stream", second);
  t.mock.method(cached.handles["sf-audio"], "delete", async (url) => {
    if (url === "/api/tracks/2/stream") throw new Error("Second deletion denied");
    return cached.audio.delete(url);
  });
  await assert.rejects(removePlaylistAudio("a", { a: { name: "First", total: 2, trackIds: ["1", "2"] } }), /Second deletion denied/);
  assert.equal(cached.audio.get("/api/tracks/1/stream"), first);
  assert.equal(cached.audio.get("/api/tracks/2/stream"), second);
});

test("shared cache status failures remain errors and explicit refresh can recover", async (t) => {
  cacheFixture();
  t.mock.method(caches, "open", async () => { throw new Error("Cache access denied"); });
  const state = useDownloadedTracks.getState();
  const first = state.refresh();
  assert.equal(state.refresh(), first);
  await assert.rejects(first, /Offline-Cache.*Cache access denied/);
  assert.equal(useDownloadedTracks.getState().loaded, false);
  const failure = useDownloadedTracks.getState().error;
  reportTrackCacheFailure(failure);
  reportTrackCacheFailure(failure);
  assert.equal(useToastStore.getState().toasts.length, 1);
  caches.open.mock.mockImplementation(async () => ({ keys: async () => [{ url: "https://local.test/api/tracks/12/stream" }] }));
  await state.refresh();
  assert.equal(useDownloadedTracks.getState().loaded, true);
  assert.equal(useDownloadedTracks.getState().error, null);
  assert.deepEqual([...useDownloadedTracks.getState().ids], ["12"]);
});

test("malformed server cache status cannot become a successful empty collection", async (t) => {
  t.mock.method(api, "cachedTracks", async () => ({ ids: null }));
  await assert.rejects(useDownloadedTracks.getState().refreshServer(), /Server-Cache.*gültiger Titel-IDs/);
  assert.equal(useDownloadedTracks.getState().serverLoaded, false);
  assert.ok(useDownloadedTracks.getState().serverError);
  api.cachedTracks.mock.mockImplementation(async () => ({ ids: ["12"] }));
  await useDownloadedTracks.getState().refreshServer();
  assert.equal(useDownloadedTracks.getState().serverError, null);
  assert.deepEqual([...useDownloadedTracks.getState().serverIds], ["12"]);
});
