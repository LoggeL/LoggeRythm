import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { compileInto, compileSource } from "./support/compile.mjs";
import { renderToStaticMarkup } from "react-dom/server";

// Drive the real discovery shelves and use a separate query cache for the preview.
const fixture = {
  stateIndex: 0,
  refIndex: 0,
  states: [],
  refs: [],
  recent: [],
  results: {},
  player: null,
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
  "@tanstack/react-query": moduleUrl(`export function useQueryClient() { return { setQueryData: (...args) => globalThis.__stationsFixture.calls.push(args) }; }
    export function useQuery(options) {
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
  "@/lib/api": moduleUrl("export const api = {};"),
  "@/lib/slugs": moduleUrl("export const playlistPath = (playlist) => '/playlist/' + playlist.id;"),
  "@/lib/trackArtists": moduleUrl("export const trackArtistLabel = (track) => track.artist;"),
  "@/store/player": moduleUrl("export const usePlayerStore = (selector) => selector(globalThis.__stationsFixture.player); usePlayerStore.getState = () => globalThis.__stationsFixture.player;"),
  // A shelf needs a browser to measure; the stub keeps the station links as children.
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
  ["@/lib/radioStation", "src/lib/radioStation.ts"],
], "Entdecken stations");
await compileInto(imports, [["@/components/radio/RadioStations", "src/components/radio/RadioStations.tsx"]], "Entdecken stations");
const { default: DiscoverPage } = await import(await compileSource("src/app/genre/page.tsx", imports, "Entdecken stations"));
const track = (id) => ({ id, title: `Song ${id}`, artist: "Artist", cover: "" });
const success = (data) => ({ data, error: null, isError: false, isLoading: false, isFetching: false, refetch: async () => {} });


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

function section(id) {
  const html = renderToStaticMarkup(render());
  const match = html.match(new RegExp(`<section id="${id}"[\\s\\S]*?</section>`))?.[0];
  assert.ok(match, `Section #${id} missing`);
  return match;
}

const screen = () => renderToStaticMarkup(render());

beforeEach(() => {
  fixture.stateIndex = 0;
  fixture.refIndex = 0;
  fixture.states = [];
  fixture.refs = [];
  fixture.recent = [track("43")];
  fixture.results = {
    genres: success([{ id: "7", name: "Rock", picture: "" }]),
    "home-collections": success([]),
    "new-releases": success([]),
    "public-playlists": success([]),
    playlists: success([]),
  };
  fixture.calls = [];
  fixture.player = {
    radioActive: false,
    queueContext: null,
    isPlaying: false,
    radioSession: 0,
    playQueue() { throw new Error("Opening a radio preview must leave the player alone."); },
  };
});

test("the shelves are ordinary links and never fetch audio or claim playback", () => {
  const tree = render();
  const links = elements(tree, "a").filter((link) => link.props.href.startsWith("/radio/"));
  assert.deepEqual(links.map((link) => link.props.href), [
    "/radio/song/43", "/radio/mood/chill", "/radio/mood/focus", "/radio/mood/workout", "/radio/mood/party", "/radio/genre/7",
  ]);
  assert.match(renderToStaticMarkup(links[0]), /Song 43.*öffnen/);
  links[0].props.onClick();
  assert.deepEqual(fixture.calls, [[["radio-song", "43"], track("43")]]);
  for (const link of links.slice(1)) assert.equal(link.props.onClick, undefined);
  assert.equal(fixture.player.radioSession, 0);
  assert.doesNotMatch(screen(), /Radio starten|Wird gestartet|Start fehlgeschlagen|Radio aus/);
});

test("radio links expose their visible title, hint and status to voice control", () => {
  const links = elements(render(), "a").filter(link => link.props.href.startsWith("/radio/"));
  const label = link => link.props["aria-label"] ?? renderToStaticMarkup(link).replace(/<[^>]*>/g, " ").replace(/\s+/g," ").trim();
  assert.match(label(links[1]), /Chill-Radio Zurücklehnen und durchatmen Radio öffnen/);
  assert.match(label(links[0]), /Song 43 Radio · Artist/);
  assert.match(label(links.at(-1)), /Radio Rock/);
  fixture.player = { radioActive:true, isPlaying:false, queueContext:"Chill-Radio", radioStation:"/radio/mood/chill" };
  const chill = elements(render(), "a").find(link => link.props.href === "/radio/mood/chill" && label(link).includes("Zurücklehnen"));
  assert.match(label(chill), /Chill-Radio Zurücklehnen und durchatmen Pausiert/);
});

test("on-air indicators follow the station identity, including pause and matching titles", () => {
  fixture.recent = [track("43"), {...track("44"),title:"Song 43"}];
  fixture.player = { radioActive:true, isPlaying:true, queueContext:"Radio – Song 43", radioStation:"/radio/song/44" };
  assert.equal(section("fuer-dich").match(/Läuft gerade/g)?.length, 1);
  assert.match(screen(), /On Air/);
  fixture.player.isPlaying = false;
  assert.match(section("fuer-dich"), /Pausiert/);
  assert.doesNotMatch(screen(), /Läuft gerade/);
  fixture.player.radioStation = "/radio/genre/7";
  fixture.player.queueContext = "Rock-Radio";
  fixture.player.isPlaying = true;
  assert.match(section("genre-radios"), /On Air/);
  assert.doesNotMatch(section("stimmungen"), /On Air/);
  fixture.player.radioActive = false;
  assert.doesNotMatch(screen(), /Läuft gerade|On Air|Pausiert/);
});

const stations = await import("../src/lib/radioStation.ts");
const client = { getQueryData: () => undefined };
const song = id => ({...track(String(id)), duration_sec:123});
const load = (source, api, cache=client) => stations.loadRadio(source,api,cache,new AbortController().signal);

test("radio links are reloadable and the station name is decoded once", () => {
  for (const [kind,id] of [["song","32"], ["genre","0"], ["mood","focus"], ["tag","Drum & Bass"], ["tag","50% 20"], ["tag","Pop/Rock"], ["playlist","238"]]) {
    const path = stations.radioHref(kind,id);
    assert.deepEqual(stations.parseStation(path.split("/").slice(2)),{kind,id});
  }
  assert.deepEqual(stations.parseStation(["liked"]),{kind:"liked"});
  for(const parts of [[],["x"],["song","x"],["liked","1"],["mood","fake"],["tag","%xy"],["tag",".."],["genre","-2"],["song","1","2"],["song","0"],["playlist","0"],["playlist","9007199254740992"],["tag","%20.."],["tag","pop%00rock"]]) {
    assert.equal(stations.parseStation(parts),null);
  }
});

test("the song appears once at the top even if the API repeats it", async () => {
  const result=await load({kind:"song",id:"4"}, {track:async id=>song(id),radio:async()=>[song(5),song(4),song(5),song(6)]});
  assert.deepEqual(result.tracks,[song(4),song(5),song(6)]);
  assert.equal(result.title,"Song 4");
  assert.equal(result.context,"Radio – Song 4");
});

test("a song with no similar tracks stays empty instead of playing only the seed",async()=>{
  for (const list of [[],[song(3),song(3)]]) {
    const r=await load({kind:"song",id:"3"},{radio:async()=>list},{getQueryData:key=>key[0]==="radio-song"?song(3):undefined});
    assert.deepEqual(r.tracks,[]);
  }
});

for(const [kind,id] of [["mood","chill"],["genre","7"],["tag","dark wave"]]){
  const spec={kind,id};
  const source=(tracks)=>({homeMood:async()=>tracks,genreProfile:async()=>({id,name:"Rock"}),genreChart:async()=>({tracks})});
  test(`${kind} previews preserve track order and drop duplicates`,async()=>{
    assert.deepEqual((await load(spec,source([song(4),song(1),song(4)]))).tracks,[song(4),song(1)]);
    assert.deepEqual((await load(spec,source([]))).tracks,[]);
  });
  test(`${kind} malformed or failed results stay failures`,async()=>{
    for(const bad of [null,{},[song(3),{}],[{...song(3),duration_sec:NaN}]]){
      await assert.rejects(load(spec,source(bad)),/Titelliste/);
    }
    const fail=async()=>{throw new Error("upstream unavailable");};
    await assert.rejects(load(spec,{...source([]),homeMood:fail,genreChart:fail}),/upstream unavailable/);
  });
}

for(const kind of ["playlist","liked"]){
  test(`${kind} navigation cancels a late seed lookup before it can request a station`, async () => {
    const controller = new AbortController();
    const read = async (signal) => {
      assert.equal(signal, controller.signal);
      controller.abort();
      return [song(1)];
    };
    const source = {
      likes: read,
      playlist: async (id, signal) => ({ id, name: "Mix", tracks: await read(signal) }),
      radioSeed: () => assert.fail("Late seed request"),
    };
    await assert.rejects(stations.loadRadio({kind, id:"9"}, source, client, controller.signal), { name:"AbortError" });
  });
  test(`${kind} radio uses at most ten distinct seeds and keeps the response order`, async()=>{
    const songs=[song(1),...Array.from({length:13},(_,i)=>song(i+1))];
    const api={likes:async()=>songs,playlist:async()=>({id:9,name:"Play",tracks:songs}),radioSeed:async input=>{
      assert.deepEqual(input,{track_ids:Array.from({length:10},(_,i)=>String(i+1)),limit:30});
      return [song(907),song(906),song(907)];
    }};
    const r=await load({kind,id:"9"},api);
    assert.deepEqual(r.tracks,[song(907),song(906)]);
  });
}

test("bad song info and a different playlist are explicit errors",async()=>{
  await assert.rejects(load({kind:"song",id:"5"},{track:async()=>song(6),radio:async()=>[]}),/Starttitel/);
  await assert.rejects(load({kind:"playlist",id:"3"},{playlist:async()=>({id:"4",name:"Wrong"})}),/Playlist/);
});

test("malformed saved recent tracks name the localStorage key before rendering", () => {
  fixture.recent = { unexpected: [] };
  assert.throws(render, /localStorage "sf_recent_tracks".*keine gültige Titelliste/);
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
  const { shellStrings } = await import("../src/components/shell/shellStrings.ts");
  assert.deepEqual(NAV_ITEMS.map((item) => shellStrings.nav[item.name]), ["Start", "Suchen", "Entdecken", "Karaoke", "Bibliothek"]);
});
