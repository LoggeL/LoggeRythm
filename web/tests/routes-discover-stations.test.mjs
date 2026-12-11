import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { compileInto, compileSource } from "./support/compile.mjs";
import { renderToStaticMarkup } from "react-dom/server";

// The radio stations live on Entdecken (/genre). This drives the real page with
// hook state kept in a fixture, so the captured JSX callbacks are the real ones
// and rapid clicks share the real single-flight lock.

const fixture = {
  stateIndex: 0,
  refIndex: 0,
  states: [],
  refs: [],
  recent: [],
  results: {},
  api: null,
  player: null,
  listStarts: [],
  calls: [],
};
globalThis.__stationsFixture = fixture;

const moduleUrl = (source) =>
  `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
const reactUrl = import.meta.resolve("react");
const empty = moduleUrl("export default function Component() { return null; }");
const stub = (name) => moduleUrl(`import {createElement} from ${JSON.stringify(reactUrl)}; export default function Stub({children}) { return createElement('div', {'data-stub': ${JSON.stringify(name)}}, children); }`);
const imports = {
  react: moduleUrl(`
    export function useState(initial) {
      const fixture = globalThis.__stationsFixture;
      const index = fixture.stateIndex++;
      if (!(index in fixture.states)) fixture.states[index] = initial;
      return [fixture.states[index], (value) => {
        fixture.states[index] = typeof value === 'function' ? value(fixture.states[index]) : value;
      }];
    }
    export function useRef(initial) {
      const fixture = globalThis.__stationsFixture;
      const index = fixture.refIndex++;
      if (!(index in fixture.refs)) fixture.refs[index] = {current: initial};
      return fixture.refs[index];
    }
    export const useDeferredValue = (value) => value;
    export const useEffect = () => {};
    export { Fragment } from ${JSON.stringify(reactUrl)};
  `),
  "react/jsx-runtime": import.meta.resolve("react/jsx-runtime"),
  "next/link": moduleUrl(`import {createElement} from ${JSON.stringify(reactUrl)}; export default function Link({href, children, ...props}) { return createElement('a', {...props, href}, children); }`),
  "@tanstack/react-query": moduleUrl(`export function useQuery(options) {
    const result = globalThis.__stationsFixture.results[options.queryKey[0]];
    if (!result) throw new Error('Unconfigured query: ' + options.queryKey[0]);
    return result;
  }`),
  "@/hooks/useHomeShelves": moduleUrl("export const useHomeShelves = () => globalThis.__stationsFixture.results['home-collections'];"),
  "@/hooks/useCatalogSnapshot": moduleUrl("export const useCatalogSnapshot = () => globalThis.__stationsFixture.results['new-releases'];"),
  "@/hooks/useLibrary": moduleUrl("export const usePlaylists = () => globalThis.__stationsFixture.results.playlists;"),
  "@/lib/accountStorage": new URL("../src/lib/accountStorage.ts", import.meta.url).href,
  "@/hooks/useAuth": moduleUrl("export const useMe = () => ({data:{id:1,is_approved:true}});"),
  "@/hooks/useLocalJson": moduleUrl("export const useLocalJson = () => [globalThis.__stationsFixture.recent];"),
  "@/lib/api": moduleUrl(`export const api = {
    homeMood: (tag) => globalThis.__stationsFixture.api.homeMood(tag),
    genreChart: (id) => globalThis.__stationsFixture.api.genre(id),
    radio: (id) => globalThis.__stationsFixture.api.radio(id),
  };`),
  "@/lib/radio": moduleUrl(`
    export function startTrackListRadio(tracks, title) {
      globalThis.__stationsFixture.listStarts.push({tracks, title});
    }
  `),
  "@/lib/slugs": moduleUrl("export const playlistPath = (playlist) => '/playlist/' + playlist.id;"),
  "@/lib/trackArtists": moduleUrl("export const trackArtistLabel = (track) => track.artist;"),
  "@/store/player": moduleUrl("export const usePlayerStore = (selector) => selector(globalThis.__stationsFixture.player); usePlayerStore.getState = () => globalThis.__stationsFixture.player;"),
  // A shelf needs a browser to measure; the stub keeps the station buttons as children.
  "@/components/browse/Shelf": moduleUrl(`import {createElement} from ${JSON.stringify(reactUrl)}; export default function Shelf({children}) { return createElement('div', null, children); } export const ShelfSkeleton = () => null;`),
  "@/components/AlbumCard": stub("album"),
  "@/components/ShelfCard": stub("shelf"),
  "@/components/cards.module.css": moduleUrl("export default { singleLineCaptions: '' };"),
  "@/components/icons": moduleUrl("const Icon = () => null; export { Icon as ChevronRightIcon, Icon as CloseIcon, Icon as PauseIcon, Icon as PlayIcon, Icon as RadioIcon, Icon as SpinnerIcon, Icon as CompassIcon };"),
  "@/components/CoverPlaceholder": empty,
};

await compileInto(imports, [
  ["@/hooks/useRecentTracks", "src/hooks/useRecentTracks.ts"],
  ["@/components/ui/Cover", "src/components/ui/Cover.tsx"],
  ["@/components/ui/QueryError", "src/components/ui/QueryError.tsx"],
  ["@/components/ui/EmptyState", "src/components/ui/EmptyState.tsx"],
  ["@/components/ui/SectionHeader", "src/components/ui/SectionHeader.tsx"],
  ["@/components/browse/BrowseTile", "src/components/browse/BrowseTile.tsx"],
  ["@/components/browse/QueryState", "src/components/browse/QueryState.tsx"],
  ["./discoverPlaylists", "src/app/genre/discoverPlaylists.ts"],
  ["./useRadioStations", "src/components/radio/useRadioStations.ts"],
], "Entdecken stations");
imports["@/components/radio/useRadioStations"] = imports["./useRadioStations"];
await compileInto(imports, [["@/components/radio/RadioStations", "src/components/radio/RadioStations.tsx"]], "Entdecken stations");
const { default: DiscoverPage } = await import(await compileSource("src/app/genre/page.tsx", imports, "Entdecken stations"));
const track = (id) => ({ id, title: `Song ${id}`, artist: "Artist", cover: "" });
const success = (data) => ({ data, error: null, isError: false, isLoading: false, isFetching: false, refetch: async () => {} });

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/** Calls function components in render order, so hook indexes stay stable. */
function expand(node) {
  if (Array.isArray(node)) return node.map(expand);
  if (!node || typeof node !== "object") return node;
  if (typeof node.type === "function") return expand(node.type(node.props));
  if (node.props?.children === undefined) return node;
  return { ...node, props: { ...node.props, children: expand(node.props.children) } };
}

function render() {
  fixture.stateIndex = 0;
  fixture.refIndex = 0;
  return expand(DiscoverPage());
}

function elements(node, type) {
  if (Array.isArray(node)) return node.flatMap((child) => elements(child, type));
  if (!node || typeof node !== "object") return [];
  return [
    ...(node.type === type ? [node] : []),
    ...elements(node.props?.children, type),
  ];
}

function text(node) {
  if (Array.isArray(node)) return node.map(text).join(" ");
  if (typeof node === "string" || typeof node === "number") return String(node);
  return node && typeof node === "object" ? text(node.props?.children) : "";
}

function station(tree, name) {
  const button = elements(tree, "button").find((element) =>
    `${element.props["aria-label"] ?? ""} ${text(element)}`.includes(name),
  );
  assert.ok(button, `Station button missing: ${name}`);
  return button;
}

/** The markup of one Entdecken section. */
function section(id) {
  const html = renderToStaticMarkup(render());
  const match = html.match(new RegExp(`<section id="${id}"[\\s\\S]*?</section>`))?.[0];
  assert.ok(match, `Section #${id} missing`);
  return match;
}

