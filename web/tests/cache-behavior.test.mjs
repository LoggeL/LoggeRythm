import assert from "node:assert/strict";
import test from "node:test";

import {
  countUnseenRadarTracks,
  mergeSeenRadarTrackIds,
  radarTrackIds,
} from "../src/lib/releaseRadar.ts";
import {
  belongsToPage,
  createBrowserQueryPersister,
  isPersistedQueryKey,
  keepLastGoodQueryData,
  limitDetailPages,
  MAX_PERSISTED_DETAIL_PAGES,
  shouldRemoveQueryForUserChange,
} from "../src/lib/queryPersistence.ts";

test("a page retry forgets only its own cached payload", () => {
  assert.equal(belongsToPage("/genre/1", ["genre", "1", "chart"]), true);
  assert.equal(belongsToPage("/genre/1", ["genre", "2", "chart"]), false);
  assert.equal(belongsToPage("/playlist/8-roadtrip", ["playlist", 8]), true);
  assert.equal(belongsToPage("/artist/8", ["album", 8]), false);
  assert.equal(belongsToPage("/genre", ["new-releases-state"]), true);
  for (const root of ["playlist", "playback-settings", "me", "lyrics", "likes", "next-track-preload"]) {
    assert.equal(belongsToPage("/genre/1", [root, "1"]), false);
    assert.equal(belongsToPage("/", [root, "1"]), false);
  }
});

test("radar ignores ordering, removals, and duplicate track ids", () => {
  assert.equal(countUnseenRadarTracks(["2", "1", "1"], ["1", "2"]), 0);
  assert.equal(countUnseenRadarTracks(["1"], ["1", "2"]), 0);
});

test("radar counts each newly added track once", () => {
  assert.equal(countUnseenRadarTracks(["1", "2", "3", "3"], ["1", "2"]), 1);
  assert.equal(countUnseenRadarTracks(["1", "2"], []), 2);
});

test("acknowledging radar tracks keeps a cumulative id set", () => {
  const afterFirstVisit = mergeSeenRadarTrackIds(["1", "2"], ["2", "3"]);
  assert.deepEqual(afterFirstVisit, ["1", "2", "3"]);

  const afterPartialResponse = mergeSeenRadarTrackIds(afterFirstVisit, ["1"]);
  assert.deepEqual(afterPartialResponse, ["1", "2", "3"]);
  assert.equal(countUnseenRadarTracks(["2", "3"], afterPartialResponse), 0);
});

test("radar track ids are normalized and must be present", () => {
  assert.deepEqual(radarTrackIds([{ id: 12 }, { id: "12" }, { id: "13" }]), [
    "12",
    "13",
  ]);
  assert.throws(
    () => radarTrackIds([{ id: "" }]),
    /ohne Track-ID/,
  );
});

test("only allowlisted content queries are persisted", () => {
  assert.equal(isPersistedQueryKey(["genres"]), true);
  assert.equal(isPersistedQueryKey(["album", "42"]), true);
  assert.equal(isPersistedQueryKey(["me"]), false);
  assert.equal(isPersistedQueryKey(["admin-users"]), false);
  assert.equal(isPersistedQueryKey(["admin-usage", "all"]), false);
  assert.equal(isPersistedQueryKey(["admin-usage-user", "2", "30d"]), false);
  assert.equal(isPersistedQueryKey(["party", "ABCD"]), false);
  assert.equal(isPersistedQueryKey(["playlist-invitations", "1"]), false);
  assert.equal(isPersistedQueryKey(["playlist-invite-candidates", "1", "ju"]), false);
  assert.equal(isPersistedQueryKey(["my-playlist-invitations"]), false);
  assert.equal(isPersistedQueryKey(["search", "track", "Queen"]), false);
  assert.equal(isPersistedQueryKey(["track-plays", "1,2"]), false);
});

test("personalized discovery queries require a user scope", () => {
  assert.equal(isPersistedQueryKey(["home-mixes", "user-a"]), true);
  assert.equal(isPersistedQueryKey(["release-radar", "user-b"]), true);
  assert.equal(isPersistedQueryKey(["because-you-listened", "user-a"]), true);
  assert.equal(isPersistedQueryKey(["home-mixes"]), false);
  assert.equal(isPersistedQueryKey(["release-radar", null]), false);
  assert.equal(isPersistedQueryKey(["release-radar", ""]), false);
});

test("a failed refresh persists the last good data as a reusable snapshot", () => {
  const cached = keepLastGoodQueryData({
    timestamp: 1,
    buster: "test",
    clientState: {
      mutations: [],
      queries: [
        {
          queryKey: ["home-mixes", "user-a"],
          queryHash: "mixes",
          state: {
            data: [{ title: "last good" }],
            dataUpdateCount: 1,
            dataUpdatedAt: 1,
            error: new Error("refresh failed"),
            errorUpdateCount: 1,
            errorUpdatedAt: 2,
            fetchFailureCount: 1,
            fetchFailureReason: new Error("refresh failed"),
            fetchMeta: null,
            isInvalidated: false,
            status: "error",
            fetchStatus: "idle",
          },
        },
      ],
    },
  });

  assert.equal(cached.clientState.queries[0].state.status, "success");
  assert.equal(cached.clientState.queries[0].state.error, null);
  assert.equal(cached.clientState.queries[0].state.fetchFailureCount, 0);
  assert.deepEqual(cached.clientState.queries[0].state.data, [
    { title: "last good" },
  ]);
});

