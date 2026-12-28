// Shared interface parts: the switch, the tab strip that follows its active
// tab, the combined error panel and the playback error that is shown once.
import assert from "node:assert/strict";
import test from "node:test";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { compileSource, moduleUrl } from "./support/compile.mjs";

const react = {
  react: import.meta.resolve("react"),
  "react/jsx-runtime": import.meta.resolve("react/jsx-runtime"),
};
const { default: Switch } = await import(await compileSource("src/components/ui/Switch.tsx", react));
const { scrollTabIntoStrip } = await import(await compileSource("src/components/ui/useActiveTabScroll.ts", react));
const { QueryErrors } = await import(await compileSource("src/components/ui/QueryError.tsx", react));
const { toastUnlessInline } = await import(
  await compileSource("src/lib/toastUnlessInline.ts", {
    "@/store/toast": moduleUrl("export const toast = { error: (message) => globalThis.__sharedToasts.push(message) };"),
  })
);

/** All elements of a rendered (hook-free) tree. */
function* elements(node) {
  if (Array.isArray(node)) for (const child of node) yield* elements(child);
  else if (node && typeof node === "object" && node.props) {
    yield node;
    yield* elements(node.props.children);
  }
}
const find = (tree, type) => [...elements(tree)].find((node) => node.type === type);

test("the switch is a named native control that reports the new state", () => {
  const changes = [];
  const tree = Switch({ label: "Equalizer", checked: false, onChange: (value) => changes.push(value) });
  const input = find(tree, "input");
  assert.equal(input.props.role, "switch");
  assert.equal(input.props["aria-label"], "Equalizer");
  input.props.onChange({ target: { checked: true } });
  assert.deepEqual(changes, [true]);

  const on = renderToStaticMarkup(h(Switch, { label: "Equalizer", checked: true, disabled: true, onChange() {} }));
  assert.match(on, />An</);
  assert.match(on, /<input[^>]*disabled/);
  // sr-only is absolute: without a positioned label a click would scroll the page to it.
  assert.match(on, /^<label class="relative /);
});

test("the tab strip centres its active tab and rejects an unknown one", () => {
  const calls = [];
  const tab = { getBoundingClientRect: () => ({ left: 520, width: 100 }) };
  const strip = {
    scrollLeft: 40,
    querySelector: (selector) => (selector === '[data-tab="stats"]' ? tab : null),
    getAttribute: () => "Kontobereiche",
    getBoundingClientRect: () => ({ left: 20, width: 350 }),
    scrollTo: (options) => calls.push(options),
  };
  scrollTabIntoStrip(strip, "stats");
  assert.deepEqual(calls, [{ left: 415 }]);
  assert.throws(() => scrollTabIntoStrip(strip, "gone"), /„gone“ fehlt in der Leiste „Kontobereiche“/);
});

test("several failed queries share one panel, keep every cause and retry only the failed ones", () => {
  const retried = [];
  const query = (name, message) => ({ isError: message !== null, isFetching: false, error: message && new Error(message), refetch: async () => retried.push(name) });
  const sources = [
    { label: "Profil", query: query("profile", "Nicht erreichbar") },
    { label: "Top-Titel", query: query("top", "Nicht erreichbar") },
    { label: "Alben", query: query("albums", "Zeitüberschreitung") },
    { label: "Ähnliche", query: query("related", null) },
  ];
  const html = renderToStaticMarkup(h(QueryErrors, { sources }));
  assert.equal(html.match(/role="alert"/g).length, 1);
  assert.match(html, /Profil, Top-Titel: Nicht erreichbar/);
  assert.match(html, /Alben: Zeitüberschreitung/);
  assert.doesNotMatch(html, /Ähnliche/);
  find(QueryErrors({ sources }), "button").props.onClick();
  assert.deepEqual(retried, ["profile", "top", "albums"]);
  assert.equal(QueryErrors({ sources: sources.slice(3) }), null);
});

test("a full-page failure names the view, groups a shared cause and respects individual retry deadlines", () => {
  const retried = [];
  const failure = (label, error) => ({
    label,
    query: { isError: true, isFetching: false, error, refetch: async () => retried.push(label) },
  });
  const timeout = new Error("Deezer: HTTPSConnectionPool Read timed out");
  const sources = [failure("Profil", timeout), failure("Alben", timeout)];
  const html = renderToStaticMarkup(h(QueryErrors, { sources, pageTitle: "Künstler" }));
  assert.match(html, /<h1[^>]*>Künstler gerade nicht verfügbar<\/h1>/);
  assert.equal(html.match(/Deezer hat nicht rechtzeitig geantwortet/g).length, 1);
  assert.match(html, /Profil und Alben fehlen/);
  assert.doesNotMatch(html, /HTTPSConnectionPool/);

  const limited = Object.assign(new Error("HTTP 429"), { status: 429, retryAfterAt: Date.now() + 60_000 });
  sources[0] = failure("Profil", limited);
  const button = find(QueryErrors({ sources }), "button");
  button.props.onClick();
  assert.deepEqual(retried, ["Alben"]);
  limited.retryAfterAt = Date.now() - 1;
  button.props.onClick();
  assert.deepEqual(retried, ["Alben", "Profil", "Alben"]);
});

test("a playback error gets a toast only when its inline line cannot be seen", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const toasts = (globalThis.__sharedToasts = []);
  const line = {
    textContent: "Titel konnte nicht geladen werden",
    rect: { left: 0, top: 0, width: 200, height: 30 },
    getBoundingClientRect() { return this.rect; },
    contains(node) { return node === this; },
  };
  const page = { lines: [line], top: line };
  globalThis.window = { setTimeout: (...args) => setTimeout(...args) };
  globalThis.document = { querySelectorAll: () => page.lines, elementFromPoint: () => page.top };
  t.after(() => { delete globalThis.window; delete globalThis.document; delete globalThis.__sharedToasts; });
  const report = () => { toastUnlessInline("Titel konnte nicht geladen werden"); t.mock.timers.tick(100); return toasts.splice(0).length; };

  assert.equal(report(), 0, "visible inline");
  page.top = {};
  assert.equal(report(), 1, "covered by a dialog or the karaoke stage");
  page.top = line;
  line.rect = { left: 0, top: 0, width: 0, height: 0 };
  assert.equal(report(), 1, "not laid out");
  line.rect = { left: 0, top: 0, width: 200, height: 30 };
  line.textContent = "Ein anderer Fehler";
  assert.equal(report(), 1, "another message stands there");
  page.lines = [];
  assert.equal(report(), 1, "no player on screen");
});
