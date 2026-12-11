import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { beforeEach } from "node:test";
import { QueryClient } from "@tanstack/react-query";

const resolver = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      return nextResolve(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
    }
    if (specifier === "./queuePolicy" || specifier === "./player") {
      return nextResolve(new URL(`${specifier}.ts`, context.parentURL).href, context);
    }
    return nextResolve(specifier, context);
  },
});
const saved = new Map();
globalThis.localStorage = {
  getItem: (key) => saved.get(key) ?? null,
  setItem: (key, value) => saved.set(key, value),
  removeItem: (key) => saved.delete(key),
};
globalThis.window = {
  localStorage: globalThis.localStorage,
  setTimeout: () => 0,
  dispatchEvent: () => true,
};
const { savePlayerSession, switchPlaybackAccount } = await import("../src/store/accountSession.ts");
const { usePlayerStore } = await import("../src/store/player.ts");
const { usePartyStore } = await import("../src/store/party.ts");
const { useConnectStore } = await import("../src/store/connect.ts");
const { useAddToPlaylistStore } = await import("../src/store/addToPlaylist.ts");
const { useSaveAsPlaylistStore } = await import("../src/store/saveAsPlaylist.ts");
const { accountStorageKey } = await import("../src/lib/accountStorage.ts");
const { playbackSettingsWriter, privateSessionMutationKey } = await import("../src/lib/playbackSettings.ts");
const { useToastStore } = await import("../src/store/toast.ts");
const { createPlayRecorder, getRecentTracks } = await import("../src/store/playHistory.ts");
const { capturePlayerSession, PLAYER_SESSION_KEY } = await import("../src/store/playerSession.ts");
const { api } = await import("../src/lib/api.ts");
const { useKaraokeQueueStore, KARAOKE_QUEUE_STORAGE_KEY } = await import("../src/store/karaokeQueue.ts");
const { importDeviceQueue } = await import("../src/store/karaokeAccount.ts");
resolver.deregister();

const player = usePlayerStore.getState;
const song = (id) => ({
  id: String(id), title: `Song ${id}`, artist: "Elin", album: "Album", cover: "", duration_sec: 90,
});
let client;
let post;
function signIn(id) {
  client.setQueryData(["me"], { id, is_approved: true });
  switchPlaybackAccount(client, String(id));
  client.setQueryData(["playback-settings"], { private_session_until: null });
  return createPlayRecorder(client);
}
function signOut() {
  client.setQueryData(["me"], null);
  switchPlaybackAccount(client, null);
}
beforeEach((t) => {
  saved.clear();
  usePlayerStore.setState(usePlayerStore.getInitialState(), true);
  client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } });
  post = t.mock.method(api, "recordPlay", async () => {});
});

test("logout and direct account switches reset the queue and Jam before Connect can register", () => {
  for (const withLogout of [true, false]) {
    const record = signIn(1);
    player().playQueue([song(101), song(102)], 1);
    player().pause();
    player().setSleepTimer(30);
    usePartyStore.getState().setActiveCode("QWERTY");
    useConnectStore.setState({ activeDeviceId: "old", devices: [{ device_id: "old" }] });
    useAddToPlaylistStore.getState().open(song(101));
    useSaveAsPlaylistStore.getState().open({ defaultName: "Private", tracks: [song(102)] });
    record("102", "playing");
    assert.equal(post.mock.callCount(), 0, "paused queue is not playback");
    if (withLogout) signOut();
    const seenByRegister = [];
    const unsubscribe = usePlayerStore.subscribe((next) => {
      if (next.accountId === "2") seenByRegister.push({
        queue: next.queue, party: usePartyStore.getState().code,
        devices: useConnectStore.getState().devices,
      });
    });
    const newRecord = signIn(2);
    unsubscribe();
    assert.deepEqual(seenByRegister, [{ queue: [], party: null, devices: [] }]);
    assert.deepEqual(player().originalQueue, []);
    assert.deepEqual(player().partyQueueItemIds, []);
    assert.equal(player().index, -1);
    assert.equal(player().sleepAt, null);
    assert.equal(player().isPlaying, false);
    assert.equal(useAddToPlaylistStore.getState().track, null);
    assert.equal(useSaveAsPlaylistStore.getState().draft, null);
    player().playTrack(song(102));
    record("102", "timeupdate");
    assert.equal(post.mock.callCount(), 0, "an old callback cannot attribute playback to the new account");
    player().pause();
    newRecord("102", "playing");
    assert.equal(post.mock.callCount(), 0);
    signOut();
  }
});

test("each account gets its own paused session, never another owner's legacy snapshot", () => {
  signIn(1);
  player().playTrack(song(111));
  player()._setCurrentTime(30);
  saved.set(PLAYER_SESSION_KEY, JSON.stringify(capturePlayerSession(player(), "1")));
  signOut();
  signIn(2);
  assert.deepEqual(player().queue, []);
  player().playTrack(song(222));
  savePlayerSession("2");
  signOut();
  const first = signIn(1);
  assert.equal(player().queue[0].id, "111");
  assert.equal(player().currentTime, 30);
  assert.equal(player().isPlaying, false);
  first("111", "playing");
  assert.equal(post.mock.callCount(), 0);
  savePlayerSession("2"); // stale pagehide listener from account 2
  signIn(2);
  assert.equal(player().queue[0].id, "222");
  assert.equal(player().isPlaying, false);
  assert.equal(post.mock.callCount(), 0);
});