test("an account change removes private and wrong-user cached queries", () => {
  assert.equal(shouldRemoveQueryForUserChange(["likes"], "user-b"), true);
  assert.equal(shouldRemoveQueryForUserChange(["admin-usage", "all"], "user-b"), true);
  assert.equal(shouldRemoveQueryForUserChange(["admin-usage-user", "1", "all"], "user-b"), true);
  assert.equal(shouldRemoveQueryForUserChange(["playlist-invitations", "1"], "user-b"), true);
  assert.equal(shouldRemoveQueryForUserChange(["playlist-invite-candidates", "1", "ju"], "user-b"), true);
  assert.equal(shouldRemoveQueryForUserChange(["my-playlist-invitations"], "user-b"), true);
  assert.equal(shouldRemoveQueryForUserChange(["search", "track", "Queen"], "user-b"), true);
  assert.equal(shouldRemoveQueryForUserChange(["search", "track", "Queen"]), true);
  assert.equal(shouldRemoveQueryForUserChange(["track-plays", "1,2"], "user-b"), true);
  assert.equal(shouldRemoveQueryForUserChange(["passkeys"], "user-b"), true);
  assert.equal(shouldRemoveQueryForUserChange(["passkeys"]), true);
  assert.equal(
    shouldRemoveQueryForUserChange(["release-radar", "user-a"], "user-b"),
    true,
  );
  assert.equal(
    shouldRemoveQueryForUserChange(["release-radar", "user-b"], "user-b"),
    false,
  );
  assert.equal(shouldRemoveQueryForUserChange(["genres"], "user-b"), false);
  assert.equal(
    shouldRemoveQueryForUserChange(["home-mixes", "user-a"]),
    true,
  );
});

function detailPage(root, id, dataUpdatedAt, ...rest) {
  return { queryKey: [root, id, ...rest], queryHash: `${root}${id}${rest}`, state: { status: "success", data: { id }, dataUpdatedAt } };
}
const persisted = (queries) => ({ timestamp: 1, buster: "test", clientState: { mutations: [], queries } });

test("the saved cache keeps the most recently loaded detail pages and every shelf", () => {
  const shelf = detailPage("home-shelf", "user-a", 1, "mixes", "top");
  const albums = Array.from({ length: MAX_PERSISTED_DETAIL_PAGES }, (_, i) => detailPage("album", String(i), 100 + i));
  // One page although its parts loaded at different times; the newest counts.
  const artist = ["profile", "top", "albums", "related"].map((part, i) => detailPage("artist", "9", i === 0 ? 5000 : 2, part));
  const kept = limitDetailPages(persisted([shelf, ...albums, ...artist])).clientState.queries;
  assert.ok(kept.includes(shelf), "shelves are not counted or removed");
  assert.deepEqual(kept.filter(({ queryKey }) => queryKey[0] === "artist"), artist, "a page is kept as a whole");
  assert.deepEqual(kept.filter(({ queryKey }) => queryKey[0] === "album"), albums.slice(1), "only the oldest album went");

  const small = persisted([shelf, ...artist]);
  assert.equal(limitDetailPages(small), small);
});

/** Browser storage with a size limit, as the persister sees it. */
function browserStorage(t, limit) {
  const data = new Map([["sf_downloads", "{}"]]);
  const storage = {
    writes: 0,
    getItem: (key) => data.get(key) ?? null,
    removeItem: (key) => data.delete(key),
    setItem(key, value) {
      storage.writes += 1;
      if (storage.failure) throw storage.failure;
      if (value.length > limit) throw new DOMException("exceeded the quota", "QuotaExceededError");
      data.set(key, value);
    },
  };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  globalThis.window = { localStorage: storage };
  t.after(() => { delete globalThis.window; });
  return { data, storage };
}

test("a full browser storage is reported once, frees the cache and never crashes the app", (t) => {
  const { data, storage } = browserStorage(t, 2000);
  const crashes = [];
  const notices = [];
  const persister = createBrowserQueryPersister((error) => crashes.push(error), (error) => notices.push(error));
  const save = (queries) => {
    persister.persistClient(persisted(queries));
    t.mock.timers.tick(1000);
  };
  save([detailPage("album", "1", 1)]);
  assert.equal(data.size, 2);
  save([detailPage("album", "x".repeat(3000), 2)]);
  assert.deepEqual([...data.keys()], ["sf_downloads"], "its space goes back to the downloads");
  assert.equal(notices.length, 1);
  assert.equal(notices[0].cause.name, "QuotaExceededError");
  const { writes } = storage;
  save([detailPage("album", "1", 3)]);
  assert.equal(storage.writes, writes, "no retries until the next start");
  assert.equal(notices.length, 1);
  assert.deepEqual(crashes, []);
});

test("any other storage failure still stops the app loudly", (t) => {
  const { storage } = browserStorage(t, Infinity);
  storage.failure = new DOMException("access denied", "SecurityError");
  const crashes = [];
  const persister = createBrowserQueryPersister((error) => crashes.push(error), () => assert.fail("not a full storage"));
  persister.persistClient(persisted([]));
  assert.throws(() => t.mock.timers.tick(1000), /UI-Cache konnte nicht gespeichert werden: access denied/);
  assert.equal(crashes.length, 1);
});
