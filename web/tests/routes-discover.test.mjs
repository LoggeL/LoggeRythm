import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { compileInto, compileSource, moduleUrl } from "./support/compile.mjs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const fixture = { results: {}, recent: [], player: null };
globalThis.__discoverRouteFixture = fixture;
const reactUrl = import.meta.resolve("react");
const empty = moduleUrl("export default function Component() { return null; }");
const imports = {
  react: reactUrl,
  "react/jsx-runtime": import.meta.resolve("react/jsx-runtime"),
  "next/link": moduleUrl(`import {createElement} from ${JSON.stringify(reactUrl)}; export default function Link({href, children, ...props}) { return createElement('a', {...props, href}, children); }`),
  "@tanstack/react-query": moduleUrl(`export function useQuery(options) {
    const response = globalThis.__discoverRouteFixture.results[options.queryKey[0]];
    if (!response) throw new Error('Unconfigured query: ' + options.queryKey[0]);
    return response;
  }`),
  "@/hooks/useHomeShelves": moduleUrl("export const useHomeShelves = () => globalThis.__discoverRouteFixture.results['home-collections'];"),
  "@/hooks/useCatalogSnapshot": moduleUrl("export const useCatalogSnapshot = () => globalThis.__discoverRouteFixture.results['new-releases'];"),
  "@/lib/api": moduleUrl("export const api = {};"),
  "@/lib/slugs": moduleUrl("export const playlistPath = (playlist) => '/playlist/' + playlist.id;"),
  "@/hooks/useLibrary": moduleUrl("export const usePlaylists = () => globalThis.__discoverRouteFixture.results.playlists;"),
  "@/components/AlbumCard": moduleUrl(`import {createElement} from ${JSON.stringify(reactUrl)}; export default function AlbumCard({album}) { return createElement('p', null, album.title); }`),
  "@/components/ShelfCard": moduleUrl(`import {createElement} from ${JSON.stringify(reactUrl)}; export default function ShelfCard({shelf}) { return createElement('p', null, shelf.title); }`),
  "@/components/CoverPlaceholder": empty,
  "@/components/cards.module.css": moduleUrl("export default { singleLineCaptions: 'single-line-captions' };"),
  // Shelves need a browser to measure; the stub keeps their content and loading marker.
  "@/components/browse/Shelf": moduleUrl(`import {createElement} from ${JSON.stringify(reactUrl)}; export default function Shelf({label, children}) { return createElement('div', {'data-shelf': label}, children); } export const ShelfSkeleton = () => createElement('span', {'data-testid': 'loading'});`),
  "@/components/icons": moduleUrl("export const CompassIcon = () => null; export const ChevronRightIcon = CompassIcon; export const CloseIcon = CompassIcon; export const PauseIcon = CompassIcon; export const PlayIcon = CompassIcon; export const RadioIcon = CompassIcon; export const SpinnerIcon = CompassIcon;"),
  "@/lib/radio": moduleUrl("export const startTrackRadio = async () => {}; export const startTrackListRadio = () => {};"),
  "@/lib/trackArtists": moduleUrl("export const trackArtistLabel = (track) => track.artist;"),
  "@/lib/accountStorage": new URL("../src/lib/accountStorage.ts", import.meta.url).href,
  "@/hooks/useAuth": moduleUrl("export const useMe = () => ({data:{id:1,is_approved:true}});"),
  "@/hooks/useLocalJson": moduleUrl("export const useLocalJson = () => [globalThis.__discoverRouteFixture.recent];"),
  "@/store/player": moduleUrl("export const usePlayerStore = (selector) => selector(globalThis.__discoverRouteFixture.player); usePlayerStore.getState = () => globalThis.__discoverRouteFixture.player;"),
};
await compileInto(imports, [
  ["@/components/ui/Cover", "src/components/ui/Cover.tsx"],
  ["@/components/ui/QueryError", "src/components/ui/QueryError.tsx"],
  ["@/components/ui/EmptyState", "src/components/ui/EmptyState.tsx"],
  ["@/components/ui/SectionHeader", "src/components/ui/SectionHeader.tsx"],
  ["@/components/browse/BrowseTile", "src/components/browse/BrowseTile.tsx"],
  ["@/components/browse/QueryState", "src/components/browse/QueryState.tsx"],
  ["./discoverPlaylists", "src/app/genre/discoverPlaylists.ts"],
  ["@/hooks/useRecentTracks", "src/hooks/useRecentTracks.ts"],
  ["./useRadioStations", "src/components/radio/useRadioStations.ts"],
], "Discover route");
imports["@/components/radio/useRadioStations"] = imports["./useRadioStations"];
await compileInto(imports, [["@/components/radio/RadioStations", "src/components/radio/RadioStations.tsx"]], "Discover route");
const { default: DiscoverPage } = await import(await compileSource("src/app/genre/page.tsx", imports, "Discover route"));
const success = (data) => ({ data, error: null, isError: false, isLoading: false, isFetching: false, refetch: async () => {} });
const failure = (message) => ({ ...success(undefined), error: new Error(message), isError: true });
const screen = () => renderToStaticMarkup(createElement(DiscoverPage));