const stationButtons = (tree) => elements(tree, "button").filter((button) => "aria-pressed" in button.props);
const settle = () => new Promise((resolve) => setImmediate(resolve));
const screen = () => renderToStaticMarkup(render());

beforeEach(() => {
  fixture.stateIndex = 0;
  fixture.refIndex = 0;
  fixture.states = [];
  fixture.refs = [];
  fixture.recent = [track("recent")];
  fixture.results = {
    genres: success([{ id: "rock", name: "Rock", picture: "" }]),
    "home-collections": success([]),
    "new-releases": success([]),
    "public-playlists": success([]),
    playlists: success([]),
  };
  fixture.listStarts = [];
  fixture.calls = [];
  fixture.player = {
    radioActive: false,
    queueContext: null,
    isPlaying: false,
    radioSession: 0,
    setRadioActive() { throw new Error("A station start must not switch the radio off before its queue is ready."); },
    claimRadioSession() { this.radioSession += 1; return this.radioSession; },
  };
  fixture.api = {
    homeMood: async (tag) => { fixture.calls.push(["mood", tag]); return [track(tag)]; },
    genre: async (id) => { fixture.calls.push(["genre", id]); return { tracks: [track(id)] }; },
    radio: async (id) => { fixture.calls.push(["radio", id]); return [track(id), track(`${id}-similar`)]; },
  };
});

