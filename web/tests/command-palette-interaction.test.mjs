import assert from "node:assert/strict";
import { compileInto, compileSource } from "./support/compile.mjs";
import test from "node:test";

const fixture = { hooks: [], effects: [], cursor: 0, nextEffects: [] };
globalThis.__paletteFixture = fixture;
const moduleUrl = (source) => `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
const stubs = {
  "@/lib/userMessage": new URL("../src/lib/userMessage.ts", import.meta.url).href,
  react: moduleUrl(`
    export function useRef(value) { const f = globalThis.__paletteFixture; const index = f.cursor++; return f.hooks[index] ??= {current: value}; }
    export function useId() { return useRef('palette-list').current; }
    export function useCallback(fn) { return fn; }
    export function useSyncExternalStore(_sub, _client, server) { return server(); }
    export function useState(initial) { const f = globalThis.__paletteFixture; const index = f.cursor++; if (!(index in f.hooks)) f.hooks[index] = initial; return [f.hooks[index], (value) => {f.hooks[index] = typeof value === 'function' ? value(f.hooks[index]) : value;}]; }
    export function useEffect(callback, deps) { const f = globalThis.__paletteFixture; const index = f.cursor++; f.nextEffects.push({index, callback, deps}); }
  `),
  "react/jsx-runtime": import.meta.resolve("react/jsx-runtime"),
  "next/navigation": moduleUrl("export function useRouter() {return {push: (url) => globalThis.__paletteFixture.routes.push(url)};}"),
  "@tanstack/react-query": moduleUrl(`export function useQuery(options) {
    const f = globalThis.__paletteFixture; f.requests.push(options);
    const entity = options.queryKey[1]; const rawError = f.errors[entity];
    const error = !rawError ? null : rawError instanceof Error ? rawError : typeof rawError === 'object' ? Object.assign(new Error(rawError.message ?? 'HTTP ' + rawError.status), rawError) : new Error(rawError);
    return {data: f.data[entity], isError: !!error, error, isFetching: !!f.fetching[entity], isSuccess: options.enabled && !error && !!f.data[entity], refetch: () => {f.retries.push(entity);}};
  }`),
  "@/hooks/useAuth": moduleUrl("export const useMe = () => ({ data: { id: 17 } });"),
  "@/lib/api": moduleUrl("export const api = {};"),
  "@/lib/radioStation": new URL("../src/lib/radioStation.ts", import.meta.url).href,
  "@/lib/catalogQueries": moduleUrl(`
    export const canSearch = true; export const SEARCH_MIN_LENGTH = 2;
    export const normalizeCatalogQuery = (value) => value.trim();
    const options = (entity) => (query) => ({queryKey: ['search', entity, query.trim()]});
    export const searchTracksOptions = options('track'); export const searchArtistsOptions = options('artist');
    export const searchAlbumsOptions = options('album'); export const searchPlaylistsOptions = options('playlist');
  `),
  "@/lib/slugs": new URL("../src/lib/slugs.ts", import.meta.url).href,
  "@/lib/trackArtists": new URL("../src/lib/trackArtists.ts", import.meta.url).href,
  "@/store/player": moduleUrl("export const usePlayerStore = (selector) => selector(globalThis.__paletteFixture.player); usePlayerStore.getState = () => globalThis.__paletteFixture.player;"),
  "@/store/connect": moduleUrl("export const useConnectStore = { getState: () => ({ setSelectorOpen() {} }) };"),
  "@/store/uiModals": moduleUrl("export const useUiModalsStore = { getState: () => ({ setSleepTimerOpen() {}, setAudioEffectsOpen() {}, toggleCinemaMode() {}, setShortcutsOpen() {}, cycleVisualizer() {} }) };"),
  "@/store/toast": moduleUrl("export const toast = { info() {}, success() {}, error() {} };"),
  "@/hooks/useLibrary": moduleUrl("export const usePlaylists = () => globalThis.__paletteFixture.ownPlaylistsQuery ?? { data: globalThis.__paletteFixture.playlists ?? [], isError: false, error: null, isFetching: false, refetch() {} };"),
  "@/hooks/useFollows": moduleUrl("export const useFollowing = () => globalThis.__paletteFixture.followingQuery ?? { data: globalThis.__paletteFixture.following ?? [], isError: false, error: null, isFetching: false, refetch() {} };"),
  "@/lib/rateLimit": new URL("../src/lib/rateLimit.ts", import.meta.url).href,
  "@/components/icons": moduleUrl("export function SearchIcon() {return null;} export const CloseIcon = SearchIcon; export const PlayIcon = SearchIcon;"),
  "@/components/CoverPlaceholder": moduleUrl("export default function CoverPlaceholder() {return null;}"),
  "@/components/SearchField": moduleUrl("export default function SearchField() {return null;}"),
  "@/hooks/useDialogFocus": moduleUrl("export function useDialogFocus() {}"),
  "@/hooks/useSearchInput": moduleUrl("export function useSearchInput(seed) {const f = globalThis.__paletteFixture; f.seeds.push(seed); return f.search;}"),
  "@/hooks/useSearchNavigation": moduleUrl("export function useSearchNavigation() {return globalThis.__paletteFixture.navigation;}"),
  "@/hooks/useRecentSearches": moduleUrl("export function useRecentSearches() {return globalThis.__paletteFixture.history;}"),
  // The library index is the real one, built from the fixture's saved songs.
  "@/lib/libraryMatch": new URL("../src/lib/libraryMatch.ts", import.meta.url).href,
  "@/hooks/useLibraryTracks": moduleUrl(`import {indexLibraryTracks} from ${JSON.stringify(new URL("../src/lib/libraryMatch.ts", import.meta.url).href)}; export function useLibraryTracks() {const f = globalThis.__paletteFixture; return {index: indexLibraryTracks(f.library), likes: f.likes};}`),
  "./commandPaletteModel": new URL("../src/components/commandPaletteModel.ts", import.meta.url).href,
};
await compileInto(stubs, [
  ["@/components/icons", "src/components/icons.tsx"],
  ["@/components/feedbackIcons", "src/components/feedbackIcons.tsx"],
  ["@/hooks/useCatalogSearch", "src/hooks/useCatalogSearch.ts"],
  ["@/hooks/useLyricSearch", "src/hooks/useLyricSearch.ts"],
  ["@/lib/searchFeedback", "src/lib/searchFeedback.ts"],
  ["@/components/SearchFeedback", "src/components/SearchFeedback.tsx"],
]);
const { PaletteDialog } = await import(await compileSource("src/components/CommandPalette.tsx", stubs));

function unmount() {
  for (const effect of fixture.effects) effect?.cleanup?.();
  fixture.effects = [];
}
function setup({ input = "Queen", query = input.trim(), preparing = false, data = {}, errors = {}, fetching = {}, recent = [], library = [], likesError = null, playlistsError = null, followingError = null } = {}) {
  unmount();
  Object.assign(fixture, {
    hooks: [], effects: [], cursor: 0, nextEffects: [], data, errors, fetching,
    requests: [], retries: [], played: [], routes: [], remembered: [], fullSearches: [], closed: 0, seeds: [],
  });
  fixture.search = {
    input, query, preparing,
    setInput(value) { this.input = value; this.preparing = value.trim() !== this.query; },
    clear() { this.input = ""; this.query = ""; this.preparing = false; },
    setComposing(value) { this.preparing = value; },
  };
  fixture.library = library;
  fixture.likes = { isError: !!likesError, error: likesError ? new Error(likesError) : null, isFetching: false, refetch: () => {fixture.retries.push("likes");} };
  fixture.ownPlaylistsQuery = { data: [], isError: !!playlistsError, error: playlistsError ? new Error(playlistsError) : null, isFetching: false, refetch: () => {fixture.retries.push("own-playlists");} };
  fixture.followingQuery = { data: [], isError: !!followingError, error: followingError ? new Error(followingError) : null, isFetching: false, refetch: () => {fixture.retries.push("following");} };
  fixture.history = {
    recent, remember: (value) => fixture.remembered.push(value), remove: (value) => { fixture.history.recent = fixture.history.recent.filter((entry) => entry !== value); }, clear: () => { fixture.history.recent = []; },
  };
  fixture.navigation = { input, query, openResults: (value) => {fixture.fullSearches.push(value); fixture.history.remember(value);} };
  fixture.player = {
    playQueue: (tracks, index, context) => fixture.played.push({tracks, index, context}),
  };
}
function nodes(node, predicate, found = []) {
  if (!node || typeof node !== "object") return found;
  if (Array.isArray(node)) { for (const child of node) nodes(child, predicate, found); return found; }
  if (typeof node.type === "function" && node.type.name === "SearchFeedback") {
    return nodes(node.type(node.props), predicate, found);
  }
  if (predicate(node)) found.push(node);
  nodes(node.props?.children, predicate, found);
  return found;
}
function textOf(node) {
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (node && typeof node === "object") return textOf(node.props?.children);
  return typeof node === "string" ? node : "";
}
function render() {
  fixture.cursor = 0;
  fixture.nextEffects = [];
  const tree = PaletteDialog({ onClose: () => {fixture.closed += 1;} });
  for (const effect of fixture.nextEffects) {
    const previous = fixture.effects[effect.index];
    if (previous && effect.deps.every((value, index) => Object.is(value, previous.deps[index]))) continue;
    previous?.cleanup?.();
    fixture.effects[effect.index] = {...effect, cleanup: effect.callback()};
  }
  return {
    tree,
    field: nodes(tree, (node) => typeof node.type === "function" && node.type.name === "SearchField")[0].props,
    rows: nodes(tree, (node) => node.props?.role === "option").map((node) => node.props),
    buttons: nodes(tree, (node) => node.type === "button").map((node) => node.props),
    alerts: nodes(tree, (node) => node.props?.role === "alert"),
  };
}
function key(field, value, overrides = {}) {
  const event = {key: value, nativeEvent: {isComposing: false}, preventDefault() {}, ...overrides};
  field.inputProps.onKeyDown(event);
}
const track = {id: "916424", title: "Without Me", artist: "Eminem", cover: "", album: "", duration_sec: 290};

test("palette requests every entity using the same canonical query", () => {
  setup({ data: {track: [track]} });
  render();
  assert.deepEqual(fixture.requests.filter(r => r.enabled).map((request) => request.queryKey), [["search", "track", "Queen"], ["search", "artist", "Queen"], ["search", "album", "Queen"], ["search", "playlist", "Queen"], ["search", "lyrics", "Queen", 17]]);
  assert.ok(fixture.requests.every(r => r.enabled));
  assert.deepEqual(fixture.remembered, []);
});
test("typing hides obsolete rows and rejects a click captured before the draft changed", async () => {
  setup({ data: {track: [track]} });
  const first = render();
  first.field.onValueChange("Daft Punk");
  await first.rows[0].onClick();
  assert.deepEqual(fixture.played, []);
  assert.deepEqual(fixture.remembered, []);
  assert.equal(render().rows.length, 0);
  assert.ok(fixture.requests.slice(-5).every((request) => !request.enabled));
});
test("Enter opens current full results while preparing; modifier Enter bypasses quick playback", () => {
  setup({ input: "Daft Punk", query: "Queen", preparing: true, data: {track: [track]} });
  key(render().field, "Enter");
  assert.deepEqual(fixture.fullSearches, ["Daft Punk"]);
  assert.deepEqual(fixture.played, []);
  setup({ data: {track: [track]} });
  key(render().field, "Enter", {ctrlKey: true});
  assert.deepEqual(fixture.fullSearches, ["Queen"]);
  assert.deepEqual(fixture.played, []);
});
test("Enter activates a ready track and only confirmed activation updates history", () => {
  setup({ data: {track: [track]} });
  key(render().field, "Enter");
  assert.deepEqual(fixture.played, [{tracks: [track], index: 0, context: "Suche: Queen"}]);
  assert.deepEqual(fixture.remembered, ["Queen"]);
  assert.equal(fixture.closed, 1);
});
test("selection survives a late track response inserted before a chosen artist", () => {
  setup({ data: {artist: [{id: "27", name: "Queen", picture: ""}]} });
  let screen = render();
  screen.rows[0].onMouseEnter();
  fixture.data.track = [track];
  screen = render();
  assert.equal(screen.rows[1]["aria-selected"], true);
  key(screen.field, "Enter");
  assert.deepEqual(fixture.routes, ["/artist/27"]);
  assert.deepEqual(fixture.played, []);
});
test("empty-query history uses full navigation and never records on blur", () => {
  setup({ input: "", recent: ["Queen"] });
  const screen = render();
  assert.equal(screen.field.inputProps.onBlur, undefined);
  screen.buttons.find((button) => Array.isArray(button.children) && button.children.some((child) => child?.props?.children === "Queen")).onClick();
  assert.deepEqual(fixture.fullSearches, ["Queen"]);
  assert.deepEqual(fixture.remembered, ["Queen"]);
});
test("clear is immediate and no one-character query starts providers", () => {
  setup({ data: {track: [track]} });
  render().field.onClear();
  assert.equal(render().rows.length, 0);
  setup({ input: "Q" });
  render();
  assert.ok(fixture.requests.every((request) => !request.enabled));
});
test("a playlist opens its detail page instead of starting playback", () => {
  setup({data: {playlist: [{id: "908622995", title: "Rap Bangers", cover: "", track_count: 50}]}});
  const screen = render();
  screen.rows[0].onClick();
  assert.deepEqual(fixture.routes, ["/deezer-playlist/908622995"]);
  assert.deepEqual(fixture.played, []);
  assert.deepEqual(fixture.remembered, ["Queen"]);
  assert.equal(fixture.closed, 1);
});
test("source errors expose details and retry only the failed source", () => {
  setup({errors: {artist: "HTTP 503: upstream unavailable"}, data: {track: [track]}});
  const screen = render();
  assert.equal(screen.rows.length, 1);
  assert.match(textOf(screen.alerts[0]), /HTTP 503/);
  screen.buttons.find((button) => textOf(button.children) === "Erneut versuchen").onClick();
  assert.deepEqual(fixture.retries, ["artist"]);
});
test("IME Enter does not play or navigate and the palette seed remains fixed", () => {
  setup({data: {track: [track]}});
  const first = render();
  key(first.field, "Enter", {nativeEvent: {isComposing: true}});
  fixture.navigation.input = "changed global query";
  render();
  assert.deepEqual(fixture.seeds, ["Queen", "Queen"]);
  assert.deepEqual(fixture.played, []);
  assert.deepEqual(fixture.fullSearches, []);
});

const liked = {id: "7", title: "Killer Queen", artist: "Queen", cover: "", album: "Sheer Heart Attack", duration_sec: 180};
const likedToo = {id: "8", title: "Radio Ga Ga", artist: "Queen", cover: "", album: "The Works", duration_sec: 340};

test("saved songs matching the draft are listed and playable before the query settles", () => {
  setup({ input: "queen", query: "", preparing: true, library: [liked, likedToo, track] });
  const screen = render();
  assert.ok(fixture.requests.every((request) => !request.enabled), "no catalog request yet");
  assert.deepEqual(screen.rows.map((row) => row.id), ["palette-list-library-7", "palette-list-library-8"]);
  assert.equal(screen.rows[0]["aria-selected"], true);
  const status = nodes(screen.tree, (node) => node.props?.role === "status" || node.props?.role === "listbox").map((node) => node.props.role);
  assert.deepEqual(status, ["listbox", "status"], "the loading placeholder follows the saved songs");
  key(screen.field, "Enter");
  assert.deepEqual(fixture.played, [{tracks: [liked, likedToo], index: 0, context: "Bibliothek: queen"}]);
  assert.deepEqual(fixture.remembered, ["queen"]);
  assert.deepEqual(fixture.fullSearches, []);
  assert.equal(fixture.closed, 1);
});
test("a catalog track already listed from the library appears once and each group plays its own queue", () => {
  const other = {id: "9", title: "Queen of Hearts", artist: "Juice Newton", cover: "", album: "", duration_sec: 200};
  setup({ library: [liked], data: {track: [liked, other]} });
  const screen = render();
  assert.deepEqual(screen.rows.map((row) => row.id), ["palette-list-library-7", "palette-list-track-9"]);
  screen.rows[1].onClick();
  assert.deepEqual(fixture.played, [{tracks: [liked, other], index: 1, context: "Suche: Queen"}]);
});
test("a saved song stays when the catalog fails or finds nothing, and a stale row only plays if it still matches", () => {
  setup({ library: [liked], errors: {track: "HTTP 503"} });
  let screen = render();
  assert.equal(screen.rows.length, 1);
  assert.equal(screen.alerts.length, 1);
  setup({ library: [liked], data: {track: [], artist: [], album: [], playlist: []} });
  screen = render();
  assert.equal(screen.rows.length, 1);
  assert.equal(nodes(screen.tree, (node) => node.props?.role === "status").length, 0, "no empty state next to a library match");
  screen.field.onValueChange("Radio");
  screen.rows[0].onClick();
  assert.deepEqual(fixture.played, []);
  screen.field.onValueChange("killer");
  screen.rows[0].onClick();
  assert.deepEqual(fixture.played, [{tracks: [liked], index: 0, context: "Bibliothek: killer"}]);
});
test("a failed liked-songs request is reported with its cause and can be retried", () => {
  setup({ input: "queen", query: "", preparing: true, likesError: "HTTP 500" });
  const screen = render();
  assert.match(textOf(screen.alerts[0]), /HTTP 500.*Lieblingssongs konnten nicht geladen werden/);
  screen.buttons.find((button) => textOf(button.children) === "Erneut versuchen").onClick();
  assert.deepEqual(fixture.retries, ["likes"]);
  setup({ input: "q", likesError: "HTTP 500" });
  assert.equal(render().alerts.length, 0);
});
test("failed playlists and followed-artists queries are surfaced loudly with retry instead of swallowed", () => {
  setup({ input: "queen", query: "", preparing: true, playlistsError: "HTTP 502", followingError: "HTTP 503" });
  const screen = render();
  assert.equal(screen.alerts.length, 1);
  assert.match(textOf(screen.alerts[0]), /Deine Playlists.*HTTP 502/);
  assert.match(textOf(screen.alerts[0]), /Gefolgte Künstler.*HTTP 503/);
  screen.buttons.find((button) => textOf(button.children) === "Erneut versuchen").onClick();
  assert.deepEqual(fixture.retries, ["own-playlists", "following"]);
});
test("preparing and command mode detach catalog query keys immediately to abort superseded requests", () => {
  setup({ input: "> sleep", query: "Queen", preparing: false });
  render();
  assert.ok(fixture.requests.every((request) => !request.enabled && request.queryKey[2] === ""));
});
test("simultaneous 429 rate limits in command palette consolidate into one alert with Retry-After", () => {
  const rateLimit = { status: 429, retryAfterSec: 4, message: "Deezer rate limit reached. Retry after 4s." };
  setup({ errors: { track: rateLimit, artist: rateLimit, album: rateLimit, playlist: rateLimit } });
  const screen = render();
  assert.equal(screen.alerts.length, 1);
  assert.match(textOf(screen.alerts[0]), /Zu viele Suchanfragen.*Titel, Künstler, Alben und Playlists/);
  const retryButton = screen.buttons.find((button) => textOf(button.children).includes("Erneut versuchen (4 s)"));
  assert.equal(retryButton.disabled, true);
  key(screen.field, "Enter");
  assert.deepEqual(fixture.retries, []);
  assert.equal(fixture.closed, 0);
});

test("Enter recovers a palette with no selectable results without leaving the dialog", () => {
  setup({ errors: { track: "HTTP 503", album: "HTTP 503" } });
  key(render().field, "Enter");
  assert.deepEqual(fixture.retries, ["track", "album"]);
  assert.equal(fixture.closed, 0);
});

test("cached catalog rows stay selectable after a failed refresh, with a single safe retry", () => {
  const failure = { status: 500, message: "Deezer error: HTTPSConnectionPool Read timed out." };
  setup({ data: {track: [track]}, errors: {track: failure, artist: failure, album: failure} });
  const screen = render();
  assert.equal(screen.alerts.length, 1);
  assert.doesNotMatch(textOf(screen.alerts[0]), /ConnectionPool/);
  screen.buttons.find((button) => textOf(button.children) === "Erneut versuchen").onClick();
  assert.deepEqual(fixture.retries, ["track", "artist", "album"]);
  screen.rows[0].onClick();
  assert.equal(fixture.played[0].tracks[0].id, track.id);
});


test("palette opens the first matching line and never sends text mode to the catalog", () => {
  for (const textOnly of [false, true]) {
    const phrase = "kurzer test";
    const line = { track, excerpt: phrase, highlights: [0, 1], times: [23, 45], approximate: false };
    setup({ input: phrase, query: phrase, data: { lyrics: [line] } });
    fixture.navigation.tab = textOnly ? "lyrics" : "all";
    const seeks = [];
    Object.assign(fixture.player, {queue: [track], index: 0, isPlaying: true, seek: t => seeks.push(t)});
    const view = render();
    assert.equal(view.rows.length, 1);
    assert.ok(textOf(view.rows[0].children).includes(phrase));
    const enabled = fixture.requests.filter(r => r.enabled).map(r => r.queryKey[1]);
    assert.deepEqual(enabled, textOnly ? ["lyrics"] : ["track", "artist", "album", "playlist", "lyrics"]);
    view.rows[0].onClick();
    assert.deepEqual(seeks, [23]);
    assert.deepEqual(fixture.played, []);
    assert.deepEqual(fixture.remembered, []);
    assert.equal(fixture.closed, 1);
  }
});
