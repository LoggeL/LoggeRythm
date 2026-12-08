import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { beforeEach } from "node:test";

const resolver = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      return nextResolve(
        new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href,
        context,
      );
    }
    return nextResolve(specifier, context);
  },
});

const saved = new Map();
globalThis.localStorage = {
  getItem: (key) => saved.get(key) ?? null,
  setItem: (key, value) => saved.set(key, value),
  removeItem: (key) => saved.delete(key),
  clear: () => saved.clear(),
  key: (index) => Array.from(saved.keys())[index] ?? null,
  get length() {
    return saved.size;
  },
};
globalThis.window = {
  localStorage: globalThis.localStorage,
  location: { pathname: "/", search: "" },
  dispatchEvent: () => true,
  setTimeout: () => 0,
  clearTimeout: () => {},
};

const fetchCalls = [];
let fetchHandler = async () => {
  throw new Error("Unexpected fetch call");
};
globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  const method = (init.method ?? "GET").toUpperCase();
  const body =
    typeof init.body === "string" ? JSON.parse(init.body) : undefined;
  fetchCalls.push({ url, method, body });
  return fetchHandler(url, method, body);
};

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeTrack(id, title = `Track ${id}`) {
  return {
    id: String(id),
    title,
    artist: `Artist ${id}`,
    album: `Album ${id}`,
    cover: "",
    duration_sec: 210,
  };
}

function makeStatus(id, status, overrides = {}) {
  return {
    track_id: String(id),
    status,
    stage:
      status === "ready"
        ? "ready"
        : status === "preparing"
          ? "separating"
          : status === "failed"
            ? "failed"
            : "idle",
    progress: status === "ready" ? 1 : status === "preparing" ? 0.45 : 0,
    stage_progress: status === "ready" ? 1 : 0.45,
    detail: null,
    eta_s: status === "preparing" ? 42 : null,
    error: status === "failed" ? "Worker unavailable" : null,
    prepared_at: status === "ready" ? "2026-12-08T10:00:00Z" : null,
    duration_s: 210,
    lyrics_source: status === "ready" ? "karaoke-ref-aligned" : null,
    word_alignment: null,
    pitch_summary: null,
    timings: null,
    stems:
      status === "ready"
        ? {
            instrumental_url: `/api/karaoke/${id}/stems/instrumental`,
            vocals_url: `/api/karaoke/${id}/stems/vocals`,
          }
        : null,
    queue_position: status === "queued" ? 1 : null,
    ...overrides,
  };
}

const {
  KARAOKE_QUEUE_MAX_ITEMS,
  KARAOKE_QUEUE_STORAGE_KEY,
  useKaraokeQueueStore,
} = await import("../src/store/karaokeQueue.ts");
const { useToastStore } = await import("../src/store/toast.ts");
const { karaokeGlobalEventsUrl } = await import("../src/lib/api.ts");
resolver.deregister();

beforeEach(() => {
  saved.clear();
  fetchCalls.length = 0;
  fetchHandler = async () => {
    throw new Error("Unexpected fetch call");
  };
  useToastStore.setState({ toasts: [] });
  useKaraokeQueueStore.setState(
    {
      items: [],
      statuses: {},
      readyIds: {},
      readyLoaded: false,
      activeTrackId: null,
      queuedTrackIds: [],
      stageTrack: null,
      drawerOpen: false,
      streamError: null,
      reconnectNonce: 0,
    },
    false,
  );
});

test("karaokeGlobalEventsUrl resolves to /api/karaoke/events", () => {
  assert.equal(karaokeGlobalEventsUrl(), "/api/karaoke/events");
});

test("loadReadyIds populates O(1) readyIds map and fails loudly on HTTP error", async () => {
  fetchHandler = async (url, method) => {
    assert.equal(url, "/api/karaoke/ready");
    assert.equal(method, "GET");
    return jsonResponse({ track_ids: ["101", "202"] });
  };

  const ids = await useKaraokeQueueStore.getState().loadReadyIds();
  assert.deepEqual(ids, ["101", "202"]);
  const state = useKaraokeQueueStore.getState();
  assert.equal(state.readyLoaded, true);
  assert.equal(state.readyIds["101"], true);
  assert.equal(state.readyIds["202"], true);
  assert.equal(state.readyIds["303"], undefined);
  assert.equal(state.streamError, null);

  fetchHandler = async () =>
    jsonResponse({ detail: "Karaoke-Worker offline" }, 503);

  await assert.rejects(
    () => useKaraokeQueueStore.getState().loadReadyIds(),
    /Karaoke-Worker offline/,
  );
  assert.match(
    useKaraokeQueueStore.getState().streamError ?? "",
    /Karaoke-Worker offline/,
  );
});

