// Long track lists: one like, one song change or one keystroke must not make
// every row work again. Real components in a live React tree, counted renders.
import assert from "node:assert/strict";
import test from "node:test";
import { compileInto, compileSource, moduleUrl } from "./support/compile.mjs";
import { fire, installDom } from "./support/liveDom.mjs";

installDom();
window.getComputedStyle = () => ({ getPropertyValue: () => "#0f0e11" });
const { act, createElement: h, useReducer } = await import("react");
const { createRoot } = await import("react-dom/client");
const { QueryClient, QueryClientProvider, onlineManager } = await import("@tanstack/react-query");
const { create } = await import("zustand");

const fixture = (globalThis.__trackList = {
  rowRenders: [], menuReads: 0, toasts: [], played: [],
  api: {},
  player: create(() => ({
    current: null, isPlaying: false,
    playTrack: () => {}, toggle: () => {}, playNext: () => {}, addToQueue: () => {},
    playQueue: (tracks, index, context) => fixture.played.push({ ids: tracks.map(({ id }) => id), index, context }),
  })),
  karaoke: create(() => ({ readyIds: {}, statuses: {}, items: [] })),
});

const from = (path) => new URL(`../src/${path}`, import.meta.url).href;
const nothing = (...names) => moduleUrl(`${names.map((name) => `export const ${name} = () => null;`).join("")} export default () => null;`);
const stubs = {
  react: import.meta.resolve("react"),
  "react/jsx-runtime": import.meta.resolve("react/jsx-runtime"),
  "react-dom": import.meta.resolve("react-dom"),
  "@tanstack/react-query": import.meta.resolve("@tanstack/react-query"),
  "next/link": moduleUrl(`import {createElement} from ${JSON.stringify(import.meta.resolve("react"))}; export default ({children, ...props}) => createElement("a", props, children);`),
  "next/navigation": moduleUrl("export const useRouter = () => ({push() {}});"),
  "@/lib/api": moduleUrl("export const api = globalThis.__trackList.api; export const trackDownloadUrl = (id) => `/download/${id}`;"),
  "@/store/toast": moduleUrl("const add = (message) => { globalThis.__trackList.toasts.push(message); }; export const toast = {error: add, info: add, success: add};"),
  "@/store/player": moduleUrl("export const isQueueDocked = () => true; export const QUEUE_DOCK_QUERY = '(min-width: 1280px)'; export const usePlayerStore = globalThis.__trackList.player; export const currentTrack = (state) => state.current;"),
  "@/store/party": moduleUrl("export const usePartyStore = (select) => select({active: false, detached: false});"),
  "@/store/karaokeQueue": moduleUrl("export const useKaraokeQueueStore = globalThis.__trackList.karaoke;"),
  "@/store/addToPlaylist": nothing("openAddToPlaylist"),
  "@/lib/radioStation": new URL("../src/lib/radioStation.ts", import.meta.url).href,
  "@/hooks/useAuth": moduleUrl("export const useMe = () => ({data: {id: 1, is_approved: true}});"),
  "@/hooks/usePlaylistFolders": nothing("usePlaylistFoldersKey"),
  "@/hooks/useKaraokeQueueSync": nothing("openKaraokeQueueDrawer", "openTrackInKaraoke"),
  "@/hooks/useDialogFocus": nothing("useDialogFocus"),
  "@/hooks/useDownloadTemplates": moduleUrl("export const useDownloadTemplates = () => { globalThis.__trackList.menuReads += 1; return {data: {templates: []}, error: null}; };"),
  "@/components/icons": nothing("PlayIcon", "PauseIcon", "HeartIcon", "ShuffleIcon", "SearchIcon", "DownloadIcon", "MicrophoneIcon", "MoreIcon", "MusicNoteIcon", "NextIcon", "PlusIcon", "QueueIcon", "RadioIcon", "TrashIcon", "UserIcon"),
  "@/components/CacheMarker": nothing(),
  "@/components/EqualizerBars": nothing(),
  "@/components/karaoke/KaraokeMarker": nothing(),
  "@/components/ui/Cover": nothing(),
  // Rendered exactly once per row render, so it counts them.
  "@/components/ArtistLinks": moduleUrl("export default ({track}) => { globalThis.__trackList.rowRenders.push(track.id); return track.artist; };"),
  "./trackList.module.css": moduleUrl("export default {};"),
  "./LikeButton.module.css": moduleUrl("export default {};"),
  "./LikeButton.motion": from("components/LikeButton.motion.ts"),
  "@/lib/trackIdentity": from("lib/trackIdentity.ts"),
  "@/lib/playlistFolders": from("lib/playlistFolders.ts"),
  "@/lib/pendingLikes": from("lib/pendingLikes.ts"),
  "@/lib/userMessage": from("lib/userMessage.ts"),
  "@/lib/downloadTemplates": from("lib/downloadTemplates.ts"),
  "@/lib/format": from("lib/format.ts"),
  "@/lib/trackDrag": from("lib/trackDrag.ts"),
  "./filter": from("app/library/_tabs/filter.ts"),
};
await compileInto(stubs, [
  ["@/hooks/useLibrary", "src/hooks/useLibrary.ts"],
  ["@/components/ContextMenu", "src/components/ContextMenu.tsx"],
  ["@/components/useDownloadMenuItems", "src/components/useDownloadMenuItems.tsx"],
  ["@/components/TrackMenu", "src/components/TrackMenu.tsx"],
  ["@/components/LikeButton", "src/components/LikeButton.tsx"],
  ["@/components/TrackRow", "src/components/TrackRow.tsx"],
  ["./ListFilter", "src/app/library/_tabs/ListFilter.tsx"],
], "track list");
const { default: LikeButton } = await import(stubs["@/components/LikeButton"]);
const { default: TrackRow } = await import(stubs["@/components/TrackRow"]);
const { default: TrackContext } = await import(await compileSource("src/components/TrackContext.tsx", stubs));
const { default: QueueSidebar } = await import(await compileSource("src/components/QueueSidebar.tsx", {
  ...stubs,
  "@/store/party": moduleUrl("export const usePartyStore = (select) => select({active: false});"),
  "@/store/saveAsPlaylist": nothing("openSaveAsPlaylist"),
  "@/components/icons": nothing("CloseIcon", "SavePlaylistIcon", "UsersIcon"),
  "@/components/queue/QueueList": moduleUrl(`import {createElement} from ${JSON.stringify(stubs.react)}; export const useUpcomingQueue = () => ({upcoming: []}); export default () => { globalThis.__trackList.queueRenders += 1; return createElement("ul", {"data-queue-list": ""}); };`),
  "@/components/queue/useClearQueueWithUndo": moduleUrl("export const useClearQueueWithUndo = () => ({});"),
}));
const { default: TrackCollection } = await import(await compileSource("src/app/library/_tabs/TrackCollection.tsx", stubs));

