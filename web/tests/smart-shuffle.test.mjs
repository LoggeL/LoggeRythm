import assert from "node:assert/strict";
import test from "node:test";
import { compileSource, moduleUrl } from "./support/compile.mjs";
import {
  SmartShuffleUnavailableError,
  buildSmartShuffleQueue,
  isSmartShuffleSuggestion,
  smartShuffleOrder,
  smartShuffleRecommendationTarget,
  smartShuffleSuggestions,
} from "../src/lib/smartShuffle.ts";
import { isCollectionQueue, isSmartShuffleQueue } from "../src/app/playlist/_components/collectionPlayback.ts";
import { toggleQueueShuffle } from "../src/store/queuePolicy.ts";

const track = (id, extra = {}) => ({ id: String(id), title: `Track ${id}`, artist: "A", album: "", cover: "", duration_sec: 180, ...extra });
const playlist = Array.from({ length: 7 }, (_, i) => track(i + 1));
const suggestions = [track(101), track(102), track(103)];
const identity = () => 0.999999; // Fisher–Yates with r→1 keeps the order

test("a failed or stale Smart Shuffle request reports the reason without replacing the queue", async (t) => {
  const dependencies = moduleUrl(`
    export const state = { accountId: "1", index: -1, queue: [], remoteBridge: null, partyBridge: null };
    export const usePlayerStore = Object.assign(selector => selector(state), { getState: () => state });
    export const api = {};
    export const errors = [];
    export const toast = { error: message => errors.push(message) };
    export const useState = initial => [initial, () => {}];
  `);
  const { state, api, errors } = await import(dependencies);
  const { useSmartShuffle } = await import(await compileSource("src/app/playlist/_components/useSmartShuffle.ts", {
    react: dependencies,
    "@/lib/api": dependencies,
    "@/lib/smartShuffle": new URL("../src/lib/smartShuffle.ts", import.meta.url).href,
    "@/store/player": dependencies,
    "@/store/toast": dependencies,
    "./collectionPlayback": new URL("../src/app/playlist/_components/collectionPlayback.ts", import.meta.url).href,
  }));
  t.mock.method(console, "error", () => {});
  const play = t.mock.fn();
  state.playQueue = play;
  state.playSmartShuffle = play;
  api.playlistRecommendations = async () => { throw new Error("Provider offline"); };
  useSmartShuffle("1", playlist, "Sommer").start();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(errors[0], /Provider offline/);
  api.playlistRecommendations = async () => suggestions;
  useSmartShuffle("1", playlist, "Sommer").start();
  state.accountId = "2";
  await new Promise(resolve => setImmediate(resolve));
  assert.match(errors[1], /Konto oder Warteschlange/);
  assert.equal(play.mock.callCount(), 0);
  useSmartShuffle("1", playlist, "Sommer").start();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(play.mock.calls[0].arguments, [playlist, suggestions, "Sommer"]);
});

test("a suggestion follows every third playlist song while suggestions last", () => {
  const slots = smartShuffleOrder(7, 3, identity);
  assert.deepEqual(
    slots.map((slot) => `${slot.kind[0]}${slot.index}`),
    ["p0", "p1", "p2", "r0", "p3", "p4", "p5", "r1", "p6"],
  );
  // Short playlists still get exactly one suggestion, at the end.
  assert.deepEqual(smartShuffleOrder(2, 3, identity).map((slot) => slot.kind), ["playlist", "playlist", "recommendation"]);
});

test("the recommendation target fills every gap within the server cap", () => {
  assert.equal(smartShuffleRecommendationTarget(1), 1);
  assert.equal(smartShuffleRecommendationTarget(7), 2);
  assert.equal(smartShuffleRecommendationTarget(500), 30);
  assert.throws(() => smartShuffleRecommendationTarget(0), /mindestens einen Playlist-Titel/);
});

test("bad inputs fail loudly instead of degrading into a plain shuffle", () => {
  assert.throws(() => smartShuffleOrder(3, 0, identity), /mindestens einen Vorschlag/);
  assert.throws(() => smartShuffleOrder(3, 1, () => 1), /Zufallsquelle/);
  assert.throws(() => smartShuffleSuggestions([track(1)], playlist), (error) =>
    error instanceof SmartShuffleUnavailableError && error.reason === "no-suggestions");
});

test("suggestions already in the playlist or repeated are dropped", () => {
  const fetched = [track(3), track(101), track(101), track(102)];
  assert.deepEqual(smartShuffleSuggestions(fetched, playlist).map((t) => t.id), ["101", "102"]);
});

test("the queue marks suggestions and restores canonical order when shuffle is switched off", () => {
  const { queue, originalQueue } = buildSmartShuffleQueue(playlist, suggestions, "Sommer", identity);
  assert.deepEqual(queue.map((t) => t.id), ["1", "2", "3", "101", "4", "5", "6", "102", "7"]);
  assert.deepEqual(queue.filter(isSmartShuffleSuggestion).map((t) => t.recommended_for), ["Sommer", "Sommer"]);
  assert.equal(playlist[0].recommended_for, undefined, "input tracks are not mutated");
  const origins = queue.map(() => "context");
  const restored = toggleQueueShuffle({
    queue,
    origins,
    originalQueue,
    originalOrigins: originalQueue.map(() => "context"),
    index: 0,
    shuffle: true,
  });
  assert.equal(restored.shuffle, false);
  assert.deepEqual(restored.queue.map((t) => t.id), ["1", "2", "3", "4", "5", "6", "7", "101", "102"]);
});

test("a stale marker on a playlist song is cleared", () => {
  const { queue } = buildSmartShuffleQueue([track(1, { recommended_for: "Alt" })], suggestions, "Neu", identity);
  assert.equal(queue[0].recommended_for, undefined);
  assert.equal(queue[1].recommended_for, "Neu");
});

test("a Smart Shuffle queue still counts as the playlist playing", () => {
  const { queue } = buildSmartShuffleQueue(playlist, suggestions, "Sommer", identity);
  const player = { index: 0, queue, origins: queue.map(() => "context"), queueContext: "Sommer" };
  assert.equal(isCollectionQueue(player, "Sommer", playlist), true);
  assert.equal(isSmartShuffleQueue(player, "Sommer", playlist), true);
  assert.equal(isSmartShuffleQueue({ ...player, index: 7 }, "Sommer", playlist), true);
  assert.equal(isSmartShuffleQueue({ ...player, index: 8 }, "Sommer", playlist), false);
  const plain = { ...player, queue: playlist, origins: playlist.map(() => "context") };
  assert.equal(isSmartShuffleQueue(plain, "Sommer", playlist), false);
  // A suggestion marked for another playlist is a foreign track.
  const foreign = { ...player, queue: [track(1), track(200, { recommended_for: "Winter" })], origins: ["context", "context"] };
  assert.equal(isCollectionQueue(foreign, "Sommer", playlist), false);
});