test("enqueue deduplicates, sends 1-based priority, persists only items, and rolls back on failure", async () => {
  fetchHandler = async (url, method, body) => {
    assert.equal(method, "POST");
    const id = url.split("/")[3];
    return jsonResponse(
      makeStatus(id, body.priority === 1 ? "preparing" : "queued", {
        queue_position: body.priority > 1 ? body.priority - 1 : null,
      }),
    );
  };

  const t1 = makeTrack("10", "First Song");
  const t2 = makeTrack("20", "Second Song");

  await useKaraokeQueueStore.getState().enqueue(t1);
  await useKaraokeQueueStore.getState().enqueue(t2);
  // Deduplicate existing entry: should keep index 0 -> priority 1.
  await useKaraokeQueueStore.getState().enqueue(t1, { force: true });

  assert.equal(fetchCalls.length, 3);
  assert.equal(fetchCalls[0].url, "/api/karaoke/10/prepare");
  assert.equal(fetchCalls[0].body.priority, 1);
  assert.equal(fetchCalls[1].url, "/api/karaoke/20/prepare");
  assert.equal(fetchCalls[1].body.priority, 2);
  assert.equal(fetchCalls[2].url, "/api/karaoke/10/prepare");
  assert.equal(fetchCalls[2].body.priority, 1);
  assert.equal(fetchCalls[2].body.force, true);

  const state = useKaraokeQueueStore.getState();
  assert.deepEqual(
    state.items.map((t) => t.id),
    ["10", "20"],
  );
  assert.equal(state.activeTrackId, "10");

  // Persistence stores only `items` under KARAOKE_QUEUE_STORAGE_KEY.
  const persistedRaw = saved.get(KARAOKE_QUEUE_STORAGE_KEY);
  assert.ok(persistedRaw, "queue should persist to localStorage");
  const persisted = JSON.parse(persistedRaw);
  assert.deepEqual(Object.keys(persisted.state), ["items"]);
  assert.deepEqual(
    persisted.state.items.map((t) => t.id),
    ["10", "20"],
  );

  // API error rolls back a brand-new entry and surfaces loud toast + streamError.
  fetchHandler = async () =>
    jsonResponse({ detail: "GPU-Limit erreicht" }, 429);

  const t3 = makeTrack("30", "Rejected Song");
  await assert.rejects(
    () => useKaraokeQueueStore.getState().enqueue(t3),
    /GPU-Limit erreicht/,
  );
  assert.deepEqual(
    useKaraokeQueueStore.getState().items.map((t) => t.id),
    ["10", "20"],
  );
  assert.match(
    useKaraokeQueueStore.getState().streamError ?? "",
    /GPU-Limit erreicht/,
  );
  assert.ok(
    useToastStore
      .getState()
      .toasts.some((toastItem) => toastItem.kind === "error" && /GPU-Limit erreicht/.test(toastItem.message)),
  );
});

test("enqueue enforces maximum queue size loudly", async () => {
  const fifty = Array.from({ length: KARAOKE_QUEUE_MAX_ITEMS }, (_, idx) =>
    makeTrack(String(idx + 1)),
  );
  useKaraokeQueueStore.setState({ items: fifty });

  await assert.rejects(
    () => useKaraokeQueueStore.getState().enqueue(makeTrack("999")),
    new RegExp(`maximal ${KARAOKE_QUEUE_MAX_ITEMS} Songs`),
  );
  assert.equal(fetchCalls.length, 0);
});

