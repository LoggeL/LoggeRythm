// The profile dialog asks for the current password exactly when the server does.
import assert from "node:assert/strict";
import test from "node:test";
import { compileInto, compileSource, moduleUrl } from "./support/compile.mjs";
import { fire, installDom } from "./support/liveDom.mjs";

installDom();
const { act, createElement: h } = await import("react");
const { createRoot } = await import("react-dom/client");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");

const sent = (globalThis.__profileEdits = []);
const nothing = (...names) => moduleUrl(`${names.map((name) => `export const ${name} = () => null;`).join("")} export default () => null;`);
const stubs = {
  "@/lib/androidRelease": new URL("../src/lib/androidRelease.ts", import.meta.url).href,
  react: import.meta.resolve("react"),
  "react/jsx-runtime": import.meta.resolve("react/jsx-runtime"),
  "@tanstack/react-query": import.meta.resolve("@tanstack/react-query"),
  "@/hooks/useAuth": moduleUrl("export const useAuthProviders = () => ({data: {google: false}}); export const useLogout = () => async () => {};"),
  "@/lib/api": moduleUrl("export const api = { updateMe: async (patch) => { globalThis.__profileEdits.push(patch); return {}; }, settings: () => new Promise(() => {}) };"),
  "@/store/toast": moduleUrl("export const toast = { success() {}, error() {} };"),
  "@/components/LanguageSwitch": nothing(),
  "@/components/ConfirmDialog": nothing(),
  "@/components/Modal": moduleUrl(`import {createElement} from ${JSON.stringify(import.meta.resolve("react"))}; export default ({children, footer}) => createElement("section", null, children, footer);`),
  "@/components/GoogleAuthButton": nothing("GoogleMark"),
  "@/components/feedbackIcons": nothing("EyeIcon", "EyeOffIcon"),
  "@/components/icons": nothing("CloseIcon", "DownloadIcon", "EditIcon", "GlobeIcon", "UserIcon", "UsersIcon"),
  "@/types": moduleUrl("export {};"),
  "./PasskeysCard": nothing(),
};
await compileInto(stubs, [
  ["@/lib/playbackSettings", "src/lib/playbackSettings.ts"],
  ["@/lib/userMessage", "src/lib/userMessage.ts"],
  ["./authRedirect", "src/lib/authRedirect.ts"],
  ["@/lib/googleAuth", "src/lib/googleAuth.ts"],
  ["@/components/ui/Switch", "src/components/ui/Switch.tsx"],
  ["./presentation", "src/app/account/presentation.tsx"],
]);
const { default: ProfileTab } = await import(await compileSource("src/app/account/ProfileTab.tsx", stubs));
globalThis.fetch = () => new Promise(() => {}); // the APK lookup

async function openDialog(t, account = {}) {
  sent.length = 0;
  const me = { id: 1, email: "ada@example.test", display_name: "Ada", has_password: true, ...account };
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  t.after(async () => { await act(async () => root.unmount()); client.clear(); });
  await act(async () => root.render(h(QueryClientProvider, { client }, h(ProfileTab, { me, googleLinkError: null, onDismissGoogleLinkError() {} }))));
  const button = (text) => container.querySelectorAll("button").find((node) => node.textContent.trim() === text);
  await act(async () => { fire(button("Bearbeiten"), "click"); });
  // The document has no text input of its own, so hand the value to React directly.
  const props = (node) => node[Object.keys(node).find((key) => key.startsWith("__reactProps$"))];
  const field = (id) => container.querySelectorAll("input").find((node) => node.getAttribute("id") === id);
  return {
    field,
    saveDisabled: () => props(button("Speichern")).disabled,
    type: (node, value) => act(async () => props(node).onChange({ target: { value } })),
    email: () => container.querySelectorAll("input").find((node) => node.getAttribute("autoComplete") === "email" || node.getAttribute("autocomplete") === "email"),
    submit: () => act(async () => props(container.querySelector("form")).onSubmit({ preventDefault() {} })),
  };
}

test("a new email or password waits for the current password and sends it along", async (t) => {
  const dialog = await openDialog(t);
  assert.equal(dialog.field("edit-profile-current-password"), undefined);
  await dialog.type(dialog.email(), "new@example.test");
  assert.equal(dialog.saveDisabled(), true);
  await dialog.submit();
  assert.deepEqual(sent, []);

  await dialog.type(dialog.field("edit-profile-current-password"), "old-password");
  await dialog.type(dialog.field("edit-profile-password"), "new-password");
  assert.equal(dialog.saveDisabled(), false);
  await dialog.submit();
  assert.deepEqual(sent, [{ email: "new@example.test", password: "new-password", current_password: "old-password" }]);
});

test("an account without a password sets its first one directly", async (t) => {
  const dialog = await openDialog(t, { has_password: false });
  await dialog.type(dialog.field("edit-profile-password"), "new-password");
  assert.equal(dialog.field("edit-profile-current-password"), undefined);
  await dialog.submit();
  assert.deepEqual(sent, [{ password: "new-password" }]);
});
