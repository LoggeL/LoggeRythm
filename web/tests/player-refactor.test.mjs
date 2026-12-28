import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { resolveSourceImports } from "./support/resolve.mjs";

// The application uses Next's source aliases and extensionless TS imports.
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

const { usePlayerStore } = await import("../src/store/player.ts");
const { getRecentTracks, pushRecent } = await import("../src/store/playHistory.ts");
const { readLocalJsonSnapshot } = await import("../src/hooks/useLocalJson.ts");
const { api } = await import("../src/lib/api.ts");
const { reportGraphFailure } = await import("../src/lib/reportGraphFailure.ts");
const { startTrackListRadio } = await import("../src/lib/radio.ts");
const { loadRadio } = await import("../src/lib/radioStation.ts");
const preview = (song) => loadRadio({ kind: "song", id: song.id }, api, { getQueryData: () => song }, new AbortController().signal);
const { useToastStore } = await import("../src/store/toast.ts");
const { clearQueueForUndo, restoreClearedQueue } = await import("../src/components/queue/clearedQueue.ts");
const { capturePlayerSession, parsePlayerSession, restoredPlayerState } = await import("../src/store/playerSession.ts");
resolver.deregister();

const track = (id) => ({
  id: String(id), title: `Track ${id}`, artist: "Artist", album: "Album", cover: "", duration_sec: 180,
});
const state = () => usePlayerStore.getState();
const ids = () => state().queue.map((item) => item.id);
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  saved.clear();
  usePlayerStore.setState(usePlayerStore.getInitialState(), true);
  useToastStore.setState({ toasts: [] });
});

test("a temporary queue sheet and the desktop dock remember separate choices", async () => {
  let wide = false;
  globalThis.window.matchMedia = () => ({ matches: wide });
  const remembered = () => JSON.parse(saved.get("sf_player")).state.queueOpen;
  try {
    saved.set("sf_player", JSON.stringify({ version: 0, state: { queueOpen: true } }));
    await usePlayerStore.persist.rehydrate();
    state().toggleQueue();
    assert.equal(state().queueOpen, true);
    state().setQueueOpen(false);
    assert.equal(state().queueOpen, false);
    assert.equal(remembered(), true, "closing a sheet must not disable the dock");
    wide = true;
    await usePlayerStore.persist.rehydrate();
    assert.equal(state().queueOpen, true);
    state().toggleQueue();
    assert.equal(remembered(), false);
    wide = false;
    state().setQueueOpen(true);
    assert.equal(remembered(), false, "an open sheet must not turn on the dock");
    await usePlayerStore.persist.rehydrate();
    assert.equal(state().queueOpen, false);
  } finally {
    delete globalThis.window.matchMedia;
  }
});

test("queue dock preferences cannot cover a fresh narrow window with a modal sheet", async () => {
  try {
    for (const wide of [false, true]) {
      globalThis.window.matchMedia = () => ({ matches: wide });
      saved.set("sf_player", JSON.stringify({ version: 0, state: { queueOpen: true, volume: 0.4 } }));
      await usePlayerStore.persist.rehydrate();
      assert.equal(state().queueOpen, wide);
      assert.equal(state().volume, 0.4);
      state().setQueueOpen(true);
      assert.equal(state().queueOpen, true);
    }
  } finally {
    delete globalThis.window.matchMedia;
  }
});

test("explicit replay requests a native seek even when the track ID is unchanged", () => {
  state().playTrack(track(1));
  state()._clearSeek();
  state()._setCurrentTime(48);
  state().playTrack(track(1));
  assert.equal(state().currentTime, 0);
  assert.equal(state().seekTo, 0);
});

test("confirmed playback publishes a reactive history snapshot used by Home and Library", (t) => {
  const events = [];
  t.mock.method(window, "dispatchEvent", (event) => events.push(event.type));
  const before = readLocalJsonSnapshot("sf_recent_tracks:7", []);
  pushRecent("7", track(1));
  const after = readLocalJsonSnapshot("sf_recent_tracks:7", []);
  assert.notEqual(after, before);
  assert.deepEqual(after.map((item) => item.id), ["1"]);
  assert.equal(readLocalJsonSnapshot("sf_recent_tracks:7", []), after);
  assert.deepEqual(events, ["local-json:sf_recent_tracks:7"]);
  pushRecent("7", track(2));
  pushRecent("7", track(1));
  assert.deepEqual(getRecentTracks("7").map((item) => item.id), ["1", "2"]);
});