const song = (index, extra) => ({ id: `t${index}`, title: `Song ${index}`, artist: `Artist ${index}`, artist_id: "9", album: `Album ${index}`, album_id: "7", cover: "", duration_sec: 100 + index, isrc: `DEAAA${String(index).padStart(7, "0")}`, ...extra });
const songs = (count) => Array.from({ length: count }, (_, index) => song(index));

async function mount(t, element, likes = []) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  client.setQueryData(["likes"], likes);
  fixture.menuReads = 0;
  fixture.api.likes = async () => client.getQueryData(["likes"]);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const render = (next) => act(async () => root.render(h(QueryClientProvider, { client }, next)));
  await render(element);
  t.after(async () => {
    await act(async () => root.unmount());
    document.body.removeChild(container);
    client.clear();
  });
  fixture.toasts.length = 0;
  fixture.rowRenders.length = 0;
  return { client, container, render };
}
const hearts = (container) => container.querySelectorAll('[aria-label="Gefällt mir"]');
const click = (target) => act(async () => { fire(target, "click"); });

test("hearts do not search all remembered likes again when their list renders", async (t) => {
  const rows = 300;
  const list = songs(rows);
  let renderAgain;
  function List() {
    [, renderAgain] = useReducer((count) => count + 1, 0);
    return list.map((track) => h(LikeButton, { key: track.id, track }));
  }
  fixture.api.like = async () => {};
  const { container, client } = await mount(t, h(List));
  await click(hearts(container)[0]);
  await click(hearts(container)[1]);
  assert.equal(client.getMutationCache().getAll().length, 2, "both likes are still remembered");

  // Query keys are hashed with a replacer; nothing else here uses one.
  const stringify = JSON.stringify;
  let hashes = 0;
  JSON.stringify = (value, replacer, space) => {
    if (typeof replacer === "function") hashes += 1;
    return stringify(value, replacer, space);
  };
  t.after(() => { JSON.stringify = stringify; });
  await act(async () => renderAgain());
  // It was rows * rows * remembered likes * 2 = 360,000.
  assert.ok(hashes <= rows * 4, `${hashes} key hashes for ${rows} rows`);
});

