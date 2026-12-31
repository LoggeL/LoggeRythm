import assert from "node:assert/strict";
import test from "node:test";
import { compileInto, compileSource } from "./support/compile.mjs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const fixture = {
  stateIndex: 0,
  states: [],
  requests: [],
  plays: [],
  data: {},
  errors: {},
  buttons: [],
  played: [],
  toasts: [],
  player: null,
  navigation: null,
  history: null,
  navigationCalls: [],
  historyCalls: [],
  activations: [],
  trackRows: [],
  selects: [],
  retries: [],
  loading: [],
};
globalThis.__searchScreenFixture = fixture;
const moduleUrl = (source) =>
  `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
const reactUrl = import.meta.resolve("react");
const nullComponent = moduleUrl(
  "export default function Component() { return null; }",
);
const stubs = {
  "@/lib/api": moduleUrl("export const api = {};"),
  "@/hooks/useAuth": moduleUrl("export const useMe = () => ({ data: { id: 17 } });"),
  "@/lib/format": new URL("../src/lib/format.ts", import.meta.url).href,
  react: moduleUrl(
    `import * as React from ${JSON.stringify(reactUrl)}; export * from ${JSON.stringify(reactUrl)}; export function useState(initial) { const fixture = globalThis.__searchScreenFixture; const index = fixture.stateIndex++; return React.useState(index in fixture.states ? fixture.states[index] : initial); }`,
  ),
  "react/jsx-runtime": moduleUrl(
    `import * as runtime from ${JSON.stringify(import.meta.resolve("react/jsx-runtime"))}; export const Fragment = runtime.Fragment; function capture(type, props) { const fixture = globalThis.__searchScreenFixture; if(type === 'button') fixture.buttons.push(props); if(type === 'select') fixture.selects.push(props); if(props.onClickCapture) fixture.activations.push(props.onClickCapture); if(props.onAuxClickCapture) fixture.auxActivations.push(props.onAuxClickCapture); } export function jsx(type, props, key) { capture(type, props); return runtime.jsx(type, props, key); } export function jsxs(type, props, key) { capture(type, props); return runtime.jsxs(type, props, key); }`,
  ),
  "next/link": moduleUrl(
    `import {createElement} from ${JSON.stringify(reactUrl)}; export default function Link({href, children, ...props}) { return createElement("a", {...props, href}, children); }`,
  ),
  "@tanstack/react-query": moduleUrl(
    `export function useQuery(options) { const fixture = globalThis.__searchScreenFixture; fixture.requests.push(options); const entity = options.queryKey[1]; const rawError = fixture.errors[entity]; const error = !rawError ? null : rawError instanceof Error ? rawError : typeof rawError === 'object' ? Object.assign(new Error(rawError.message ?? 'HTTP ' + rawError.status), rawError) : new Error(rawError); const loading = fixture.loading.includes(entity); return {isPaused: fixture.paused.includes(entity), data: fixture.data[entity] ?? [], isError: !!error, error, isLoading: loading, isFetching: loading, isSuccess: options.enabled && !error && !loading, refetch: async () => {fixture.retries.push(entity);}}; }`,
  ),
  "@/lib/catalogQueries": moduleUrl(
    `export const canSearch = true; export const SEARCH_MIN_LENGTH = 2; const options = (entity) => (query) => ({queryKey: ['search', entity, query.trim()]}); export const searchTracksOptions = options('track'); export const searchAlbumsOptions = options('album'); export const searchArtistsOptions = options('artist'); export const searchPlaylistsOptions = options('playlist'); export const peopleSearchOptions = (query) => ({queryKey: ['people-search', 'profile', query.trim()]});`,
  ),
  "@/store/player": moduleUrl(
    "export const usePlayerStore = (selector) => selector(globalThis.__searchScreenFixture.player); usePlayerStore.getState = () => globalThis.__searchScreenFixture.player;",
  ),
  "@/store/toast": moduleUrl(
    "export const toast = {error(message) {globalThis.__searchScreenFixture.toasts.push(message);}};",
  ),
  "@/hooks/useSearchNavigation": moduleUrl(
    "export const useSearchNavigation = () => globalThis.__searchScreenFixture.navigation;",
  ),
  "@/hooks/useRecentSearches": moduleUrl(
    "export const useRecentSearches = () => globalThis.__searchScreenFixture.history;",
  ),
  "@/hooks/usePlays": moduleUrl(
    "export const useTrackPlays = (tracks) => {globalThis.__searchScreenFixture.plays = tracks; return {};};",
  ),
  // The library index is the real one, built from the fixture's saved songs.
  "@/lib/radioStation": new URL("../src/lib/radioStation.ts", import.meta.url).href,
  "@/lib/libraryMatch": new URL("../src/lib/libraryMatch.ts", import.meta.url).href,
  "@/lib/rateLimit": new URL("../src/lib/rateLimit.ts", import.meta.url).href,
  "@/hooks/useLibraryTracks": moduleUrl(
    `import {indexLibraryTracks} from ${JSON.stringify(new URL("../src/lib/libraryMatch.ts", import.meta.url).href)}; export const useLibraryTracks = () => { const fixture = globalThis.__searchScreenFixture; return {index: indexLibraryTracks(fixture.library), likes: fixture.likes, hasDownloads: fixture.hasDownloads}; };`,
  ),
  "@/components/TrackRow": moduleUrl(
    `import {createElement} from ${JSON.stringify(reactUrl)}; export default function TrackRow(props) {globalThis.__searchScreenFixture.trackRows.push(props); return createElement('button', {className: 'track-row-play', onClick: props.onPlay}, props.track.title);}`,
  ),
  "@/components/AlbumCard": moduleUrl(
    `import {createElement} from ${JSON.stringify(reactUrl)}; export default function AlbumCard({album}) {return createElement('a', {href: '/album/' + album.id}, album.title);}`,
  ),
  "@/components/DeezerPlaylistCard": moduleUrl(
    `import {createElement} from ${JSON.stringify(reactUrl)}; export default function DeezerPlaylistCard({playlist}) {return createElement('article', null, createElement('a', {href: '/deezer-playlist/' + playlist.id}, playlist.title), createElement('button', {type: 'button', 'aria-label': playlist.title + ' abspielen'}), createElement('p', null, 'Playlist · ' + playlist.track_count + ' Titel'));}`,
  ),
  "@/components/ArtistCard": moduleUrl(
    `import {createElement} from ${JSON.stringify(reactUrl)}; export default function ArtistCard({artist}) {return createElement('a', {href: '/artist/' + artist.id}, artist.name);}`,
  ),
  "@/components/ProfileCard": moduleUrl(
    `import {createElement} from ${JSON.stringify(reactUrl)}; export default function ProfileCard({profile}) {return createElement('a', {href: '/users/' + profile.id}, profile.display_name);}`,
  ),
  "@/components/ImportPanel": moduleUrl(
    `import {createElement} from ${JSON.stringify(reactUrl)}; export default function ImportPanel() {return createElement('p', null, 'Importformular');}`,
  ),
  "@/components/CoverPlaceholder": nullComponent,
  "@/components/Skeleton": moduleUrl(
    "export function CardGridSkeleton() { return null; } export function RowListSkeleton() { return null; }",
  ),
  "@/components/icons": moduleUrl(
    "export function SearchIcon() {return null;} export const ImportIcon = SearchIcon; export const PlayIcon = SearchIcon; export const CompassIcon = SearchIcon; export const RadioIcon = SearchIcon; export const BellIcon = SearchIcon; export const CloseIcon = SearchIcon; export const HeartIcon = SearchIcon;",
  ),
  "@/lib/trackArtists": moduleUrl(
    "export const trackArtistLabel = (track) => track.artist;",
  ),
  // A shelf needs a browser to measure; the stub keeps its cards as children.
  "@/components/browse/Shelf": moduleUrl(
    `import {createElement} from ${JSON.stringify(reactUrl)}; export default function Shelf({label, children}) { return createElement('div', {'data-shelf': label}, children); } export function ShelfSkeleton() { return null; }`,
  ),
  "./results": new URL("../src/app/search/results.ts", import.meta.url).href,
  "../results": new URL("../src/app/search/results.ts", import.meta.url).href,
};
// The page's own sections and the shared primitives are the real components,
// compiled against the same stubs so their buttons and handlers are captured.
await compileInto(stubs, [
  ["@/components/ui/useActiveTabScroll", "src/components/ui/useActiveTabScroll.ts"],
  ["@/components/ui/Cover", "src/components/ui/Cover.tsx"],
  ["@/components/ui/EmptyState", "src/components/ui/EmptyState.tsx"],
  ["@/components/icons", "src/components/icons.tsx"],
  ["@/components/feedbackIcons", "src/components/feedbackIcons.tsx"],
  ["@/hooks/useCatalogSearch", "src/hooks/useCatalogSearch.ts"],
  ["@/hooks/useLyricSearch", "src/hooks/useLyricSearch.ts"],
  ["@/lib/searchFeedback", "src/lib/searchFeedback.ts"],
  ["@/components/SearchFeedback", "src/components/SearchFeedback.tsx"],
  ["@/components/browse/BrowseTile", "src/components/browse/BrowseTile.tsx"],
  ["./ResultCards", "src/app/search/_components/ResultCards.tsx"],
  ["./_components/ResultCards", "src/app/search/_components/ResultCards.tsx"],
  ["./_components/SearchFilters", "src/app/search/_components/SearchFilters.tsx"],
  ["./_components/SearchIdle", "src/app/search/_components/SearchIdle.tsx"],
  ["./_components/ResultSection", "src/app/search/_components/ResultSection.tsx"],
  ["./_components/TopHit", "src/app/search/_components/TopHit.tsx"],
  ["./_components/TrackResults", "src/app/search/_components/TrackResults.tsx"],
  ["./_components/LyricResults", "src/app/search/_components/LyricResults.tsx"],
  ["./_components/LibraryResults", "src/app/search/_components/LibraryResults.tsx"],
  ["./_components/ArtistResults", "src/app/search/_components/ArtistResults.tsx"],
  ["./_components/AlbumResults", "src/app/search/_components/AlbumResults.tsx"],
  ["./_components/PlaylistResults", "src/app/search/_components/PlaylistResults.tsx"],
  ["./_components/ProfileResults", "src/app/search/_components/ProfileResults.tsx"],
]);
const { default: SearchPage } = await import(
  await compileSource("src/app/search/page.tsx", stubs),
);
const { default: PlaylistQuickAdd } = await import(
  await compileSource("src/app/playlist/_components/PlaylistQuickAdd.tsx", {
    ...stubs,
    "@/lib/api": moduleUrl("export const api = {};"),
    "@/lib/format": moduleUrl("export const formatTime = String;"),
    "@/hooks/useSearchInput": moduleUrl(
      "export const useSearchInput = () => globalThis.__searchScreenFixture.navigation;",
    ),
    "@/hooks/useLibrary": moduleUrl("export const useAddToPlaylist = () => ({});"),
    "@/components/Avatar": nullComponent,
    "@/components/SearchField": nullComponent,
  }),
);

function screen({
  quickAdd = false,
  input,
  query = "",
  tab = "all",
  sort = "relevance",
  preparing = false,
  recent = [],
  loading = [],
  paused = [],
  hasDownloads = false,
  importing = false,
  data = {},
  errors = {},
  library = [],
  likesError = null,
} = {}) {
  fixture.stateIndex = 0;
  fixture.states = quickAdd ? [] : [importing, null];
  fixture.requests = [];
  fixture.data = data;
  fixture.errors = errors;
  fixture.plays = [];
  fixture.buttons = [];
  fixture.played = [];
  fixture.toasts = [];
  fixture.loading = loading;
  fixture.paused = paused;
  fixture.hasDownloads = hasDownloads;
  fixture.library = library;
  fixture.likes = {
    isError: !!likesError,
    error: likesError ? new Error(likesError) : null,
    isFetching: false,
    refetch: async () => {
      fixture.retries.push("likes");
    },
  };
  fixture.selects = [];
  fixture.activations = [];
  fixture.auxActivations = [];
  fixture.trackRows = [];
  fixture.navigationCalls = [];
  fixture.historyCalls = [];
  fixture.retries = [];
  fixture.navigation = {
    input: input ?? query, query, tab, sort, preparing,
    setTab: (value) => fixture.navigationCalls.push(["tab", value]),
    setSort: (value) => fixture.navigationCalls.push(["sort", value]),
    openResults: (value) => fixture.navigationCalls.push(["open", value]),
  };
  fixture.history = {
    recent,
    remember: (value) => fixture.historyCalls.push(["remember", value]),
    remove: (value) => fixture.historyCalls.push(["remove", value]),
    clear: () => fixture.historyCalls.push(["clear"]),
  };
  fixture.radio = [];
  fixture.seeks = [];
  fixture.toggles = 0;
  fixture.player = {
    radioSession: 0,
    seek: (t) => fixture.seeks.push(t),
    queue: [],
    index: -1,
    toggle: () => {
      fixture.toggles += 1;
    },
    playQueue: (tracks, index, title, radio) => {
      fixture.player.queue = tracks; fixture.player.index = index; fixture.player.isPlaying = true;
      if (radio) fixture.radio.push(radio.station);
      fixture.played.push({ tracks, index, title });
    },
  };
  return renderToStaticMarkup(quickAdd
    ? createElement(PlaylistQuickAdd, { playlistId: "1", existingTrackIds: new Set() })
    : createElement(SearchPage));
}

function requestedEntities() {
  return fixture.requests
    .filter((request) => request.enabled)
    .map((request) => request.queryKey[1]);
}

test("empty search makes no catalog requests and directs browsing to Discover", () => {
  const html = screen();
  assert.deepEqual(requestedEntities(), []);
  assert.equal(fixture.requests.length, 6);
  assert.doesNotMatch(html, /<input|role="search"/);
  assert.match(html, /href="\/genre"/);
  assert.match(html, /href="\/genre#stimmungen"/);
  assert.doesNotMatch(html, /href="\/radio"/);
});

test("search fetches just the selected entity while All includes each entity", () => {
  screen({ query: "Artist", tab: "artist" });
  assert.deepEqual(requestedEntities(), ["artist"]);
  assert.deepEqual(fixture.plays, []);
  screen({ query: "Artist" });
  assert.deepEqual(requestedEntities(), [
    "track",
    "artist",
    "album",
    "playlist",
    "profile",
    "lyrics",
  ]);
  screen({ query: "Jörg", tab: "profile" });
  assert.deepEqual(requestedEntities(), ["profile"]);
});

test("profile results link to the listener's public profile", () => {
  const html = screen({
    query: "Jö",
    tab: "profile",
    data: { profile: [{ id: 7, display_name: "Jörg", avatar_url: null, following: false, follows_you: true }] },
  });
  assert.match(html, /href="\/users\/7"/);
  assert.match(html, /Jörg/);
});

test("Spotify import disables hidden catalog requests and hides cached search results", () => {
  const html = screen({
    query: "Artist",
    importing: true,
    data: { artist: [{ id: "artist", name: "Cached Artist" }] },
  });
  assert.deepEqual(requestedEntities(), []);
  assert.deepEqual(fixture.plays, []);
  assert.match(html, /Importformular/);
  assert.doesNotMatch(html, /Cached Artist/);
});

test("failed search displays the actual cause instead of a no-results state", () => {
  const html = screen({
    query: "Artist",
    tab: "artist",
    errors: { artist: "Künstlersuche: HTTP 503" },
  });
  assert.match(html, /role="alert"/);
  assert.match(html, /Künstlersuche: HTTP 503/);
  assert.match(html, /Erneut versuchen/);
  assert.doesNotMatch(html, /Keine Ergebnisse/);
});

test("playlist results open their detail page and only the play button starts them", () => {
  const html = screen({
    query: "Mix",
    tab: "playlist",
    data: {
      playlist: [{ id: "mix", title: "Mein Mix", cover: "", track_count: 2 }],
    },
  });
  assert.match(html, /href="\/deezer-playlist\/mix"/);
  assert.match(html, /Mein Mix abspielen/);
  assert.match(html, /Playlist · 2 Titel/);
  assert.deepEqual(fixture.played, []);
  assert.equal(fixture.activations.length, 1, "the card records the search once it is used");
});


function buttonWithText(text) {
  return fixture.buttons.find((button) => [button.children].flat().some((child) => child === text || child?.props?.children === text));
}

const songs = [
  { id: "one", title: "Zulu", duration_sec: 300 },
  { id: "two", title: "Alpha", duration_sec: 120 },
];

test("one-character search cannot send catalog or play-count requests", () => {
  const html = screen({ query: "A", data: { track: songs } });
  assert.deepEqual(requestedEntities(), []);
  assert.deepEqual(fixture.plays, []);
  assert.equal(fixture.trackRows.length, 0);
  assert.match(html, /Mindestens 2 Zeichen/);
});

test("editing immediately removes old actionable results until the shared query settles", () => {
  const html = screen({
    input: "new artist", query: "old artist", preparing: true,
    data: {
      track: songs,
      artist: [{ id: "artist", name: "Cached Artist" }],
      playlist: [{ id: "mix", title: "Cached Playlist", track_count: 2 }],
    },
  });
  assert.deepEqual(requestedEntities(), []);
  assert.deepEqual(fixture.plays, []);
  assert.equal(fixture.trackRows.length, 0);
  assert.equal(fixture.activations.length, 0);
  assert.doesNotMatch(html, /Cached Artist|Cached Playlist|Zulu|Alpha/);
  assert.match(html, /aria-busy="true"/);
});

test("category and sort controls use shared navigation and display the chosen sort", () => {
  const html = screen({ query: "Songs", tab: "track", sort: "title", data: { track: songs } });
  assert.deepEqual(fixture.trackRows.map(({ track }) => track.id), ["two", "one"]);
  assert.match(html, /value="title" selected=""/);
  assert.doesNotMatch(html, /<h2[^>]*>Titel/);
  buttonWithText("Künstler").onClick();
  fixture.selects[0].onChange({ target: { value: "dur-desc" } });
  assert.deepEqual(fixture.navigationCalls, [["tab", "artist"], ["sort", "dur-desc"]]);
  assert.deepEqual(fixture.historyCalls, []);
});

test("recent terms reopen shared search and can be removed individually", () => {
  const html = screen({ recent: ["Artist", "Album"] });
  assert.match(html, /Zuletzt gesucht/);
  assert.deepEqual(fixture.historyCalls, []);
  const term = fixture.buttons.find((button) => Array.isArray(button.children) && button.children.some((child) => child?.props?.children === "Artist"));
  term.onClick();
  fixture.buttons.find((button) => button["aria-label"] === "Aus Suchverlauf entfernen: Album").onClick();
  buttonWithText("Verlauf löschen").onClick();
  assert.deepEqual(fixture.navigationCalls, [["open", "Artist"]]);
  assert.deepEqual(fixture.historyCalls, [["remove", "Album"], ["clear"]]);
});

test("only actual result links or playback add the settled search to history", () => {
  screen({ query: "Songs", data: { track: songs, artist: [{ id: "artist", name: "Artist" }], album: [{ id: "album", title: "Album" }] } });
  assert.deepEqual(fixture.historyCalls, []);
  const click = (matches) => ({ button: 0, target: { closest: () => matches ? { tagName: "A" } : null } });
  fixture.activations[0](click(false));
  assert.deepEqual(fixture.historyCalls, []);
  fixture.activations[0](click(true));
  fixture.activations[2](click(true));
  fixture.activations[3](click(true));
  assert.deepEqual(fixture.historyCalls, [["remember", "Songs"], ["remember", "Songs"], ["remember", "Songs"]]);
});

test("starting a result records the search however playback was triggered", () => {
  // Row play button, desktop double-click and the top-hit card all go through
  // the row's/card's play callback rather than a recognisable click target.
  screen({ query: "Zulu", data: { track: songs } });
  fixture.trackRows[0].onPlay();
  assert.deepEqual(fixture.played.map(({ index, title }) => [index, title]), [[0, "Radio – Zulu"]]);
  assert.deepEqual(fixture.historyCalls, [["remember", "Zulu"]]);
  const topHit = fixture.buttons.find((button) => button["aria-label"] === "Zulu von undefined abspielen");
  assert.ok(topHit, "the top-hit track card is rendered");
  topHit.onClick();
  assert.equal(fixture.played.length, 1, "the current track keeps its queue");
  assert.equal(fixture.toggles, 1);
  assert.deepEqual(fixture.historyCalls, [["remember", "Zulu"], ["remember", "Zulu"]]);
});

test("failed search can retry while the empty state only follows successful empty requests", async () => {
  const failed = screen({ query: "Missing", tab: "artist", errors: { artist: "HTTP 503" } });
  assert.doesNotMatch(failed, /Keine Ergebnisse/);
  buttonWithText("Erneut versuchen").onClick();
  await new Promise(setImmediate);
  assert.deepEqual(fixture.retries, ["artist"]);
  const completed = screen({ query: "Missing" });
  assert.match(completed, /Keine Ergebnisse/);
  const pending = screen({ query: "Missing", loading: ["playlist"] });
  assert.doesNotMatch(pending, /Keine Ergebnisse/);
});


test("search announces a settled count to screen readers without extra visible copy", () => {
  const html = screen({ query: "Songs", tab: "track", data: { track: songs } });
  assert.match(html, /role="status" aria-live="polite" class="sr-only">2 Ergebnisse/);
});

test("playlist quick-add shares both queries and can recover a missing artist without discarding songs", () => {
  const options = { quickAdd: true, query: "Zulu" };
  const errors = { artist: { status: 500, message: "Deezer hat nicht rechtzeitig geantwortet." } };
  const html = screen({ ...options, errors, data: { track: songs } });
  assert.deepEqual(requestedEntities(), ["track", "artist"]);
  assert.match(html, /Zulu zur Playlist hinzufügen/);
  assert.match(html, /Künstler konnten nicht geladen/);
  buttonWithText("Erneut versuchen").onClick();
  assert.deepEqual(fixture.retries, ["artist"]);
  assert.doesNotMatch(screen({ ...options, errors }), /Keine Titel oder Interpreten/);
  assert.doesNotMatch(screen({ ...options, loading: ["artist"] }), /Keine Titel oder Interpreten/);
  assert.match(screen(options), /Keine Titel oder Interpreten/);
});


test("result history includes menu selection and middle-click links, while right-click only opens options", () => {
  screen({ query: "Songs", tab: "track", data: { track: songs } });
  const click = (button, tagName) => ({ button, target: { closest: () => ({ tagName }) } });
  fixture.activations[0](click(0, "BUTTON"));
  fixture.auxActivations[0](click(1, "A"));
  fixture.auxActivations[0](click(1, "BUTTON"));
  fixture.auxActivations[0](click(2, "A"));
  assert.deepEqual(fixture.historyCalls, [["remember", "Songs"], ["remember", "Songs"]]);
});

test("the combined view features a top hit beside the best tracks and previews other types as shelves", () => {
  const html = screen({
    query: "Zulu",
    data: {
      track: Array.from({ length: 6 }, (_, index) => ({ id: `t${index}`, title: `Zulu ${index}`, artist: "Band", duration_sec: 100 })),
      artist: [{ id: "artist", name: "Andere Band" }],
      playlist: [{ id: "mix", title: "Zulu Mix", cover: "", track_count: 2 }],
    },
  });
  assert.match(html, /<h2>Top-Treffer<\/h2>/);
  assert.equal(fixture.trackRows.length, 4);
  assert.match(html, /aria-label="Zulu 0 von Band abspielen"/);
  assert.match(html, /data-shelf="Künstler"/);
  assert.match(html, /data-shelf="Playlists"/);
  fixture.buttons.find((button) => button["aria-label"] === "Zulu 0 von Band abspielen").onClick();
  assert.equal(fixture.played[0].index, 0);
  assert.deepEqual(fixture.played[0].tracks.map(({ id }) => id), ["t0"]);
  assert.equal(fixture.played[0].title, "Radio – Zulu 0");
  buttonWithText("Alle anzeigen").onClick();
  assert.deepEqual(fixture.navigationCalls, [["tab", "track"]]);
});

test("an artist whose name starts with the query becomes the top hit and counts as a used result", () => {
  const html = screen({ query: "Que", data: { track: songs, artist: [{ id: "queen", name: "Queen" }] } });
  assert.match(html, /<a[^>]*href="\/artist\/queen"[^>]*>.*?Queen/);
  assert.doesNotMatch(html, /data-shelf="Künstler"/, "the featured artist is not listed a second time");
  assert.equal(fixture.activations.length, 2, "only the two track rows remain as result wrappers");
  assert.doesNotMatch(screen({ query: "Songs", tab: "track", data: { track: songs } }), /Top-Treffer/);
});

test("the empty search shows its heading, browsing tiles and the Spotify import entry", () => {
  const html = screen();
  assert.match(html, /<h1 class="page-title[^"]*">Suche<\/h1>/);
  assert.doesNotMatch(html, /aria-label="Suchbereiche"/);
  for (const href of ["/genre", "/genre#stimmungen", "/radar"]) assert.ok(html.includes(`href="${href}"`));
  assert.equal(fixture.buttons.filter((button) => button["aria-controls"] === "search-import").length, 1);
  assert.match(html, /Playlist per Link übernehmen/);
});

const saved = [
  { id: "s1", title: "Zulu Dawn", artist: "Band", album: "Saved", duration_sec: 200 },
  { id: "s2", title: "Other", artist: "Zulu Choir", album: "Saved", duration_sec: 210 },
  { id: "s3", title: "Unrelated", artist: "Nobody", album: "Saved", duration_sec: 220 },
];
const rowIds = () => fixture.trackRows.map(({ track }) => track.id);

test("saved songs matching the typed text show before the catalog search has even started", () => {
  const html = screen({ input: "zulu", query: "", preparing: true, library: saved });
  assert.deepEqual(requestedEntities(), [], "no catalog request while the input settles");
  assert.deepEqual(fixture.plays, [], "library rows request no play counts");
  assert.match(html, /<section aria-label="In deiner Bibliothek"[^>]*>.*?<h2>In deiner Bibliothek<\/h2>/);
  assert.deepEqual(rowIds(), ["s1", "s2"]);
  assert.ok(html.indexOf("In deiner Bibliothek") < html.indexOf('aria-busy="true"'), "the loading placeholder stays below the library");
});

test("the library follows the input on every keystroke, not the settled query", () => {
  screen({ input: "zulu da", query: "zulu", preparing: true, library: saved, data: { track: songs } });
  assert.deepEqual(rowIds(), ["s1"]);
  assert.doesNotMatch(screen({ input: "z", query: "zulu", preparing: true, library: saved }), /In deiner Bibliothek/);
  assert.doesNotMatch(screen({ input: "xyz", query: "xyz", library: saved }), /In deiner Bibliothek/);
});

test("the library stays while the catalog loads and when it fails", () => {
  const loading = screen({ query: "zulu", library: saved, loading: ["track", "artist"] });
  assert.match(loading, /In deiner Bibliothek/);
  assert.deepEqual(rowIds(), ["s1", "s2"]);
  const failed = screen({ query: "zulu", library: saved, errors: { track: "HTTP 503" } });
  assert.match(failed, /Titel konnten nicht geladen werden/);
  assert.match(failed, /HTTP 503/);
  assert.deepEqual(rowIds(), ["s1", "s2"]);
  assert.ok(failed.indexOf("In deiner Bibliothek") < failed.indexOf('role="alert"'), "the failure is reported below the library");
});

test("a library song is not listed again among the catalog songs, and a chosen song plays alone with its radio", () => {
  const catalog = [
    { id: "c1", title: "Zulu", artist: "Band", duration_sec: 100 },
    { id: "s1", title: "Zulu Dawn", artist: "Band", duration_sec: 200 },
    { id: "c2", title: "Zulu Two", artist: "Band", duration_sec: 100 },
    { id: "c3", title: "Zulu Three", artist: "Band", duration_sec: 100 },
  ];
  const html = screen({ query: "zulu", library: saved, data: { track: catalog } });
  assert.deepEqual(rowIds(), ["s1", "s2", "c1", "c2", "c3"]);
  assert.doesNotMatch(html, /Keine Ergebnisse/);
  fixture.trackRows[3].onPlay();
  assert.deepEqual(fixture.played[0].tracks.map(({ id }) => id), ["c2"]);
  assert.equal(fixture.played[0].index, 0);
  assert.equal(fixture.played[0].title, "Radio – Zulu Two");
  fixture.trackRows[1].onPlay();
  assert.deepEqual(fixture.played[1].tracks.map(({ id }) => id), ["s2"]);
  assert.equal(fixture.played[1].index, 0);
  assert.deepEqual(fixture.radio, ["/radio/song/c2", "/radio/song/s2"]);
  assert.deepEqual(fixture.historyCalls, [["remember", "zulu"], ["remember", "zulu"]]);
});

test("the top hit stays the best catalog match even when the library lists that song", () => {
  const catalog = [
    { id: "s1", title: "Zulu Dawn", artist: "Band", duration_sec: 200 },
    { id: "c1", title: "Zulu", artist: "Band", duration_sec: 100 },
  ];
  screen({ query: "zulu", library: saved, data: { track: catalog } });
  assert.deepEqual(rowIds(), ["s1", "s2", "c1"]);
  fixture.buttons.find((button) => button["aria-label"] === "Zulu Dawn von Band abspielen").onClick();
  assert.deepEqual(fixture.played[0].tracks.map(({ id }) => id), ["s1"]);
  assert.equal(fixture.played[0].index, 0);
  assert.equal(fixture.played[0].title, "Radio – Zulu Dawn");
});

test("the library previews five songs in the combined view, ten in the songs filter, and no other filter shows it", () => {
  const many = Array.from({ length: 12 }, (_, index) => ({ id: `m${index}`, title: `Zulu ${index}`, artist: "Band", album: "Saved", duration_sec: 100 }));
  screen({ query: "zulu", library: many });
  assert.equal(fixture.trackRows.length, 5);
  fixture.trackRows[4].onPlay();
  assert.deepEqual(fixture.played[0].tracks.map(({ id }) => id), ["m4"], "only the chosen match plays");
  assert.deepEqual(fixture.radio, ["/radio/song/m4"], "its song radio continues after it");
  const filtered = screen({ query: "zulu", tab: "track", library: many, data: { track: songs } });
  assert.deepEqual(rowIds(), [...many.slice(0, 10).map(({ id }) => id), "one", "two"]);
  assert.match(filtered, /<h2>Weitere Titel<\/h2>/);
  assert.doesNotMatch(screen({ query: "zulu", tab: "album", library: many }), /In deiner Bibliothek/);
  assert.doesNotMatch(screen({ query: "zulu", importing: true, library: many }), /In deiner Bibliothek/);
});

test("using a library row before the query settles records the typed text", () => {
  screen({ input: " zulu ", query: "zu", preparing: true, library: saved });
  fixture.activations[0]({ button: 0, target: { closest: () => ({ tagName: "A" }) } });
  fixture.activations[0]({ button: 0, target: { closest: () => null } });
  fixture.auxActivations[0]({ button: 2, target: { closest: () => ({ tagName: "A" }) } });
  assert.deepEqual(fixture.historyCalls, [["remember", " zulu "]]);
});

test("a failed liked-songs request is reported where the library would be, with a retry", async () => {
  const html = screen({ query: "zulu", likesError: "HTTP 500" });
  assert.match(html, /Lieblingssongs konnten nicht geladen werden/);
  assert.match(html, /HTTP 500/);
  buttonWithText("Erneut versuchen").onClick();
  await new Promise(setImmediate);
  assert.deepEqual(fixture.retries, ["likes"]);
  assert.doesNotMatch(screen({ likesError: "HTTP 500" }), /Lieblingssongs konnten nicht geladen/, "nothing to report before a search");
});

test("choosing the playing top hit again toggles playback instead of restarting its radio", () => {
  screen({ query: "Zulu", data: { track: songs } });
  fixture.player.queue = [songs[0]];
  fixture.player.index = 0;
  const topHit = fixture.buttons.find((button) => button["aria-label"] === "Zulu von undefined abspielen");
  assert.ok(topHit, "the top-hit track card is rendered");
  topHit.onClick();
  assert.equal(fixture.toggles, 1);
  assert.deepEqual(fixture.played, []);
  assert.deepEqual(fixture.radio, []);
});

test("preparing, single-entity tabs, and import detach disabled query keys immediately to cancel stale fetches", () => {
  screen({ input: "new", query: "old", preparing: true });
  assert.deepEqual(
    fixture.requests.map((r) => [r.queryKey[1], r.queryKey[2], r.enabled]),
    [
      ["track", "", false],
      ["artist", "", false],
      ["album", "", false],
      ["playlist", "", false],
      ["profile", "", false],
      ["lyrics", "", false],
    ],
  );
  screen({ query: "Queen", tab: "track" });
  assert.deepEqual(
    fixture.requests.map((r) => [r.queryKey[1], r.queryKey[2], r.enabled]),
    [
      ["track", "Queen", true],
      ["artist", "", false],
      ["album", "", false],
      ["playlist", "", false],
      ["profile", "", false],
      ["lyrics", "", false],
    ],
  );
  screen({ query: "Queen", importing: true });
  assert.ok(fixture.requests.every((r) => r.queryKey[2] === "" && !r.enabled));
});

test("all four timeouts produce one recovery action and never show transport diagnostics", () => {
  const timeout = { status: 500, message: "Deezer error: Public Deezer API request failed: HTTPSConnectionPool(host='api.deezer.com', port=443): Read timed out. (read timeout=8.0)" };
  const errors = { track: timeout, artist: timeout, album: timeout, playlist: timeout };
  const html = screen({ query: "nur wegen", errors, hasDownloads: true });
  assert.equal((html.match(/role="alert"/g) ?? []).length, 1);
  assert.match(html, /Deezer antwortet zu langsam/);
  assert.match(html, /Titel, Künstler, Alben und Playlists/);
  assert.match(html, /href="\/library\?tab=downloads"/);
  assert.doesNotMatch(html, /HTTPSConnectionPool|api.deezer.com|Read timed out|timeout=|Keine Ergebnisse|error-panel/);
  assert.equal((html.match(/Erneut versuchen/g) ?? []).length, 1);
  buttonWithText("Erneut versuchen").onClick();
  assert.deepEqual(fixture.retries, ["track", "artist", "album", "playlist"]);
  const partial = screen({ query: "nur wegen", errors, data: { profile: [{ id: 8, display_name: "Nur wegen mir" }] } });
  assert.match(partial, /Nur wegen mir/);
  assert.doesNotMatch(partial, /Zur Bibliothek/);
});

test("proxy responses and malformed search results stay distinct without exposing implementation details", () => {
  const html = screen({
    query: "Test", errors: {
      artist: { status: 504, message: "gateway HTML response" },
      album: { status: 500, message: "Deezer error: Public Deezer album search: data must be an array" },
      playlist: { status: 502, message: "proxy internals" },
    },
  });
  assert.equal((html.match(/role="alert"/g) ?? []).length, 1);
  assert.match(html, /Die Suche dauert zu lange/);
  assert.match(html, /Die Suchantwort ist ungültig/);
  assert.match(html, /Die Suche ist gerade nicht verfügbar/);
  assert.doesNotMatch(html, /HTML response|data must be|internals|Keine Ergebnisse/);
});

test("a slow artist section never delays the first usable track, even when a sibling fails", () => {
  const html = screen({ query: "Zulu", data: { track: songs }, loading: ["artist", "playlist"], errors: { album: "HTTP 503" } });
  assert.match(html, /Top-Treffer/);
  assert.match(html, /Zulu/);
  assert.match(html, /Suche nach weiteren Treffern/);
  assert.equal((html.match(/aria-busy="true"/g) ?? []).length, 1);
  buttonWithText("Erneut versuchen").onClick();
  assert.deepEqual(fixture.retries, ["album"]);
});

test("an offline search retains local matches and waits for reconnect without a fake empty state", () => {
  const html = screen({ query: "Zulu", library: saved, tab: "track", paused: ["track"] });
  assert.match(html, /Du bist offline/);
  assert.match(html, /Zulu Dawn/);
  assert.doesNotMatch(html, /Keine Ergebnisse|Erneut versuchen|Wird geladen/);
});

test("a failed refresh keeps same-term cached results actionable and does not retry pending sections", () => {
  const html = screen({ query: "Zulu", data: { track: songs }, errors: { track: "HTTP 503", album: "HTTP 503" }, loading: ["album"] });
  assert.match(html, /letzten Treffer für Titel/);
  fixture.trackRows[0].onPlay();
  assert.equal(fixture.played[0].tracks[0].id, "one");
  buttonWithText("Erneut versuchen").onClick();
  assert.deepEqual(fixture.retries, ["track"]);
});

test("rate limits share one countdown, while unrelated failures remain retryable", () => {
  const limit = { status: 429, retryAfterSec: 7, message: "Deezer rate limit reached. Retry after 7s." };
  const html = screen({ query: "Queen", errors: { track: limit, album: limit, artist: limit, playlist: limit } });
  assert.equal((html.match(/role="alert"/g) ?? []).length, 1);
  assert.match(html, /Titel, Künstler, Alben und Playlists/);
  assert.match(html, /Zu viele Suchanfragen/);
  assert.equal(buttonWithText("Erneut versuchen (7 s)").disabled, true);
  assert.doesNotMatch(html, /Keine Ergebnisse/);

  const mixed = screen({ query: "Queen", errors: { track: limit, artist: limit, playlist: "HTTP 503" } });
  assert.equal((mixed.match(/role="alert"/g) ?? []).length, 1);
  assert.match(mixed, /Titel und Künstler/);
  assert.match(mixed, /Playlists.*HTTP 503/);
  buttonWithText("Erneut versuchen").onClick();
  assert.deepEqual(fixture.retries, ["playlist"]);

  const ready = { ...limit, retryAfterSec: 0 };
  screen({ query: "Queen", errors: { track: ready, artist: ready, playlist: "HTTP 503" } });
  buttonWithText("Erneut versuchen").onClick();
  assert.deepEqual(fixture.retries, ["track", "artist", "playlist"]);
});

test("a single main search word keeps the catalog hit and direct access to the last chorus", () => {
  const song = songs[0];
  const data = { track: songs, lyrics: [{ track: song, excerpt: "An der Haltestelle",
    highlights: [2], times: [4, 20, 33, 56, 83], approximate: false }] };
  const all = screen({ query: "Haltestelle", data });
  assert.match(all, /Alle 5 Stellen/);
  assert.match(all, /1:23/);
  assert.doesNotMatch(all, /ab 0:33 abspielen/);
  assert.ok(all.indexOf("Top-Treffer") >= 0 && all.indexOf("Top-Treffer") < all.indexOf("Songtexte<\/h2>"));
  screen({ query: "und", data });
  assert.ok(!requestedEntities().includes("lyrics"));
});

test("lyrics appear in the main search and the lyrics filter never starts catalog requests", () => {
  const song = { id: "345", title: "Test", artist: "Example", cover: "" };
  const data = { lyrics: [{ track: song, excerpt: "Der letzte Bus", highlights: [1, 2], times: [29, 83], approximate: true }] };
  const all = screen({ query: "letzte Bus", data });
  assert.match(all, /<h2>Songtexte/);
  assert.match(all, /Ähnliche Zeile/);
  assert.ok(requestedEntities().includes("lyrics"));
  const lyric = screen({ tab: "lyrics", query: "letzte Bus", data });
  assert.deepEqual(requestedEntities(), ["lyrics"]);
  assert.match(lyric, /1:23/);
  fixture.buttons.find(b => b["aria-label"] === "Test ab 1:23 abspielen").onClick();
  assert.deepEqual(fixture.seeks, [83]);
  assert.equal(fixture.played.length, 1);
  fixture.buttons.find(b => b["aria-label"] === "Test ab 0:29 abspielen").onClick();
  assert.equal(fixture.played.length, 1);
  assert.deepEqual(fixture.seeks, [83, 29]);
  assert.deepEqual(fixture.historyCalls, []);
});