test("recent history keeps thirty tracks and rejects corrupt history before overwriting it", (t) => {
  for (let id = 0; id < 35; id++) pushRecent("7", track(id));
  assert.equal(getRecentTracks("7").length, 30);
  assert.deepEqual(getRecentTracks("7").map((item) => item.id), Array.from({ length: 30 }, (_, index) => String(34 - index)));
  saved.set("sf_recent_tracks:7", "{");
  assert.throws(() => pushRecent("7", track(99)), /sf_recent_tracks.*als JSON gelesen/);
  assert.equal(saved.get("sf_recent_tracks:7"), "{");
  saved.set("sf_recent_tracks:7", JSON.stringify([{ id: "bad" }]));
  assert.throws(() => getRecentTracks("7"), /sf_recent_tracks.*ungültiges Format/);
  saved.set("sf_recent_tracks:7", "null");
  assert.throws(() => getRecentTracks("7"), /Liste zuletzt gehörter Titel/);
  t.mock.method(window.localStorage, "getItem", () => { throw new Error("Storage denied"); });
  assert.throws(() => getRecentTracks("7"), /sf_recent_tracks.*Storage denied/);
});

test("history write failures retain the previous list and announce no history update", (t) => {
  pushRecent("7", track(1));
  const events = [];
  t.mock.method(window, "dispatchEvent", (event) => events.push(event.type));
  t.mock.method(window.localStorage, "setItem", () => { throw new Error("Quota exhausted"); });
  assert.throws(() => pushRecent("7", track(2)), /sf_recent_tracks.*Quota exhausted/);
  assert.equal(getRecentTracks("7")[0].id, "1");
  assert.deepEqual(events, []);
});

test("duplicate queue entries restart the native playhead on the next entry", () => {
  state().playQueue([track(1), track(1)]);
  state()._clearSeek();
  state()._setCurrentTime(48);
  state().next();
  assert.equal(state().index, 1);
  assert.equal(state().seekTo, 0);
});

test("crossfade promotion retains the incoming deck's clock without seeking", () => {
  state().playQueue([track(1), track(2)]);
  assert.equal(state()._crossfadeAdvance("1", "2", 4.5, 180), true);
  assert.equal(state().currentTime, 4.5);
  assert.equal(state().seekTo, null);
});

test("a slower radio preview cannot overwrite an explicitly selected station", async (t) => {
  const first = deferred();
  const second = deferred();
  t.mock.method(api, "radio", (id) => id === "1" ? first.promise : second.promise);
  const older = preview(track(1));
  const newer = preview(track(2));
  second.resolve([track(3)]);
  const fresh = await newer;
  assert.deepEqual(ids(), []);
  startTrackListRadio(fresh.tracks, fresh.context, 0, "/radio/song/2");
  first.resolve([track(4)]);
  await older;
  assert.deepEqual(ids(), ["2", "3"]);
  assert.equal(state().radioActive, true);
  assert.equal(state().radioStation, "/radio/song/2");
  assert.equal(useToastStore.getState().toasts.length, 0);
});

test("choosing a track or clearing the queue cancels pending radio ownership", async (t) => {
  const request = deferred();
  t.mock.method(api, "radio", () => request.promise);
  const pending = preview(track(1));
  state().playTrack(track(2));
  request.resolve([track(3)]);
  await pending;
  assert.deepEqual(ids(), ["2"]);
  assert.equal(state().radioActive, false);

  const clearedRequest = deferred();
  api.radio.mock.mockImplementation(() => clearedRequest.promise);
  state().playQueue([track(4), track(6)]);
  const clearedPending = preview(track(4));
  assert.deepEqual(ids(), ["4", "6"]);
  state().clearQueue();
  clearedRequest.resolve([track(5)]);
  await clearedPending;
  assert.deepEqual(ids(), ["4"]);
  assert.equal(state().radioActive, false);
});