test("every heart of one recording waits while it is saved, and no other", async (t) => {
  const single = song(1);
  const albumVersion = { ...song(2), isrc: single.isrc };
  const other = song(3);
  const saving = Promise.withResolvers();
  const saved = [];
  fixture.api.like = (track) => { saved.push(track.id); return saving.promise; };
  const { container } = await mount(t, [single, albumVersion, other].map((track) => h(LikeButton, { key: track.id, track })));
  const busy = () => hearts(container).map((heart) => heart.getAttribute("aria-busy"));
  assert.deepEqual(busy(), ["false", "false", "false"]);
  await click(hearts(container)[0]);
  assert.deepEqual(busy(), ["true", "true", "false"]);
  await click(hearts(container)[1]);
  assert.deepEqual(saved, ["t1"], "the other release cannot send the same like twice");
  await act(async () => saving.resolve());
  assert.deepEqual(busy(), ["false", "false", "false"]);
});

test("a rejected like is taken back and names its cause", async (t) => {
  fixture.api.like = async () => { throw new Error("HTTP 503: Datenbank gesperrt"); };
  fixture.api.unlike = async () => { throw new Error("HTTP 500"); };
  const { container } = await mount(t, [song(1), song(2)].map((track) => h(LikeButton, { key: track.id, track })), [song(2)]);
  const pressed = () => hearts(container).map((heart) => heart.getAttribute("aria-pressed"));
  assert.deepEqual(pressed(), ["false", "true"]);
  await click(hearts(container)[0]);
  await click(hearts(container)[1]);
  assert.deepEqual(pressed(), ["false", "true"]);
  assert.deepEqual(fixture.toasts, [
    "Like konnte nicht gespeichert werden: HTTP 503: Datenbank gesperrt",
    "Like konnte nicht entfernt werden: HTTP 500",
  ]);
});

test("a like dropped from the mutation cache does not leave its heart waiting", async (t) => {
  onlineManager.setOnline(false);
  t.after(() => onlineManager.setOnline(true));
  fixture.api.like = async () => {};
  const { container, client } = await mount(t, h(LikeButton, { track: song(1) }));
  const twin = document.body.appendChild(document.createElement("div"));
  const root = createRoot(twin);
  t.after(async () => { await act(async () => root.unmount()); document.body.removeChild(twin); });
  await act(async () => root.render(h(QueryClientProvider, { client }, h(LikeButton, { track: song(1) }))));
  await click(hearts(container)[0]);
  assert.equal(hearts(twin)[0].getAttribute("aria-busy"), "true", "an offline like is paused, not saved");
  await act(async () => client.getMutationCache().clear());
  assert.equal(hearts(twin)[0].getAttribute("aria-busy"), "false");
});

test("a song change renders the row it leaves and the row it reaches", async (t) => {
  const list = songs(60);
  fixture.player.setState({ current: null, isPlaying: false });
  const { container } = await mount(t, list.map((track, index) => h(TrackRow, { key: track.id, track, index })));
  const current = () => container.querySelectorAll('[data-current="true"]').map((row) => row.getAttribute("data-track-id"));
  await act(async () => fixture.player.setState({ current: list[3], isPlaying: true }));
  assert.deepEqual([current(), new Set(fixture.rowRenders)], [["t3"], new Set(["t3"])]);
  fixture.rowRenders.length = 0;
  await act(async () => fixture.player.setState({ current: list[4] }));
  assert.deepEqual([current(), new Set(fixture.rowRenders)], [["t4"], new Set(["t3", "t4"])]);
  fixture.rowRenders.length = 0;
  await act(async () => fixture.player.setState({ isPlaying: false }));
  assert.deepEqual(new Set(fixture.rowRenders), new Set(["t4"]));
});

