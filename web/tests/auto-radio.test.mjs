import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { resolveSourceImports } from "./support/resolve.mjs";

const resolver = resolveSourceImports();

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

const {
  AUTO_RADIO_LOW_WATERMARK,
  groupUpcomingContextRuns,
  isAutoRadioEligible,
  isAutoRadioTrack,
  pickAutoRadioBatch,
  resolveQueueTailMode,
  selectAutoRadioSeed,
  shouldFetchAutoRadio,
  stampAutoRadioTracks,
} = await import("../src/lib/autoRadio.ts");
const { readRadioBatch } = await import("../src/lib/radioRecovery.ts");
const { ApiError } = await import("../src/lib/api.ts");
const { usePlayerStore, currentTrack } = await import("../src/store/player.ts");
const {
  clearQueueForUndo,
  isClearedQueueRestorable,
  restoreClearedQueue,
} = await import("../src/components/queue/clearedQueue.ts");
resolver.deregister();

const track = (id, extra = {}) => ({
  id: String(id),
  title: `Track ${id}`,
  artist: `Artist ${id}`,
  album: `Album ${id}`,
  cover: "",
  duration_sec: 180,
  ...extra,
});
const state = () => usePlayerStore.getState();
const ids = () => state().queue.map((item) => item.id);

beforeEach(() => {
  saved.clear();
  usePlayerStore.setState(usePlayerStore.getInitialState(), true);
});

test("Auto-Radio eligibility allows normal queues when enabled + repeat off, and always allows explicit radio", () => {
  const base = {
    index: 0,
    queueLength: 1,
    radioActive: false,
    autoRadioEnabled: true,
    repeat: "off",
    sleepAfterTrack: false,
    suppressLocalAudio: false,
    partyActive: false,
    remoteActive: false,
    offlineOnly: false,
  };

  assert.equal(isAutoRadioEligible(base), true);
  assert.equal(isAutoRadioEligible({ ...base, autoRadioEnabled: false }), false);
  assert.equal(isAutoRadioEligible({ ...base, repeat: "all" }), false);
  assert.equal(isAutoRadioEligible({ ...base, repeat: "one" }), false);
  assert.equal(isAutoRadioEligible({ ...base, sleepAfterTrack: true }), false);
  assert.equal(isAutoRadioEligible({ ...base, partyActive: true }), false);
  assert.equal(isAutoRadioEligible({ ...base, remoteActive: true }), false);
  assert.equal(isAutoRadioEligible({ ...base, suppressLocalAudio: true }), false);
  assert.equal(isAutoRadioEligible({ ...base, offlineOnly: true }), false);

  // Explicit song radio always extends itself even when Auto-Radio is disabled in profile.
  assert.equal(isAutoRadioEligible({ ...base, radioActive: true, autoRadioEnabled: false }), true);
  assert.equal(isAutoRadioEligible({ ...base, radioActive: true, sleepAfterTrack: true }), false);
});

test("shouldFetchAutoRadio triggers proactively within the tail watermark or while awaiting at the tail", () => {
  const base = {
    queueLength: 6,
    radioActive: false,
    autoRadioEnabled: true,
    repeat: "off",
    sleepAfterTrack: false,
    suppressLocalAudio: false,
    partyActive: false,
    remoteActive: false,
    offlineOnly: false,
    awaitingAutoRadio: false,
  };

  assert.equal(AUTO_RADIO_LOW_WATERMARK, 2);
  // 3 tracks left after index 2 -> not yet at tail
  assert.equal(shouldFetchAutoRadio({ ...base, index: 2 }), false);
  // 2 tracks left after index 3 -> proactively fetch suggestions now
  assert.equal(shouldFetchAutoRadio({ ...base, index: 3 }), true);
  // 0 tracks left (single-track queue) -> proactively fetch immediately
  assert.equal(shouldFetchAutoRadio({ ...base, index: 0, queueLength: 1 }), true);
  // Explicit waiting at tail always triggers when eligible
  assert.equal(shouldFetchAutoRadio({ ...base, index: 0, awaitingAutoRadio: true }), true);
});

test("selectAutoRadioSeed seeds Auto-Radio from the queue tail and explicit radio from the playing track", () => {
  const q = [track(1), track(2), track(3)];
  assert.equal(selectAutoRadioSeed(q, 0, false)?.id, "3");
  assert.equal(selectAutoRadioSeed(q, 2, false)?.id, "3");
  assert.equal(selectAutoRadioSeed(q, 0, true)?.id, "1");
  assert.equal(selectAutoRadioSeed(q, -1, false), null);
});

