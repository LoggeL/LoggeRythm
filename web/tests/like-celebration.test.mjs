import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";
import { getLikeBurstGeometry, LIKE_BURST_DURATION, LIKE_STEPS, LIKE_TILE_SIZE } from "../src/components/LikeButton.motion.ts";

const fixture = { hooks: [], effects: [], cursor: 0, nextEffects: [] };
globalThis.__likeCelebrationFixture = fixture;
const moduleUrl = (source) => `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
const stubs = {
  react: moduleUrl(`
    export function useRef(value) { const f = globalThis.__likeCelebrationFixture; const index = f.cursor++; return f.hooks[index] ??= {current: value}; }
    export function useState(initial) { const f = globalThis.__likeCelebrationFixture; const index = f.cursor++; if (!(index in f.hooks)) f.hooks[index] = initial; return [f.hooks[index], (value) => { f.hooks[index] = typeof value === 'function' ? value(f.hooks[index]) : value; }]; }
    export function useEffect(callback, deps) { const f = globalThis.__likeCelebrationFixture; const index = f.cursor++; f.nextEffects.push({index, callback, deps}); }
  `),
  "react/jsx-runtime": import.meta.resolve("react/jsx-runtime"),
  "react-dom": moduleUrl("export function createPortal(children, container) { return {children, container}; }"),
  "next/navigation": moduleUrl("export function useRouter() { return {push: (url) => globalThis.__likeCelebrationFixture.routes.push(url)}; }"),
  "@/hooks/useAuth": moduleUrl("export function useMe() { return {data: globalThis.__likeCelebrationFixture.me}; }"),
  "@/hooks/useLibrary": moduleUrl(`
    export function useLikedIds() { const f = globalThis.__likeCelebrationFixture; return new Set(f.liked ? [String(f.track.id)] : []); }
    export function useLikedTrack() { const f = globalThis.__likeCelebrationFixture; return f.liked ? (f.matchedLike ?? f.track) : undefined; }
    export function useLikePending() { return globalThis.__likeCelebrationFixture.pending; }
    export function useToggleLike() { const f = globalThis.__likeCelebrationFixture; return {isPending: f.mutationPending, mutate: (variables, callbacks) => f.requests.push({variables, callbacks})}; }
  `),
  "@/components/icons": moduleUrl("export function HeartIcon() { return null; }"),
  "@/hooks/useStrings": moduleUrl("export const useStrings = (strings) => strings;"),
  "./trackStrings": new URL("../src/components/trackStrings.ts", import.meta.url).href,
  "./LikeButton.motion": new URL("../src/components/LikeButton.motion.ts", import.meta.url).href,
  "./LikeButton.module.css": moduleUrl("export default new Proxy({}, {get: (_target, property) => String(property)});"),
};
const source = await readFile(new URL("../src/components/LikeButton.tsx", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext },
}).outputText.replace(/from (["'])([^"']+)\1/g, (_match, _quote, name) => {
  assert.ok(stubs[name], `Unmocked LikeButton import: ${name}`);
  return `from ${JSON.stringify(stubs[name])}`;
});
const { default: LikeButton } = await import(moduleUrl(compiled));

function eventTarget() {
  const listeners = new Map();
  return {
    listeners,
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) { listeners.get(type)?.delete(listener); },
    dispatch(type) { for (const listener of listeners.get(type) ?? []) listener(); },
  };
}

const APP_COLORS = { "--like-ink": " #d6ff4b", "--like-paper": " #0f0e11" };

/** A like button in `page`, by default the main document set up for the test. */
function sourceButton({ left = 320, top = 400, page = document } = {}) {
  return {
    isConnected: true,
    ownerDocument: page,
    getBoundingClientRect: () => ({ left, top, width: 36, height: 36 }),
  };
}

/** A window with its own document, timers, viewport and resolved colours. */
function browserWindow({ width, height, colors = APP_COLORS }) {
  const view = {
    ...eventTarget(), innerWidth: width, innerHeight: height, timers: new Map(),
    setTimeout(callback, duration) { const id = Symbol("timer"); view.timers.set(id, {callback, duration}); return id; },
    clearTimeout(id) { view.timers.delete(id); },
    getComputedStyle: () => ({ getPropertyValue: (name) => colors[name] ?? "" }),
  };
  const page = { ...eventTarget(), body: {}, hidden: false, defaultView: view };
  return { view, page };
}

function unmount() {
  for (const effect of fixture.effects) effect?.cleanup?.();
  fixture.effects = [];
}

function setup(overrides = {}) {
  unmount();
  Object.assign(fixture, {
    hooks: [], cursor: 0, nextEffects: [], effects: [],
    me: { id: "local-user" }, liked: false, pending: false,
    mutationPending: false, requests: [], routes: [],
    track: { id: "916424", title: "Without Me" },
    ...overrides,
  });
  const { view, page } = browserWindow({ width: 390, height: 844 });
  fixture.timers = view.timers;
  globalThis.window = view;
  globalThis.document = page;
}

function render() {
  fixture.cursor = 0;
  fixture.nextEffects = [];
  const screen = LikeButton({ track: fixture.track });
  for (const effect of fixture.nextEffects) {
    const previous = fixture.effects[effect.index];
    if (previous && effect.deps.every((value, index) => Object.is(value, previous.deps[index]))) continue;
    previous?.cleanup?.();
    fixture.effects[effect.index] = { ...effect, cleanup: effect.callback() };
  }
  return { button: screen.props.children[0].props, celebration: screen.props.children[1] };
}

function portalOf(celebration) {
  const portal = celebration.type(celebration.props);
  const tile = portal.children.props.children;
  const [playhead, steps] = tile.props.children.props.children;
  return { portal, tile, playhead, steps };
}

function complete(request = fixture.requests.at(-1), success = true) {
  if (success) request.callbacks.onSuccess();
  request.callbacks.onSettled();
}

test("initial liked state has a pressed heart and no one-shot celebration", () => {
  setup({ liked: true });
  const screen = render();
  assert.equal(screen.button["aria-pressed"], true);
  assert.equal(screen.celebration, null);
  assert.equal(fixture.timers.size, 0);
});

test("a saved like celebrates once in a body portal, never before the API succeeds", () => {
  setup();
  const screen = render();
  const button = sourceButton();
  screen.button.onClick({ currentTarget: button });
  screen.button.onClick({ currentTarget: button });
  assert.equal(fixture.requests.length, 1, "double-click before a render must not duplicate writes");
  assert.equal(render().celebration, null);
  assert.equal(fixture.requests[0].variables.liked, false);
  complete();
  fixture.liked = true;
  const saved = render();
  assert.equal(saved.button["aria-pressed"], true);
  assert.match(saved.button.className, /celebrating/);
  const { portal, tile, steps } = portalOf(saved.celebration);
  assert.equal(portal.container, document.body);
  assert.equal(portal.children.props["aria-hidden"], "true");
  assert.equal(tile.props.style["--like-ink"], "#d6ff4b");
  assert.equal(tile.props.style["--like-paper"], "#0f0e11");
  assert.equal(steps.length, 49);
  assert.equal(fixture.timers.size, 1);
  assert.equal([...fixture.timers.values()][0].duration, LIKE_BURST_DURATION);
});

test("failed likes do not celebrate and their next explicit retry can succeed", () => {
  setup();
  render().button.onClick({ currentTarget: sourceButton() });
  complete(undefined, false);
  assert.equal(render().celebration, null);
  render().button.onClick({ currentTarget: sourceButton() });
  assert.equal(fixture.requests.length, 2);
  complete();
  assert.ok(render().celebration);
});

test("unlikes cancel a previous bloom and do not start a new success celebration", () => {
  setup();
  render().button.onClick({ currentTarget: sourceButton() });
  complete();
  fixture.liked = true;
  assert.ok(render().celebration);
  render().button.onClick({ currentTarget: sourceButton() });
  assert.equal(fixture.requests.at(-1).variables.liked, true);
  assert.equal(render().celebration, null);
  complete();
  fixture.liked = false;
  assert.equal(render().celebration, null);
  assert.equal(fixture.timers.size, 0);
});

test("signed-out, shared-pending, and mutation-pending buttons cannot start a like", () => {
  setup({ me: null });
  render().button.onClick({ currentTarget: sourceButton() });
  assert.deepEqual(fixture.routes, ["/login"]);
  assert.equal(fixture.requests.length, 0);
  for (const pending of [{ pending: true }, { mutationPending: true }]) {
    setup(pending);
    const screen = render();
    assert.equal(screen.button.disabled, true);
    assert.equal(screen.button["aria-busy"], true);
    screen.button.onClick({ currentTarget: sourceButton() });
    assert.equal(fixture.requests.length, 0);
  }
});

test("late saves after detachment, a track change, or unmount cannot launch a ghost bloom", () => {
  setup();
  const button = sourceButton();
  render().button.onClick({ currentTarget: button });
  button.isConnected = false;
  complete();
  assert.equal(render().celebration, null);
  setup();
  render().button.onClick({ currentTarget: sourceButton() });
  const oldRequest = fixture.requests[0];
  fixture.track = { id: "66609426", title: "Get Lucky" };
  render();
  complete(oldRequest);
  assert.equal(render().celebration, null);
  setup();
  render().button.onClick({ currentTarget: sourceButton() });
  unmount();
  complete();
  assert.equal(fixture.hooks[2].celebration, null);
});

test("the same component instance cannot resurrect a previous song's burst after A, B, A", () => {
  setup();
  const firstTrack = fixture.track;
  render().button.onClick({ currentTarget: sourceButton() });
  complete();
  const firstBurst = render().celebration;
  assert.ok(firstBurst);
  assert.equal(fixture.timers.size, 1);

  fixture.track = { id: "66609426", title: "Get Lucky" };
  assert.equal(render().celebration, null);
  assert.equal(fixture.timers.size, 0);
  assert.equal(document.listeners.get("scroll").size, 0);

  // The first burst's expiry has been cancelled. Returning immediately must
  // discard it permanently rather than restart its lifetime and animation.
  fixture.track = firstTrack;
  assert.equal(render().celebration, null);
  assert.equal(render().celebration, null);
  assert.equal(fixture.timers.size, 0);

  // A new deliberate saved like still gets its own fresh burst for A.
  render().button.onClick({ currentTarget: sourceButton() });
  complete();
  const newBurst = render().celebration;
  assert.ok(newBurst);
  assert.notEqual(newBurst.props.burst.id, firstBurst.props.burst.id);
});

test("scroll, resize, hidden pages, timer expiry, and unmount clean up the effect", () => {
  for (const trigger of ["scroll", "resize", "visibilitychange", "timer", "unmount"]) {
    setup();
    render().button.onClick({ currentTarget: sourceButton() });
    complete();
    assert.ok(render().celebration);
    if (trigger === "unmount") unmount();
    else {
      if (trigger === "timer") [...fixture.timers.values()][0].callback();
      else if (trigger === "resize") window.dispatch(trigger);
      else {
        if (trigger === "visibilitychange") document.hidden = true;
        document.dispatch(trigger);
      }
      assert.equal(render().celebration, null, trigger);
    }
    assert.equal(fixture.timers.size, 0, trigger);
    assert.equal(document.listeners.get("scroll").size, 0, trigger);
    assert.equal(window.listeners.get("resize").size, 0, trigger);
    assert.equal(document.listeners.get("visibilitychange").size, 0, trigger);
  }
});

test("the step grid draws a symmetric heart with the logo's one off-beat hit", () => {
  const rows = Array.from({ length: 7 }, (_, row) => LIKE_STEPS
    .filter((step) => step.row === row)
    .sort((a, b) => a.column - b.column)
    .map((step) => ({ rest: ".", hit: "#", offbeat: "o" })[step.kind])
    .join(""));
  assert.deepEqual(rows, ["......o", ".##.##.", "#######", "#######", ".#####.", "..###..", "...#..."]);
});

test("a like in the mini-player window celebrates there, in that window's colours", () => {
  setup();
  const pip = browserWindow({ width: 340, height: 220, colors: { "--like-ink": "rgb(20 30 90)", "--like-paper": "rgb(240 232 214)" } });
  render().button.onClick({ currentTarget: sourceButton({ left: 286, top: 20, page: pip.page }) });
  complete();
  const { portal, tile } = portalOf(render().celebration);
  assert.equal(portal.container, pip.page.body);
  assert.equal(tile.props.style["--like-ink"], "rgb(20 30 90)");
  assert.equal(tile.props.style["--like-paper"], "rgb(240 232 214)");
  assert.equal(tile.props.style.left, 340 - LIKE_TILE_SIZE / 2 - 9, "clamped to the small window");
  assert.equal(pip.view.timers.size, 1);
  assert.equal(window.timers.size, 0);
  assert.equal(pip.page.listeners.get("scroll").size, 1);
  unmount();
  assert.equal(pip.view.timers.size, 0);
  assert.equal(pip.page.listeners.get("scroll").size, 0);
});

test("a missing surface colour fails loudly instead of drawing an invisible tile", () => {
  setup();
  const bare = browserWindow({ width: 390, height: 844, colors: { "--like-ink": "#d6ff4b" } });
  render().button.onClick({ currentTarget: sourceButton({ page: bare.page }) });
  assert.throws(() => fixture.requests[0].callbacks.onSuccess(), /--like-paper is not defined/);
});

test("the tile stays on screen at every edge and still collapses into its button", () => {
  const reach = LIKE_TILE_SIZE / 2 + 9;
  for (const [left, top] of [[0, 0], [354, 0], [0, 808], [354, 808], [177, 400]]) {
    const geometry = getLikeBurstGeometry(sourceButton({ left, top }), 390, 844);
    assert.ok(geometry.x >= reach && geometry.x <= 390 - reach);
    assert.ok(geometry.y >= reach && geometry.y <= 844 - reach);
    assert.equal(geometry.x + geometry.homeX, left + 18);
    assert.equal(geometry.y + geometry.homeY, top + 18);
  }
  assert.deepEqual(getLikeBurstGeometry(sourceButton({ left: 177, top: 400 }), 390, 844), { x: 195, y: 418, homeX: 0, homeY: 0 });
  assert.throws(() => getLikeBurstGeometry(sourceButton(), 0, 844), /positive, finite viewport/);
});

test("the effect is short, never takes taps, and CSS agrees with its timer and size", async () => {
  const css = await readFile(new URL("../src/components/LikeButton.module.css", import.meta.url), "utf8");
  assert.ok(LIKE_BURST_DURATION < 1000);
  assert.match(css, new RegExp(`animation: tile ${LIKE_BURST_DURATION}ms`));
  assert.match(css, new RegExp(`animation: heartReturn ${LIKE_BURST_DURATION}ms`));
  assert.match(css, new RegExp(`\\.tile \\{[^}]*width: ${LIKE_TILE_SIZE}px;[^}]*height: ${LIKE_TILE_SIZE}px;`));
  assert.match(css, /\.celebration \{ position: fixed;[^}]*pointer-events: none/);
  assert.match(css, /\.celebration \* \{ pointer-events: none; \}/);
});

test("reduced motion shows the finished pattern without any movement", async () => {
  const css = await readFile(new URL("../src/components/LikeButton.module.css", import.meta.url), "utf8");
  const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
  assert.match(reduced, /\.celebrating \.heart, \.tile, \.playhead, \.tile \.step\[data-step\]::after \{ animation: none; \}/);
  assert.match(css, /\.playhead \{[^}]*opacity: 0;/, "the resting playhead is invisible");
});
