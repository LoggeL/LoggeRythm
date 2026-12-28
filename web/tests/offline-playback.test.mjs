import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryObserver, onlineManager } from "@tanstack/react-query";
import { compileSource, moduleUrl } from "./support/compile.mjs";
import { prepareOfflinePlayback } from "../src/lib/offlineShell.ts";

// Collect the hooks' actual query options, then exercise their lifecycle in
// the same TanStack client with the network disconnected.
const queryStub = moduleUrl(`
  export function useQuery(options) {
    globalThis.offlineQueries.push(options);
    return {};
  }
  export function useQueryClient() { throw new Error("Unexpected mutation"); }
`);
const { useLyrics: collectLyricsOptions } = await import(await compileSource("src/hooks/useLyrics.ts", {
  "@tanstack/react-query": queryStub,
  zustand: moduleUrl("export const create = init => () => init();"),
  "@/lib/api": moduleUrl("export const api = { lyrics(){throw new Error('Unexpected online lyrics request')} };"),
  "@/hooks/useBrowserOnline": moduleUrl("export const useBrowserOnline = () => false;"),
  "@/hooks/useAuth": moduleUrl("export const useMe = () => ({ data: { is_approved: true } });"),
  "@/lib/offlineLyrics": new URL("../src/lib/offlineLyrics.ts", import.meta.url).href,
  "@/lib/offlineDownloads": moduleUrl("export async function refreshDownloadedLyrics() { throw new Error('Offline write'); }"),
  "@/store/toast": moduleUrl("export const toast = { error(message) { throw new Error(message); } };"),
  "@/store/player": moduleUrl("export const usePlayerStore = (select) => select({ duration: 60 });"),
  "@/lib/lyricsQuality": new URL("../src/lib/lyricsQuality.ts", import.meta.url).href,
  "@/lib/poster": moduleUrl("export const lineStartsAt = (line) => line.t;"),
  "@/lib/rateLimit": new URL("../src/lib/rateLimit.ts", import.meta.url).href,
}));

test("lyrics views share a 429 deadline and allow another lookup when the wait ends", (t) => {
  t.after(() => { delete globalThis.offlineQueries; });
  globalThis.offlineQueries = [];
  collectLyricsOptions("A", "B", "42", 0);
  const error = Object.assign(new Error("Groq"), { status: 429, retryAfterAt: Date.now() + 864000 });
  const query = { state: { error } };
  for (const options of globalThis.offlineQueries) {
    assert.equal(options.retry, false);
    assert.equal(options.retryOnMount(query), false);
    assert.equal(options.refetchOnReconnect(query), false);
  }
  error.retryAfterAt = Date.now() - 1;
  for (const options of globalThis.offlineQueries) {
    assert.equal(options.retryOnMount(query), true);
    assert.equal(options.refetchOnReconnect(query), true);
  }
});

test("cached lyrics load with TanStack offline and distinguish absent and corrupt entries", async (t) => {
  const client = new QueryClient();
  const online = onlineManager.isOnline();
  const storage = globalThis.caches;
  t.after(() => {
    client.clear();
    onlineManager.setOnline(online);
    globalThis.caches = storage;
    delete globalThis.offlineQueries;
  });
  onlineManager.setOnline(false);
  const text = { lines: [{ t: 0.1, text: "Takt eins" }], synced: true };
  globalThis.caches = {
    async open(name) {
      assert.equal(name, "sf-lyrics");
      return {
        async match(key) {
          if (key === "/offline-lyrics/101") return Response.json(text);
          if (key === "/offline-lyrics/102") return undefined;
          if (key === "/offline-lyrics/103") return Response.json({ lines: "broken" });
          throw new Error(`Unexpected key: ${key}`);
        },
      };
    },
  };
  const load = async (id) => {
    globalThis.offlineQueries = [];
    collectLyricsOptions("A", "B", id, 0);
    const [base, ai, words] = globalThis.offlineQueries;
    assert.equal(ai.enabled, false);
    assert.equal(words.enabled, false);
    const reading = client.fetchQuery(base);
    assert.equal(client.getQueryState(base.queryKey).fetchStatus, "fetching");
    return reading;
  };
  assert.deepEqual(await load("101"), text);
  assert.equal(await load("102"), null);
  await assert.rejects(load("103"), /Offline-Songtext für Titel 103 ist beschädigt/);
});

