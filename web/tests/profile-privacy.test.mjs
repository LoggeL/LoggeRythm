import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { compileInto, compileSource, moduleUrl } from "./support/compile.mjs";

const reactUrl = import.meta.resolve("react");

const fixture = { settings: undefined };
globalThis.__profilePrivacyFixture = fixture;

const svgStub = (names) =>
  moduleUrl(`
    import { createElement } from ${JSON.stringify(reactUrl)};
    function Icon() { return createElement('svg'); }
    ${names.map((name) => `export const ${name} = Icon;`).join("\n")}
  `);

const stubs = {
  react: reactUrl,
  "react/jsx-runtime": import.meta.resolve("react/jsx-runtime"),
  "@tanstack/react-query": moduleUrl(`
    export function useQuery(options) {
      const data = options.queryKey[0] === "playback-settings" ? globalThis.__profilePrivacyFixture.settings : undefined;
      return { data, isLoading: false, isPending: false, isFetching: false, error: null, refetch: async () => {} };
    }
    export function useMutation() { return { mutate() {}, isPending: false, error: null }; }
    export function useQueryClient() { return { invalidateQueries() {}, clear() {}, setQueryData() {} }; }
  `),
  "@/hooks/useAuth": moduleUrl(`
    export function useAuthProviders() { return { data: { google: false, passkey: true }, isError: false, error: null }; }
    export function useLogout() { return async () => {}; }
  `),
  "@/lib/api": moduleUrl("export const api = {};"),
  "@/store/toast": moduleUrl("export const toast = { success() {}, error() {} };"),
  "@/components/ConfirmDialog": moduleUrl("export default function ConfirmDialog() { return null; }"),
  "@/components/Modal": moduleUrl("export default function Modal() { return null; }"),
  "@/components/GoogleAuthButton": svgStub(["GoogleMark"]),
  "@/components/feedbackIcons": svgStub(["EyeIcon", "EyeOffIcon"]),
  "@/components/icons": svgStub(["CloseIcon", "DownloadIcon", "EditIcon", "UserIcon", "UsersIcon"]),
  "@/types": moduleUrl("export {};"),
  "./PasskeysCard": moduleUrl("export default function PasskeysCard() { return null; }"),
};

await compileInto(stubs, [
  ["./authRedirect", "src/lib/authRedirect.ts"],
  ["@/lib/googleAuth", "src/lib/googleAuth.ts"],
  ["./presentation", "src/app/account/presentation.tsx"],
]);
const { default: ProfileTab } = await import(await compileSource("src/app/account/ProfileTab.tsx", stubs));

function render(privacy) {
  fixture.settings = {
    crossfade_enabled: false,
    crossfade_duration_sec: 5,
    share_listening_activity: privacy.share_listening_activity,
    privacy,
  };
  return renderToStaticMarkup(
    createElement(ProfileTab, {
      me: { id: 1, email: "jule@test", display_name: "Jule", is_admin: false, is_approved: true, has_password: true, google_linked: false },
      googleLinkError: null,
      onDismissGoogleLinkError() {},
    }),
  );
}

function switchChecked(html, label) {
  const match = html.match(new RegExp(`<input[^>]*aria-label="${label}"[^>]*>`));
  assert.ok(match, `switch ${label} missing`);
  return /checked=""/.test(match[0]);
}

test("Privatsphäre card shows every privacy toggle and the delete action", () => {
  const html = render({
    share_listening_activity: false,
    diagnostics_transitions: true,
    diagnostics_audio_performance: false,
    diagnostics_include_tracks: true,
  });
  assert.match(html, /<h2[^>]*>Privatsphäre<\/h2>/);
  assert.equal(switchChecked(html, "Höraktivität mit Freunden teilen"), false);
  assert.equal(switchChecked(html, "Übergangs-Diagnose senden"), true);
  assert.equal(switchChecked(html, "Audio-Leistungsdaten senden"), false);
  assert.equal(switchChecked(html, "Titel in Diagnosedaten nennen"), true);
  assert.match(html, /Ausschalten löscht bereits gesendete Übergangsdaten/);
  assert.match(html, /<button[^>]*>Diagnosedaten löschen<\/button>/);
});

test("share toggle reads the grouped privacy value", () => {
  const html = render({
    share_listening_activity: true,
    diagnostics_transitions: false,
    diagnostics_audio_performance: false,
    diagnostics_include_tracks: false,
  });
  assert.equal(switchChecked(html, "Höraktivität mit Freunden teilen"), true);
  assert.equal(switchChecked(html, "Übergangs-Diagnose senden"), false);
});