beforeEach(() => {
  fixture.recent = [];
  fixture.player = { radioActive: false, queueContext: null, isPlaying: false, radioSession: 0 };
  fixture.results = {
    "home-collections": success([]),
    "genres": success([]),
    "new-releases": success([]),
    "public-playlists": success([]),
    "playlists": success([]),
  };
});

for (const [query, emptyCopy] of [
  ["home-collections", "Zurzeit sind keine Charts verfügbar"],
  ["genres", "Zurzeit sind keine Genres verfügbar"],
  ["new-releases", "Zurzeit sind keine Neuerscheinungen verfügbar"],
  ["public-playlists", "Hier gibt es noch keine Playlists"],
  ["playlists", "Hier gibt es noch keine Playlists"],
]) {
  test(`Discover keeps failed ${query} distinct from a successful empty section`, () => {
    fixture.results[query] = failure(`${query}: HTTP 503`);
    const html = screen();
    assert.match(html, /role="alert"/);
    assert.ok(html.includes(`${query}: HTTP 503`));
    assert.match(html, /Erneut versuchen/);
    assert.ok(!html.includes(emptyCopy));
  });
}

test("one failed Discover section keeps other real collections visible", () => {
  fixture.results.genres = failure("Genres: HTTP 502");
  fixture.results["home-collections"] = success([{ key: "chart", title: "Aktuelle Charts" }]);
  fixture.results["new-releases"] = success([{ id: "album", title: "Neues Album" }]);
  fixture.results["public-playlists"] = success([{ id: "playlist", name: "Community-Mix", track_count: 3 }]);
  const html = screen();
  assert.match(html, /Genres: HTTP 502/);
  for (const title of ["Aktuelle Charts", "Neues Album", "Community-Mix"]) assert.ok(html.includes(title));
});

test("a Discover refresh error reports its cause and retains cached releases", () => {
  fixture.results["new-releases"] = {
    ...failure("Veröffentlichungen: HTTP 503"),
    data: [{ id: "cached", title: "Bereits geladenes Album" }],
  };
  const html = screen();
  assert.match(html, /Veröffentlichungen: HTTP 503/);
  assert.match(html, /Der zuletzt geladene Stand bleibt sichtbar/);
  assert.match(html, /Bereits geladenes Album/);
});