test("entering a party cancels pending radio ownership", async (t) => {
  const request = deferred();
  t.mock.method(api, "radio", () => request.promise);
  const pending = preview(track(1));
  state().setPartyBridge({ addToQueue() {}, removeAt() {}, reorder() {}, setCurrent() {} });
  state().setPartyQueue([track(2)], 0, [100]);
  request.resolve([track(3)]);
  await pending;
  assert.deepEqual(ids(), ["2"]);
  assert.equal(state().radioActive, false);
});

test("choosing another queued entry cancels a pending radio start", async (t) => {
  state().playQueue([track(1), track(2)]);
  const request = deferred();
  t.mock.method(api, "radio", () => request.promise);
  const pending = preview(track(3));
  state().jumpTo(1);
  request.resolve([track(4)]);
  await pending;
  assert.deepEqual(ids(), ["1", "2"]);
  assert.equal(state().index, 1);
  assert.equal(state().radioActive, false);
});

test("advancing within an active station keeps its top-up session valid", () => {
  startTrackListRadio([track(1), track(2)], "Chill", 0, "/radio/mood/chill");
  const session = state().radioSession;
  state().next();
  assert.equal(state().index, 1);
  assert.equal(state().radioSession, session);
  assert.equal(state().radioActive, true);
});

test("a failed radio preview reports the cause and never interrupts a different station", async (t) => {
  startTrackListRadio([track(11), track(22)], "Radio", 1, "/radio/song/11");
  const before = state();
  t.mock.method(api, "radio", async () => { throw new Error("Deezer unavailable"); });
  await assert.rejects(preview(track(1)), /Deezer unavailable/);
  assert.equal(state(), before);
  assert.equal(useToastStore.getState().toasts.length, 0);
});

test("radio identity survives extension, clear undo and a session reload until another queue plays", () => {
  startTrackListRadio([track(1), track(2)], "Chill", 0, "/radio/mood/chill");
  state().appendToQueue([track(3)]);
  const cleared = clearQueueForUndo();
  assert.equal(state().radioStation, null);
  restoreClearedQueue(cleared);
  assert.equal(state().radioStation, "/radio/mood/chill");
  const saved = capturePlayerSession(state(), "7");
  assert.equal(restoredPlayerState(parsePlayerSession(JSON.parse(JSON.stringify(saved)))).radioStation, "/radio/mood/chill");
  state().playQueue([track(11)], 0, "Chill");
  assert.equal(state().radioStation, null);
});

test("party queue index shifts preserve the active entry's clock and pending seek", () => {
  state().setPartyQueue([track(1), track(2)], 1, [100, 101]);
  state().seek(48);
  state().setPartyQueue([track(2)], 0, [101]);
  assert.equal(state().index, 0);
  assert.equal(state().currentTime, 48);
  assert.equal(state().seekTo, 48);
});

test("different party entries of the same song restart playback", () => {
  state().setPartyQueue([track(1), track(1)], 0, [100, 101]);
  state()._clearSeek();
  state()._setCurrentTime(48);
  state().setPartyQueue([track(1), track(1)], 1, [100, 101]);
  assert.equal(state().currentTime, 0);
  assert.equal(state().seekTo, 0);
});

test("starting a party continues the running queue without restarting the track", () => {
  state().playQueue([track(1), track(2), track(3)], 1);
  state()._clearSeek();
  state()._setCurrentTime(61);
  const snapshot = state().partyStartSnapshot();
  assert.deepEqual(snapshot.tracks.map((item) => item.id), ["1", "2", "3"]);
  assert.equal(snapshot.current_index, 1);
  assert.equal(snapshot.is_playing, true);
  assert.equal(snapshot.position_sec, 61);

  state().adoptPartyQueue(["1", "2", "3"], [500, 501, 502]);
  state().setPartyBridge({ addToQueue() {}, removeAt() {}, reorder() {}, setCurrent() {} });
  state().setPartyQueue([track(1), track(2), track(3)], 1, [500, 501, 502]);
  assert.equal(state().index, 1);
  assert.equal(state().isPlaying, true);
  assert.equal(state().currentTime, 61);
  assert.equal(state().seekTo, null);
});