test("remove cancels queued or non-active preparing jobs, preserves active stage job, and reorders remaining", async () => {
  const t1 = makeTrack("1");
  const t2 = makeTrack("2");
  const t3 = makeTrack("3");
  const t4 = makeTrack("4");

  useKaraokeQueueStore.setState({
    items: [t1, t2, t3, t4],
    statuses: {
      "1": makeStatus("1", "preparing"),
      "2": makeStatus("2", "queued", { queue_position: 1 }),
      "3": makeStatus("3", "queued", { queue_position: 2 }),
      "4": makeStatus("4", "ready"),
    },
    readyIds: { "4": true },
    activeTrackId: "1",
    queuedTrackIds: ["2", "3"],
  });

  fetchHandler = async (url, method, body) => {
    if (method === "DELETE") {
      const id = url.split("/")[3];
      return jsonResponse(makeStatus(id, "not_prepared"));
    }
    if (url === "/api/karaoke/queue/reorder" && method === "POST") {
      return jsonResponse({
        items: {
          "1": makeStatus("1", "preparing"),
          "3": makeStatus("3", "queued", { queue_position: 1 }),
          "4": makeStatus("4", "ready"),
        },
        active_track_id: "1",
        queued_track_ids: body.track_ids.filter((id) => id === "3"),
      });
    }
    throw new Error(`Unexpected ${method} ${url}`);
  };

  // Removing queued track "2" cancels it AND reorders remaining queued track "3".
  await useKaraokeQueueStore.getState().remove("2", "1");
  assert.equal(fetchCalls[0].method, "DELETE");
  assert.equal(fetchCalls[0].url, "/api/karaoke/2/prepare");
  assert.equal(fetchCalls[1].method, "POST");
  assert.equal(fetchCalls[1].url, "/api/karaoke/queue/reorder");
  assert.deepEqual(fetchCalls[1].body, { track_ids: ["1", "3", "4"] });

  // Removing track "1" when it IS the activeStageTrackId must NOT cancel compute.
  fetchCalls.length = 0;
  await useKaraokeQueueStore.getState().remove("1", "1");
  assert.equal(
    fetchCalls.some((call) => call.method === "DELETE"),
    false,
  );

  // Removing ready track "4" must NOT call DELETE.
  fetchCalls.length = 0;
  await useKaraokeQueueStore.getState().remove("4", "1");
  assert.equal(
    fetchCalls.some((call) => call.method === "DELETE"),
    false,
  );
});

test("move reorders items and syncs backend priority order", async () => {
  const t1 = makeTrack("1");
  const t2 = makeTrack("2");
  const t3 = makeTrack("3");
  useKaraokeQueueStore.setState({ items: [t1, t2, t3] });

  fetchHandler = async (url, method, body) => {
    assert.equal(url, "/api/karaoke/queue/reorder");
    assert.equal(method, "POST");
    assert.deepEqual(body, { track_ids: ["2", "3", "1"] });
    return jsonResponse({
      items: {
        "2": makeStatus("2", "queued", { queue_position: 1 }),
        "3": makeStatus("3", "queued", { queue_position: 2 }),
        "1": makeStatus("1", "queued", { queue_position: 3 }),
      },
      active_track_id: null,
      queued_track_ids: ["2", "3", "1"],
    });
  };

  await useKaraokeQueueStore.getState().move(0, 2);
  assert.deepEqual(
    useKaraokeQueueStore.getState().items.map((t) => t.id),
    ["2", "3", "1"],
  );
  assert.deepEqual(useKaraokeQueueStore.getState().queuedTrackIds, ["2", "3", "1"]);
});

test("clear cancels all queued and non-active preparing jobs and reports failures loudly", async () => {
  useKaraokeQueueStore.setState({
    items: [makeTrack("1"), makeTrack("2"), makeTrack("3"), makeTrack("4")],
    statuses: {
      "1": makeStatus("1", "preparing"), // active stage track -> do NOT cancel
      "2": makeStatus("2", "preparing"), // non-active preparing -> cancel
      "3": makeStatus("3", "queued"), // queued -> cancel
      "4": makeStatus("4", "ready"), // ready -> do NOT cancel
    },
  });

  fetchHandler = async (url, method) => {
    assert.equal(method, "DELETE");
    if (url === "/api/karaoke/2/prepare") {
      return jsonResponse(makeStatus("2", "not_prepared"));
    }
    if (url === "/api/karaoke/3/prepare") {
      return jsonResponse({ detail: "Abbruch verweigert" }, 500);
    }
    throw new Error(`Unexpected ${method} ${url}`);
  };

  await assert.rejects(
    () => useKaraokeQueueStore.getState().clear("1"),
    /Abbruch verweigert/,
  );

  assert.deepEqual(
    fetchCalls.map((c) => `${c.method} ${c.url}`).sort(),
    ["DELETE /api/karaoke/2/prepare", "DELETE /api/karaoke/3/prepare"],
  );
  assert.equal(useKaraokeQueueStore.getState().items.length, 0);
  assert.match(
    useKaraokeQueueStore.getState().streamError ?? "",
    /Abbruch verweigert/,
  );
});