test("Entdecken reserves a single station startup before React rerenders after competing clicks", async () => {
  const request = deferred();
  fixture.api.homeMood = (tag) => { fixture.calls.push(["mood", tag]); return request.promise; };
  const tree = render();
  station(tree, "Chill-Radio").props.onClick();
  station(tree, "Rock-Radio").props.onClick();
  station(tree, "Song recent").props.onClick();
  assert.deepEqual(fixture.calls, [["mood", "chill"]]);
  assert.equal(fixture.player.radioSession, 1);
  assert.ok(stationButtons(render()).every((button) => button.props.disabled));

  request.resolve([track("chill-result")]);
  await settle();
  assert.deepEqual(fixture.listStarts, [{ tracks: [track("chill-result")], title: "Chill-Radio" }]);
  assert.ok(stationButtons(render()).every((button) => !button.props.disabled));
});

test("personal station startup participates in the same lock as mood and genre requests", async () => {
  const request = deferred();
  fixture.api.radio = (id) => { fixture.calls.push(["radio", id]); return request.promise; };
  const tree = render();
  station(tree, "Song recent").props.onClick();
  station(tree, "Fokus-Radio").props.onClick();
  station(tree, "Rock-Radio").props.onClick();
  assert.deepEqual(fixture.calls, [["radio", "recent"]]);
  // Nothing plays before the station is ready.
  assert.deepEqual(fixture.listStarts, []);
  request.resolve([track("recent"), track("similar"), track("similar")]);
  await settle();
  // The seed opens the station once, followed by the similar tracks without duplicates.
  assert.deepEqual(fixture.listStarts, [{ tracks: [track("recent"), track("similar")], title: "Radio – Song recent" }]);
  assert.ok(stationButtons(render()).every((button) => !button.props.disabled));
});

test("switching stations keeps the one on air marked and the on-air line in place while the next one loads", async () => {
  const request = deferred();
  fixture.api.genre = () => request.promise;
  fixture.player.radioActive = true;
  fixture.player.isPlaying = true;
  fixture.player.queueContext = "Chill-Radio";
  station(render(), "Rock-Radio").props.onClick();
  const tree = render();
  assert.equal(station(tree, "Chill-Radio").props["aria-pressed"], true);
  assert.match(screen(), /Startet.*Rock-Radio/);
  request.reject(new Error("Deezer: HTTP 502"));
  await settle();
  // The failed switch leaves the playing station on air.
  assert.equal(station(render(), "Chill-Radio").props["aria-pressed"], true);
  assert.match(screen(), /On Air.*Chill-Radio/);
});