test("adopting a party queue fails loudly if the local queue changed meanwhile", () => {
  state().playQueue([track(1), track(2)], 0);
  assert.throws(() => state().adoptPartyQueue(["1", "9"], [500, 501]), /Warteschlange hat sich/);
  assert.deepEqual(state().partyQueueItemIds, []);
});

test("invalid party snapshots fail before changing the player", () => {
  state().playTrack(track(1));
  assert.throws(() => state().setPartyQueue([track(2)], 0, []), /entry IDs/);
  assert.throws(() => state().setPartyQueue([track(2)], 2, [100]), /index/);
  assert.deepEqual(ids(), ["1"]);
});

test("undoing a cleared queue brings back the shuffle mode its order belongs to", () => {
  state().toggleShuffle();
  state().playQueue([track(1), track(2), track(3), track(4)], 0, "Mix");
  const before = { ids: ids(), original: state().originalQueue.map((item) => item.id) };
  assert.equal(state().shuffle, true);

  const cleared = clearQueueForUndo();
  assert.equal(state().shuffle, false);
  assert.equal(ids().length, 1);

  restoreClearedQueue(cleared);
  assert.deepEqual(ids(), before.ids);
  assert.deepEqual(state().originalQueue.map((item) => item.id), before.original);
  assert.equal(state().queueContext, "Mix");
  assert.equal(state().shuffle, true);
  // Switching shuffle off again restores the canonical order instead of reshuffling.
  state().toggleShuffle();
  assert.deepEqual(ids().toSorted(), ["1", "2", "3", "4"]);
  assert.deepEqual(ids(), state().originalQueue.map((item) => item.id));
});

test("undoing a cleared queue resumes a running radio station in a fresh session", () => {
  startTrackListRadio([track(1), track(2), track(3)], "Radio – Track 1", 0, "/radio/song/1");
  const cleared = clearQueueForUndo();
  assert.equal(state().radioActive, false);
  const sessionAfterClear = state().radioSession;

  restoreClearedQueue(cleared);
  assert.deepEqual(ids(), ["1", "2", "3"]);
  assert.equal(state().radioActive, true);
  assert.ok(state().radioSession > sessionAfterClear);
});

test("clearing offers no undo without upcoming tracks, and a stale undo fails loudly", () => {
  state().playQueue([track(1)]);
  assert.equal(clearQueueForUndo(), null);

  state().playQueue([track(1), track(2)], 0, "Mix");
  const cleared = clearQueueForUndo();
  assert.equal(cleared.radioActive, false);
  state().addToQueue(track(9));
  assert.throws(() => restoreClearedQueue(cleared), /kann nicht wiederhergestellt werden/);
  assert.deepEqual(ids(), ["1", "9"]);
});

test("a listening session survives a reload paused at its playhead", () => {
  state().playQueue([track(1), track(2), track(3)], 0, "Mix");
  state().addToQueue(track(9));
  state().jumpTo(1);
  state()._clearSeek();
  state()._setCurrentTime(73.5);
  const stored = JSON.parse(JSON.stringify(capturePlayerSession(state(), "7")));

  usePlayerStore.setState(usePlayerStore.getInitialState(), true);
  usePlayerStore.setState(restoredPlayerState(parsePlayerSession(stored)));

  assert.deepEqual(ids(), ["1", "9", "2", "3"]);
  assert.deepEqual(state().origins, ["context", "manual", "context", "context"]);
  assert.deepEqual(state().originalQueue.map((item) => item.id), ["1", "9", "2", "3"]);
  assert.equal(state().queueContext, "Mix");
  assert.equal(state().index, 1);
  assert.equal(state().currentTime, 73.5);
  assert.equal(state().seekTo, 73.5);
  assert.equal(state().duration, 180);
  assert.equal(state().isPlaying, false);
});

function reloadPage() {
  const stored = JSON.parse(JSON.stringify(capturePlayerSession(state(), "7")));
  usePlayerStore.setState(usePlayerStore.getInitialState(), true);
  usePlayerStore.setState(restoredPlayerState(parsePlayerSession(stored)));
}
const originalIds = () => state().originalQueue.map((item) => item.id);