test("pickAutoRadioBatch deduplicates against queue and candidates, and stamps Auto-Radio tracks cleanly", () => {
  const existing = [track(1), track(2)];
  const candidates = [track(2), track(3), track(3), track(4), track(5), track(6), track(7), track(8)];
  const batch = pickAutoRadioBatch(candidates, existing, 5);
  assert.deepEqual(batch.map((t) => t.id), ["3", "4", "5", "6", "7"]);

  const stamped = stampAutoRadioTracks(batch, "Track 2");
  assert.equal(stamped.every(isAutoRadioTrack), true);
  assert.equal(stamped[0].auto_radio_for, "Track 2");
  // Original candidate objects remain untouched.
  assert.equal(candidates[1].auto_radio_for, undefined);
});

test("groupUpcomingContextRuns keeps album tracks and trailing Auto-Radio runs separate in canonical order", () => {
  const entries = [
    { track: track(1), index: 1 },
    { track: track(2), index: 2 },
    { track: track(3, { auto_radio_for: "Track 2" }), index: 3 },
    { track: track(4, { auto_radio_for: "Track 2" }), index: 4 },
  ];
  const runs = groupUpcomingContextRuns(entries);
  assert.equal(runs.length, 2);
  assert.equal(runs[0].kind, "context");
  assert.deepEqual(runs[0].entries.map((e) => e.index), [1, 2]);
  assert.equal(runs[1].kind, "auto-radio");
  assert.equal(runs[1].seedLabel, "Track 2");
  assert.deepEqual(runs[1].entries.map((e) => e.index), [3, 4]);
});

test("resolveQueueTailMode distinguishes explicit radio, auto-radio, off, and non-ending states", () => {
  const base = {
    hasCurrentTrack: true,
    radioActive: false,
    autoRadioEnabled: true,
    repeat: "off",
    sleepAfterTrack: false,
    suppressLocalAudio: false,
    partyActive: false,
    remoteActive: false,
    offlineOnly: false,
  };
  assert.equal(resolveQueueTailMode(base), "auto-radio");
  assert.equal(resolveQueueTailMode({ ...base, autoRadioEnabled: false }), "off");
  assert.equal(resolveQueueTailMode({ ...base, radioActive: true, autoRadioEnabled: false }), "radio");
  assert.equal(resolveQueueTailMode({ ...base, repeat: "all" }), null);
  assert.equal(resolveQueueTailMode({ ...base, sleepAfterTrack: true }), null);
  assert.equal(resolveQueueTailMode({ ...base, partyActive: true }), null);
  assert.equal(resolveQueueTailMode({ ...base, offlineOnly: true }), null);
  assert.equal(resolveQueueTailMode({ ...base, hasCurrentTrack: false }), null);
});

test("zero-silence: _onEnded at tail enters awaitingAutoRadio and immediately plays when suggestions arrive", () => {
  state().playTrack(track(1));
  assert.equal(state().autoRadioEnabled, true);
  assert.equal(state().awaitingAutoRadio, false);

  state()._onEnded();
  assert.equal(state().awaitingAutoRadio, true);
  assert.equal(state().isPlaying, true);
  assert.equal(state().isBuffering, true);
  assert.equal(state().index, 0);

  // Suggestions arrive -> promotes seamlessly to index 1 and starts playing.
  state().appendToQueue(stampAutoRadioTracks([track(2), track(3)], "Track 1"));
  assert.equal(state().awaitingAutoRadio, false);
  assert.equal(state().index, 1);
  assert.equal(currentTrack(state())?.id, "2");
  assert.equal(state().isPlaying, true);
  assert.equal(state().isBuffering, false);
});

test("explicit opt-out or sleep-after-track stops playback cleanly in silence at tail", () => {
  state().syncAutoRadioEnabled(false);
  state().playTrack(track(1));
  state()._onEnded();
  assert.equal(state().awaitingAutoRadio, false);
  assert.equal(state().isPlaying, false);

  // Sleep-after-track always stops even when Auto-Radio is enabled.
  state().syncAutoRadioEnabled(true);
  state().playTrack(track(2));
  state().setSleepAfterTrack(true);
  state()._onEnded();
  assert.equal(state().sleepAfterTrack, false);
  assert.equal(state().awaitingAutoRadio, false);
  assert.equal(state().isPlaying, false);
});

test("pause cancels awaitingAutoRadio so late-arriving suggestions append quietly without resuming", () => {
  state().playTrack(track(1));
  state()._onEnded();
  assert.equal(state().awaitingAutoRadio, true);

  state().pause();
  assert.equal(state().awaitingAutoRadio, false);
  assert.equal(state().isPlaying, false);

  state().appendToQueue(stampAutoRadioTracks([track(2)], "Track 1"));
  assert.deepEqual(ids(), ["1", "2"]);
  assert.equal(state().index, 0);
  assert.equal(state().isPlaying, false);
});

