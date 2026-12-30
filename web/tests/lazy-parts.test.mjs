// Dialogs and the fullscreen player live in their own files. Opening one must
// work at once when it is here, wait when it is not, and say so when it fails.
import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import { compileInto, compileSource, moduleUrl } from "./support/compile.mjs";
import { fire, installDom } from "./support/liveDom.mjs";

installDom();
// Looked up on each call, so a test can put its own clock in place.
window.setTimeout = (...args) => globalThis.setTimeout(...args);
window.clearTimeout = (id) => globalThis.clearTimeout(id);
const { act, createElement: h } = await import("react");
const { createRoot } = await import("react-dom/client");
const { create } = await import("zustand");

const names = ["nowPlayingPart", "audioEffectsPart", "shortcutsPart", "palettePart", "deviceSelectorPart", "addToPlaylistPart", "saveAsPlaylistPart"];
const fixture = (globalThis.__parts = {
  imports: {}, // name -> () => Promise<component>
  asked: [],
  ui: create((set) => ({
    audioEffectsOpen: false, shortcutsOpen: false,
    setAudioEffectsOpen: (audioEffectsOpen) => set({ audioEffectsOpen }),
    setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
  })),
  connect: create((set) => ({ selectorOpen: false, setSelectorOpen: (selectorOpen) => set({ selectorOpen }) })),
  adding: create((set) => ({ track: null, close: () => set({ track: null }) })),
  saving: create((set) => ({ draft: null, close: () => set({ draft: null }) })),
});
const store = (name, key) => moduleUrl(`export const ${name} = globalThis.__parts.${key};`);
const react = import.meta.resolve("react");
const stubs = {
  react,
  "react/jsx-runtime": import.meta.resolve("react/jsx-runtime"),
  "@/components/icons": moduleUrl("export const SpinnerIcon = () => null;"),
  "@/components/Modal": moduleUrl(`import {createElement as h} from ${JSON.stringify(react)};
    export default ({title, description, footer, onClose}) => h("section", {"data-dialog": ""}, title, description, footer, h("button", {onClick: onClose}, "Schließen"));`),
  "@/store/uiModals": store("useUiModalsStore", "ui"),
  "@/store/connect": store("useConnectStore", "connect"),
  "@/store/addToPlaylist": store("useAddToPlaylistStore", "adding"),
  "@/store/saveAsPlaylist": store("useSaveAsPlaylistStore", "saving"),
};
await compileInto(stubs, [["@/components/Part", "src/components/Part.tsx"]]);
const { default: PartView, definePart } = await import(stubs["@/components/Part"]);

let copies = 0;
/** The overlays with parts nobody has loaded yet. */
async function overlays() {
  const parts = moduleUrl(`import {definePart} from ${JSON.stringify(stubs["@/components/Part"])}; // ${++copies}
    ${names.map((name) => `export const ${name} = definePart(() => "${name}", () => { globalThis.__parts.asked.push("${name}"); return globalThis.__parts.imports.${name}(); });`).join("\n")}`);
  return import(await compileSource("src/components/shell/Overlays.tsx", { ...stubs, "@/components/shell/parts": parts }));
}

const Dialog = ({ onClose }) => h("div", { "data-part": "", onClick: onClose }, "Inhalt");
let root;
let page;
async function mount(element) {
  page = document.createElement("div");
  document.body.appendChild(page);
  root = createRoot(page);
  await act(async () => root.render(element));
}
function elements(node, match) {
  return [...(match(node) ? [node] : []), ...node.childNodes.flatMap((child) => elements(child, match))];
}
const press = (label) => act(async () => {
  const [button] = elements(page, (node) => node.nodeName.toLowerCase() === "button" && node.textContent === label);
  assert.ok(button, `no button "${label}" in: ${page.textContent}`);
  fire(button, "click");
});

beforeEach(() => {
  fixture.asked.length = 0;
  for (const name of names) fixture.imports[name] = async () => Dialog;
});
afterEach(async () => {
  await act(async () => root.unmount());
  for (const key of ["ui", "connect", "adding", "saving"]) fixture[key].setState(fixture[key].getInitialState(), true);
});
// Expected failures are logged with their cause; anything else stays visible.
const { error } = console;
console.error = (...args) => { if (!String(args[0]).startsWith("[part]")) error(...args); };

test("a loaded part is there in the same render, without a loading state", async () => {
  const part = definePart(() => "Test", async () => Dialog);
  await part.load();
  const seen = [];
  const Probe = () => h(PartView, { part, onDismiss() {} }, (Component) => { seen.push("shown"); return h(Component); });
  await mount(h(Probe));
  assert.equal(page.textContent, "Inhalt");
  assert.equal(seen[0], "shown");
});

test("a failed load names the cause, retries on request and can be dismissed", async () => {
  let online = false;
  let dismissed = 0;
  const part = definePart(() => "Jetzt läuft", async () => { if (!online) throw Object.assign(new Error("Failed to load chunk /_next/x.js"), { name: "ChunkLoadError" }); return Dialog; });
  await mount(h(PartView, { part, onDismiss: () => { dismissed += 1; } }, (Component) => h(Component)));
  assert.match(page.textContent, /Jetzt läuft konnte nicht geladen werden.*Programmdatei ist nicht erreichbar/);
  await press("Erneut versuchen");
  assert.match(page.textContent, /konnte nicht geladen werden/, "still offline: the message stays");
  await press("Schließen");
  assert.equal(dismissed, 1);
  online = true;
  await press("Erneut versuchen");
  assert.equal(page.textContent, "Inhalt");
});

test("parts load after the page settled, and a failed preload stays quiet until someone opens it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  fixture.imports.shortcutsPart = async () => { throw new Error("Failed to load chunk"); };
  const { PlayerOverlays, WorkspaceOverlays } = await overlays();
  await mount(h("div", null, h(PlayerOverlays), h(WorkspaceOverlays)));
  assert.deepEqual(fixture.asked, [], "nothing competes with the first load");
  await act(async () => t.mock.timers.tick(2000));
  assert.deepEqual([...fixture.asked].sort(), [...names].sort());
  assert.equal(page.textContent, "");

  await act(async () => fixture.ui.getState().setShortcutsOpen(true));
  assert.match(page.textContent, /shortcutsPart konnte nicht geladen werden.*Failed to load chunk/);
  await press("Schließen");
  assert.equal(page.textContent, "");
  fixture.imports.shortcutsPart = async () => Dialog;
  await act(async () => fixture.ui.getState().setShortcutsOpen(true));
  assert.equal(page.textContent, "Inhalt", "opening again tries again");
});

test("each dialog opens from its store and the palette from the keyboard", async () => {
  const { WorkspaceOverlays } = await overlays();
  await mount(h(WorkspaceOverlays));
  await act(async () => fixture.adding.setState({ track: { id: "1" } }));
  await act(async () => fixture.saving.setState({ draft: {} }));
  await act(async () => fixture.connect.getState().setSelectorOpen(true));
  assert.deepEqual(fixture.asked, ["addToPlaylistPart", "saveAsPlaylistPart", "deviceSelectorPart"]);
  const shortcut = () => act(async () => {
    window.dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key: "k", metaKey: true }));
  });
  const before = elements(page, (node) => node.nodeName === "DIV").length;
  await shortcut();
  assert.equal(fixture.asked.at(-1), "palettePart");
  await shortcut();
  assert.equal(elements(page, (node) => node.nodeName === "DIV").length, before, "the same keys close it");
  await act(async () => window.dispatchEvent(new Event("open-command-palette")));
  assert.equal(elements(page, (node) => node.nodeName === "DIV").length, before + 1);
});