test("history needs confirmed local playback and never copies legacy data to the next account", () => {
  saved.set("sf_recent_tracks", JSON.stringify([song(77)]));
  const record = signIn(1);
  player().playTrack(song(101));
  assert.deepEqual(getRecentTracks("1"), []);
  record("999", "playing");
  player().setSuppressLocalAudio(true);
  record("101", "playing");
  player().setSuppressLocalAudio(false);
  player().setRemoteBridge({});
  record("101", "playing");
  player().setRemoteBridge(null);
  assert.equal(post.mock.callCount(), 0);
  record("101", "playing");
  record("101", "timeupdate");
  player().pause();
  player().play();
  record("101", "playing");
  assert.equal(post.mock.callCount(), 1);
  assert.deepEqual(getRecentTracks("1").map(t => t.id), ["101"]);
  signOut();
  signIn(2);
  assert.deepEqual(getRecentTracks("2"), []);
  assert.notEqual(accountStorageKey("sf_recent_searches", 1), accountStorageKey("sf_recent_searches", 2));
  signIn(1);
  assert.deepEqual(getRecentTracks("1").map(t => t.id), ["101"]);
});

test("a private song stays private after expiry, the following song can be counted", () => {
  const record = signIn(1);
  client.removeQueries({ queryKey: ["playback-settings"] });
  player().playQueue([song(101), song(102)]);
  record("101", "playing");
  assert.deepEqual(getRecentTracks("1"), [], "privacy unknown");
  client.setQueryData(["playback-settings"], { private_session_until: new Date(Date.now() + 60_000).toISOString() });
  record("101", "timeupdate");
  client.setQueryData(["playback-settings"], { private_session_until: new Date(Date.now() - 1).toISOString() });
  record("101", "timeupdate");
  assert.equal(post.mock.callCount(), 0);
  assert.equal(saved.has("sf_recent_tracks:1"), false);
  player().next();
  record("102", "playing");
  assert.equal(post.mock.callCount(), 1);
  assert.deepEqual(getRecentTracks("1").map(t => t.id), ["102"]);
});

test("a private Jam entry stays private when reordered, then an explicit replay at the same index counts", () => {
  const record = signIn(1);
  client.setQueryData(["playback-settings"], { private_session_until: new Date(Date.now() + 60_000).toISOString() });
  player().playQueue([song(101), song(102)], 1);
  record("102", "playing");
  player().adoptPartyQueue(["101", "102"], [11, 12]);
  record("102", "timeupdate");
  client.setQueryData(["playback-settings"], { private_session_until: null });
  player().setPartyQueue([song(102)], 0, [12]);
  record("102", "timeupdate");
  assert.equal(post.mock.callCount(), 0);
  assert.deepEqual(getRecentTracks("1"), []);
  player().playTrack(song(102));
  record("102", "timeupdate");
  assert.equal(post.mock.callCount(), 1);
  assert.deepEqual(getRecentTracks("1").map(t => t.id), ["102"]);
});

test("late playback retries reuse the key until a new explicit replay", async () => {
  const record = signIn(1);
  post.mock.mockImplementationOnce(async () => { throw new Error("recording failed"); });
  player().playTrack(song(101));
  record("101", "playing");
  await new Promise(resolve => setImmediate(resolve));
  record("101", "timeupdate");
  assert.equal(post.mock.callCount(), 1);
  record("101", "playing");
  player().playTrack(song(101));
  record("101", "playing");
  const keys = post.mock.calls.map(call => call.arguments[1]);
  assert.equal(keys.length, 3);
  assert.equal(keys[0], keys[1]);
  assert.notEqual(keys[1], keys[2]);
});

test("signed-in offline playback keeps public history local and never submits it on reconnect", (t) => {
  const descriptor = Object.getOwnPropertyDescriptor(navigator, "onLine");
  Object.defineProperty(navigator, "onLine", { value: false, configurable: true, writable: true });
  t.after(() => {
    if (descriptor) Object.defineProperty(navigator, "onLine", descriptor);
    else delete navigator.onLine;
  });
  const record = signIn(1);
  player().playTrack(song(101));
  record("101", "playing");
  record("101", "playing");
  assert.deepEqual(getRecentTracks("1").map(t => t.id), ["101"]);
  assert.deepEqual(useToastStore.getState().toasts.map(t => t.kind), ["info"]);
  client.setQueryData(["playback-settings"], { private_session_until: new Date(Date.now() + 60_000).toISOString() });
  player().playTrack(song(102));
  record("102", "playing");
  navigator.onLine = true;
  record("102", "timeupdate");
  assert.equal(post.mock.callCount(), 0);
  assert.deepEqual(getRecentTracks("1").map(t => t.id), ["101"]);
});