for (const query of ["public-playlists", "playlists"]) {
  test(`the playlists row is usable before ${query} has answered`, () => {
    fixture.results[query] = { ...success(undefined), isLoading: true, isFetching: true };
    fixture.results[query === "playlists" ? "public-playlists" : "playlists"] = success([{ id: 4, name: "Schon geladen", track_count: 2 }]);
    const html = screen();
    const section = html.match(/<section id="playlists"[\s\S]*?<\/section>/)?.[0];
    assert.ok(section);
    assert.doesNotMatch(section, /data-testid="loading"/);
    assert.doesNotMatch(section, /Hier gibt es noch keine Playlists/);
    assert.match(section, /Schon geladen/);
  });

  test(`a failed ${query} request is never shown as a complete playlists row`, () => {
    fixture.results[query] = failure(`${query}: HTTP 503`);
    fixture.results[query === "playlists" ? "public-playlists" : "playlists"] = success([{ id: 4, name: "Schon geladen", track_count: 2 }]);
    const html = screen();
    const section = html.match(/<section id="playlists"[\s\S]*?<\/section>/)?.[0];
    assert.ok(section);
    assert.match(section, /role="alert"/);
    assert.ok(section.includes(`${query}: HTTP 503`));
    assert.match(section, /Schon geladen/);
    assert.match(section, /data-shelf/);
  });
}

test("a failed playlists refresh reports its cause and keeps the last loaded row", () => {
  fixture.results.playlists = { ...failure("playlists: HTTP 500"), data: [{ id: 4, name: "Roadtrip", track_count: 2 }] };
  fixture.results["public-playlists"] = success([{ id: 9, name: "Community-Mix", track_count: 3, owner_name: "Sam" }]);
  const html = screen();
  assert.match(html, /playlists: HTTP 500/);
  assert.match(html, /Der zuletzt geladene Stand bleibt sichtbar/);
  for (const name of ["Roadtrip", "Community-Mix"]) assert.ok(html.includes(name));
});

test("genres render as radio cards that also link to their pages, and charts, releases and playlists as shelves", () => {
  fixture.results.genres = success([{ id: 152, name: "Rock", picture: "rock.jpg" }]);
  fixture.results["home-collections"] = success([{ key: "chart", title: "Aktuelle Charts" }]);
  fixture.results["public-playlists"] = success([{ id: "playlist", name: "Community-Mix", track_count: 3, owner_name: "Sam" }]);
  const html = screen();
  const genres = html.match(/<section id="genre-radios"[\s\S]*?<\/section>/)?.[0];
  assert.ok(genres);
  assert.match(genres, /<button[^>]*aria-label="Rock-Radio starten"/);
  assert.match(genres, /<a(?=[^>]*href="\/genre\/152")(?=[^>]*aria-label="Genre Rock öffnen")/);
  assert.match(genres, /src="rock.jpg"/);
  assert.match(html, /data-shelf="Charts"/);
  assert.match(html, /data-shelf="Playlists"/);
  assert.match(html, /href="\/playlist\/playlist"/);
  assert.match(html, /von Sam · 3 Titel/);
});

test("genre names wrap between words or after a separator and preserve the full name", () => {
  fixture.results.genres = success([
    { id: 1, name: "Filme/Videospiele" },
    { id: 2, name: "Soul & Funk" },
    { id: 3, name: "Rap / Hip-Hop" },
  ]);
  const html = screen();
  assert.match(html, /title="Filme\/Videospiele"[^>]*><span[^>]*>Filme\/<\/span><wbr\s*\/?><span[^>]*>Videospiele<\/span>/);
  assert.match(html, />Soul<\/span> <span[^>]*>&amp; Funk<\/span>/);
  assert.match(html, />Rap<\/span> <span[^>]*>\/<\/span> <span[^>]*>Hip-<\/span><wbr\s*\/?><span[^>]*>Hop<\/span>/);
});

test("the playlists row lists the user's own playlists first, marked as theirs, then the community's", () => {
  fixture.results.playlists = success([
    { id: 4, name: "Roadtrip", track_count: 12, is_public: false, owner_name: null },
    { id: 2, name: "Sonntag", track_count: 1, is_public: true, owner_name: null },
  ]);
  fixture.results["public-playlists"] = success([
    { id: 2, name: "Sonntag", track_count: 1, is_public: true, owner_name: "Alex" },
    { id: 9, name: "Community-Mix", track_count: 3, is_public: true, owner_name: "Sam" },
  ]);
  const html = screen();
  const section = html.match(/<section id="playlists"[\s\S]*?<\/section>/)?.[0];
  assert.ok(section);
  assert.doesNotMatch(section, /Deine eigenen und die der Community/, "no description under the heading");
  assert.deepEqual(
    [...section.matchAll(/href="\/playlist\/([^"]+)"/g)].map((match) => match[1]),
    ["4", "2", "9"],
  );
  assert.match(section, /Roadtrip<\/div><div[^>]*>Von dir · 12 Titel/);
  assert.match(section, /Sonntag<\/div><div[^>]*>Von dir · 1 Titel/);
  assert.match(section, /Community-Mix<\/div><div[^>]*>von Sam · 3 Titel/);
  assert.doesNotMatch(section, /von Alex/);
});