test("a dropped connection keeps readable lyrics for this track only and stops polling", async (t) => {
  const client = new QueryClient();
  t.after(() => {
    client.clear();
    delete globalThis.offlineQueries;
  });
  const active = { lines: [{ t: 1, text: "Bisher" }], synced: true, source: "groq-word-v4",
    ai_generated: true, transcription: { state: "processing", stage: "transcribing" } };
  client.setQueryData(["lyrics", "42", "online"], active);
  client.setQueryData(["lyrics", "43", "online"], { ...active, lines: [{ t: 0, text: "Anderer Titel" }] });
  globalThis.offlineQueries = [];
  collectLyricsOptions("A", "B", "42", 1);
  const [base] = globalThis.offlineQueries;
  const data = await client.fetchQuery(base);
  assert.deepEqual(data.lines, active.lines);
  assert.equal(data.transcription, undefined);
  assert.equal(base.refetchInterval({ state: { data } }), false);
  assert.deepEqual(client.getQueryData(["lyrics", "42", "online"]), active);
});

test("airplane mode keeps automatic AI text and any existing word times without starting a job", async (t) => {
  const client = new QueryClient();
  t.after(() => {
    client.clear();
    delete globalThis.offlineQueries;
  });
  const ai = {
    lines: [{ t: 1, text: "Gespeicherte Fassung" }],
    synced: true, source: "groq-word-v4", ai_generated: true,
    transcription: { state: "processing", stage: "transcribing" },
  };
  const provider = {
    synced: true, source: "lrclib",
    lines: [{ t: 1, text: "Heute" }, { t: 2, text: "Morgen" }],
  };
  const timed = {
    ...provider, word_alignment: { aligned_lines: 1, text_lines: 2 },
    lines: [{ ...provider.lines[0], words: [{ t: 1, end: 1.4, text: "Heute" }] }, provider.lines[1]],
  };
  const read = async (id, primary) => {
    client.setQueryData(["lyrics", id, "online"], primary);
    client.setQueryData(["lyrics", id, "ai"], ai);
    client.setQueryData(["lyrics", id, "words"], timed);
    globalThis.offlineQueries = [];
    collectLyricsOptions("A", "B", id, 1);
    const [base, aiQuery, wordsQuery] = globalThis.offlineQueries;
    assert.equal(aiQuery.enabled, false);
    assert.equal(wordsQuery.enabled, false);
    const result = await client.fetchQuery(base);
    assert.equal(result.transcription, undefined);
    assert.equal(base.refetchInterval({ state: { data: result } }), false);
    return result;
  };
  // A large gap or a timestamp beyond the duration (60 s) selected the AI text online.
  for (const [id, times] of [["43", [1, 50]], ["44", [25, 65]]]) {
    const lines = provider.lines.map((line, i) => ({ ...line, t: times[i] }));
    assert.deepEqual((await read(id, { ...provider, lines })).lines, ai.lines);
  }
  assert.deepEqual((await read("45", provider)).lines, timed.lines);
  // A stale 'words' response must not supersede a newer, already aligned primary.
  const newer = { ...timed, lines: [{ t: 0, text: "Neue Fassung" }] };
  assert.deepEqual((await read("46", newer)).lines, newer.lines);
  assert.deepEqual((await read("47", { ...provider, synced: false })).lines, provider.lines);
});

test("opening the offline player does not remount-loop a failed session query", async (t) => {
  const client = new QueryClient();
  t.after(() => {
    client.clear();
    delete globalThis.offlineQueries;
    delete globalThis.sessionRequests;
  });
  const { useMe: collectSessionOptions } = await import(await compileSource("src/hooks/useAuth.ts", {
    "@tanstack/react-query": queryStub,
    "next/navigation": moduleUrl("export const useRouter = () => ({});"),
    "@/lib/api": moduleUrl(`
      export class ApiError extends Error {}
      export const api = { async me() { globalThis.sessionRequests++; throw new ApiError("Offline"); } };
    `),
    "@/lib/queryPersistence": moduleUrl("export const shouldRemoveQueryForUserChange = () => false;"),
  }));
  globalThis.offlineQueries = [];
  globalThis.sessionRequests = 0;
  collectSessionOptions();
  const [query] = globalThis.offlineQueries;
  await assert.rejects(client.fetchQuery(query), /Offline/);
  const player = new QueryObserver(client, query);
  const unsubscribe = player.subscribe(() => {});
  t.after(unsubscribe);
  assert.equal(player.getCurrentResult().isError, true);
  assert.equal(globalThis.sessionRequests, 1);
  await player.refetch();
  assert.equal(globalThis.sessionRequests, 2, "explicit retry must still run");
});