test("applyStatus, applySnapshot, syncStatuses, popNext and takeTrack keep readyIds & items synchronized", async () => {
  const t1 = makeTrack("11");
  const t2 = makeTrack("22");
  useKaraokeQueueStore.setState({ items: [t1, t2] });

  useKaraokeQueueStore.getState().applySnapshot({
    items: {
      "11": makeStatus("11", "preparing"),
      "22": makeStatus("22", "queued", { queue_position: 1 }),
    },
    active_track_id: "11",
    queued_track_ids: ["22"],
    ready_track_ids: ["99"],
  });

  assert.equal(useKaraokeQueueStore.getState().readyIds["99"], true);
  assert.equal(useKaraokeQueueStore.getState().activeTrackId, "11");

  // Track 11 completes -> added to readyIds and cleared from activeTrackId.
  useKaraokeQueueStore.getState().applyStatus(makeStatus("11", "ready"));
  assert.equal(useKaraokeQueueStore.getState().readyIds["11"], true);
  assert.equal(useKaraokeQueueStore.getState().activeTrackId, null);

  // syncStatuses fetches POST /api/karaoke/status/batch for persisted queue items.
  fetchHandler = async (url, method, body) => {
    assert.equal(url, "/api/karaoke/status/batch");
    assert.equal(method, "POST");
    assert.deepEqual(body, { track_ids: ["11", "22"] });
    return jsonResponse({
      items: {
        "11": makeStatus("11", "ready"),
        "22": makeStatus("22", "ready"),
      },
      active_track_id: null,
      queued_track_ids: [],
    });
  };
  await useKaraokeQueueStore.getState().syncStatuses();
  assert.equal(useKaraokeQueueStore.getState().readyIds["22"], true);

  const taken = useKaraokeQueueStore.getState().takeTrack("22");
  assert.equal(taken?.id, "22");
  assert.deepEqual(
    useKaraokeQueueStore.getState().items.map((t) => t.id),
    ["11"],
  );

  const popped = useKaraokeQueueStore.getState().popNext();
  assert.equal(popped?.id, "11");
  assert.equal(useKaraokeQueueStore.getState().popNext(), null);

  const prevNonce = useKaraokeQueueStore.getState().reconnectNonce;
  useKaraokeQueueStore.getState().setStreamError("Testfehler");
  useKaraokeQueueStore.getState().reconnectStream();
  assert.equal(useKaraokeQueueStore.getState().streamError, null);
  assert.equal(useKaraokeQueueStore.getState().reconnectNonce, prevNonce + 1);
});

test("openStage, closeStage, deletePrepared, and reprepareTrack manage standalone Karaoke studio state", async () => {
  const track = makeTrack("77", "Stadtaffe");
  useKaraokeQueueStore.setState({
    items: [track],
    readyIds: { "77": true },
    statuses: { "77": makeStatus("77", "ready") },
  });

  useKaraokeQueueStore.getState().openStage(track, { openDrawer: true });
  assert.equal(useKaraokeQueueStore.getState().stageTrack?.id, "77");
  assert.equal(useKaraokeQueueStore.getState().drawerOpen, true);

  // `stageTrack` must NOT be persisted to localStorage (only `items`).
  const persisted = JSON.parse(saved.get(KARAOKE_QUEUE_STORAGE_KEY));
  assert.deepEqual(Object.keys(persisted.state), ["items"]);

  // reprepareTrack calls POST /api/karaoke/77/prepare with force=true & priority=0.
  fetchHandler = async (url, method, body) => {
    assert.equal(url, "/api/karaoke/77/prepare");
    assert.equal(method, "POST");
    assert.equal(body.force, true);
    assert.equal(body.priority, 0);
    return jsonResponse(makeStatus("77", "preparing"));
  };
  await useKaraokeQueueStore.getState().reprepareTrack(track);
  assert.equal(useKaraokeQueueStore.getState().activeTrackId, "77");

  // deletePrepared calls DELETE /api/karaoke/77, clears readyIds/items/stageTrack.
  fetchCalls.length = 0;
  fetchHandler = async (url, method) => {
    assert.equal(url, "/api/karaoke/77");
    assert.equal(method, "DELETE");
    return jsonResponse(makeStatus("77", "not_prepared"));
  };
  await useKaraokeQueueStore.getState().deletePrepared("77", track.title);
  assert.equal(fetchCalls[0].method, "DELETE");
  assert.equal(fetchCalls[0].url, "/api/karaoke/77");
  assert.equal(useKaraokeQueueStore.getState().readyIds["77"], undefined);
  assert.equal(useKaraokeQueueStore.getState().items.length, 0);
  assert.equal(useKaraokeQueueStore.getState().stageTrack, null);

  // deletePrepared fails loudly on HTTP 500.
  fetchHandler = async () => jsonResponse({ detail: "Dateisystem gesperrt" }, 500);
  await assert.rejects(
    () => useKaraokeQueueStore.getState().deletePrepared("77", track.title),
    /Dateisystem gesperrt/,
  );
  assert.match(useKaraokeQueueStore.getState().streamError ?? "", /Dateisystem gesperrt/);

  useKaraokeQueueStore.getState().openStage(track);
  useKaraokeQueueStore.getState().closeStage();
  assert.equal(useKaraokeQueueStore.getState().stageTrack, null);
  assert.equal(useKaraokeQueueStore.getState().drawerOpen, false);
});