test("the page links to the playlists section under its new name", () => {
  const html = screen();
  assert.match(html, /<a href="#playlists"[^>]*>Playlists<\/a>/);
  assert.doesNotMatch(html, /Playlists der Community|href="#community"/);
});

test("Entdecken lists the stations and the catalog in the Android order", () => {
  fixture.recent = [{ id: "t1", title: "Song", artist: "Artist", cover: "" }];
  fixture.results.genres = success([{ id: 1, name: "Pop", picture: "" }]);
  const html = screen();
  const order = ["fuer-dich", "stimmungen", "charts", "new-releases", "playlists", "genre-radios"];
  const positions = order.map((id) => html.indexOf(`<section id="${id}"`));
  assert.ok(positions.every((position) => position >= 0), `missing section: ${order[positions.indexOf(-1)]}`);
  assert.deepEqual([...positions].sort((a, b) => a - b), positions);
  assert.deepEqual([...html.matchAll(/<h2 id="[^"]+">([^<]+)<\/h2>/g)].map((match) => match[1]), [
    "Für dich gemacht", "Stimmungs-Radios", "Charts", "Neuerscheinungen", "Playlists", "Genre-Radios",
  ]);
  for (const id of order) assert.match(html, new RegExp(`<a href="#${id}"`), `jump chip for #${id}`);
  assert.doesNotMatch(html, /Nach Genre stöbern|href="\/radio"/);
});

test("the On Air pill names the loaded station and whether it plays", () => {
  assert.doesNotMatch(screen(), /On Air|Pausiert/);
  fixture.player = { ...fixture.player, radioActive: true, queueContext: "Chill-Radio", isPlaying: true };
  let html = screen();
  assert.match(html, /On Air<\/span><span aria-hidden="true"> · <\/span><span[^>]*>Chill-Radio<\/span>/);
  assert.match(html, /<button[^>]*aria-pressed="true"[^>]*>(?:(?!<\/button>)[\s\S])*Chill-Radio/);
  fixture.player.isPlaying = false;
  html = screen();
  assert.match(html, /Pausiert<\/span><span aria-hidden="true"> · <\/span><span[^>]*>Chill-Radio<\/span>/);
  // A queue that is not a radio is not on air, whatever its name.
  fixture.player = { ...fixture.player, radioActive: false, isPlaying: true };
  assert.doesNotMatch(screen(), /On Air|Pausiert|aria-pressed="true"/);
});

test("Discover distinguishes owned collaborative and shared-with-me playlists", () => {
  fixture.results.playlists = success([
    { id: 1, name: "Eigenes Team", track_count: 5, is_public: true, is_owner: true, is_collaborative: true, owner_name: "Demo" },
    { id: 4, name: "WG-Küche", track_count: 8, is_public: false, is_owner: false, is_collaborator: true, is_collaborative: true, owner_name: "Jule" },
  ]);
  const html = screen();
  const section = html.match(/<section id="playlists"[\s\S]*?<\/section>/)?.[0];
  assert.ok(section);
  assert.match(section, /Eigenes Team<\/div><div[^>]*>Gemeinsam · Von dir · 5 Titel/);
  assert.match(section, /WG-Küche<\/div><div[^>]*>Gemeinsam · von Jule · 8 Titel/);
  assert.doesNotMatch(section, /WG-Küche<\/div><div[^>]*>Von dir/);
});
