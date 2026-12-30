import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { compileInto, compileSource, moduleUrl } from "./support/compile.mjs";

const reactUrl = import.meta.resolve("react");

const fixture = { providers: null };
globalThis.__profileGoogleLinkFixture = fixture;

const svgStub = (names) =>
  moduleUrl(`
    import { createElement } from ${JSON.stringify(reactUrl)};
    function Icon() { return createElement('svg'); }
    ${names.map((name) => `export const ${name} = Icon;`).join("\n")}
  `);

const stubs = {
  "@/lib/androidRelease": new URL("../src/lib/androidRelease.ts", import.meta.url).href,
  react: reactUrl,
  "react/jsx-runtime": import.meta.resolve("react/jsx-runtime"),
  "@tanstack/react-query": moduleUrl(`
    export function useQuery() {
      return { data: undefined, isLoading: false, isPending: false, isFetching: false, error: null, refetch: async () => {} };
    }
    export function useMutation() { return { mutate() {}, isPending: false, error: null }; }
    export function useQueryClient() { return { invalidateQueries() {}, clear() {}, getQueryData() { return { id: 1, is_approved: true }; }, setQueryData() {} }; }
  `),
  "@/hooks/useAuth": moduleUrl(`
    export function useAuthProviders() { return globalThis.__profileGoogleLinkFixture.providers; }
    export function useLogout() { return async () => {}; }
  `),
  "@/lib/api": moduleUrl("export const api = {};"),
  "@/store/toast": moduleUrl("export const toast = { success() {}, error() {} };"),
  "@/components/LanguageSwitch": moduleUrl("export default function LanguageSwitch() { return null; }"),
  "@/components/ConfirmDialog": moduleUrl("export default function ConfirmDialog() { return null; }"),
  "@/components/Modal": moduleUrl("export default function Modal() { return null; }"),
  "@/components/GoogleAuthButton": svgStub(["GoogleMark"]),
  "@/components/feedbackIcons": svgStub(["EyeIcon", "EyeOffIcon"]),
  "@/components/icons": svgStub(["CloseIcon", "DownloadIcon", "EditIcon", "GlobeIcon", "UserIcon", "UsersIcon"]),
  "@/types": moduleUrl("export {};"),
  "./PasskeysCard": moduleUrl("export default function PasskeysCard() { return null; }"),
};

await compileInto(stubs, [
  ["@/lib/playbackSettings", "src/lib/playbackSettings.ts"],
  ["./authRedirect", "src/lib/authRedirect.ts"],
  ["@/lib/googleAuth", "src/lib/googleAuth.ts"],
  ["@/components/ui/Switch", "src/components/ui/Switch.tsx"],
  ["./presentation", "src/app/account/presentation.tsx"],
]);
const { default: ProfileTab } = await import(await compileSource("src/app/account/ProfileTab.tsx", stubs));

const baseMe = { id: 1, email: "jule@test", display_name: "Jule", is_admin: false, is_approved: true, has_password: true };

function render({ googleLinked, providers, googleLinkError = null }) {
  fixture.providers = providers;
  return renderToStaticMarkup(
    createElement(ProfileTab, {
      me: { ...baseMe, google_linked: googleLinked },
      googleLinkError,
      onDismissGoogleLinkError() {},
    }),
  );
}

const offered = (google) => ({ data: { google, passkey: true }, isError: false, error: null });

test("an unlinked account gets a full-page link to the Google link flow when Google is offered", () => {
  const html = render({ googleLinked: false, providers: offered(true) });
  assert.match(html, /<a href="\/api\/auth\/google\/link\/start"[^>]*>.*Mit Google verknüpfen<\/a>/);
  assert.doesNotMatch(html, /Nicht verknüpft/);
});

test("no link button when Google is already linked or not offered", () => {
  const linked = render({ googleLinked: true, providers: offered(true) });
  assert.match(linked, /Verknüpft/);
  assert.doesNotMatch(linked, /Mit Google verknüpfen/);

  const notOffered = render({ googleLinked: false, providers: offered(false) });
  assert.match(notOffered, /Nicht verknüpft/);
  assert.doesNotMatch(notOffered, /link\/start/);
});

test("a failed provider check is shown instead of silently hiding the link button", () => {
  const html = render({
    googleLinked: false,
    providers: { data: undefined, isError: true, error: new Error("API /auth/providers: HTTP 503") },
  });
  assert.match(html, /konnte nicht geprüft werden: API \/auth\/providers: HTTP 503/);
  assert.doesNotMatch(html, /Mit Google verknüpfen/);
});

test("a link error from the return to /account is shown as an alert", () => {
  const html = render({
    googleLinked: false,
    providers: offered(true),
    googleLinkError: "Dein Konto ist schon mit einem anderen Google-Konto verknüpft.",
  });
  assert.match(html, /role="alert"[^>]*><p[^>]*>Google konnte nicht verknüpft werden: Dein Konto ist schon mit einem anderen Google-Konto verknüpft\./);
  assert.match(html, /aria-label="Hinweis schließen"/);
});
