import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { compileSource, moduleUrl } from "./support/compile.mjs";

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
  location: { pathname: "/karaoke", search: "" },
  dispatchEvent: () => true,
  setTimeout: () => 0,
  clearTimeout: () => {},
};

const { decodeKaraokeLibrary, formatKaraokeStorageBytes } = await import(
  "../src/lib/karaoke/library.ts"
);
const { matchesTrackFilter } = await import("../src/app/library/_tabs/filter.ts");
const { KARAOKE_QUEUE_MAX_ITEMS, useKaraokeQueueStore } = await import(
  "../src/store/karaokeQueue.ts"
);
resolver.deregister();

test("decodeKaraokeLibrary decodes valid payloads, normalizes duration fields, and fails loudly on drift", () => {
  const decoded = decodeKaraokeLibrary({
    tracks: [
      {
        track: {
          id: 900001,
          title: "Haus am See",
          artist: "Peter Fox",
          artist_id: 42,
          artists: [
            { id: 42, name: "Peter Fox" },
            { id: 99, name: "Cold Steel" },
          ],
          album: "Stadtaffe",
          album_id: 777,
          cover: "https://cdn/cover.jpg",
          duration: 216,
        },
        prepared_at: "2026-12-08T12:00:00Z",
        duration_s: 215.7,
        lyrics_source: "karaoke-ref-aligned",
        word_alignment: { aligned_lines: 34, text_lines: 34 },
        pitch_summary: {
          note_count: 318,
          golden_count: 6,
          min_midi: 50,
          max_midi: 80,
          median_midi: 62.4,
        },
        storage_bytes: 11_953_766,
      },
    ],
  });

  assert.equal(decoded.tracks.length, 1);
  const entry = decoded.tracks[0];
  assert.equal(entry.track.id, "900001");
  assert.equal(entry.track.duration_sec, 216);
  assert.equal(entry.track.artists?.length, 2);
  assert.equal(entry.word_alignment?.aligned_lines, 34);
  assert.equal(entry.pitch_summary?.golden_count, 6);
  assert.equal(entry.storage_bytes, 11_953_766);
  assert.equal(formatKaraokeStorageBytes(11_953_766), "11,4 MB");
  assert.equal(formatKaraokeStorageBytes(840_000), "820 KB");
  assert.throws(
    () =>
      decodeKaraokeLibrary({
        tracks: [
          {
            track: { id: "1", title: "X", artist: "Y" },
            storage_bytes: -10,
          },
        ],
      }),
    /storage_bytes/,
  );

  // Fallback to duration_s when track lacks duration_sec/duration.
  const fallback = decodeKaraokeLibrary({
    tracks: [
      {
        track: { id: "abc", title: "Solo", artist: "Artist" },
        prepared_at: null,
        duration_s: 184.4,
        lyrics_source: null,
        word_alignment: null,
        pitch_summary: null,
      },
    ],
  });
  assert.equal(fallback.tracks[0].track.duration_sec, 184);

  // Strict drift rejection.
  assert.throws(() => decodeKaraokeLibrary({}), /KaraokeLibrary\.tracks muss eine Liste sein/);
  assert.throws(
    () => decodeKaraokeLibrary({ tracks: [{ track: { id: "", title: "X", artist: "Y" } }] }),
    /track\.id/,
  );
  assert.throws(
    () =>
      decodeKaraokeLibrary({
        tracks: [
          {
            track: { id: "1", title: "X", artist: "Y" },
            pitch_summary: { note_count: 10 },
          },
        ],
      }),
    /Pitch-Summary-Felder/,
  );
});

test("matchesTrackFilter matches titles, primary artists, featured credits, albums, and multi-token queries", () => {
  const track = {
    title: "Über den Wolken",
    artist: "K.I.Z",
    artists: [
      { id: 1, name: "K.I.Z" },
      { id: 2, name: "Henning May" },
    ],
    album: "Hurra die Welt geht unter",
  };

  assert.equal(matchesTrackFilter("", track), true);
  assert.equal(matchesTrackFilter("wolken", track), true);
  assert.equal(matchesTrackFilter("über", track), true);
  assert.equal(matchesTrackFilter("k.i.z", track), true);
  assert.equal(matchesTrackFilter("henning may", track), true);
  assert.equal(matchesTrackFilter("henning wolken", track), true);
  assert.equal(matchesTrackFilter("hurra", track), true);
  assert.equal(matchesTrackFilter("max mustermann", track, "Max Mustermann"), true);
  assert.equal(matchesTrackFilter("henning linkin", track), false);
});