test("fresh shuffle draws the last track first without putting earlier tracks in history", (t) => {
  const songs = Array.from({ length: 10 }, (_, i) => track(i + 1));
  songs[6] = songs[1]; // Repeat the same object as a distinct playlist occurrence.
  const original = songs.map(song => song.id);
  let first = true;
  t.mock.method(Math, "random", () => {
    if (!first) return 0;
    first = false;
    return 0.999;
  });
  state().playQueue(songs, "shuffle", "Mix");
  assert.equal(state().shuffle, true);
  assert.equal(state().index, 0);
  assert.equal(ids()[0], "10");
  assert.equal(new Set(state().queue).size, songs.length);
  assert.deepEqual(ids().slice(1).sort(), original.slice(0, -1).sort());
  assert.deepEqual(originalIds(), original);
  reloadPage();
  state().toggleShuffle();
  assert.deepEqual(ids(), ["10", ...original.slice(0, -1)]);
  assert.equal(state().index, 0);
});

test("radio start publishes its tracks, position and station in a single update", () => {
  const updates = [];
  const off = usePlayerStore.subscribe(s => updates.push([s.queue[s.index]?.id, s.radioActive, s.radioStation]));
  try {
    startTrackListRadio([track(1), track(2)], "Chill", 1, "/radio/mood/chill");
  } finally {
    off();
  }
  assert.deepEqual(updates, [["2", true, "/radio/mood/chill"]]);
});

test("remote radio playback forwards the visible queue without claiming the local player", () => {
  state().playTrack(track(8));
  const calls = [];
  state().setRemoteBridge({
    playQueue: (tracks, index, context) => calls.push([tracks.map(t => t.id), index, context]),
  });
  const previous = state();
  startTrackListRadio([track(1), track(2)], "Chill", 1, "/radio/mood/chill");
  assert.deepEqual(calls, [[["1", "2"], 1, "Chill"]]);
  assert.equal(state(), previous);
});

test("fresh shuffle forwards the full collection in one remote operation and leaves local playback alone", (t) => {
  t.mock.method(Math, "random", () => 0.999);
  state().playTrack(track(8));
  const calls = [];
  state().setRemoteBridge({
    playShuffledQueue: (tracks, context) => calls.push([tracks.map(item => item.id), context]),
  });
  state().playQueue([track(1), track(2), track(3)], "shuffle", "Mix");
  assert.deepEqual(calls, [[["3", "1", "2"], "Mix"]]);
  assert.deepEqual(ids(), ["8"]);
  assert.equal(state().shuffle, false);
});

test("playing the final repeated song first retains the earlier copy's position on reload", (t) => {
  t.mock.method(Math, "random", () => 0.999);
  const repeated = track("A");
  state().playQueue([repeated, track("B"), track("C"), repeated], "shuffle", "Mix");
  reloadPage();
  state().toggleShuffle();
  assert.deepEqual(ids(), ["A", "A", "B", "C"]);
  assert.equal(state().originalQueue[3], state().queue[0]);
  assert.equal(state().originalQueue[0], state().queue[1]);
});

test("manual history behind the current item in canonical order does not block the next addition", (t) => {
  t.mock.method(Math, "random", () => 0);
  state().playQueue([track("A"), track("B"), track("C")]);
  state().toggleShuffle();
  state().next();
  state().addToQueue(track("M"));
  assert.deepEqual(ids(), ["A", "C", "M", "B"]);
  state().next();
  state().next();
  state().addToQueue(track("N"));
  state().addManyToQueue([track("O"), track("P")]);
  reloadPage();
  state().toggleShuffle();
  assert.equal(state().index, 3);
  assert.deepEqual(ids(), ["A", "C", "M", "B", "N", "O", "P"]);
  assert.deepEqual(state().origins, ["context", "context", "manual", "context", "manual", "manual", "manual"]);
});

test("legacy snapshots retain distinct origins for a manual duplicate and its shuffled playlist entry", (t) => {
  t.mock.method(Math, "random", () => 0);
  state().playQueue([track("A"), track("B"), track("C"), track("D")]);
  state().toggleShuffle();
  state().next();
  state().addToQueue(track("B"));
  assert.deepEqual(ids(), ["A", "C", "B", "D", "B"]);
  const legacy = JSON.parse(JSON.stringify(capturePlayerSession(state(), "7")));
  delete legacy.originalIndexes;
  usePlayerStore.setState(restoredPlayerState(parsePlayerSession(legacy)));
  state().toggleShuffle();
  assert.deepEqual(ids(), ["A", "C", "B", "B", "D"]);
  assert.deepEqual(state().origins, ["context", "context", "manual", "context", "context"]);
  state().removeFromQueue(2);
  assert.deepEqual(originalIds(), ["A", "B", "C", "D"]);
});