test("late settings responses cannot override another account's active private session", async () => {
  signIn(1);
  const saveOld = playbackSettingsWriter(client);
  const record = signIn(2);
  let fetchSignal;
  const staleSettings = client.fetchQuery({
    queryKey: ["playback-settings"],
    queryFn: ({ signal }) => {
      fetchSignal = signal;
      return new Promise(() => {});
    },
  });
  const saveNew = playbackSettingsWriter(client);
  assert.equal(saveNew({ private_session_until: new Date(Date.now() + 60_000).toISOString() }), true);
  await staleSettings;
  assert.equal(fetchSignal.aborted, true);
  assert.equal(saveOld({ private_session_until: null }), false);
  player().playTrack(song(555));
  record("555", "playing");
  assert.equal(post.mock.callCount(), 0);
  assert.deepEqual(getRecentTracks("2"), []);
});

test("the first song after starting a private session stays private during the settings request", async () => {
  const record = signIn(1);
  const waiting = Promise.withResolvers();
  const toggle = client.getMutationCache().build(client, {
    mutationKey: privateSessionMutationKey("1"),
    mutationFn: () => waiting.promise,
  });
  const pending = toggle.execute(true);
  player().playTrack(song(101));
  record("101", "playing");
  waiting.resolve({});
  await pending;
  record("101", "timeupdate");
  assert.equal(post.mock.callCount(), 0);
  assert.deepEqual(getRecentTracks("1"), []);
});

test("switch cancels in-flight folders and clears both scoped and legacy folder caches", async () => {
  signIn(1);
  const old = [{ id: 33, name: "Old account", playlist_ids: [4] }];
  client.setQueryData(["playlist-folders"], old);
  client.setQueryData(["playlist-folders", "1"], old);
  let interrupted = false;
  const pending = client.fetchQuery({
    queryKey: ["playlist-folders", "1"],
    queryFn: ({ signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => {
        interrupted = true;
        reject(new Error("cancelled"));
      });
    }),
  });
  signIn(2);
  await assert.rejects(pending, /CancelledError/);
  assert.equal(interrupted, true);
  assert.deepEqual(client.getQueriesData({ queryKey: ["playlist-folders"] }), []);
});

test("karaoke queue and active stage never transfer across accounts, even on a late rollback", async (t) => {
  const queue = useKaraokeQueueStore.getState;
  const waiting = Promise.withResolvers();
  t.mock.method(api, "prepareKaraoke", () => waiting.promise);
  signIn(1);
  queue().enqueueReadyTracks([song(111)]);
  queue().openStage(song(111), { openDrawer: true });
  const pending = queue().enqueue(song(222));
  signOut();
  assert.equal(queue().stageTrack, null);
  assert.equal(queue().drawerOpen, false);
  assert.deepEqual(queue().items, []);
  signIn(2);
  assert.deepEqual(queue().items, []);
  queue().enqueueReadyTracks([song(222)]);
  waiting.reject(new Error("first account rejected"));
  await assert.rejects(pending, /first account rejected/);
  assert.deepEqual(queue().items.map(t => t.id), ["222"]);
  assert.equal(queue().streamError, null);
  signIn(1);
  assert.equal(queue().items[0].id, "111");
  assert.equal(queue().stageTrack, null);
});

test("unowned karaoke queue stays separate until an explicit, non-destructive import", () => {
  const queue = useKaraokeQueueStore.getState;
  const legacy = JSON.stringify({ state: { items: [song(111), song(222)] }, version: 0 });
  saved.set(KARAOKE_QUEUE_STORAGE_KEY, legacy);
  signIn(1);
  assert.deepEqual(queue().items, []);
  assert.equal(saved.get(KARAOKE_QUEUE_STORAGE_KEY), legacy);
  queue().enqueueReadyTracks([song(555), song(111)]);
  assert.throws(() => importDeviceQueue("2"), /Konto/);
  assert.equal(importDeviceQueue("1"), 1);
  assert.deepEqual(queue().items.map(t => t.id), ["555", "111", "222"]);
  assert.equal(saved.has(KARAOKE_QUEUE_STORAGE_KEY), false);
  signIn(2);
  assert.deepEqual(queue().items, []);
  signIn(1);
  assert.deepEqual(queue().items.map(t => t.id), ["555", "111", "222"]);
});

test("legacy karaoke import refuses overflow and preserves both lists", () => {
  const queue = useKaraokeQueueStore.getState;
  const legacy = JSON.stringify({ state: { items: [song(111), song(222)] }, version: 0 });
  saved.set(KARAOKE_QUEUE_STORAGE_KEY, legacy);
  signIn(1);
  queue().enqueueReadyTracks(Array.from({ length: 49 }, (_, i) => song(i + 1)));
  assert.throws(() => importDeviceQueue("1"), /freie Plätze/);
  assert.equal(queue().items.length, 49);
  assert.equal(saved.get(KARAOKE_QUEUE_STORAGE_KEY), legacy);
});