test("closed row menus cost nothing; the button and a right-click open the full menu", async (t) => {
  const removed = [];
  const { container } = await mount(t, songs(40).map((track) => h(TrackRow, { key: track.id, track, onRemove: () => removed.push(track.id), onMoveUp: () => {} })));
  assert.equal(fixture.menuReads, 0, "no closed menu loads download templates");
  const menu = () => document.querySelector('[role="menu"]');
  const labels = () => menu().querySelectorAll('[role="menuitem"]').map((item) => item.textContent);

  await click(container.querySelector('[aria-label="Weitere Optionen für Song 5"]'));
  const expected = ["Als Nächstes spielen", "Zur Warteschlange", "Zum Song-Radio", "Als MP3 herunterladen", "Zu Playlist hinzufügen…", "Für Karaoke vorbereiten", "Zum Album", "Zum Künstler", "Nach oben verschieben", "Aus Playlist entfernen"];
  assert.deepEqual(labels(), expected);
  assert.equal(container.querySelectorAll('[aria-expanded="true"]').length, 1);
  await act(async () => { fire(document, "keydown", { key: "Tab" }); });
  assert.equal(menu(), null);

  const row = container.querySelector('[data-track-id="t7"]');
  let prevented;
  await act(async () => { prevented = fire(row, "contextmenu", { clientX: 40, clientY: 50 }).defaultPrevented; });
  assert.equal(prevented, true, "the browser menu stays closed");
  assert.deepEqual(labels(), expected);
  await click(menu().querySelectorAll('[role="menuitem"]').at(-1));
  assert.deepEqual(removed, ["t7"]);
  assert.equal(menu(), null);
});

test("a filtered list keeps its rows, renders only moved ones and plays what is listed", async (t) => {
  const list = [...songs(30), song(29)]; // t29 is listed twice, as in the play history
  fixture.played.length = 0;
  const { container } = await mount(t, h(TrackCollection, { tracks: list, context: "Verlauf", filterLabel: "Suchen" }));
  const rows = () => container.querySelectorAll("[data-track-id]");
  const before = rows();
  assert.equal(before.length, 31);

  const input = container.querySelector("input");
  // React reads the changed value through its own tracker on the element.
  const type = (value) => act(async () => {
    const props = Object.entries(input).find(([key]) => key.startsWith("__reactProps$"))[1];
    props.onChange({ target: { value } });
  });
  await type("song");
  assert.equal(fixture.rowRenders.length, 0, "a term that keeps every song renders no row");
  await type("song 29");
  assert.deepEqual(rows().map((row) => row.getAttribute("data-track-id")), ["t29", "t29"]);
  assert.deepEqual(rows(), [before[29], before[30]], "the same row elements stay mounted");
  await click(rows()[1].querySelector("button"));
  assert.deepEqual(fixture.played, [{ ids: ["t29", "t29"], index: 1, context: "Verlauf" }]);
});

test("a queue row builds its menu, with its own remove label, only on right-click", async (t) => {
  const { container } = await mount(t, songs(20).map((track) => h(TrackContext, { key: track.id, track, onRemove() {}, removeLabel: "Aus Warteschlange entfernen" }, h("p", null, track.title))));
  assert.equal(fixture.menuReads, 0);
  await act(async () => { fire(container.querySelectorAll("p")[3], "contextmenu"); });
  assert.equal(document.querySelectorAll('[role="menuitem"]').at(-1).textContent, "Aus Warteschlange entfernen");
  await act(async () => { fire(document, "keydown", { key: "Tab" }); });
});

test("a closed queue panel does not render its list and keeps it until the panel has slid away", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  window.setTimeout = globalThis.setTimeout;
  window.clearTimeout = globalThis.clearTimeout;
  fixture.queueRenders = 0;
  fixture.player.setState({ queueOpen: false, setQueueOpen() {}, queue: songs(3), queueContext: null, autoRadioLoading: false });
  const { container } = await mount(t, h(QueueSidebar));
  const list = () => container.querySelector("[data-queue-list]");
  await act(async () => fixture.player.setState({ queue: songs(4) }));
  assert.deepEqual([list(), fixture.queueRenders], [null, 0]);
  await act(async () => fixture.player.setState({ queueOpen: true }));
  assert.ok(list(), "the list is there from the first frame of opening");
  await act(async () => fixture.player.setState({ queueOpen: false }));
  await act(async () => t.mock.timers.tick(200));
  assert.ok(list(), "it stays through the 200 ms transition");
  await act(async () => t.mock.timers.tick(200));
  assert.equal(list(), null);
});

test("a menu opened at the bottom edge ends inside the window although it still grows", async (t) => {
  const element = HTMLElement.prototype;
  t.mock.method(element, "getBoundingClientRect", () => ({ left: 0, top: 0, width: 256, height: 388 })); // the animation starts smaller
  t.mock.getter(element, "offsetHeight", () => 400);
  const { default: ContextMenu } = await import(stubs["@/components/ContextMenu"]);
  await mount(t, h(ContextMenu, { x: 40, y: 790, items: [{ label: "A", onClick() {} }], onClose() {} }));
  assert.equal(document.querySelector("[role='menu']").style.top, "392px"); // 800 - 400 - 8
});