test("the on-air line reserves its place while nothing is on air", () => {
  assert.match(screen(), /Radio aus.*Wähle unten eine Station/);
});

for (const kind of ["mood", "genre"]) {
  const name = kind === "mood" ? "Chill-Radio" : "Rock-Radio";

  test(`a stale ${kind} station response cannot replace newer explicit playback`, async () => {
    const request = deferred();
    if (kind === "mood") fixture.api.homeMood = () => request.promise;
    else fixture.api.genre = () => request.promise;
    station(render(), name).props.onClick();
    // Explicit playback increments this real ownership token in the player.
    fixture.player.radioSession += 1;
    request.resolve(kind === "mood" ? [track("old")] : { tracks: [track("old")] });
    await settle();
    assert.deepEqual(fixture.listStarts, []);
    assert.doesNotMatch(screen(), /role="alert"/);
    assert.ok(stationButtons(render()).every((button) => !button.props.disabled));
  });

  test(`an empty ${kind} station reports its cause on its own shelf and never starts playback`, async () => {
    if (kind === "mood") fixture.api.homeMood = async () => [];
    else fixture.api.genre = async () => ({ tracks: [] });
    station(render(), name).props.onClick();
    await settle();
    assert.deepEqual(fixture.listStarts, []);
    const own = section(kind === "mood" ? "stimmungen" : "genre-radios");
    assert.match(own, /role="alert"/);
    assert.match(own, new RegExp(`${name} konnte nicht gestartet werden: Für dieses Radio wurden keine Titel gefunden`));
    // The tapped tile names the failure; no other shelf shows the banner.
    assert.match(own, kind === "mood" ? /Start fehlgeschlagen/ : />Fehler</);
    for (const other of ["fuer-dich", "stimmungen", "genre-radios"].filter((id) => id !== (kind === "mood" ? "stimmungen" : "genre-radios"))) {
      assert.doesNotMatch(section(other), /role="alert"/);
    }
  });

  test(`a malformed ${kind} response names the invalid station data without replacing playback`, async () => {
    if (kind === "mood") fixture.api.homeMood = async () => null;
    else fixture.api.genre = async () => null;
    station(render(), name).props.onClick();
    await settle();
    assert.deepEqual(fixture.listStarts, []);
    const html = screen();
    assert.match(html, /Antwort für [^ ]+ enthält keine gültige Titelliste/);
    assert.doesNotMatch(html, /Cannot read|TypeError/);
  });
}

test("a failed personal station shows its cause only under the personal shelf and plays nothing", async () => {
  fixture.api.radio = async () => { throw new Error("Deezer: HTTP 502"); };
  station(render(), "Song recent").props.onClick();
  await settle();
  const own = section("fuer-dich");
  assert.match(own, /role="alert"/);
  assert.match(own, /Radio – Song recent konnte nicht gestartet werden: Deezer: HTTP 502/);
  assert.match(own, /Start fehlgeschlagen/);
  assert.equal(screen().match(/role="alert"/g).length, 1);
  assert.deepEqual(fixture.listStarts, []);
});

test("a personal station without similar tracks reports it instead of playing the seed alone", async () => {
  fixture.api.radio = async (id) => [track(id)];
  station(render(), "Song recent").props.onClick();
  await settle();
  assert.match(section("fuer-dich"), /Für dieses Radio wurden keine Titel gefunden/);
  assert.deepEqual(fixture.listStarts, []);
});

test("a failed genre station is told right after its own card, before the next genre", async () => {
  fixture.results.genres = success(["pop", "rock", "jazz"].map((id) => ({ id, name: id[0].toUpperCase() + id.slice(1), picture: "" })));
  fixture.api.genre = async () => { throw new Error("Deezer: HTTP 502"); };
  station(render(), "Rock-Radio").props.onClick();
  await settle();
  const html = section("genre-radios");
  const order = ["Pop-Radio starten", "Rock-Radio starten", "role=\"alert\"", "Jazz-Radio starten"].map((needle) => html.indexOf(needle));
  assert.ok(order.every((at) => at >= 0), "every card and the alert render");
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.match(html, /<li class="col-span-full"><div role="alert"/);
  assert.equal(html.match(/role="alert"/g).length, 1);
});