test("the download check waits for worker activation and rejects a missing startup asset", async (t) => {
  const oldMode = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  t.after(() => {
    delete navigator.serviceWorker;
    if (oldMode === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = oldMode;
  });
  const worker = new EventTarget();
  worker.state = "installing";
  let replies = 0;
  worker.postMessage = (type, [port]) => {
    assert.equal(type, "prepare-offline-shell");
    replies++;
    port.postMessage({ ready: false, error: "base.css HTTP 503" });
    port.close();
  };
  navigator.serviceWorker = { register: async () => ({ installing: worker }) };
  const preparing = prepareOfflinePlayback();
  await Promise.resolve();
  assert.equal(replies, 0);
  worker.state = "activated";
  worker.dispatchEvent(new Event("statechange"));
  await assert.rejects(preparing, /base.css HTTP 503/);
  assert.equal(replies, 1);
});

test("one download produces exactly one notification and only publishes verified entries", async (t) => {
  const state = { index: {}, messages: [], ready: false, serverId: "101", checks: 0 };
  globalThis.offlineDownload = state;
  t.after(() => { delete globalThis.offlineDownload; });
  const stubs = {
    react: moduleUrl(`
      export const useRef = current => ({current});
      export const useState = initial => [initial, () => {}];
    `),
    "@tanstack/react-query": moduleUrl("export const useQuery = () => ({});"),
    "@/hooks/useAuth": moduleUrl("export const useMe = () => ({ data: { is_approved: true } });"),
    "@/hooks/useLocalJson": moduleUrl(`
      const state = globalThis.offlineDownload;
      export const readLocalJsonSnapshot = () => state.index;
      export const useLocalJson = () => [state.index, update => {state.index = update(state.index)}];
    `),
    "@/lib/offlineDownloads": moduleUrl(`
      export const DOWNLOADS_STORAGE_KEY = "sf_downloads";
      export const assertDownloadEntries = () => {};
      export const cachePlaylistTracks = async tracks => {
        globalThis.offlineDownload.checks++;
        return tracks.map(track => track.id);
      };
      export const withDownloadLock = task => task();
      export const clearOfflineCaches = null, removePlaylistAudio = null, resolveLegacyDownloadEntries = null;
    `),
    "@/lib/offlineLyrics": moduleUrl("export const cacheOfflineLyricsMap = async lyrics => Object.keys(lyrics).length;"),
    "@/lib/offlineShell": moduleUrl(`
      export async function prepareOfflinePlayback() {
        if (!globalThis.offlineDownload.ready) throw new Error("Missing CSS");
      }
    `),
    "@/lib/api": moduleUrl(`export const api = { playlistSyncManifest: async () => ({
      playlist_id: 1, revision: 1, lyrics: {101:{}}, track_count: 1,
      tracks: [{ deezer_id: globalThis.offlineDownload.serverId }],
    }) };`),
    "@/store/downloads": moduleUrl("export const refreshDownloadedTracks = async () => {};"),
    "@/store/toast": moduleUrl(`
      const capture = type => message => globalThis.offlineDownload.messages.push([type, message]);
      export const toast = { success:capture("success"), info:capture("info"), error:capture("error") };
    `),
  };
  stubs["@/hooks/useDownloads"] = await compileSource("src/hooks/useDownloads.ts", stubs);
  const { usePlaylistOffline: downloadControl } = await import(
    await compileSource("src/app/playlist/_components/usePlaylistOffline.ts", stubs),
  );
  const offline = downloadControl("1", "Nacht", [{ id: "101", title: "Licht", artist: "A", album: "B", duration_sec: 50, cover: "" }]);
  await offline.toggle();
  assert.deepEqual(state.index, {});
  assert.equal(state.messages.length, 1);
  assert.equal(state.messages[0][0], "error");
  assert.match(state.messages[0][1], /Missing CSS/);
  state.ready = true;
  state.messages = [];
  await offline.toggle();
  assert.equal(state.index["1"].tracks[0].id, "101");
  assert.deepEqual(state.messages, [["success", "„Nacht“: 1 Titel und 1 Songtext offline gespeichert."]]);
  // A second tab holding the same revision still verifies the actual files.
  await offline.toggle();
  assert.equal(state.checks, 2);
  state.serverId = "102";
  await offline.toggle();
  assert.equal(state.checks, 2);
  assert.equal(state.index["1"].tracks[0].id, "101");
  assert.equal(state.messages.at(-1)[0], "error");
  assert.match(state.messages.at(-1)[1], /Playlist hat sich geändert/);
});