test("a radio failure while awaitingAutoRadio stops buffering loudly instead of spinning forever", () => {
  state().playTrack(track(1));
  state()._onEnded();
  assert.equal(state().awaitingAutoRadio, true);

  state()._setAutoRadioStatus({ loading: false, error: "Upstream unavailable" });
  assert.equal(state().awaitingAutoRadio, false);
  assert.equal(state().isPlaying, false);
  assert.equal(state().isBuffering, false);
  assert.equal(state().autoRadioError, "Upstream unavailable");
});

test("disabling Auto-Radio prunes unplayed Auto-Radio suggestions while preserving manual picks and album tracks", () => {
  state().playQueue([track(1), track(2)], 0, "Album A");
  state().addToQueue(track(99)); // manual pick
  state().appendToQueue(stampAutoRadioTracks([track(10), track(11)], "Track 2"));
  assert.deepEqual(ids(), ["1", "99", "2", "10", "11"]);

  state().syncAutoRadioEnabled(false);
  assert.deepEqual(ids(), ["1", "99", "2"]);
  assert.deepEqual(state().originalQueue.map((t) => t.id), ["1", "99", "2"]);
  assert.deepEqual(state().origins, ["context", "manual", "context"]);

  // If the listener is already playing an Auto-Radio track, only upcoming ones are pruned.
  state().syncAutoRadioEnabled(true);
  state().appendToQueue(stampAutoRadioTracks([track(20), track(21)], "Track 2"));
  state().jumpTo(3); // playing track 20 (Auto-Radio)
  assert.equal(currentTrack(state())?.id, "20");
  state().syncAutoRadioEnabled(false);
  assert.deepEqual(ids(), ["1", "99", "2", "20"]);
  assert.equal(currentTrack(state())?.id, "20");
});

test("clearing the queue remains undoable even after Auto-Radio appends suggestions, while manual adds still invalidate undo", () => {
  state().playQueue([track(1), track(2), track(3)], 0, "Album");
  const cleared = clearQueueForUndo();
  assert.ok(cleared);
  assert.deepEqual(ids(), ["1"]);

  // Auto-Radio proactively populates suggestions right after clear.
  state().appendToQueue(stampAutoRadioTracks([track(10), track(11)], "Track 1"));
  assert.deepEqual(ids(), ["1", "10", "11"]);
  assert.equal(isClearedQueueRestorable(cleared, state()), true);

  const sessionBeforeRestore = state().radioSession;
  restoreClearedQueue(cleared);
  assert.deepEqual(ids(), ["1", "2", "3"]);
  assert.ok(state().radioSession > sessionBeforeRestore);

  // Manual queue edit still invalidates undo.
  const clearedAgain = clearQueueForUndo();
  state().addToQueue(track(99));
  assert.equal(isClearedQueueRestorable(clearedAgain, state()), false);
});

test("a brief interruption reads once more, then appends just one distinct batch", async () => {
  const events = [];
  const batch = await readRadioBatch(async () => {
    events.push("read");
    if (events.length === 1) throw new ApiError(503, "busy", null, { retryAfterSec: 2 });
    return [track(2), track(3), track(3)];
  }, () => true, () => events.push("retry"), async ms => { events.push(ms); });
  assert.deepEqual(events, ["read", "retry", 2000, "read"]);
  assert.deepEqual(pickAutoRadioBatch(batch, [track(2)]).map(t => t.id), ["3"]);
});

test("no retry after logout, account or queue change, a bad response, or a long cooldown", async () => {
  for (const status of [200, 400, 401, 403, 429, 503]) {
    const error = new ApiError(status, "refused", null, { retryAfterSec: status === 503 ? 10 : 0 });
    await assert.rejects(readRadioBatch(async () => { throw error; }, () => true,
      () => assert.fail("must not retry")), error);
  }
  let current = true;
  let calls = 0;
  assert.equal(await readRadioBatch(async () => { calls++; throw new ApiError(0, "offline"); },
    () => current, () => {}, async () => { current = false; }), null);
  assert.equal(calls, 1);
  current = true;
  assert.equal(await readRadioBatch(async () => { current = false; return [track(4)]; },
    () => current, () => assert.fail()), null);
});

test("surfaces the second error instead of retrying an entire radio publication", async () => {
  let calls = 0;
  await assert.rejects(readRadioBatch(async () => { calls++; throw new ApiError(502, "busy"); },
    () => true, () => {}, async () => {}), /busy/);
  assert.equal(calls, 2);
});