test("a failed station releases the lock, can be dismissed and clears on the next startup", async () => {
  fixture.api.homeMood = async () => { throw new Error("Musikdienst: HTTP 503"); };
  station(render(), "Chill-Radio").props.onClick();
  await settle();
  assert.match(screen(), /Musikdienst: HTTP 503/);
  elements(render(), "button").find((button) => button.props["aria-label"] === "Radio-Fehler schließen").props.onClick();
  assert.doesNotMatch(screen(), /Musikdienst: HTTP 503/);

  station(render(), "Chill-Radio").props.onClick();
  await settle();
  assert.match(screen(), /Musikdienst: HTTP 503/);
  station(render(), "Rock-Radio").props.onClick();
  assert.doesNotMatch(screen(), /Musikdienst: HTTP 503/);
  await settle();
  assert.deepEqual(fixture.calls.at(-1), ["genre", "rock"]);
  assert.deepEqual(fixture.listStarts, [{ tracks: [track("rock")], title: "Rock-Radio" }]);
});

test("malformed saved recent tracks name the localStorage key before rendering", () => {
  fixture.recent = { unexpected: [] };
  assert.throws(render, /localStorage "sf_recent_tracks".*keine gültige Titelliste/);
});

test("the station on air is marked while other stations keep their play affordance", () => {
  assert.doesNotMatch(screen(), /Läuft gerade/);
  fixture.player.radioActive = true;
  fixture.player.isPlaying = true;
  fixture.player.queueContext = "Chill-Radio";
  let tree = render();
  assert.equal(station(tree, "Chill-Radio").props["aria-pressed"], true);
  assert.equal(station(tree, "Fokus-Radio").props["aria-pressed"], false);
  assert.equal(station(tree, "Rock-Radio").props["aria-pressed"], false);
  fixture.player.queueContext = "Rock-Radio";
  assert.equal(station(render(), "Rock-Radio").props["aria-pressed"], true);
  assert.match(section("genre-radios"), /On Air/);
  fixture.player.queueContext = "Radio – Song recent";
  tree = render();
  assert.equal(station(tree, "Song recent").props["aria-pressed"], true);
  fixture.player.radioActive = false;
  assert.doesNotMatch(screen(), /Läuft gerade|On Air/);
});

test("without listening history the personal stations explain the next step", () => {
  fixture.recent = [];
  const own = section("fuer-dich");
  assert.match(own, /Dein persönliches Radio beginnt mit einem Song/);
  assert.match(own, /href="\/search"/);
});

test("the old /radio address redirects to the stations and no navigation lists it", async () => {
  // next.config.ts is loaded as CommonJS by Next, where `__dirname` exists.
  globalThis.__dirname = new URL("..", import.meta.url).pathname;
  const { default: config } = await import(await compileSource("next.config.ts", { "node:path": "node:path" }, "next config"));
  assert.deepEqual(
    (await config.redirects()).filter((rule) => rule.source === "/radio"),
    [{ source: "/radio", destination: "/genre#fuer-dich", permanent: false }],
  );
  const icons = moduleUrl("const Icon = () => null; export { Icon as HomeIcon, Icon as SearchIcon, Icon as CompassIcon, Icon as LibraryIcon, Icon as MicrophoneIcon };");
  const { NAV_ITEMS } = await import(await compileSource("src/components/shell/navigation.ts", { "@/components/icons": icons }, "navigation"));
  assert.deepEqual(NAV_ITEMS.map((item) => item.label), ["Start", "Suchen", "Entdecken", "Karaoke", "Bibliothek"]);
});