test("removing upcoming Smart Shuffle recommendations keeps the active song, a manual copy and Auto-Radio", (t) => {
  t.mock.method(Math, "random", () => 0.999);
  state().playSmartShuffle([1, 2, 3, 4, 5, 6, 7].map(track), [track(8), track(9)], "Mix");
  state().jumpTo(3);
  state().seek(23);
  const active = state().queue[3];
  assert.equal(active.recommended_for, "Mix");
  state().addToQueue(state().queue[7]);
  state().appendToQueue([{ ...track(10), auto_radio_for: "Track 7" }]);
  state().pruneUpcomingSmartShuffle();
  assert.equal(state().queue[state().index], active);
  assert.equal(state().currentTime, 23);
  assert.deepEqual(ids(), ["1", "2", "3", "8", "9", "4", "5", "6", "7", "10"]);
  assert.equal(state().origins[4], "manual");
  assert.equal(state().shuffle, true);
  reloadPage();
  state().toggleShuffle();
  assert.equal(originalIds().filter(id => id === "9").length, 1);
  assert.deepEqual(ids(), ["1", "2", "3", "8", "9", "4", "5", "6", "7", "10"]);
});

test("after a reload songs can still be queued, played next and removed", () => {
  state().playQueue([track(1), track(2), track(3)], 0, "Mix");
  reloadPage();
  state().addToQueue(track(8));
  state().playNext(track(9));
  assert.deepEqual(ids(), ["1", "9", "8", "2", "3"]);
  state().addManyToQueue([track(10)]);
  assert.deepEqual(ids(), ["1", "9", "8", "10", "2", "3"]);
  state().removeFromQueue(4);
  assert.deepEqual(ids(), ["1", "9", "8", "10", "3"]);
  assert.deepEqual(originalIds(), ids());
});

test("after a reload a shuffled queue can be edited, replayed and unshuffled", () => {
  state().playQueue([track(1), track(2), track(3), track(4), track(5)], 0, "Mix");
  state().toggleShuffle();
  state().jumpTo(2);
  reloadPage();
  state().jumpTo(1);
  state().playNext(track(9));
  assert.equal(ids()[2], "9");
  state().toggleShuffle();
  assert.deepEqual(state().queue.slice(2).filter((item) => item.id !== "9").map((item) => item.id),
    originalIds().filter((id) => id !== "9" && !ids().slice(0, 2).includes(id)));
});

test("after a reload a song that is queued twice keeps both entries addressable", () => {
  state().playQueue([track(1), track(2)], 0, "Mix");
  state().playNext(track(1));
  state().addToQueue(track(1));
  state().jumpTo(1);
  reloadPage();
  state().addToQueue(track(3));
  assert.deepEqual(ids(), ["1", "1", "1", "3", "2"]);
  assert.deepEqual(originalIds(), ids());
  state().removeFromQueue(2);
  assert.deepEqual(originalIds(), ["1", "1", "3", "2"]);
});

test("a queue edit that fails is named on screen and still throws", () => {
  state().playQueue([track(1), track(2)]);
  usePlayerStore.setState({ originalQueue: [track(1), track(2)] });
  for (const edit of [
    () => state().addToQueue(track(3)),
    () => state().playNext(track(3)),
    () => state().addManyToQueue([track(3)]),
  ]) {
    useToastStore.setState({ toasts: [] });
    assert.throws(edit, /does not contain the active queue item/);
    assert.deepEqual(useToastStore.getState().toasts.map((item) => item.kind), ["error"]);
    assert.match(useToastStore.getState().toasts[0].message, /Warteschlange nicht geändert/);
  }
  assert.deepEqual(ids(), ["1", "2"]);
});