test("enqueueReadyTracks appends already-ready tracks with zero network calls, dedupes, and respects cap", () => {
  let fetchCalled = false;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    fetchCalled = true;
    throw new Error("enqueueReadyTracks must never trigger backend compute");
  };
  try {
    useKaraokeQueueStore.setState({ items: [], readyIds: {} });
    const batch = Array.from({ length: KARAOKE_QUEUE_MAX_ITEMS + 5 }, (_, idx) => ({
      id: String(idx + 1),
      title: `Ready ${idx + 1}`,
      artist: "Artist",
      album: "Album",
      cover: "",
      duration_sec: 180,
    }));
    const addedFirst = useKaraokeQueueStore.getState().enqueueReadyTracks(batch);
    assert.equal(addedFirst, KARAOKE_QUEUE_MAX_ITEMS);
    assert.equal(useKaraokeQueueStore.getState().items.length, KARAOKE_QUEUE_MAX_ITEMS);
    assert.equal(useKaraokeQueueStore.getState().readyIds["1"], true);

    // Duplicate call adds 0 and still performs 0 network requests.
    const addedDup = useKaraokeQueueStore.getState().enqueueReadyTracks(batch.slice(0, 3));
    assert.equal(addedDup, 0);
    assert.equal(fetchCalled, false);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("findActiveLineIndex in KaraokeLyrics never stalls on a non-monotonic outlier timestamp", async () => {
  const reactUrl = import.meta.resolve("react");
  const { findActiveLineIndex } = await import(
    await compileSource(
      "src/components/karaoke/KaraokeLyrics.tsx",
      {
        react: reactUrl,
        "react/jsx-runtime": import.meta.resolve("react/jsx-runtime"),
        "@/lib/audioIntelligence": moduleUrl("export const wordKaraokeProgress = () => 0;"),
        "./karaoke.module.css": moduleUrl("export default {};"),
      },
      "karaoke-lyrics-sync",
    )
  );

  const lines = [
    { t: 5.0, text: "Erste Zeile", words: [{ t: 5.0, end: 8.0, text: "Erste" }] },
    { t: 90.0, text: "Ausreißer", words: [{ t: 90.0, end: 92.0, text: "Ausreißer" }] },
    { t: 12.0, text: "Dritte Zeile", words: [{ t: 12.0, end: 15.0, text: "Dritte" }] },
    { t: 16.0, text: "Vierte Zeile", words: [{ t: 16.0, end: 19.0, text: "Vierte" }] },
  ];

  assert.equal(findActiveLineIndex(lines, 2.0), -1);
  assert.equal(findActiveLineIndex(lines, 6.0), 0);
  // Must advance to index 2 and 3 despite index 1 jumping out-of-order to 90s!
  assert.equal(findActiveLineIndex(lines, 13.0), 2);
  assert.equal(findActiveLineIndex(lines, 17.5), 3);
  assert.equal(findActiveLineIndex(lines, 91.0), 1);
});

test("useKaraokeQueueSync streams on /karaoke with empty queue and detects snapshot readiness drift", async () => {
  const reactUrl = import.meta.resolve("react");
  const { shouldOpenKaraokeEventStream, snapshotChangedReadyIds } = await import(
    await compileSource(
      "src/hooks/useKaraokeQueueSync.ts",
      {
        react: reactUrl,
        "next/navigation": moduleUrl(
          "export const usePathname = () => '/karaoke'; export const useRouter = () => ({ push() {} });",
        ),
        "@tanstack/react-query": moduleUrl("export const useQueryClient = () => ({ invalidateQueries() {} });"),
        "@/lib/api": moduleUrl("export const karaokeGlobalEventsUrl = () => '/api/karaoke/events';"),
        "@/lib/karaoke/library": moduleUrl("export const KARAOKE_LIBRARY_QUERY_KEY = ['karaoke-library'];"),
        "@/store/karaokeQueue": moduleUrl("export const useKaraokeQueueStore = () => null;"),
        "@/store/player": moduleUrl("export const usePlayerStore = () => null; export const currentTrack = () => null;"),
        "@/store/toast": moduleUrl("export const toast = { success() {}, error() {}, info() {} };"),
        "@/components/player/usePlayerSideEffects": moduleUrl("export const setNowPlayingOpen = () => {};"),
      },
      "karaoke-queue-sync-helpers",
    )
  );

  // Regression #95: `/karaoke` with empty local queue MUST open SSE!
  assert.equal(
    shouldOpenKaraokeEventStream({
      enabled: true,
      pathname: "/karaoke",
      itemsCount: 0,
      drawerOpen: false,
      karaokeAudioOwned: false,
      activeTrackId: null,
      queuedCount: 0,
    }),
    true,
  );
  // Standalone stage open keeps SSE active even outside `/karaoke` with empty queue.
  assert.equal(
    shouldOpenKaraokeEventStream({
      enabled: true,
      pathname: "/",
      itemsCount: 0,
      drawerOpen: false,
      karaokeAudioOwned: false,
      activeTrackId: null,
      queuedCount: 0,
      hasStageTrack: true,
    }),
    true,
  );
  // Idle non-karaoke route with empty queue stays disconnected.
  assert.equal(
    shouldOpenKaraokeEventStream({
      enabled: true,
      pathname: "/",
      itemsCount: 0,
      drawerOpen: false,
      karaokeAudioOwned: false,
      activeTrackId: null,
      queuedCount: 0,
    }),
    false,
  );
  assert.equal(
    shouldOpenKaraokeEventStream({
      enabled: false,
      pathname: "/karaoke",
      itemsCount: 2,
      drawerOpen: true,
      karaokeAudioOwned: true,
      activeTrackId: "1",
      queuedCount: 1,
    }),
    false,
  );

  // Snapshot readiness drift detection for `KARAOKE_LIBRARY_QUERY_KEY` invalidation.
  assert.equal(
    snapshotChangedReadyIds(
      { "1": true },
      { items: {}, active_track_id: null, queued_track_ids: [], ready_track_ids: ["1"] },
    ),
    false,
  );
  assert.equal(
    snapshotChangedReadyIds(
      { "1": true },
      { items: {}, active_track_id: null, queued_track_ids: [], ready_track_ids: ["1", "2"] },
    ),
    true,
  );
  assert.equal(
    snapshotChangedReadyIds(
      { "1": true, "2": true },
      { items: {}, active_track_id: null, queued_track_ids: [], ready_track_ids: ["1"] },
    ),
    true,
  );
});