test("a stored session whose two queue orders hold different songs fails loudly", () => {
  state().playQueue([track(1), track(2)]);
  const stored = JSON.parse(JSON.stringify(capturePlayerSession(state(), "7")));
  assert.throws(
    () => parsePlayerSession({ ...stored, originalQueue: [track(1), track(5)] }),
    /sf_player_session.*originalQueue/,
  );
  assert.throws(
    () => parsePlayerSession({ ...stored, originalQueue: [track(1)], originalOrigins: ["context"] }),
    /sf_player_session.*originalQueue/,
  );
  for (const originalIndexes of [[0, 0], [1, 0], [0, 2], [0, 1.5], null]) {
    assert.throws(() => parsePlayerSession({ ...stored, originalIndexes }), /sf_player_session.*originalIndexes/);
  }
});

test("an idle player restores to an idle player, and a party queue is never captured", () => {
  const idle = restoredPlayerState(parsePlayerSession(JSON.parse(JSON.stringify(capturePlayerSession(state(), "7")))));
  assert.equal(idle.index, -1);
  assert.equal(idle.seekTo, null);
  assert.equal(idle.duration, 0);

  state().playQueue([track(1)]);
  state().setPartyBridge({ addToQueue() {}, removeAt() {}, reorder() {}, setCurrent() {} });
  assert.equal(capturePlayerSession(state(), "7"), null);
});

test("a corrupt stored session fails loudly and names what is wrong", () => {
  state().playQueue([track(1), track(2)]);
  const valid = () => JSON.parse(JSON.stringify(capturePlayerSession(state(), "7")));

  assert.throws(() => parsePlayerSession(null), /sf_player_session.*Sitzungsobjekt/);
  assert.throws(() => parsePlayerSession({ ...valid(), version: 2 }), /sf_player_session.*Version 1/);
  assert.throws(() => parsePlayerSession({ ...valid(), userId: "" }), /sf_player_session.*userId/);
  assert.throws(() => parsePlayerSession({ ...valid(), queue: [{ id: "bad" }] }), /sf_player_session\.queue.*ungültiges Format/);
  assert.throws(() => parsePlayerSession({ ...valid(), originalQueue: "x" }), /sf_player_session\.originalQueue.*Titelliste/);
  assert.throws(() => parsePlayerSession({ ...valid(), origins: ["context"] }), /sf_player_session.*"origins"/);
  assert.throws(() => parsePlayerSession({ ...valid(), index: 2 }), /sf_player_session.*"index" 2/);
  assert.throws(() => parsePlayerSession({ ...valid(), currentTime: -1 }), /sf_player_session.*"currentTime"/);
  assert.throws(() => parsePlayerSession({ ...valid(), shuffle: "yes" }), /sf_player_session.*Wahrheitswerte/);
});

test("a playing song saves the player settings only when one of them changes", (t) => {
  const write = t.mock.method(globalThis.localStorage, "setItem");
  const writes = () => write.mock.calls.filter(({ arguments: [key] }) => key === "sf_player").length;
  state().playTrack(track(1));
  state().setVolume(0.4);
  const before = writes();
  for (let second = 0; second < 100; second++) state()._setCurrentTime(second);
  assert.equal(writes(), before);
  state().setVolume(0.6);
  assert.equal(writes(), before + 1);
  assert.equal(JSON.parse(saved.get("sf_player")).state.volume, 0.6);
  saved.clear(); // site data deleted while the app is open
  state()._setCurrentTime(101);
  assert.equal(JSON.parse(saved.get("sf_player")).state.volume, 0.6);
});

test("silent playback stops with its cause and one notice, missing effects keep playing", (t) => {
  t.mock.method(console, "error", () => {});
  const toasts = () => useToastStore.getState().toasts.map(({ message }) => message);
  const cause = new Error("device busy");
  state().playTrack(track(1));
  for (let start = 0; start < 2; start++) reportGraphFailure({ message: "Kein Ton: device busy", cause, silent: true });
  assert.equal(state().isPlaying, false);
  assert.equal(state().error, "Kein Ton: device busy");
  assert.deepEqual(toasts(), ["Kein Ton: device busy"]);

  state().playTrack(track(2));
  reportGraphFailure({ message: "Equalizer fehlt", cause, silent: false });
  assert.equal(state().isPlaying, true);
  assert.equal(toasts().at(-1), "Equalizer fehlt");
});
